import io
import zipfile
from pathlib import Path
from types import SimpleNamespace

import pytest
import yaml
from PIL import Image

from app.config import settings
from app.models import ImageRecord
from app.storage import image_path
from app.worker import reconcile, run_job
from conftest import box, image_bytes, login_as, ready_model, upload


def test_manual_annotation_writes_matching_yolo_and_empty_negative(dataset):
    client, factory, _, project, label, image = dataset
    path = settings.data_dir / "projects" / project["id"] / "images/folder/a.txt"
    assert not path.exists()
    result = client.put(
        f"/api/v1/images/{image['id']}/annotations",
        json={"expected_revision": 0, "boxes": [box(label["id"])]},
    )
    assert result.status_code == 200, result.text
    assert result.json()["synced_revision"] == 1
    assert path.read_text() == "0 0.35000000 0.35000000 0.50000000 0.50000000\n"
    negative = client.put(
        f"/api/v1/images/{image['id']}/annotations", json={"expected_revision": 1, "boxes": []}
    )
    assert negative.status_code == 200
    assert path.read_bytes() == b""
    assert client.get(f"/api/v1/images/{image['id']}").json()["boxes"] == []
    with factory() as db:
        assert db.get(ImageRecord, image["id"]).status == "annotated"


def test_large_annotation_can_be_saved_reopened_extended_and_exported(dataset):
    client, _, _, project, label, image = dataset
    boxes = [
        box(label["id"], id=f"object-{index}", x=index % 100, y=index % 90, width=4, height=3)
        for index in range(6001)
    ]
    endpoint = f"/api/v1/images/{image['id']}/annotations"
    first = client.put(endpoint, json={"expected_revision": 0, "boxes": boxes})
    assert first.status_code == 200, first.text
    loaded = client.get(f"/api/v1/images/{image['id']}").json()
    assert len(loaded["boxes"]) == 6001
    assert loaded["boxes"][0] == boxes[0] and loaded["boxes"][-1] == boxes[-1]
    boxes.append(box(label["id"], id="another-object"))
    saved = client.put(endpoint, json={"expected_revision": loaded["revision"], "boxes": boxes})
    assert saved.status_code == 200
    path = settings.data_dir / "projects" / project["id"] / "images/folder/a.txt"
    assert len(path.read_text().splitlines()) == 6002
    assert saved.json()["revision"] == saved.json()["synced_revision"] == 2
    negative = upload(client, project["id"], "negative.png").json()
    client.put(f"/api/v1/images/{negative['id']}/annotations", json={"expected_revision": 0, "boxes": []})
    export = client.post(f"/api/v1/projects/{project['id']}/exports", json={}).json()
    assert export["status"] == "completed"
    response = client.get(f"/api/v1/jobs/{export['id']}/download")
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        text = next(
            archive.read(name).decode() for name in archive.namelist() if name.endswith("folder/a.txt")
        )
        assert len(text.splitlines()) == 6002


@pytest.mark.parametrize(
    "patch", [{"x": -1}, {"width": 0}, {"height": -1}, {"x": 150}, {"y": 75}, {"label_id": "foreign-label"}]
)
def test_invalid_boxes_do_not_write_txt(dataset, patch):
    client, _, _, project, label, image = dataset
    result = client.put(
        f"/api/v1/images/{image['id']}/annotations",
        json={"expected_revision": 0, "boxes": [box(label["id"], **patch)]},
    )
    assert result.status_code == 422
    assert not (settings.data_dir / "projects" / project["id"] / "images/folder/a.txt").exists()


def test_duplicate_box_ids_rejected(dataset):
    client, _, _, _, label, image = dataset
    result = client.put(
        f"/api/v1/images/{image['id']}/annotations",
        json={"expected_revision": 0, "boxes": [box(label["id"]), box(label["id"])]},
    )
    assert result.status_code == 422


def test_concurrent_save_conflict_preserves_first_annotation(dataset):
    client, _, _, _, label, image = dataset
    path = f"/api/v1/images/{image['id']}/annotations"
    payload = {"expected_revision": 0, "boxes": [box(label["id"])]}
    assert client.put(path, json=payload).status_code == 200
    assert client.put(path, json={"expected_revision": 0, "boxes": []}).status_code == 409
    assert client.get(f"/api/v1/images/{image['id']}").json()["boxes"] == payload["boxes"]


def test_sidecar_failure_is_recoverable_and_blocks_export(dataset, monkeypatch):
    from app import main

    client, factory, _, project, label, image = dataset
    original = main.atomic_write

    def fail(*args):
        raise OSError("disk unavailable")

    monkeypatch.setattr(main, "atomic_write", fail)
    result = client.put(
        f"/api/v1/images/{image['id']}/annotations",
        json={"expected_revision": 0, "boxes": [box(label["id"])]},
    )
    assert result.status_code == 503
    with factory() as db:
        saved = db.get(ImageRecord, image["id"])
        assert saved.revision == 1 and saved.synced_revision == 0
    monkeypatch.setattr(main, "atomic_write", original)
    second = upload(client, project["id"], "folder/b.png").json()
    client.put(f"/api/v1/images/{second['id']}/annotations", json={"expected_revision": 0, "boxes": []})
    assert client.post(f"/api/v1/projects/{project['id']}/exports", json={}).status_code == 409
    reconcile()
    with factory() as db:
        saved = db.get(ImageRecord, image["id"])
        assert saved.revision == saved.synced_revision
        assert image_path(saved).with_suffix(".txt").exists()


def test_labels_keep_yolo_indices_when_renamed_and_archived(dataset):
    client, _, _, project, label, image = dataset
    root = f"/api/v1/projects/{project['id']}/labels"
    client.put(
        f"/api/v1/images/{image['id']}/annotations",
        json={"expected_revision": 0, "boxes": [box(label["id"])]},
    )
    updated = client.patch(f"{root}/{label['id']}", json={"name": "componente", "archived": True})
    assert updated.json()["class_index"] == 0
    new_label = client.post(root, json={"name": "defeito"}).json()
    assert new_label["class_index"] == 1
    assert (
        client.put(
            f"/api/v1/images/{image['id']}/annotations",
            json={"expected_revision": 1, "boxes": [box(label["id"])]},
        ).status_code
        == 200
    )


def test_upload_is_idempotent_and_collision_safe(dataset):
    client, _, _, project, _, image = dataset
    again = upload(client, project["id"])
    assert again.json()["id"] == image["id"] and again.json()["duplicate"]
    assert upload(client, project["id"], content=image_bytes("blue")).status_code == 409
    assert upload(client, project["id"], "folder/a.jpg").status_code == 409
    assert upload(client, project["id"], "folder/A.PNG").status_code == 409
    assert upload(client, project["id"], "another/a.png").status_code == 201


@pytest.mark.parametrize(
    "path", ["../evil.png", "/tmp/evil.png", "foo/../../evil.png", "foo\\a.png", ".hidden/a.png", "a.svg"]
)
def test_unsafe_upload_paths(dataset, path):
    client, _, _, project, _, _ = dataset
    assert upload(client, project["id"], path).status_code in {400, 415}


def test_invalid_image_and_size_limit(dataset, monkeypatch):
    client, _, _, project, _, _ = dataset
    assert upload(client, project["id"], "bad.png", b"not an image").status_code == 415
    monkeypatch.setattr(settings, "upload_max_mb", 0)
    assert upload(client, project["id"], "big.png").status_code == 413


def test_exif_orientation_is_consistent_for_file_and_dimensions(dataset):
    client, _, _, project, _, _ = dataset
    exif = Image.Exif()
    exif[274] = 6
    result = upload(client, project["id"], "rotated.jpg", image_bytes(format="JPEG", exif=exif))
    assert result.status_code == 201
    assert (result.json()["width"], result.json()["height"]) == (100, 200)
    raw = client.get(f"/api/v1/images/{result.json()['id']}/file")
    with Image.open(io.BytesIO(raw.content)) as actual:
        assert actual.size == (100, 200)
        assert actual.getexif().get(274) is None


def test_member_permissions_and_project_isolation(dataset):
    client, _, users, project, label, image = dataset
    assert (
        client.post(
            f"/api/v1/projects/{project['id']}/members", json={"email": users["member"].email}
        ).status_code
        == 204
    )
    login_as(client, "member")
    assert client.get(f"/api/v1/projects/{project['id']}").status_code == 200
    assert client.post(f"/api/v1/projects/{project['id']}/labels", json={"name": "no"}).status_code == 403
    assert (
        client.put(
            f"/api/v1/images/{image['id']}/annotations", json={"expected_revision": 0, "boxes": []}
        ).status_code
        == 200
    )
    login_as(client, "outsider")
    assert client.get("/api/v1/projects").json() == []
    assert client.get(f"/api/v1/projects/{project['id']}").status_code == 404
    assert client.get(f"/api/v1/images/{image['id']}/file").status_code == 404
    assert client.get(f"/api/v1/images/{image['id']}").status_code == 404
    assert client.get("/api/v1/users").status_code == 403


def test_csrf_logout_and_account_disabling(env):
    client, _, users = env
    saved = client.headers.pop("X-CSRF-Token")
    assert client.post("/api/v1/projects", json={"name": "no"}).status_code == 403
    client.headers["X-CSRF-Token"] = saved
    assert client.patch(f"/api/v1/users/{users['admin'].id}", json={"active": False}).status_code == 409
    assert client.post("/api/v1/auth/logout").status_code == 204
    assert client.get("/api/v1/auth/me").status_code == 401


def test_user_password_is_not_exposed(env):
    client, _, _ = env
    created = client.post(
        "/api/v1/users", json={"name": "Test", "email": "new@example.com", "password": "password-long-enough"}
    )
    assert created.status_code == 201
    assert "password" not in created.text
    assert "password_hash" not in client.get("/api/v1/users").text


def test_login_rate_limits_failures_without_blocking_other_accounts(env, monkeypatch):
    from app import main

    client, _, _ = env
    monkeypatch.setattr(main, "verify_password", lambda password, stored: password == "correct")
    for _ in range(15):
        assert (
            client.post(
                "/api/v1/auth/login", json={"email": "admin@test.local", "password": "wrong"}
            ).status_code
            == 401
        )
    assert (
        client.post("/api/v1/auth/login", json={"email": "admin@test.local", "password": "wrong"}).status_code
        == 429
    )
    for _ in range(16):
        assert (
            client.post(
                "/api/v1/auth/login", json={"email": "member@test.local", "password": "correct"}
            ).status_code
            == 200
        )


def test_archived_project_is_read_only(dataset):
    client, _, _, project, _, image = dataset
    assert client.patch(f"/api/v1/projects/{project['id']}", json={"archived": True}).status_code == 200
    assert client.get(f"/api/v1/images/{image['id']}").status_code == 200
    assert (
        client.put(
            f"/api/v1/images/{image['id']}/annotations", json={"expected_revision": 0, "boxes": []}
        ).status_code
        == 409
    )
    assert client.patch(f"/api/v1/projects/{project['id']}", json={"archived": False}).status_code == 200


def test_pagination_search_neighbors_and_project_counts(dataset):
    client, _, _, project, _, first = dataset
    second = upload(client, project["id"], "folder/b.png").json()
    page = client.get(f"/api/v1/projects/{project['id']}/images?size=1&page=2").json()
    assert page["total"] == 2 and page["items"][0]["id"] == second["id"]
    assert client.get(f"/api/v1/images/{first['id']}").json()["next_id"] == second["id"]
    assert client.get(f"/api/v1/images/{second['id']}").json()["previous_id"] == first["id"]
    assert client.get(f"/api/v1/projects/{project['id']}/images?q=b.png").json()["total"] == 1
    assert client.get(f"/api/v1/projects/{project['id']}").json()["total"] == 2


def test_predictions_stay_separate_and_survive_open(dataset, monkeypatch):
    from app import inference

    client, factory, _, project, label, image = dataset
    model_id = ready_model(factory, project["id"], label["id"])
    monkeypatch.setattr(inference, "local_predict", lambda *args: ([box(label["id"])], {}))
    result = client.post(
        f"/api/v1/projects/{project['id']}/predictions", json={"source": "local", "model_id": model_id}
    )
    assert result.status_code == 202, result.text
    assert result.json()["completed"] == 1
    detail = client.get(f"/api/v1/images/{image['id']}").json()
    assert detail["boxes"] == [] and detail["status"] == "pending"
    assert len(detail["predictions"]) == 1
    assert not (settings.data_dir / "projects" / project["id"] / "images/folder/a.txt").exists()
    filtered = client.get(f"/api/v1/projects/{project['id']}/images?status=suggested").json()
    assert filtered["total"] == 1
    # A duplicate delivery of a completed job never creates duplicate predictions.
    run_job(result.json()["id"])
    assert len(client.get(f"/api/v1/images/{image['id']}").json()["predictions"]) == 1


def test_batch_partial_failures_and_retry(dataset, monkeypatch):
    from app import inference

    client, factory, _, project, label, first = dataset
    second = upload(client, project["id"], "b.png").json()
    model_id = ready_model(factory, project["id"], label["id"])

    def predict(image, *args):
        if image.id == second["id"]:
            raise ValueError("incompatible shape")
        return [box(label["id"])], {}

    monkeypatch.setattr(inference, "local_predict", predict)
    job = client.post(
        f"/api/v1/projects/{project['id']}/predictions", json={"source": "local", "model_id": model_id}
    ).json()
    assert job["completed"] == 1 and job["failed"] == 1
    detail = client.get(f"/api/v1/jobs/{job['id']}").json()
    assert detail["errors"][0]["path"] == "b.png"
    monkeypatch.setattr(inference, "local_predict", lambda *args: ([], {}))
    retry = client.post(f"/api/v1/jobs/{job['id']}/retry").json()
    assert retry["total"] == 1 and retry["completed"] == 1


def test_cancel_preserves_completed_and_skips_pending(dataset, monkeypatch):
    from app import main, inference

    client, factory, _, project, label, _ = dataset
    model_id = ready_model(factory, project["id"], label["id"])
    monkeypatch.setattr(main, "dispatch", lambda job_id: None)
    job = client.post(
        f"/api/v1/projects/{project['id']}/predictions", json={"source": "local", "model_id": model_id}
    ).json()
    assert client.post(f"/api/v1/jobs/{job['id']}/cancel").json()["cancel_requested"]

    def unexpected(*args):
        raise AssertionError("cancelled job must not run inference")

    monkeypatch.setattr(inference, "local_predict", unexpected)
    run_job(job["id"])
    assert client.get(f"/api/v1/jobs/{job['id']}").json()["status"] == "cancelled"
    assert client.get(f"/api/v1/jobs/{job['id']}").json()["completed"] == 0


def test_selected_scope_cannot_include_other_project(dataset, monkeypatch):
    client, factory, _, project, label, image = dataset
    other = client.post("/api/v1/projects", json={"name": "Other"}).json()
    foreign = upload(client, other["id"]).json()
    model_id = ready_model(factory, project["id"], label["id"])
    result = client.post(
        f"/api/v1/projects/{project['id']}/predictions",
        json={
            "source": "local",
            "model_id": model_id,
            "scope": "selected",
            "image_ids": [image["id"], foreign["id"]],
        },
    )
    assert result.status_code == 422


def test_export_is_reproducible_and_only_includes_confirmed_images(dataset):
    client, _, _, project, label, first = dataset
    second = upload(client, project["id"], "nested/negative.png").json()
    upload(client, project["id"], "unreviewed.png")
    client.put(
        f"/api/v1/images/{first['id']}/annotations",
        json={"expected_revision": 0, "boxes": [box(label["id"])]},
    )
    client.put(f"/api/v1/images/{second['id']}/annotations", json={"expected_revision": 0, "boxes": []})
    archives = []
    for _ in range(2):
        result = client.post(
            f"/api/v1/projects/{project['id']}/exports", json={"train_ratio": 0.8, "seed": 42}
        )
        assert result.status_code == 202 and result.json()["status"] == "completed", result.text
        response = client.get(f"/api/v1/jobs/{result.json()['id']}/download")
        assert response.status_code == 200
        with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
            files = {name: archive.read(name) for name in archive.namelist()}
            archives.append(files)
            image_names = [name for name in files if name.startswith("images/")]
            assert len(image_names) == 2
            assert not any("unreviewed" in name for name in files)
            assert any(name.startswith("images/train/") for name in files)
            assert any(name.startswith("images/val/") for name in files)
            for name in image_names:
                assert str(Path(name.replace("images/", "labels/", 1)).with_suffix(".txt")) in files
            assert [value for key, value in files.items() if key.endswith("negative.txt")] == [b""]
            assert yaml.safe_load(files["data.yaml"])["names"] == {0: "peça"}
    assert archives[0] == archives[1]


def test_export_takes_annotation_snapshot(dataset, monkeypatch):
    from app import main

    client, _, _, project, label, first = dataset
    second = upload(client, project["id"], "negative.png").json()
    client.put(
        f"/api/v1/images/{first['id']}/annotations",
        json={"expected_revision": 0, "boxes": [box(label["id"])]},
    )
    client.put(f"/api/v1/images/{second['id']}/annotations", json={"expected_revision": 0, "boxes": []})
    monkeypatch.setattr(main, "dispatch", lambda job_id: None)
    job = client.post(f"/api/v1/projects/{project['id']}/exports", json={}).json()
    client.put(f"/api/v1/images/{first['id']}/annotations", json={"expected_revision": 1, "boxes": []})
    run_job(job["id"])
    archive = client.get(f"/api/v1/jobs/{job['id']}/download")
    with zipfile.ZipFile(io.BytesIO(archive.content)) as output:
        assert any(
            output.read(name).startswith(b"0 ") for name in output.namelist() if name.endswith("a.txt")
        )


def test_gpt_configuration_and_schema_coordinate_conversion(dataset, monkeypatch):
    from app import inference

    client, factory, _, project, label, image = dataset
    assert (
        client.post(
            f"/api/v1/projects/{project['id']}/predictions", json={"source": "openai", "prompt": "find"}
        ).status_code
        == 422
    )
    monkeypatch.setattr(settings, "openai_api_key", "not-a-real-key")
    monkeypatch.setattr(settings, "openai_model", "configured-vision-model")
    calls = []

    def parse(**kwargs):
        calls.append(kwargs)
        parsed = kwargs["text_format"].model_validate(
            {"boxes": [{"label_id": label["id"], "x": 0.1, "y": 0.1, "width": 0.5, "height": 0.5}]}
        )
        return SimpleNamespace(output_parsed=parsed, usage=None)

    monkeypatch.setattr(
        inference, "OpenAI", lambda **kwargs: SimpleNamespace(responses=SimpleNamespace(parse=parse))
    )
    job = client.post(
        f"/api/v1/projects/{project['id']}/predictions", json={"source": "openai", "prompt": "Find peças"}
    )
    assert job.json()["completed"] == 1, job.text
    assert calls[0]["store"] is False and calls[0]["model"] == "configured-vision-model"
    detail = client.get(f"/api/v1/images/{image['id']}").json()
    predicted = detail["predictions"][0]["boxes"][0]
    assert (predicted["x"], predicted["y"], predicted["width"], predicted["height"]) == (20, 10, 100, 50)
    assert detail["boxes"] == []


def test_gpt_refusal_marks_failed_without_fake_empty_prediction(dataset, monkeypatch):
    from app import inference

    client, _, _, project, _, image = dataset
    monkeypatch.setattr(settings, "openai_api_key", "not-a-real-key")
    monkeypatch.setattr(settings, "openai_model", "configured-vision-model")
    monkeypatch.setattr(
        inference,
        "OpenAI",
        lambda **kwargs: SimpleNamespace(
            responses=SimpleNamespace(parse=lambda **kw: SimpleNamespace(output_parsed=None, usage=None))
        ),
    )
    job = client.post(
        f"/api/v1/projects/{project['id']}/predictions", json={"source": "openai", "prompt": "find"}
    ).json()
    assert job["failed"] == 1
    assert client.get(f"/api/v1/images/{image['id']}").json()["predictions"] == []
