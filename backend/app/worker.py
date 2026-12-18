import logging
import random
import time
import zipfile
from pathlib import Path

import yaml
from celery import Celery
from sqlalchemy import select

from .config import settings
from .ai_settings import get_provider
from .db import SessionLocal
from .imports import archive_path, import_archive
from .models import DetectionModel, ImageRecord, Job, JobItem, Label, Prediction
from .storage import file_lock, image_path, sync_sidecar

logger = logging.getLogger(__name__)
celery = Celery("anota", broker=settings.redis_url)
celery.conf.update(
    task_always_eager=settings.task_eager,
    task_eager_propagates=False,
    worker_prefetch_multiplier=1,
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    broker_connection_retry_on_startup=True,
    beat_schedule={
        "reconcile-sidecars": {"task": "anota.reconcile", "schedule": 60.0},
        "recover-undispatched-jobs": {"task": "anota.recover", "schedule": 60.0},
    },
)


def safe_error(exc):
    # Do not persist provider HTTP bodies or credentials in a job visible to project members.
    from fastapi import HTTPException

    if isinstance(exc, HTTPException):
        return str(exc.detail)[:500]
    module = type(exc).__module__
    if module.startswith("openai"):
        return f"Falha na API OpenAI ({type(exc).__name__}). Verifique modelo, cota e configuração."
    if isinstance(exc, (ValueError, ImportError)):
        return str(exc)[:500]
    return "Falha no processamento. Consulte os logs do servidor."


def dispatch(job_id):
    try:
        run_job.delay(job_id)
    except Exception:
        # The durable queued row is retried by beat, including Redis outages.
        logger.exception("Could not dispatch job %s; durable row will be retried", job_id)


@celery.task(name="anota.recover")
def recover():
    with SessionLocal() as db:
        for job in db.scalars(select(Job).where(Job.status == "queued")).all():
            run_job.delay(job.id)
        for model in db.scalars(select(DetectionModel).where(DetectionModel.status == "validating")).all():
            validate_model.delay(model.id)
        # Recover interrupted cleanup without removing uploads or jobs still in progress.
        folder = settings.data_dir / "imports"
        for path in folder.glob("*"):
            if path.suffix not in {".zip", ".part"}:
                continue
            job = db.get(Job, path.stem)
            if (job and job.kind == "import" and job.status in {"completed", "cancelled", "failed"}) or (
                not job and path.stat().st_mtime < time.time() - 86400
            ):
                path.unlink(missing_ok=True)


@celery.task(name="anota.reconcile")
def reconcile():
    with SessionLocal() as db:
        ids = db.scalars(
            select(ImageRecord.id).where(
                ImageRecord.status == "annotated", ImageRecord.synced_revision < ImageRecord.revision
            )
        ).all()
        for image_id in ids:
            try:
                sync_sidecar(db, image_id)
            except Exception:
                db.rollback()
                logger.exception("Sidecar reconciliation failed for %s", image_id)


@celery.task(name="anota.validate_model")
def validate_model(model_id):
    from .inference import validate_detector

    with file_lock(f"model:{model_id}"), SessionLocal() as db:
        model = db.get(DetectionModel, model_id)
        if not model or model.status != "validating":
            return
        try:
            model.classes = validate_detector(model)
            model.status = "ready"
        except Exception as exc:
            model.status, model.error = "error", safe_error(exc)
            logger.exception("Model validation failed: %s", model_id)
        db.commit()


def export_dataset(db, job):
    snapshots = job.config["snapshots"]
    ids = list(snapshots)
    random.Random(job.config["seed"]).shuffle(ids)
    train_count = max(1, min(len(ids) - 1, round(len(ids) * job.config["train_ratio"])))
    folder = settings.data_dir / "exports"
    folder.mkdir(parents=True, exist_ok=True)
    temporary = folder / f"{job.id}.partial"
    destination = folder / f"{job.id}.zip"
    try:
        with zipfile.ZipFile(temporary, "w", compression=zipfile.ZIP_DEFLATED) as archive:
            for index, image_id in enumerate(ids):
                db.refresh(job)
                if job.cancel_requested:
                    return False
                image = db.get(ImageRecord, image_id)
                split = "train" if index < train_count else "val"
                rel = image.relative_path
                archive.write(image_path(image), f"images/{split}/{rel}")
                archive.writestr(
                    f"labels/{split}/{Path(rel).with_suffix('.txt').as_posix()}", snapshots[image_id]
                )
                job.completed = index + 1
                db.commit()
            names = {int(k): v for k, v in job.config["names"].items()}
            archive.writestr(
                "data.yaml",
                yaml.safe_dump(
                    {"train": "images/train", "val": "images/val", "names": names}, allow_unicode=True
                ),
            )
            archive.writestr(
                "README.txt",
                "Dataset Anota. Apenas imagens confirmadas.\n"
                "Execute: yolo detect train data=/caminho/absoluto/data.yaml model=seu_modelo.pt\n",
            )
        temporary.replace(destination)
        return True
    finally:
        temporary.unlink(missing_ok=True)


@celery.task(name="anota.run_job")
def run_job(job_id):
    from .inference import claude_predict, gemini_predict, local_predict, openai_predict

    # Prevent duplicated broker deliveries from racing, including redeliveries after crashes.
    with file_lock(f"job:{job_id}"), SessionLocal() as db:
        job = db.get(Job, job_id)
        if not job or job.status in {"completed", "cancelled", "failed"}:
            if job and job.kind == "import":
                archive_path(job.id).unlink(missing_ok=True)
            return
        job.status = "running"
        db.commit()
        try:
            if job.kind == "export":
                job.status = "completed" if export_dataset(db, job) else "cancelled"
            elif job.kind == "import":
                if job.cancel_requested:
                    job.status = "cancelled"
                else:
                    job.status = "completed" if import_archive(db, job) else "cancelled"
            else:
                labels = db.scalars(select(Label).where(Label.project_id == job.project_id)).all()
                model = (
                    db.get(DetectionModel, job.config.get("model_id")) if job.config.get("model_id") else None
                )
                # Items committed as completed are skipped after a worker restart.
                items = db.scalars(
                    select(JobItem).where(JobItem.job_id == job.id, JobItem.status == "pending")
                ).all()
                source = job.config["source"]
                ai_provider = get_provider(db, source) if source in {"openai", "gemini", "claude"} else None
                if source in {"openai", "gemini", "claude"} and not ai_provider:
                    raise ValueError("A configuração de IA foi removida antes do início da execução.")
                for item in items:
                    db.refresh(job)
                    if job.cancel_requested:
                        break
                    image = db.get(ImageRecord, item.image_id)
                    try:
                        if source == "openai":
                            boxes, usage = openai_predict(image, job.config, labels, ai_provider)
                        elif source == "gemini":
                            boxes, usage = gemini_predict(image, job.config, labels, ai_provider)
                        elif source == "claude":
                            boxes, usage = claude_predict(image, job.config, labels, ai_provider)
                        else:
                            boxes, usage = local_predict(image, model, job.config, labels)
                        db.add(
                            Prediction(
                                image_id=image.id,
                                job_id=job.id,
                                source=job.config["source"],
                                boxes=boxes,
                                usage=usage,
                            )
                        )
                        item.status = "completed"
                        job.completed += 1
                    except Exception as exc:
                        item.status, item.error = "failed", safe_error(exc)
                        job.failed += 1
                        logger.exception("Inference failed for image %s", image.id)
                    db.commit()
                db.refresh(job)
                job.status = "cancelled" if job.cancel_requested else "completed"
            job.finished_at = time.time()
            db.commit()
        except Exception as exc:
            db.rollback()
            job = db.get(Job, job_id)
            job.status, job.error, job.finished_at = "failed", safe_error(exc), time.time()
            db.commit()
            logger.exception("Job failed %s", job_id)
        if job.kind == "import":
            archive_path(job.id).unlink(missing_ok=True)
