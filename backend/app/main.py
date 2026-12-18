import csv
import io
import logging
import os
import shutil
import time
from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import Depends, FastAPI, File, Form, HTTPException, Query, Request, Response, UploadFile
from fastapi.responses import FileResponse
from sqlalchemy import delete, exists, func, or_, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from . import schemas as s
from .ai_settings import PROVIDERS, delete_provider, get_provider, provider_settings, provider_status, save_provider
from .auth import (
    _dummy_hash,
    admin_user,
    check_login_rate,
    clear_login_rate,
    current_user,
    hash_password,
    project_access,
    start_session,
    verify_password,
)
from .config import settings
from .db import SessionLocal, get_db
from .models import (
    DetectionModel,
    ImageRecord,
    ImportEntry,
    Job,
    JobItem,
    Label,
    LoginSession,
    Member,
    ModelBinding,
    Prediction,
    Project,
    User,
    uid,
)
from .imports import archive_path, inspect_archive
from .storage import (
    atomic_write,
    file_lock,
    image_path,
    model_path,
    project_root,
    store_image,
    thumb_path,
    validate_boxes,
    yolo_text,
)
from .worker import dispatch, validate_model

logger = logging.getLogger(__name__)


@asynccontextmanager
async def lifespan(app):
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    if settings.admin_password:
        if len(settings.admin_password) < 10:
            raise RuntimeError("ADMIN_PASSWORD precisa de pelo menos 10 caracteres.")
        with SessionLocal() as db:
            if not db.scalar(select(User).where(User.email == settings.admin_email.strip().lower())):
                db.add(
                    User(
                        email=settings.admin_email.strip().lower(),
                        name=settings.admin_name,
                        password_hash=hash_password(settings.admin_password),
                        is_admin=True,
                    )
                )
                db.commit()
    yield


app = FastAPI(
    title="Anota API",
    version="0.1.0",
    openapi_url="/api/v1/openapi.json",
    docs_url="/api/v1/docs",
    lifespan=lifespan,
)


@app.middleware("http")
async def security_headers(request, call_next):
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "same-origin"
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


def public(obj, fields):
    return {key: getattr(obj, key) for key in fields.split()}


def label_out(label):
    return public(label, "id name color class_index archived hotkey")


def image_out(image):
    return public(
        image, "id project_id relative_path width height status revision synced_revision updated_at"
    )


def model_out(model):
    return public(model, "id name filename classes status error created_at")


def job_out(job, db=None):
    config = {k: v for k, v in job.config.items() if k not in {"snapshots", "names", "image_ids"}}
    summary = {}
    if job.kind == "import" and db is not None:
        counts = dict(
            db.execute(
                select(ImportEntry.status, func.count())
                .where(ImportEntry.job_id == job.id)
                .group_by(ImportEntry.status)
            ).all()
        )
        summary = {
            "imported": counts.get("imported", 0),
            "duplicates": counts.get("duplicate", 0),
            "skipped": counts.get("skipped", 0),
        }
    return {
        **public(
            job,
            "id project_id kind status total completed failed cancel_requested error created_at finished_at",
        ),
        "config": config,
        **summary,
    }


def project_out(db, project, user):
    counts = dict(
        db.execute(
            select(ImageRecord.status, func.count())
            .where(ImageRecord.project_id == project.id)
            .group_by(ImageRecord.status)
        ).all()
    )
    suggested = db.scalar(
        select(func.count())
        .select_from(ImageRecord)
        .where(
            ImageRecord.project_id == project.id,
            ImageRecord.status == "pending",
            exists().where(Prediction.image_id == ImageRecord.id),
        )
    )
    return {
        **public(project, "id name description owner_id archived prompt created_at"),
        "can_manage": user.is_admin or project.owner_id == user.id,
        "total": sum(counts.values()),
        "annotated": counts.get("annotated", 0),
        "suggested": suggested,
        "pending": counts.get("pending", 0),
    }


def accessible_image(db, image_id, user, write=False):
    image = db.get(ImageRecord, image_id)
    if not image:
        raise HTTPException(404, "Imagem não encontrada.")
    project_access(db, image.project_id, user, write=write)
    return image


def accessible_job(db, job_id, user):
    job = db.get(Job, job_id)
    if not job:
        raise HTTPException(404, "Execução não encontrada.")
    project_access(db, job.project_id, user)
    return job


def ensure_no_active_jobs(db, project_id):
    if db.scalar(
        select(Job.id).where(Job.project_id == project_id, Job.status.in_({"queued", "running"})).limit(1)
    ):
        raise HTTPException(409, "Há uma execução ativa neste projeto. Aguarde ou cancele antes de excluir.")


@app.get("/api/v1/health")
def health(db: Session = Depends(get_db)):
    db.execute(select(1))
    return {"status": "ok"}


@app.post("/api/v1/auth/login", response_model=s.UserOut)
def login(body: s.LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    rate_key = f"{request.client.host if request.client else 'unknown'}:{body.email.strip().lower()}"
    check_login_rate(rate_key)
    user = db.scalar(select(User).where(User.email == body.email.strip().lower()))
    valid = verify_password(body.password, user.password_hash if user else _dummy_hash)
    if not user or not valid or not user.active:
        raise HTTPException(401, "E-mail ou senha incorretos.")
    clear_login_rate(rate_key)
    db.execute(delete(LoginSession).where(LoginSession.expires_at < time.time()))
    start_session(db, user, response)
    return user


@app.get("/api/v1/auth/me")
def me(user: User = Depends(current_user), db: Session = Depends(get_db)):
    return {
        "user": s.UserOut.model_validate(user),
        "capabilities": {
            **provider_status(db),
            "upload_max_mb": settings.upload_max_mb,
            "zip_max_mb": settings.zip_max_mb,
            "project_max_images": settings.project_max_images,
        },
    }


@app.get("/api/v1/ai/providers")
def ai_provider_settings(user: User = Depends(admin_user), db: Session = Depends(get_db)):
    return {"providers": provider_settings(db)}


@app.put("/api/v1/ai/providers/{provider}")
def update_ai_provider(
    provider: str,
    body: s.AIProviderIn,
    user: User = Depends(admin_user),
    db: Session = Depends(get_db),
):
    if provider not in PROVIDERS:
        raise HTTPException(404, "Provedor de IA não encontrado.")
    if body.base_url and not body.base_url.startswith(("https://", "http://")):
        raise HTTPException(422, "A URL base deve começar com http:// ou https://.")
    save_provider(db, provider=provider, api_key=body.api_key, model=body.model, base_url=body.base_url.rstrip("/"))
    return {"saved": True, **provider_status(db)}


@app.delete("/api/v1/ai/providers/{provider}", status_code=204)
def remove_ai_provider(provider: str, user: User = Depends(admin_user), db: Session = Depends(get_db)):
    if provider not in PROVIDERS:
        raise HTTPException(404, "Provedor de IA não encontrado.")
    delete_provider(db, provider)


@app.post("/api/v1/auth/logout", status_code=204)
def logout(
    request: Request, response: Response, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    db.delete(request.state.login_session)
    db.commit()
    response.delete_cookie("anota_session", path="/")
    response.delete_cookie("anota_csrf", path="/")


@app.get("/api/v1/users", response_model=list[s.UserOut])
def users(user: User = Depends(admin_user), db: Session = Depends(get_db)):
    return db.scalars(select(User).order_by(User.name)).all()


@app.post("/api/v1/users", response_model=s.UserOut, status_code=201)
def create_user(body: s.UserCreate, user: User = Depends(admin_user), db: Session = Depends(get_db)):
    if db.scalar(select(User).where(User.email == body.email)):
        raise HTTPException(409, "Já existe uma conta com esse e-mail.")
    account = User(
        email=body.email,
        name=body.name.strip(),
        password_hash=hash_password(body.password),
        is_admin=body.is_admin,
    )
    db.add(account)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "E-mail já cadastrado.") from exc
    return account


@app.patch("/api/v1/users/{user_id}", response_model=s.UserOut)
def patch_user(
    user_id: str, body: s.UserPatch, user: User = Depends(admin_user), db: Session = Depends(get_db)
):
    account = db.get(User, user_id)
    if not account:
        raise HTTPException(404, "Conta não encontrada.")
    if account.id == user.id and body.active is False:
        raise HTTPException(409, "Você não pode desativar sua própria conta.")
    if body.name is not None:
        account.name = body.name.strip()
    if body.active is not None:
        account.active = body.active
    if body.password:
        account.password_hash = hash_password(body.password)
    if body.password or body.active is False:
        db.execute(delete(LoginSession).where(LoginSession.user_id == user_id))
    db.commit()
    return account


@app.get("/api/v1/projects")
def projects(user: User = Depends(current_user), db: Session = Depends(get_db)):
    query = select(Project).order_by(Project.created_at.desc())
    if not user.is_admin:
        query = query.where(
            or_(
                Project.owner_id == user.id,
                exists().where(Member.project_id == Project.id, Member.user_id == user.id),
            )
        )
    return [project_out(db, project, user) for project in db.scalars(query).all()]


@app.post("/api/v1/projects", status_code=201)
def create_project(body: s.ProjectCreate, user: User = Depends(current_user), db: Session = Depends(get_db)):
    if not body.name.strip():
        raise HTTPException(422, "Informe um nome para o projeto.")
    project = Project(name=body.name.strip(), description=body.description, owner_id=user.id)
    db.add(project)
    db.commit()
    return project_out(db, project, user)


@app.get("/api/v1/projects/{project_id}")
def get_project(project_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    return project_out(db, project_access(db, project_id, user), user)


@app.patch("/api/v1/projects/{project_id}")
def patch_project(
    project_id: str, body: s.ProjectPatch, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    project = project_access(db, project_id, user, manage=True)
    for key, value in body.model_dump(exclude_none=True).items():
        if key == "name" and not value.strip():
            raise HTTPException(422, "Nome inválido.")
        setattr(project, key, value)
    db.commit()
    return project_out(db, project, user)


@app.delete("/api/v1/projects/{project_id}", status_code=204)
def delete_project(
    project_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    project = project_access(db, project_id, user, manage=True)
    if not project.archived:
        raise HTTPException(409, "Arquive o projeto antes de excluí-lo permanentemente.")
    with file_lock(f"upload:{project_id}"):
        db.expire_all()
        project = project_access(db, project_id, user, manage=True)
        if not project.archived:
            raise HTTPException(409, "Arquive o projeto antes de excluí-lo permanentemente.")
        ensure_no_active_jobs(db, project_id)
        job_ids = db.scalars(select(Job.id).where(Job.project_id == project_id)).all()
        image_ids = db.scalars(select(ImageRecord.id).where(ImageRecord.project_id == project_id)).all()
        if job_ids:
            db.execute(delete(Prediction).where(Prediction.job_id.in_(job_ids)))
            db.execute(delete(JobItem).where(JobItem.job_id.in_(job_ids)))
            db.execute(delete(ImportEntry).where(ImportEntry.job_id.in_(job_ids)))
        if image_ids:
            db.execute(delete(Prediction).where(Prediction.image_id.in_(image_ids)))
            db.execute(delete(JobItem).where(JobItem.image_id.in_(image_ids)))
        db.execute(delete(Job).where(Job.project_id == project_id))
        db.execute(delete(ImageRecord).where(ImageRecord.project_id == project_id))
        db.execute(delete(Label).where(Label.project_id == project_id))
        db.execute(delete(ModelBinding).where(ModelBinding.project_id == project_id))
        db.execute(delete(Member).where(Member.project_id == project_id))
        db.delete(project)
        db.commit()
        if project_root(project_id).exists():
            shutil.rmtree(project_root(project_id))
        for job_id in job_ids:
            archive_path(job_id).unlink(missing_ok=True)
            (settings.data_dir / "exports" / f"{job_id}.zip").unlink(missing_ok=True)


@app.get("/api/v1/projects/{project_id}/members")
def members(project_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    project = project_access(db, project_id, user)
    accounts = db.scalars(
        select(User)
        .where(
            or_(
                User.id == project.owner_id,
                exists().where(Member.project_id == project_id, Member.user_id == User.id),
            )
        )
        .order_by(User.name)
    ).all()
    return [
        {**s.UserOut.model_validate(account).model_dump(), "owner": account.id == project.owner_id}
        for account in accounts
    ]


@app.post("/api/v1/projects/{project_id}/members", status_code=204)
def add_member(
    project_id: str, body: s.MemberIn, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    project_access(db, project_id, user, manage=True, write=True)
    account = db.scalar(select(User).where(User.email == body.email.strip().lower(), User.active.is_(True)))
    if not account:
        raise HTTPException(404, "Conta não encontrada. Peça ao administrador para criá-la.")
    if not db.get(Member, (project_id, account.id)):
        db.add(Member(project_id=project_id, user_id=account.id))
        db.commit()


@app.delete("/api/v1/projects/{project_id}/members/{user_id}", status_code=204)
def remove_member(
    project_id: str, user_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    project = project_access(db, project_id, user, manage=True, write=True)
    if user_id == project.owner_id:
        raise HTTPException(409, "O responsável não pode ser removido.")
    member = db.get(Member, (project_id, user_id))
    if member:
        db.delete(member)
        db.commit()


@app.get("/api/v1/projects/{project_id}/labels")
def labels(project_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    project_access(db, project_id, user)
    return [
        label_out(label)
        for label in db.scalars(
            select(Label).where(Label.project_id == project_id).order_by(Label.class_index)
        ).all()
    ]


@app.put("/api/v1/projects/{project_id}/labels/config")
def apply_label_config(
    project_id: str,
    body: s.LabelConfigIn,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    project_access(db, project_id, user, manage=True, write=True)
    names = [item.name.casefold() for item in body.labels]
    hotkeys = [item.hotkey.lower() for item in body.labels if item.hotkey]
    if len(names) != len(set(names)):
        raise HTTPException(422, "O código contém labels repetidas.")
    if len(hotkeys) != len(set(hotkeys)):
        raise HTTPException(422, "O código contém teclas de atalho repetidas.")

    with file_lock(f"labels:{project_id}"):
        existing = db.scalars(select(Label).where(Label.project_id == project_id)).all()
        by_name = {label.name.casefold(): label for label in existing}
        selected_names = set(names)
        for label in existing:
            label.hotkey = None
            if label.name.casefold() not in selected_names:
                label.archived = True
        db.flush()

        next_index = max((label.class_index for label in existing), default=-1) + 1
        for item in body.labels:
            label = by_name.get(item.name.casefold())
            if label is None:
                label = Label(
                    project_id=project_id,
                    name=item.name,
                    color=item.color,
                    class_index=next_index,
                    archived=False,
                    hotkey=None,
                )
                next_index += 1
                db.add(label)
            else:
                label.name = item.name
                label.color = item.color
                label.archived = False
            label.hotkey = item.hotkey.lower() if item.hotkey else None
        try:
            db.commit()
        except IntegrityError as exc:
            db.rollback()
            raise HTTPException(409, "Não foi possível aplicar as labels do código.") from exc
    return [label_out(label) for label in db.scalars(
        select(Label).where(Label.project_id == project_id).order_by(Label.class_index)
    ).all()]


@app.post("/api/v1/projects/{project_id}/labels", status_code=201)
def create_label(
    project_id: str, body: s.LabelCreate, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    project_access(db, project_id, user, manage=True, write=True)
    with file_lock(f"labels:{project_id}"):
        maximum = db.scalar(select(func.max(Label.class_index)).where(Label.project_id == project_id))
        if not body.name.strip():
            raise HTTPException(422, "Nome inválido.")
        label = Label(
            project_id=project_id,
            name=body.name.strip(),
            color=body.color,
            class_index=0 if maximum is None else maximum + 1,
            hotkey=body.hotkey.lower() if body.hotkey else None,
        )
        db.add(label)
        try:
            db.commit()
        except IntegrityError as exc:
            db.rollback()
            raise HTTPException(409, "Já existe uma label com esse nome ou tecla de atalho.") from exc
    return label_out(label)


@app.patch("/api/v1/projects/{project_id}/labels/{label_id}")
def patch_label(
    project_id: str,
    label_id: str,
    body: s.LabelPatch,
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    project_access(db, project_id, user, manage=True, write=True)
    label = db.get(Label, label_id)
    if not label or label.project_id != project_id:
        raise HTTPException(404, "Label não encontrada.")
    for key, value in body.model_dump(exclude_none=True).items():
        if key == "name" and not value.strip():
            raise HTTPException(422, "Nome inválido.")
        setattr(label, key, value.lower() if key == "hotkey" and value else value)
    try:
        db.commit()
    except IntegrityError as exc:
        db.rollback()
        raise HTTPException(409, "Já existe uma label com esse nome ou tecla de atalho.") from exc
    return label_out(label)


@app.post("/api/v1/projects/{project_id}/images", status_code=201)
def upload_image(
    project_id: str,
    relative_path: str = Form(...),
    file: UploadFile = File(...),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    project_access(db, project_id, user, manage=True, write=True)
    raw = file.file.read(settings.upload_max_mb * 1024 * 1024 + 1)
    image, duplicate = store_image(db, project_id, relative_path, raw)
    return {**image_out(image), "duplicate": duplicate}


@app.post("/api/v1/projects/{project_id}/imports", status_code=202)
def upload_archive(
    project_id: str,
    file: UploadFile = File(...),
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    project_access(db, project_id, user, manage=True, write=True)
    filename = Path(file.filename or "").name
    if Path(filename).suffix.lower() != ".zip":
        raise HTTPException(415, "Envie um arquivo .zip com imagens.")
    job_id = uid()
    destination = archive_path(job_id)
    temporary = destination.with_suffix(".part")
    destination.parent.mkdir(parents=True, exist_ok=True)
    try:
        written = 0
        with temporary.open("xb") as output:
            while chunk := file.file.read(1024 * 1024):
                written += len(chunk)
                if written > settings.zip_max_mb * 1024 * 1024:
                    raise HTTPException(413, f"Limite de {settings.zip_max_mb} MB por ZIP.")
                output.write(chunk)
            output.flush()
            os.fsync(output.fileno())
        entries = inspect_archive(temporary)
        temporary.replace(destination)
        # Uploads can take time; confirm access and project state again before enqueueing.
        db.expire_all()
        project_access(db, project_id, user, manage=True, write=True)
        job = Job(
            id=job_id,
            project_id=project_id,
            user_id=user.id,
            kind="import",
            total=len(entries),
            config={"filename": filename[:255]},
        )
        db.add(job)
        db.flush()
        db.add_all([ImportEntry(job_id=job.id, **entry) for entry in entries])
        db.commit()
    except Exception:
        db.rollback()
        temporary.unlink(missing_ok=True)
        destination.unlink(missing_ok=True)
        raise
    dispatch(job.id)
    db.refresh(job)
    return job_out(job, db)


@app.get("/api/v1/projects/{project_id}/images")
def images(
    project_id: str,
    page: int = Query(1, ge=1),
    size: int = Query(48, ge=1, le=100),
    q: str = Query("", max_length=200),
    status: str = "all",
    user: User = Depends(current_user),
    db: Session = Depends(get_db),
):
    project_access(db, project_id, user)
    query = select(ImageRecord).where(ImageRecord.project_id == project_id)
    if q:
        query = query.where(ImageRecord.relative_path.icontains(q, autoescape=True))
    if status == "suggested":
        query = query.where(
            ImageRecord.status == "pending", exists().where(Prediction.image_id == ImageRecord.id)
        )
    elif status in {"pending", "annotated"}:
        query = query.where(ImageRecord.status == status)
    elif status != "all":
        raise HTTPException(422, "Filtro inválido.")
    total = db.scalar(select(func.count()).select_from(query.subquery()))
    rows = db.scalars(
        query.order_by(ImageRecord.relative_path, ImageRecord.id).offset((page - 1) * size).limit(size)
    ).all()
    predicted_ids = set(
        db.scalars(select(Prediction.image_id).where(Prediction.image_id.in_([row.id for row in rows]))).all()
    )
    return {
        "items": [{**image_out(row), "has_predictions": row.id in predicted_ids} for row in rows],
        "total": total,
        "page": page,
        "size": size,
    }


@app.get("/api/v1/images/{image_id}")
def get_image(image_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    image = accessible_image(db, image_id, user)
    predictions = db.scalars(
        select(Prediction).where(Prediction.image_id == image_id).order_by(Prediction.created_at.desc())
    ).all()
    previous_id = db.scalar(
        select(ImageRecord.id)
        .where(ImageRecord.project_id == image.project_id, ImageRecord.relative_path < image.relative_path)
        .order_by(ImageRecord.relative_path.desc())
        .limit(1)
    )
    next_id = db.scalar(
        select(ImageRecord.id)
        .where(ImageRecord.project_id == image.project_id, ImageRecord.relative_path > image.relative_path)
        .order_by(ImageRecord.relative_path)
        .limit(1)
    )
    ordinal = db.scalar(
        select(func.count())
        .select_from(ImageRecord)
        .where(ImageRecord.project_id == image.project_id, ImageRecord.relative_path <= image.relative_path)
    )
    return {
        **image_out(image),
        "boxes": image.boxes,
        "previous_id": previous_id,
        "next_id": next_id,
        "ordinal": ordinal,
        "predictions": [public(row, "id job_id source boxes created_at") for row in predictions],
    }


@app.delete("/api/v1/projects/{project_id}/images/{image_id}", status_code=204)
def delete_image(
    project_id: str, image_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    project_access(db, project_id, user, manage=True, write=True)
    with file_lock(f"upload:{project_id}"), file_lock(f"annotation:{image_id}"):
        db.expire_all()
        project_access(db, project_id, user, manage=True, write=True)
        image = db.get(ImageRecord, image_id)
        if not image or image.project_id != project_id:
            raise HTTPException(404, "Imagem não encontrada neste projeto.")
        ensure_no_active_jobs(db, project_id)
        paths = (image_path(image), thumb_path(image), image_path(image).with_suffix(".txt"))
        db.execute(delete(Prediction).where(Prediction.image_id == image_id))
        db.execute(delete(JobItem).where(JobItem.image_id == image_id))
        db.delete(image)
        db.commit()
        for path in paths:
            path.unlink(missing_ok=True)


@app.get("/api/v1/images/{image_id}/file")
def get_image_file(
    image_id: str, thumbnail: bool = False, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    image = accessible_image(db, image_id, user)
    path = thumb_path(image) if thumbnail else image_path(image)
    if not path.is_file():
        raise HTTPException(404, "Arquivo não encontrado no armazenamento.")
    return FileResponse(path)


@app.put("/api/v1/images/{image_id}/annotations")
def save_annotations(
    image_id: str, body: s.AnnotationIn, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    accessible_image(db, image_id, user, write=True)
    with file_lock(f"annotation:{image_id}"):
        db.expire_all()
        image = db.get(ImageRecord, image_id)
        if image.revision != body.expected_revision:
            raise HTTPException(
                409, "Outra pessoa salvou esta imagem. Sua edição foi preservada; recarregue a versão atual."
            )
        labels = db.scalars(select(Label).where(Label.project_id == image.project_id)).all()
        boxes = [box.model_dump() for box in body.boxes]
        validate_boxes(boxes, image, labels, {box["label_id"] for box in image.boxes})
        image.boxes, image.status = boxes, "annotated"
        image.revision += 1
        image.saved_by, image.updated_at = user.id, time.time()
        db.commit()
        try:
            atomic_write(image_path(image).with_suffix(".txt"), yolo_text(image, labels).encode())
            image.synced_revision = image.revision
            db.commit()
        except OSError as exc:
            db.rollback()
            logger.exception("Could not synchronize TXT for %s", image.id)
            raise HTTPException(
                503,
                "Anotação registrada, mas o TXT aguarda sincronização. Atualize a imagem; "
                "o servidor tentará novamente automaticamente.",
            ) from exc
    return {**image_out(image), "boxes": image.boxes}


@app.get("/api/v1/models")
def models(user: User = Depends(current_user), db: Session = Depends(get_db)):
    query = select(DetectionModel).order_by(DetectionModel.created_at.desc())
    if not user.is_admin:
        query = query.where(DetectionModel.status == "ready")
    return [model_out(row) for row in db.scalars(query).all()]


@app.post("/api/v1/models", status_code=202)
def upload_model(
    name: str = Form(..., min_length=1, max_length=120),
    file: UploadFile = File(...),
    user: User = Depends(admin_user),
    db: Session = Depends(get_db),
):
    filename = Path(file.filename or "").name
    suffix = Path(filename).suffix.lower()
    if suffix not in {".pt", ".onnx"}:
        raise HTTPException(415, "Envie um detector Ultralytics .pt ou .onnx.")
    model = DetectionModel(name=name, filename=filename)
    db.add(model)
    db.flush()
    path = model_path(model)
    path.parent.mkdir(parents=True, exist_ok=True)
    written = 0
    try:
        with path.open("xb") as output:
            while chunk := file.file.read(1024 * 1024):
                written += len(chunk)
                if written > settings.model_max_mb * 1024 * 1024:
                    raise HTTPException(413, "Modelo excede o limite de tamanho.")
                output.write(chunk)
        if not written:
            raise HTTPException(422, "Arquivo vazio.")
        db.commit()
    except Exception:
        db.rollback()
        path.unlink(missing_ok=True)
        raise
    try:
        validate_model.delay(model.id)
    except Exception:
        logger.exception("Model validation deferred to recovery task")
    return model_out(model)


@app.delete("/api/v1/models/{model_id}", status_code=204)
def delete_model(
    model_id: str, user: User = Depends(admin_user), db: Session = Depends(get_db)
):
    with file_lock(f"model:{model_id}"):
        model = db.get(DetectionModel, model_id, populate_existing=True)
        if not model:
            raise HTTPException(404, "Modelo não encontrado.")
        active_jobs = db.scalars(
            select(Job).where(Job.kind == "prediction", Job.status.in_({"queued", "running"}))
        ).all()
        if any(job.config.get("model_id") == model_id for job in active_jobs):
            raise HTTPException(409, "O modelo está em uso por uma execução ativa.")
        path = model_path(model)
        db.execute(delete(ModelBinding).where(ModelBinding.model_id == model_id))
        db.delete(model)
        db.commit()
        path.unlink(missing_ok=True)


@app.get("/api/v1/projects/{project_id}/models")
def bindings(project_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    project_access(db, project_id, user)
    return [
        {"model": model_out(db.get(DetectionModel, row.model_id)), "mapping": row.mapping}
        for row in db.scalars(select(ModelBinding).where(ModelBinding.project_id == project_id)).all()
    ]


@app.put("/api/v1/projects/{project_id}/models")
def bind_model(
    project_id: str, body: s.BindingIn, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    project_access(db, project_id, user, manage=True, write=True)
    model = db.get(DetectionModel, body.model_id)
    if not model or model.status != "ready":
        raise HTTPException(422, "Modelo indisponível.")
    active_ids = set(
        db.scalars(select(Label.id).where(Label.project_id == project_id, Label.archived.is_(False))).all()
    )
    if not body.mapping or any(
        key not in model.classes or value not in active_ids for key, value in body.mapping.items()
    ):
        raise HTTPException(422, "Mapeie ao menos uma classe para uma label ativa do projeto.")
    binding = db.get(ModelBinding, (project_id, body.model_id))
    if not binding:
        binding = ModelBinding(project_id=project_id, model_id=body.model_id)
        db.add(binding)
    binding.mapping = body.mapping
    db.commit()
    return {"model_id": binding.model_id, "mapping": binding.mapping}


def enqueue_prediction(db, project_id, body, user, retry_ids=None):
    config = body.model_dump()
    project = db.get(Project, project_id)
    if not db.scalar(select(Label.id).where(Label.project_id == project_id, Label.archived.is_(False))):
        raise HTTPException(422, "Cadastre ao menos uma label ativa.")
    if body.source in PROVIDERS:
        provider = get_provider(db, body.source)
        if not provider:
            raise HTTPException(422, f"Configure a chave e o modelo de {PROVIDERS[body.source]['name']} na página IAs.")
        config["prompt"] = body.prompt.strip() or project.prompt.strip()
        config["ai_model"] = provider["model"]
        if not config["prompt"]:
            raise HTTPException(422, "Escreva um prompt para a anotação.")
    else:
        binding = db.get(ModelBinding, (project_id, body.model_id)) if body.model_id else None
        model = db.get(DetectionModel, body.model_id) if body.model_id else None
        if not binding or not model or model.status != "ready":
            raise HTTPException(422, "Vincule um modelo válido ao projeto.")
        config["mapping"] = binding.mapping
    query = select(ImageRecord.id).where(ImageRecord.project_id == project_id)
    selected = retry_ids if retry_ids is not None else body.image_ids
    if retry_ids is not None or body.scope == "selected":
        if not selected:
            raise HTTPException(422, "Selecione pelo menos uma imagem.")
        query = query.where(ImageRecord.id.in_(selected))
    elif body.scope == "pending":
        query = query.where(ImageRecord.status == "pending")
    ids = db.scalars(query.order_by(ImageRecord.relative_path)).all()
    if not ids or ((retry_ids is not None or body.scope == "selected") and set(ids) != set(selected)):
        raise HTTPException(422, "Seleção vazia ou contém imagens de outro projeto.")
    config.pop("image_ids", None)
    job = Job(project_id=project_id, user_id=user.id, kind="prediction", config=config, total=len(ids))
    db.add(job)
    db.flush()
    db.add_all([JobItem(job_id=job.id, image_id=image_id) for image_id in ids])
    db.commit()
    dispatch(job.id)
    db.refresh(job)
    return job_out(job, db)


@app.post("/api/v1/projects/{project_id}/predictions", status_code=202)
def create_prediction(
    project_id: str, body: s.PredictionIn, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    project_access(db, project_id, user, write=True)
    return enqueue_prediction(db, project_id, body, user)


@app.get("/api/v1/projects/{project_id}/jobs")
def jobs(project_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    project_access(db, project_id, user)
    return [
        job_out(job, db)
        for job in db.scalars(
            select(Job).where(Job.project_id == project_id).order_by(Job.created_at.desc()).limit(100)
        ).all()
    ]


@app.get("/api/v1/jobs/{job_id}")
def get_job(job_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    job = accessible_job(db, job_id, user)
    if job.kind == "import":
        entries = db.scalars(
            select(ImportEntry)
            .where(ImportEntry.job_id == job_id, ImportEntry.status == "failed")
            .order_by(ImportEntry.entry_index)
            .limit(100)
        ).all()
        return {
            **job_out(job, db),
            "errors": [
                {"image_id": None, "path": entry.relative_path, "error": entry.error} for entry in entries
            ],
        }
    errors = db.execute(
        select(JobItem, ImageRecord.relative_path)
        .join(ImageRecord)
        .where(JobItem.job_id == job_id, JobItem.status == "failed")
        .limit(100)
    ).all()
    return {
        **job_out(job, db),
        "errors": [{"image_id": item.image_id, "path": path, "error": item.error} for item, path in errors],
    }


@app.get("/api/v1/jobs/{job_id}/report")
def import_report(job_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    job = accessible_job(db, job_id, user)
    if job.kind != "import":
        raise HTTPException(404, "Esta execução não possui relatório de importação.")
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(["arquivo", "resultado", "detalhe"])
    names = {
        "imported": "importado",
        "duplicate": "reutilizado",
        "skipped": "ignorado",
        "failed": "falhou",
        "pending": "pendente",
    }

    def csv_cell(value):
        value = value or ""
        return "'" + value if value.lstrip().startswith(("=", "+", "-", "@")) else value

    for entry in db.scalars(
        select(ImportEntry).where(ImportEntry.job_id == job_id).order_by(ImportEntry.entry_index)
    ).all():
        writer.writerow([csv_cell(entry.relative_path), names[entry.status], csv_cell(entry.error)])
    return Response(
        content=output.getvalue().encode("utf-8-sig"),
        media_type="text/csv; charset=utf-8",
        headers={"Content-Disposition": f'attachment; filename="importacao-{job.id}.csv"'},
    )


@app.post("/api/v1/jobs/{job_id}/cancel")
def cancel_job(job_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    job = accessible_job(db, job_id, user)
    project_access(db, job.project_id, user, manage=job.kind == "import", write=True)
    if job.status in {"queued", "running"}:
        job.cancel_requested = True
        db.commit()
    return job_out(job, db)


@app.post("/api/v1/jobs/{job_id}/retry", status_code=202)
def retry_job(job_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    job = accessible_job(db, job_id, user)
    project_access(db, job.project_id, user, write=True)
    if job.kind != "prediction" or job.status in {"queued", "running"}:
        raise HTTPException(409, "Esta execução não pode ser repetida agora.")
    ids = db.scalars(
        select(JobItem.image_id).where(JobItem.job_id == job_id, JobItem.status != "completed")
    ).all()
    allowed = set(s.PredictionIn.model_fields)
    body = s.PredictionIn(**{k: v for k, v in job.config.items() if k in allowed})
    return enqueue_prediction(db, job.project_id, body, user, retry_ids=ids)


@app.post("/api/v1/projects/{project_id}/exports", status_code=202)
def create_export(
    project_id: str, body: s.ExportIn, user: User = Depends(current_user), db: Session = Depends(get_db)
):
    project_access(db, project_id, user)
    images = db.scalars(
        select(ImageRecord)
        .where(ImageRecord.project_id == project_id, ImageRecord.status == "annotated")
        .order_by(ImageRecord.id)
    ).all()
    if len(images) < 2:
        raise HTTPException(422, "Confirme pelo menos duas imagens para dividir treino e validação.")
    if any(image.synced_revision != image.revision for image in images):
        raise HTTPException(409, "Existem TXT aguardando sincronização. Tente novamente em um minuto.")
    labels = db.scalars(select(Label).where(Label.project_id == project_id).order_by(Label.class_index)).all()
    job = Job(
        project_id=project_id,
        user_id=user.id,
        kind="export",
        total=len(images),
        config={
            **body.model_dump(),
            "snapshots": {image.id: yolo_text(image, labels) for image in images},
            "names": {str(label.class_index): label.name for label in labels},
        },
    )
    db.add(job)
    db.commit()
    dispatch(job.id)
    db.refresh(job)
    return job_out(job, db)


@app.get("/api/v1/jobs/{job_id}/download")
def download_export(job_id: str, user: User = Depends(current_user), db: Session = Depends(get_db)):
    job = accessible_job(db, job_id, user)
    path = settings.data_dir / "exports" / f"{job.id}.zip"
    if job.kind != "export" or job.status != "completed" or not path.is_file():
        raise HTTPException(409, "A exportação ainda não está disponível.")
    return FileResponse(path, filename=f"anota-{job.project_id[:8]}.zip", media_type="application/zip")
