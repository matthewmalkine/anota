import csv
import io
import stat
import struct
import zipfile

import pytest
from sqlalchemy import func, select

from app.config import settings
from app.imports import archive_path
from app.models import ImageRecord, Job
from app.storage import image_path, store_image
from app.worker import recover, run_job
from conftest import image_bytes, login_as


def zip_bytes(files, compression=zipfile.ZIP_DEFLATED):
    output = io.BytesIO()
    with zipfile.ZipFile(output, "w", compression=compression) as archive:
        for name, content in files:
            archive.writestr(name, content)
    return output.getvalue()


def send_zip(client, project_id, files=None, raw=None, name="dataset.zip"):
    content = raw if raw is not None else zip_bytes(files or [("images/one.png", image_bytes())])
    return client.post(
        f"/api/v1/projects/{project_id}/imports", files={"file": (name, content, "application/zip")}
    )


def test_zip_import_preserves_subfolders_and_reports_skipped_files(dataset):
    client, factory, _, project, _, _ = dataset
    response = send_zip(
        client,
        project["id"],
        [
            ("lote/", b""),
            ("lote/ação.png", image_bytes()),
            ("lote/nested/two.JPG", image_bytes("blue", format="JPEG")),
            ("labels/one.txt", b"0 0.5 0.5 1 1"),
            ("__MACOSX/._one.png", b"metadata"),
        ],
    )
    assert response.status_code == 202, response.text
    job = response.json()
    assert job["kind"] == "import" and job["status"] == "completed"
    assert (job["total"], job["completed"], job["failed"], job["imported"], job["skipped"]) == (4, 4, 0, 2, 2)
    with factory() as db:
        image = db.scalar(select(ImageRecord).where(ImageRecord.relative_path == "lote/ação.png"))
        assert image_path(image).is_file()
        assert image.status == "pending" and image.boxes == []
        assert not list(settings.data_dir.rglob("*.txt"))
    assert not archive_path(job["id"]).exists()
    rows = list(
        csv.DictReader(
            io.StringIO(client.get(f"/api/v1/jobs/{job['id']}/report").content.decode("utf-8-sig"))
        )
    )
    assert len(rows) == 4
    assert rows[0]["arquivo"] == "lote/ação.png" and rows[0]["resultado"] == "importado"
    assert rows[2]["resultado"] == "ignorado"
    assert client.get(f"/api/v1/projects/{project['id']}/jobs").json()[0]["imported"] == 2


def test_zip_reuploads_reuse_identical_images_and_reject_overwrites(dataset):
    client, _, _, project, _, _ = dataset
    files = [
        ("folder/a.png", image_bytes()),
        ("new/b.png", image_bytes("blue")),
        ("new/b.jpg", image_bytes()),
        ("folder/a.jpeg", image_bytes()),
    ]
    first = send_zip(client, project["id"], files).json()
    assert (first["imported"], first["duplicates"], first["failed"]) == (1, 1, 2)
    second = send_zip(client, project["id"], files).json()
    assert (second["imported"], second["duplicates"], second["failed"]) == (0, 2, 2)
    changed = send_zip(client, project["id"], [("new/b.png", image_bytes("green"))]).json()
    assert changed["failed"] == 1
    assert client.get(f"/api/v1/projects/{project['id']}/images").json()["total"] == 2


@pytest.mark.parametrize(
    "path",
    [
        "../escape.png",
        "/absolute.png",
        "a/../../escape.png",
        "a\\escape.png",
        "C:/escape.png",
        ".hidden/test.png",
    ],
)
def test_zip_unsafe_paths_are_reported_without_writing_them(dataset, path):
    client, factory, _, project, _, _ = dataset
    job = send_zip(client, project["id"], [(path, image_bytes()), ("safe.png", image_bytes())]).json()
    assert (job["imported"], job["failed"]) == (1, 1)
    errors = client.get(f"/api/v1/jobs/{job['id']}").json()["errors"]
    assert len(errors) == 1 and errors[0]["path"] == path
    with factory() as db:
        paths = db.scalars(select(ImageRecord.relative_path)).all()
        assert set(paths) == {"folder/a.png", "safe.png"}


def test_zip_symlinks_and_corrupt_images_fail_individually(dataset):
    client, _, _, project, _, _ = dataset
    link = zipfile.ZipInfo("link.png")
    link.create_system = 3
    link.external_attr = (stat.S_IFLNK | 0o777) << 16
    raw = zip_bytes([(link, b"../../secret"), ("broken.png", b"not-an-image"), ("good.png", image_bytes())])
    job = send_zip(client, project["id"], raw=raw).json()
    assert (job["imported"], job["failed"]) == (1, 2)
    assert job["completed"] + job["failed"] == job["total"] == 3


def test_zip_crc_corruption_does_not_prevent_other_images(dataset):
    client, _, _, project, _, _ = dataset
    image = image_bytes()
    raw = zip_bytes([("bad.png", image), ("good.png", image)], zipfile.ZIP_STORED)
    offset = raw.index(image)
    broken = raw[:offset] + bytes([raw[offset] ^ 255]) + raw[offset + 1 :]
    job = send_zip(client, project["id"], raw=broken).json()
    assert (job["imported"], job["failed"]) == (1, 1)


@pytest.mark.parametrize("damage", ["deflate", "encrypted", "unsupported"])
def test_zip_decompression_errors_are_isolated_per_image(dataset, damage):
    client, _, _, project, _, _ = dataset
    raw = bytearray(zip_bytes([("bad.png", image_bytes()), ("good.png", image_bytes())]))
    central = raw.index(b"PK\x01\x02")
    if damage == "deflate":
        name_length, extra_length = struct.unpack_from("<HH", raw, 26)
        raw[30 + name_length + extra_length] = 7  # reserved Deflate block type
    elif damage == "encrypted":
        struct.pack_into("<H", raw, 6, 1)
        struct.pack_into("<H", raw, central + 8, 1)
    else:
        struct.pack_into("<H", raw, 8, 65535)
        struct.pack_into("<H", raw, central + 10, 65535)
    job = send_zip(client, project["id"], raw=bytes(raw)).json()
    assert job["status"] == "completed"
    assert (job["imported"], job["failed"]) == (1, 1)


@pytest.mark.parametrize(
    "setting,value", [("zip_max_mb", 0), ("zip_expanded_max_mb", 0), ("zip_max_entries", 1)]
)
def test_zip_archive_limits_fail_before_importing_any_images(dataset, monkeypatch, setting, value):
    client, factory, _, project, _, _ = dataset
    monkeypatch.setattr(settings, setting, value)
    result = send_zip(client, project["id"], [("one.png", image_bytes()), ("two.png", image_bytes())])
    assert result.status_code == 413, result.text
    with factory() as db:
        assert db.scalar(select(func.count()).select_from(Job)) == 0
    assert not list((settings.data_dir / "imports").glob("*"))
    assert client.get(f"/api/v1/projects/{project['id']}/images").json()["total"] == 1


@pytest.mark.parametrize(
    "raw,name,status",
    [(b"not a ZIP", "bad.zip", 415), (b"", "empty.zip", 415), (b"not a ZIP", "bad.tar", 415)],
)
def test_invalid_zip_is_rejected_and_cleaned(dataset, raw, name, status):
    client, _, _, project, _, _ = dataset
    result = send_zip(client, project["id"], raw=raw, name=name)
    assert result.status_code == status
    assert not list((settings.data_dir / "imports").glob("*"))


def test_zip_without_images_is_rejected(dataset):
    client, _, _, project, _, _ = dataset
    result = send_zip(client, project["id"], [("labels.txt", b"text"), ("__MACOSX/._x.png", b"metadata")])
    assert result.status_code == 422


def test_zip_image_limit_and_project_limit_apply_per_file(dataset, monkeypatch):
    client, _, _, project, _, _ = dataset
    monkeypatch.setattr(settings, "project_max_images", 2)
    result = send_zip(
        client, project["id"], [("new.png", image_bytes()), ("overflow.png", image_bytes())]
    ).json()
    assert (result["imported"], result["failed"]) == (1, 1)
    monkeypatch.setattr(settings, "upload_max_mb", 0)
    job = send_zip(client, project["id"], [("oversized.png", image_bytes())]).json()
    assert job["failed"] == 1 and job["imported"] == 0


def test_zip_upload_permissions_and_report_isolation(dataset, monkeypatch):
    from app import main

    client, _, users, project, _, _ = dataset
    monkeypatch.setattr(main, "dispatch", lambda job_id: None)
    job = send_zip(client, project["id"]).json()
    client.post(f"/api/v1/projects/{project['id']}/members", json={"email": users["member"].email})
    login_as(client, "member")
    assert send_zip(client, project["id"]).status_code == 403
    assert client.post(f"/api/v1/jobs/{job['id']}/cancel").status_code == 403
    assert client.get(f"/api/v1/jobs/{job['id']}/report").status_code == 200
    login_as(client, "outsider")
    assert send_zip(client, project["id"]).status_code == 404
    assert client.get(f"/api/v1/jobs/{job['id']}/report").status_code == 404
    assert client.get(f"/api/v1/jobs/{job['id']}").status_code == 404
    login_as(client, "admin")
    client.patch(f"/api/v1/projects/{project['id']}", json={"archived": True})
    assert send_zip(client, project["id"]).status_code == 409


def test_cancelled_zip_preserves_images_and_removes_source_archive(dataset, monkeypatch):
    from app import main, imports

    client, factory, _, project, _, _ = dataset
    monkeypatch.setattr(main, "dispatch", lambda job_id: None)
    job = send_zip(client, project["id"], [("one.png", image_bytes()), ("two.png", image_bytes())]).json()
    original = imports.store_image

    def store_then_cancel(*args):
        result = original(*args)
        with factory() as db:
            saved = db.get(Job, job["id"])
            saved.cancel_requested = True
            db.commit()
        return result

    monkeypatch.setattr(imports, "store_image", store_then_cancel)
    run_job(job["id"])
    detail = client.get(f"/api/v1/jobs/{job['id']}").json()
    assert detail["status"] == "cancelled" and detail["imported"] == 1
    assert detail["completed"] == 1 and detail["total"] == 2
    assert not archive_path(job["id"]).exists()
    assert client.get(f"/api/v1/projects/{project['id']}/images").json()["total"] == 2


def test_zip_recovers_image_committed_before_worker_crash_and_is_idempotent(dataset, monkeypatch):
    from app import main

    client, factory, _, project, _, _ = dataset
    monkeypatch.setattr(main, "dispatch", lambda job_id: None)
    job = send_zip(client, project["id"], [("one.png", image_bytes()), ("two.png", image_bytes())]).json()
    with factory() as db:
        store_image(db, project["id"], "one.png", image_bytes())
        saved = db.get(Job, job["id"])
        saved.status = "running"
        db.commit()
    run_job(job["id"])
    result = client.get(f"/api/v1/jobs/{job['id']}").json()
    assert (result["imported"], result["duplicates"], result["failed"]) == (1, 1, 0)
    run_job(job["id"])
    assert client.get(f"/api/v1/projects/{project['id']}/images").json()["total"] == 3


def test_archiving_project_while_zip_is_queued_stops_import(dataset, monkeypatch):
    from app import main

    client, _, _, project, _, _ = dataset
    monkeypatch.setattr(main, "dispatch", lambda job_id: None)
    job = send_zip(client, project["id"]).json()
    client.patch(f"/api/v1/projects/{project['id']}", json={"archived": True})
    run_job(job["id"])
    result = client.get(f"/api/v1/jobs/{job['id']}").json()
    assert result["status"] == "failed" and "arquivado" in result["error"]
    assert not archive_path(job["id"]).exists()


def test_zip_report_escapes_spreadsheet_formulas(dataset):
    client, _, _, project, _, _ = dataset
    job = send_zip(client, project["id"], [("=1+1.png", image_bytes())]).json()
    report = client.get(f"/api/v1/jobs/{job['id']}/report").content.decode("utf-8-sig")
    assert "'=1+1.png" in report


def test_recovery_cleans_completed_import_archive_without_touching_active_one(dataset, monkeypatch):
    from app import main

    client, factory, _, project, _, _ = dataset
    monkeypatch.setattr(main, "dispatch", lambda job_id: None)
    first = send_zip(client, project["id"]).json()
    second = send_zip(client, project["id"]).json()
    with factory() as db:
        db.get(Job, first["id"]).status = "completed"
        db.get(Job, second["id"]).status = "running"
        db.commit()
    recover()
    assert not archive_path(first["id"]).exists()
    assert archive_path(second["id"]).exists()
