import io

import pytest
from fastapi.testclient import TestClient
from PIL import Image
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.auth import _attempts, hash_password
from app.config import settings
from app.db import Base, get_db
from app.main import app
from app.models import User

PASSWORD = "test-password-123"
PASSWORD_HASH = hash_password(PASSWORD)


@pytest.fixture
def env(tmp_path, monkeypatch):
    from app import main, worker

    engine = create_engine(f"sqlite:///{tmp_path}/test.db", connect_args={"check_same_thread": False})
    Base.metadata.create_all(engine)
    factory = sessionmaker(bind=engine, expire_on_commit=False)
    monkeypatch.setattr(settings, "data_dir", tmp_path / "data")
    monkeypatch.setattr(settings, "admin_password", "")
    monkeypatch.setattr(settings, "openai_api_key", "")
    monkeypatch.setattr(settings, "openai_model", "")
    monkeypatch.setattr(main, "SessionLocal", factory)
    monkeypatch.setattr(worker, "SessionLocal", factory)
    monkeypatch.setattr(main, "dispatch", lambda job_id: worker.run_job.apply(args=[job_id]))
    monkeypatch.setattr(main.validate_model, "delay", lambda model_id: None)
    _attempts.clear()

    def override_db():
        with factory() as db:
            yield db

    app.dependency_overrides[get_db] = override_db
    with factory() as db:
        admin = User(email="admin@test.local", name="Admin", password_hash=PASSWORD_HASH, is_admin=True)
        member = User(email="member@test.local", name="Member", password_hash=PASSWORD_HASH)
        outsider = User(email="outsider@test.local", name="Outsider", password_hash=PASSWORD_HASH)
        db.add_all([admin, member, outsider])
        db.commit()
        users = {"admin": admin, "member": member, "outsider": outsider}
    with TestClient(app) as client:
        client.post("/api/v1/auth/login", json={"email": "admin@test.local", "password": PASSWORD})
        client.headers["X-CSRF-Token"] = client.cookies.get("anota_csrf")
        yield client, factory, users
    app.dependency_overrides.clear()
    engine.dispose()


def image_bytes(color="red", size=(200, 100), format="PNG", exif=None):
    out = io.BytesIO()
    Image.new("RGB", size, color).save(out, format=format, **({"exif": exif} if exif else {}))
    return out.getvalue()


def upload(client, project_id, path="folder/a.png", content=None):
    return client.post(
        f"/api/v1/projects/{project_id}/images",
        data={"relative_path": path},
        files={"file": (path.split("/")[-1], content or image_bytes(), "image/png")},
    )


@pytest.fixture
def dataset(env):
    client, factory, users = env
    project = client.post("/api/v1/projects", json={"name": "Peças", "description": "Test project"}).json()
    label = client.post(f"/api/v1/projects/{project['id']}/labels", json={"name": "peça"}).json()
    image = upload(client, project["id"]).json()
    return client, factory, users, project, label, image


def box(label_value, **patch):
    return {"id": "box-1", "label_id": label_value, "x": 20, "y": 10, "width": 100, "height": 50, **patch}


def login_as(client, name):
    response = client.post("/api/v1/auth/login", json={"email": f"{name}@test.local", "password": PASSWORD})
    assert response.status_code == 200
    client.headers["X-CSRF-Token"] = client.cookies.get("anota_csrf")


def ready_model(factory, project_id, label_id):
    from app.models import DetectionModel, ModelBinding

    with factory() as db:
        model = DetectionModel(name="fake", filename="fake.pt", classes={"0": "peça"}, status="ready")
        db.add(model)
        db.flush()
        db.add(ModelBinding(project_id=project_id, model_id=model.id, mapping={"0": label_id}))
        db.commit()
        return model.id
