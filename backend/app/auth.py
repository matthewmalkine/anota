import hashlib
import secrets
import time
from collections import defaultdict, deque
from threading import Lock

from argon2 import PasswordHasher
from argon2.exceptions import InvalidHashError, VerificationError
from fastapi import Depends, HTTPException, Request, Response
from sqlalchemy.orm import Session

from .config import settings
from .db import get_db
from .models import LoginSession, Member, Project, User

hasher = PasswordHasher()
_dummy_hash = hasher.hash(secrets.token_urlsafe(32))
_attempts = defaultdict(deque)
_attempt_lock = Lock()


def hash_password(value: str):
    return hasher.hash(value)


def verify_password(value: str, hashed: str):
    try:
        return hasher.verify(hashed, value)
    except (VerificationError, InvalidHashError):
        return False


def check_login_rate(key: str):
    now = time.time()
    with _attempt_lock:
        # Bound memory even when requests use many different e-mail addresses.
        if len(_attempts) > 10000:
            for item in list(_attempts):
                if not _attempts[item] or _attempts[item][-1] < now - 900:
                    del _attempts[item]
        entries = _attempts[key]
        while entries and entries[0] < now - 900:
            entries.popleft()
        if len(entries) >= 15:
            raise HTTPException(429, "Muitas tentativas. Aguarde 15 minutos.")
        entries.append(now)


def clear_login_rate(key: str):
    with _attempt_lock:
        _attempts.pop(key, None)


def start_session(db: Session, user: User, response: Response):
    token, csrf = secrets.token_urlsafe(48), secrets.token_hex(32)
    expiry = settings.session_hours * 3600
    db.add(
        LoginSession(
            token_hash=hashlib.sha256(token.encode()).hexdigest(),
            user_id=user.id,
            csrf=csrf,
            expires_at=time.time() + expiry,
        )
    )
    db.commit()
    response.set_cookie(
        "anota_session",
        token,
        httponly=True,
        secure=settings.cookie_secure,
        samesite="lax",
        max_age=expiry,
        path="/",
    )
    response.set_cookie(
        "anota_csrf", csrf, secure=settings.cookie_secure, samesite="strict", max_age=expiry, path="/"
    )


def current_user(request: Request, db: Session = Depends(get_db)):
    token = request.cookies.get("anota_session", "")
    session = db.get(LoginSession, hashlib.sha256(token.encode()).hexdigest()) if token else None
    if not session or session.expires_at <= time.time():
        raise HTTPException(401, "Entre para continuar.")
    user = db.get(User, session.user_id)
    if not user or not user.active:
        raise HTTPException(401, "Conta desativada.")
    if request.method not in {"GET", "HEAD", "OPTIONS"}:
        header = request.headers.get("x-csrf-token", "")
        if not secrets.compare_digest(header, session.csrf):
            raise HTTPException(403, "Sessão inválida. Atualize a página.")
    request.state.login_session = session
    return user


def admin_user(user: User = Depends(current_user)):
    if not user.is_admin:
        raise HTTPException(403, "Apenas administradores.")
    return user


def project_access(db: Session, project_id: str, user: User, manage=False, write=False):
    project = db.get(Project, project_id)
    if not project or not (
        user.is_admin or project.owner_id == user.id or db.get(Member, (project_id, user.id))
    ):
        raise HTTPException(404, "Projeto não encontrado.")
    if manage and not (user.is_admin or project.owner_id == user.id):
        raise HTTPException(403, "Apenas o responsável pelo projeto pode fazer isso.")
    if write and project.archived:
        raise HTTPException(409, "Projeto arquivado. Restaure-o para editar.")
    return project
