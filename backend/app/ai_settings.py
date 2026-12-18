import os
import secrets
import time

from cryptography.fernet import Fernet
from sqlalchemy.orm import Session

from .config import settings
from .models import AIProvider

PROVIDERS = {
    "openai": {"name": "OpenAI / ChatGPT", "base_url": "https://api.openai.com/v1"},
    "gemini": {"name": "Google Gemini", "base_url": "https://generativelanguage.googleapis.com/v1beta"},
    "claude": {"name": "Anthropic Claude", "base_url": "https://api.anthropic.com"},
}


def _cipher():
    """Keep the encryption key beside application data, with owner-only permissions."""
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    path = settings.data_dir / ".ai-credentials.key"
    try:
        key = path.read_bytes()
    except FileNotFoundError:
        key = Fernet.generate_key()
        temporary = settings.data_dir / f".ai-credentials.{secrets.token_hex(8)}.tmp"
        descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
        try:
            with os.fdopen(descriptor, "wb") as stream:
                stream.write(key)
                stream.flush()
                os.fsync(stream.fileno())
            try:
                os.link(temporary, path)
            except FileExistsError:
                key = path.read_bytes()
        finally:
            temporary.unlink(missing_ok=True)
    return Fernet(key)


def provider_status(db: Session):
    status = {}
    for provider in PROVIDERS:
        configured = db.get(AIProvider, provider)
        legacy = provider == "openai" and not configured
        has_key = bool(configured and configured.encrypted_api_key) or bool(legacy and settings.openai_api_key)
        model = configured.model if configured else (settings.openai_model if legacy else "")
        status[provider] = has_key and bool(model)
        if provider == "openai":
            status["openai_model"] = model or ""
    return status


def provider_settings(db: Session):
    rows = []
    for provider, metadata in PROVIDERS.items():
        configured = db.get(AIProvider, provider)
        legacy = provider == "openai" and not configured and bool(settings.openai_api_key and settings.openai_model)
        rows.append({
            "id": provider,
            "name": metadata["name"],
            "configured": provider_status(db)[provider],
            "model": configured.model if configured else (settings.openai_model if legacy else ""),
            "base_url": configured.base_url if configured else "",
            "default_base_url": metadata["base_url"],
            "legacy_env": legacy,
        })
    return rows


def get_provider(db: Session, provider: str = "openai"):
    configured = db.get(AIProvider, provider)
    if configured:
        return {
            "api_key": _cipher().decrypt(configured.encrypted_api_key.encode()).decode(),
            "model": configured.model,
            "base_url": configured.base_url or PROVIDERS[provider]["base_url"],
        }
    if provider == "openai" and settings.openai_api_key and settings.openai_model:
        return {"api_key": settings.openai_api_key, "model": settings.openai_model, "base_url": ""}
    return None


def save_provider(db: Session, *, provider: str, api_key: str, model: str, base_url: str):
    row = db.get(AIProvider, provider)
    if not row:
        row = AIProvider(provider=provider, encrypted_api_key="", model="")
        db.add(row)
    row.encrypted_api_key = _cipher().encrypt(api_key.encode()).decode()
    row.model = model
    row.base_url = base_url
    row.updated_at = time.time()
    db.commit()


def delete_provider(db: Session, provider: str):
    row = db.get(AIProvider, provider)
    if row:
        db.delete(row)
        db.commit()
