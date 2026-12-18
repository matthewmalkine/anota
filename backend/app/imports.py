"""Bounded ZIP inspection and per-entry image import. Never extract archive paths to disk."""

import logging
import stat
import zipfile
import zlib
from pathlib import PurePosixPath

from fastapi import HTTPException
from sqlalchemy import select

from .config import settings
from .models import ImportEntry, Project
from .storage import EXTENSIONS, store_image

logger = logging.getLogger(__name__)


def archive_path(job_id):
    return settings.data_dir / "imports" / f"{job_id}.zip"


def is_metadata(name):
    parts = PurePosixPath(name).parts
    return "__MACOSX" in parts or (bool(parts) and (parts[-1] == ".DS_Store" or parts[-1].startswith("._")))


def inspect_archive(path):
    """Check whole-archive limits before any image is written; defer decompression to the worker."""
    try:
        with zipfile.ZipFile(path) as archive:
            entries = archive.infolist()
            if len(entries) > settings.zip_max_entries:
                raise HTTPException(413, f"O ZIP excede o limite de {settings.zip_max_entries} entradas.")
            if sum(entry.file_size for entry in entries) > settings.zip_expanded_max_mb * 1024 * 1024:
                raise HTTPException(413, "O conteúdo descompactado do ZIP excede o limite permitido.")
            files = [(index, entry) for index, entry in enumerate(entries) if not entry.is_dir()]
            if not any(
                PurePosixPath(entry.orig_filename).suffix.lower() in EXTENSIONS
                and not is_metadata(entry.orig_filename)
                for _, entry in files
            ):
                raise HTTPException(422, "O ZIP não contém imagens JPEG, PNG ou WebP.")
            return [
                {"entry_index": index, "relative_path": entry.orig_filename.replace("\x00", "�")[:1000]}
                for index, entry in files
            ]
    except (zipfile.BadZipFile, zipfile.LargeZipFile, UnicodeError) as exc:
        raise HTTPException(415, "Arquivo ZIP inválido ou corrompido.") from exc


def import_archive(db, job):
    """Resume pending entries after a redelivery; each image is independently committed."""
    with zipfile.ZipFile(archive_path(job.id)) as archive:
        infos = archive.infolist()
        entries = db.scalars(
            select(ImportEntry)
            .where(ImportEntry.job_id == job.id, ImportEntry.status == "pending")
            .order_by(ImportEntry.entry_index)
        ).all()
        for entry in entries:
            db.refresh(job)
            if job.cancel_requested:
                return False
            project = db.get(Project, job.project_id, populate_existing=True)
            if not project or project.archived:
                raise ValueError("O projeto foi arquivado. As imagens já importadas foram preservadas.")
            try:
                info = infos[entry.entry_index]
                name = info.orig_filename
                if is_metadata(name) or PurePosixPath(name).suffix.lower() not in EXTENSIONS:
                    entry.status, entry.error = (
                        "skipped",
                        "Arquivo auxiliar ou formato não suportado; ignorado.",
                    )
                else:
                    if info.flag_bits & 1:
                        raise HTTPException(422, "Imagem protegida por senha. Envie um ZIP sem senha.")
                    mode = info.external_attr >> 16
                    if stat.S_IFMT(mode) not in {0, stat.S_IFREG}:
                        raise HTTPException(400, "Links e arquivos especiais não são permitidos.")
                    if info.compress_type not in {zipfile.ZIP_STORED, zipfile.ZIP_DEFLATED}:
                        raise HTTPException(
                            415, "Método de compactação não suportado. Use Deflate ou sem compressão."
                        )
                    # Validate before decompressing; store_image validates again at its own boundary.
                    from .storage import safe_relative

                    safe_relative(name)
                    limit = settings.upload_max_mb * 1024 * 1024
                    if info.file_size > limit:
                        raise HTTPException(413, f"Limite de {settings.upload_max_mb} MB por imagem.")
                    with archive.open(info) as stream:
                        raw = stream.read(limit + 1)
                    _, duplicate = store_image(db, job.project_id, name, raw)
                    entry.status = "duplicate" if duplicate else "imported"
                    entry.error = None
                job.completed += 1
            except (
                HTTPException,
                zipfile.BadZipFile,
                NotImplementedError,
                RuntimeError,
                EOFError,
                zlib.error,
            ) as exc:
                db.rollback()
                db.refresh(job)
                if isinstance(exc, HTTPException):
                    detail = str(exc.detail)
                elif isinstance(exc, NotImplementedError):
                    detail = (
                        "Método de compactação não suportado. Use ZIP padrão (Deflate ou sem compressão)."
                    )
                else:
                    detail = "Não foi possível ler a imagem no ZIP; arquivo corrompido ou protegido."
                entry.status, entry.error = "failed", detail[:500]
                job.failed += 1
                logger.info("ZIP import %s: rejected entry %s", job.id, entry.entry_index)
            db.commit()
        db.refresh(job)
        return not job.cancel_requested
