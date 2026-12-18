import fcntl
import hashlib
import io
import math
import os
import tempfile
import unicodedata
import warnings
from contextlib import contextmanager
from pathlib import Path, PurePosixPath

from fastapi import HTTPException
from PIL import Image, ImageOps, UnidentifiedImageError
from sqlalchemy import select

from .config import settings
from .models import ImageRecord, Label

EXTENSIONS = {".jpg": "JPEG", ".jpeg": "JPEG", ".png": "PNG", ".webp": "WEBP"}
Image.MAX_IMAGE_PIXELS = settings.image_max_pixels


def safe_relative(value: str):
    value = unicodedata.normalize("NFC", value)
    if (
        not value
        or "\\" in value
        or any(ord(c) < 32 for c in value)
        or len(value.encode()) > 700
        or any(len(part.encode()) > 240 for part in value.split("/"))
    ):
        raise HTTPException(400, "Caminho de arquivo inválido.")
    path = PurePosixPath(value)
    if path.is_absolute() or any(p in {"..", "."} or p.startswith(".") or ":" in p for p in path.parts):
        raise HTTPException(400, "Caminho de arquivo inválido.")
    if path.suffix.lower() not in EXTENSIONS:
        raise HTTPException(415, "Envie imagens JPEG, PNG ou WebP.")
    return path.as_posix()


def project_root(project_id: str):
    return settings.data_dir / "projects" / project_id


def image_path(image: ImageRecord):
    return project_root(image.project_id) / "images" / image.relative_path


def thumb_path(image: ImageRecord):
    return project_root(image.project_id) / "thumbnails" / f"{image.id}.jpg"


def model_path(model):
    return settings.data_dir / "models" / f"{model.id}{Path(model.filename).suffix.lower()}"


@contextmanager
def file_lock(key: str):
    directory = settings.data_dir / ".locks"
    directory.mkdir(parents=True, exist_ok=True)
    path = directory / (hashlib.sha256(key.encode()).hexdigest() + ".lock")
    with path.open("a") as handle:
        fcntl.flock(handle, fcntl.LOCK_EX)
        try:
            yield
        finally:
            fcntl.flock(handle, fcntl.LOCK_UN)


def atomic_write(path: Path, content: bytes):
    path.parent.mkdir(parents=True, exist_ok=True)
    fd, temporary = tempfile.mkstemp(dir=path.parent, prefix=".anota-")
    try:
        with os.fdopen(fd, "wb") as out:
            out.write(content)
            out.flush()
            os.fsync(out.fileno())
        os.replace(temporary, path)
        directory_fd = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def canonical_image(raw: bytes, suffix: str):
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("error", Image.DecompressionBombWarning)
            with Image.open(io.BytesIO(raw)) as source:
                if source.format not in {"JPEG", "PNG", "WEBP"} or getattr(source, "n_frames", 1) != 1:
                    raise HTTPException(415, "Imagem animada ou formato não suportado.")
                if source.width * source.height > settings.image_max_pixels:
                    raise HTTPException(413, "A imagem excede o limite de pixels.")
                canonical = ImageOps.exif_transpose(source)
                canonical.load()
                if suffix.lower() in {".jpg", ".jpeg"}:
                    canonical = canonical.convert("RGB")
                out = io.BytesIO()
                options = {"quality": 95} if suffix.lower() in {".jpg", ".jpeg"} else {}
                if suffix.lower() == ".webp":
                    options = {"lossless": True}
                canonical.save(out, format=EXTENSIONS[suffix.lower()], **options)
                preview = canonical.convert("RGB")
                preview.thumbnail((360, 260))
                thumb = io.BytesIO()
                preview.save(thumb, "JPEG", quality=80)
                return out.getvalue(), thumb.getvalue(), canonical.size
    except (
        UnidentifiedImageError,
        OSError,
        ValueError,
        Image.DecompressionBombError,
        Image.DecompressionBombWarning,
    ) as exc:
        raise HTTPException(415, "Imagem inválida, corrompida ou grande demais.") from exc


def store_image(db, project_id: str, relative_path: str, raw: bytes):
    """Use the same validation, deduplication and locking for browser and ZIP uploads."""
    rel = safe_relative(relative_path)
    if len(raw) > settings.upload_max_mb * 1024 * 1024:
        raise HTTPException(413, f"Limite de {settings.upload_max_mb} MB por imagem.")
    digest = hashlib.sha256(raw).hexdigest()
    with file_lock(f"upload:{project_id}"):
        existing = db.scalar(
            select(ImageRecord).where(ImageRecord.project_id == project_id, ImageRecord.relative_path == rel)
        )
        if existing:
            if existing.source_hash == digest:
                return existing, True
            raise HTTPException(409, "Já existe uma imagem diferente nesse caminho.")
        key = str(Path(rel).with_suffix("")).casefold()
        if db.scalar(
            select(ImageRecord.id).where(ImageRecord.project_id == project_id, ImageRecord.label_key == key)
        ):
            raise HTTPException(409, "O nome geraria um TXT já utilizado por outra imagem.")
        from sqlalchemy import func

        count = db.scalar(
            select(func.count()).select_from(ImageRecord).where(ImageRecord.project_id == project_id)
        )
        if count >= settings.project_max_images:
            raise HTTPException(409, "O projeto atingiu o limite de imagens.")
        content, preview, (width, height) = canonical_image(raw, Path(rel).suffix)
        image = ImageRecord(
            project_id=project_id,
            relative_path=rel,
            label_key=key,
            source_hash=digest,
            width=width,
            height=height,
        )
        db.add(image)
        db.flush()
        try:
            atomic_write(image_path(image), content)
            atomic_write(thumb_path(image), preview)
            db.commit()
        except Exception:
            db.rollback()
            image_path(image).unlink(missing_ok=True)
            thumb_path(image).unlink(missing_ok=True)
            raise
    return image, False


def validate_boxes(boxes, image, labels, allow_archived_ids=()):
    by_id = {label.id: label for label in labels}
    ids = set()
    for box in boxes:
        label = by_id.get(box["label_id"])
        if not label or (label.archived and label.id not in allow_archived_ids):
            raise HTTPException(422, "A caixa usa uma label inválida ou arquivada.")
        if box["id"] in ids:
            raise HTTPException(422, "IDs de caixas duplicados.")
        ids.add(box["id"])
        values = [box[k] for k in ("x", "y", "width", "height")]
        if not all(math.isfinite(v) for v in values) or min(values[:2]) < 0 or min(values[2:]) <= 0:
            raise HTTPException(422, "Coordenadas inválidas.")
        if box["x"] + box["width"] > image.width + 0.001 or box["y"] + box["height"] > image.height + 0.001:
            raise HTTPException(422, "A caixa ultrapassa os limites da imagem.")
    return boxes


def yolo_text(image, labels):
    indices = {label.id: label.class_index for label in labels}
    rows = []
    for box in image.boxes:
        cx = (box["x"] + box["width"] / 2) / image.width
        cy = (box["y"] + box["height"] / 2) / image.height
        width, height = box["width"] / image.width, box["height"] / image.height
        rows.append(f"{indices[box['label_id']]} {cx:.8f} {cy:.8f} {width:.8f} {height:.8f}\n")
    return "".join(rows)


def sync_sidecar(db, image_id):
    # Every annotation save and reconciliation uses the same cross-process lock.
    with file_lock(f"annotation:{image_id}"):
        db.expire_all()
        image = db.get(ImageRecord, image_id)
        if image.status != "annotated":
            return
        labels = db.scalars(select(Label).where(Label.project_id == image.project_id)).all()
        atomic_write(image_path(image).with_suffix(".txt"), yolo_text(image, labels).encode())
        image.synced_revision = image.revision
        db.commit()
