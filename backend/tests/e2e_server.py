"""Isolated, temporary server used exclusively by browser acceptance tests."""

import os
import tempfile
from pathlib import Path

folder = tempfile.TemporaryDirectory(prefix="anota-e2e-")
os.environ.update(
    DATABASE_URL=f"sqlite:///{folder.name}/database.db",
    DATA_DIR=f"{folder.name}/data",
    ADMIN_EMAIL="admin@anota.test",
    ADMIN_PASSWORD="browser-test-password",
    COOKIE_SECURE="false",
    TASK_EAGER="true",
    REDIS_URL="memory://",
    OPENAI_API_KEY="",
    OPENAI_MODEL="",
)
os.chdir(Path(__file__).resolve().parents[1])

if __name__ == "__main__":
    import uvicorn
    from alembic import command
    from alembic.config import Config

    command.upgrade(Config("alembic.ini"), "head")
    uvicorn.run("app.main:app", host="127.0.0.1", port=8199)
