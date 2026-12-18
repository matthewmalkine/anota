from app.config import settings
from app.models import DetectionModel, ImageRecord, Job, JobItem, ModelBinding, Project
from app.storage import image_path, model_path, project_root, thumb_path
from conftest import box, login_as, ready_model, upload


def test_delete_image_removes_files_annotations_and_predictions(dataset):
    client, factory, users, project, label, image = dataset
    project_id, image_id = project["id"], image["id"]
    client.put(
        f"/api/v1/images/{image_id}/annotations",
        json={"expected_revision": 0, "boxes": [box(label["id"])]},
    )
    with factory() as db:
        record = db.get(ImageRecord, image_id)
        paths = [image_path(record), thumb_path(record), image_path(record).with_suffix(".txt")]
        job = Job(project_id=project_id, user_id=users["admin"].id, kind="prediction", status="completed")
        db.add(job)
        db.flush()
        db.add(JobItem(job_id=job.id, image_id=image_id, status="completed"))
        db.commit()
    assert all(path.exists() for path in paths)
    login_as(client, "outsider")
    assert client.delete(f"/api/v1/projects/{project_id}/images/{image_id}").status_code == 404
    login_as(client, "admin")
    wrong_project = client.post("/api/v1/projects", json={"name": "Outro"}).json()["id"]
    assert client.delete(f"/api/v1/projects/{wrong_project}/images/{image_id}").status_code == 404
    assert client.delete(f"/api/v1/projects/{project_id}/images/{image_id}").status_code == 204
    assert all(not path.exists() for path in paths)
    assert client.get(f"/api/v1/images/{image_id}").status_code == 404
    assert client.delete(f"/api/v1/projects/{project_id}/images/{image_id}").status_code == 404
    assert upload(client, project_id).status_code == 201
    with factory() as db:
        assert not db.get(JobItem, (job.id, image_id))


def test_active_job_and_member_cannot_delete_image(dataset):
    client, factory, users, project, _, image = dataset
    project_id, image_id = project["id"], image["id"]
    client.post(f"/api/v1/projects/{project_id}/members", json={"email": users["member"].email})
    login_as(client, "member")
    assert client.delete(f"/api/v1/projects/{project_id}/images/{image_id}").status_code == 403
    login_as(client, "admin")
    with factory() as db:
        job = Job(project_id=project_id, user_id=users["admin"].id, kind="export", status="running")
        db.add(job)
        db.commit()
        job_id = job.id
    assert client.delete(f"/api/v1/projects/{project_id}/images/{image_id}").status_code == 409
    with factory() as db:
        db.get(Job, job_id).status = "completed"
        db.commit()
    assert client.delete(f"/api/v1/projects/{project_id}/images/{image_id}").status_code == 204


def test_only_archived_project_can_be_deleted_and_files_are_removed(dataset):
    client, factory, users, project, _, image = dataset
    project_id = project["id"]
    root = project_root(project_id)
    assert root.exists()
    assert client.delete(f"/api/v1/projects/{project_id}").status_code == 409
    client.post(f"/api/v1/projects/{project_id}/members", json={"email": users["member"].email})
    client.patch(f"/api/v1/projects/{project_id}", json={"archived": True})
    login_as(client, "member")
    assert client.delete(f"/api/v1/projects/{project_id}").status_code == 403
    login_as(client, "admin")
    with factory() as db:
        job = Job(project_id=project_id, user_id=users["admin"].id, kind="import", status="queued")
        db.add(job)
        db.commit()
        job_id = job.id
    assert client.delete(f"/api/v1/projects/{project_id}").status_code == 409
    with factory() as db:
        db.get(Job, job_id).status = "completed"
        db.commit()
    archive = settings.data_dir / "imports" / f"{job_id}.zip"
    archive.parent.mkdir(parents=True, exist_ok=True)
    archive.write_bytes(b"temporary")
    assert client.delete(f"/api/v1/projects/{project_id}").status_code == 204
    assert not root.exists() and not archive.exists()
    assert client.get(f"/api/v1/projects/{project_id}").status_code == 404
    assert client.get(f"/api/v1/images/{image['id']}").status_code == 404
    assert client.delete(f"/api/v1/projects/{project_id}").status_code == 404
    with factory() as db:
        assert not db.get(Project, project_id)
        assert not db.get(Job, job_id)


def test_only_admin_can_delete_model_and_active_prediction_blocks_it(dataset):
    client, factory, users, project, label, _ = dataset
    model_id = ready_model(factory, project["id"], label["id"])
    with factory() as db:
        model = db.get(DetectionModel, model_id)
        path = model_path(model)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_bytes(b"model")
    login_as(client, "member")
    assert client.delete(f"/api/v1/models/{model_id}").status_code == 403
    login_as(client, "admin")
    with factory() as db:
        job = Job(
            project_id=project["id"], user_id=users["admin"].id,
            kind="prediction", status="queued", config={"model_id": model_id},
        )
        db.add(job)
        db.commit()
        job_id = job.id
    assert client.delete(f"/api/v1/models/{model_id}").status_code == 409
    with factory() as db:
        db.get(Job, job_id).status = "completed"
        db.commit()
    assert client.delete(f"/api/v1/models/{model_id}").status_code == 204
    assert not path.exists()
    assert client.delete(f"/api/v1/models/{model_id}").status_code == 404
    assert client.get(f"/api/v1/projects/{project['id']}/models").json() == []
    with factory() as db:
        assert not db.get(DetectionModel, model_id)
        assert not db.get(ModelBinding, (project["id"], model_id))
