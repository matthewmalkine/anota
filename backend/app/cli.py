import argparse
import getpass

from sqlalchemy import select

from .auth import hash_password
from .db import SessionLocal
from .models import User


def main():
    parser = argparse.ArgumentParser(description="Administração do Anota")
    parser.add_argument("command", choices=["create-admin", "reset-password", "sync-sidecars"])
    parser.add_argument("--email")
    args = parser.parse_args()
    if args.command == "sync-sidecars":
        from .worker import reconcile

        reconcile()
        return
    email = (args.email or input("E-mail: ")).strip().lower()
    password = getpass.getpass("Senha (mínimo 10 caracteres): ")
    if len(password) < 10 or "@" not in email:
        parser.error("Informe um e-mail e uma senha com pelo menos 10 caracteres.")
    if getpass.getpass("Repita a senha: ") != password:
        parser.error("As senhas não coincidem.")
    with SessionLocal() as db:
        user = db.scalar(select(User).where(User.email == email))
        if args.command == "create-admin":
            if user:
                parser.error("Conta já existe. Use reset-password.")
            user = User(email=email, name="Administrador", is_admin=True)
            db.add(user)
        elif not user:
            parser.error("Conta não encontrada.")
        user.password_hash = hash_password(password)
        from sqlalchemy import delete
        from .models import LoginSession

        db.execute(delete(LoginSession).where(LoginSession.user_id == user.id))
        db.commit()
    print("Conta atualizada.")


if __name__ == "__main__":
    main()
