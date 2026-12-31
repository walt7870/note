"""Local regression using the real CLI, backup shell script and HTTP server."""
from contextlib import closing
import gzip
import hashlib
import json
import os
from pathlib import Path
import pwd
import secrets
import shutil
import sqlite3
import subprocess
import sys
import tempfile

deploy = Path(__file__).resolve().parent
binary = Path(sys.argv[1]).resolve(strict=True)


def exercise(root):
    data = root / "source"
    bundle = root / "offline"
    keys = root / "keys"
    scratch = root / "scratch"
    for path in (data, bundle, keys, scratch):
        path.mkdir()
    sentinel = scratch / "keep"
    sentinel.write_text("keep")
    marker = secrets.token_hex(24)
    env = dict(PATH=os.defpath, NOTE_DATA_DIR=str(data), NOTE_HOST_DATA_DIR=str(data),
               NOTE_USER=pwd.getpwuid(os.getuid()).pw_name, NOTE_BIN=str(binary),
               TMPDIR=str(scratch), NOTE_SIGNING_SECRET=marker, NOTE_S3_ENDPOINT="invalid")
    backup = [deploy / "backup.sh"]
    subprocess.run([binary, "backup", root / "empty.db"], env=env, check=True,
                   stdout=subprocess.DEVNULL)
    subprocess.run([binary, "vault-keygen", keys / "vault-key"], env=env, check=True,
                   stdout=subprocess.DEVNULL)
    (keys / "signing-secret").write_text(secrets.token_urlsafe(32))
    (bundle / "config").mkdir()
    (bundle / "config/note.env").write_text(f"NOTE_SMTP_PASS={marker}\n")
    (bundle / "config/nodes.env").write_text("NOTE_FILES_NODES=archive\n")

    def run(command, success=True):
        result = subprocess.run(command, env=env, capture_output=True, text=True, timeout=90)
        output = result.stdout + result.stderr
        for secret in (marker, *(p.read_text().strip() for p in keys.iterdir())):
            if secret and secret in output:
                raise AssertionError("unexpected secret in output")
        assert (result.returncode == 0) == success, output
        assert set(scratch.iterdir()) == {sentinel}
        return output

    def blob(content):
        sha = hashlib.sha256(content).hexdigest()
        path = bundle / "attachments" / sha[:2] / sha
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_bytes(content)
        return sha

    thumb = blob(b"thumb")
    image = blob(b"display")
    with closing(sqlite3.connect(data / "note.db")) as db:
        db.execute("""INSERT INTO users(id,email,password_hash,created_at,email_verified_at)
                      VALUES('U','user@example.test','disabled','t','t')""")
        db.execute("""INSERT INTO notes(id,user_id,kind,created_at,updated_at)
                      VALUES('N','U','memo','t','t')""")
        db.execute("""INSERT INTO attachments(id,user_id,note_id,sha256,mime,name,size,
                      created_at,media_state,orig_sha256,orig_size,thumb_sha256,preview_sha256)
                      VALUES('A','U','N',?,'image/png','a.png',7,'t','ready',?,8,?,?)""",
                   (image, blob(b"original"), thumb, blob(b"preview")))
        db.execute("""INSERT INTO attachments(id,user_id,sha256,mime,name,size,created_at,media_state)
                      VALUES('B','U',?,'image/png','b.png',7,'t','original_only')""", (image,))
        for backend in ("local", "s3", "archive"):
            obj = "u/U/sample"
            base = "files" if backend == "local" else "objects/" + backend
            path = bundle / base / obj
            path.parent.mkdir(parents=True)
            body = backend.encode()
            path.write_bytes(body)
            db.execute("""INSERT INTO files(id,user_id,kind,name,size,sha256,backend,object_key,created_at,updated_at)
                          VALUES(?,'U','file',?,?,?,?,?,'t','t')""",
                       (backend, backend, len(body), hashlib.sha256(body).hexdigest(), backend, obj))
        db.commit()

    run(backup)
    snapshot = json.loads((data / "backups/snapshot.json").read_text())
    assert snapshot["passed"] and snapshot["at"] > 0
    archive = bundle / "note.db.gz"
    shutil.copyfile(next((data / "backups").glob("*.db.gz")), archive)
    script = [sys.executable, deploy / "restore-drill.py"]
    seal = script + ["seal", bundle, "--keys", keys]
    check = script + ["check", bundle, "--keys", keys, "--bin", binary]
    run(seal)
    assert "已存在" in run(seal, False)
    before = archive.read_bytes()
    report = root / "restore-success.json"
    print(run(check + ["--report", report]).strip())
    summary = json.loads(report.read_text())
    assert summary["passed"] and summary["locations"] == 3 and summary["samples"] == 5
    assert set(summary) == {"passed", "at", "schema", "locations", "samples"}
    assert archive.read_bytes() == before

    for missing in (archive, keys / "signing-secret", keys / "vault-key",
                    bundle / "attachments" / thumb[:2] / thumb, bundle / "files/u/U/sample",
                    bundle / "objects/s3/u/U/sample", bundle / "objects/archive/u/U/sample",
                    bundle / "config/note.env", bundle / "config/nodes.env", bundle / "manifest.json"):
        missing.rename(root / "removed")
        assert "恢复演练失败" in run(check, False)
        (root / "removed").rename(missing)
    signing = keys / "signing-secret"
    saved = signing.read_bytes()
    signing.write_text(secrets.token_urlsafe(32))
    assert "密钥" in run(check, False)
    signing.write_bytes(saved)
    path = bundle / "objects/s3/u/U/sample"
    path.write_bytes(b"xx")
    failed = root / "restore-failed.json"
    run(check + ["--report", failed], False)
    assert json.loads(failed.read_text())["passed"] is False
    assert "SHA-256" in run(check, False)
    path.write_bytes(b"s3")
    archive.write_bytes(before[:20])
    assert "压缩包" in run(check, False)
    archive.write_bytes(before)
    print("缺件、内容损坏和临时目录保护检查通过")

    # Rebuild the old schemas in an isolated copy, including a saved legacy result.
    legacy = root / "legacy"
    legacy.mkdir()
    old = legacy / "note.db"
    old.write_bytes(gzip.decompress(before))
    with closing(sqlite3.connect(old)) as db:
        db.execute("UPDATE notes SET user_id='missing'")
        db.commit()
        archive.write_bytes(gzip.compress(old.read_bytes()))
        assert "外键" in run(check, False)
        db.execute("UPDATE notes SET user_id='U'")
        version = db.execute("SELECT version FROM schema_version").fetchone()[0]
        assert version == 15, "update the old backup fixture for the new schema"
        db.executescript("""
            DROP TRIGGER work_note_trashed;
            DROP TRIGGER work_note_deleted;
            DROP TRIGGER work_file_deleted;
            DROP TABLE work_job_turns;
            DROP TABLE work_job_sources;
            ALTER TABLE work_jobs DROP COLUMN token_hash;
            ALTER TABLE work_jobs DROP COLUMN event_seq;
            ALTER TABLE work_jobs DROP COLUMN event_hash;
            ALTER TABLE work_jobs DROP COLUMN event_stop;
            ALTER TABLE work_jobs DROP COLUMN stop_requested;
            UPDATE schema_version SET version=14;
            INSERT INTO work_jobs(id,user_id,session_id,source_id,note,target,created,expires,claimed)
                VALUES('job','U','session','local',0,'work',1,1801,2);
            INSERT INTO notes(id,user_id,kind,created_at,updated_at,client_id)
                VALUES('R','U','memo','t','t','work-job');
        """)
        db.commit()
        archive.write_bytes(gzip.compress(old.read_bytes()))
        (bundle / "manifest.json").unlink()
        run(seal)
        print(run(check).strip())
        db.execute("DROP TABLE file_operations")
        db.execute("UPDATE schema_version SET version=13")
        db.commit()
    archive.write_bytes(gzip.compress(old.read_bytes()))
    (bundle / "manifest.json").unlink()
    run(seal)
    print(run(check).strip())
    migrated = root / "migrated.db"
    subprocess.run([binary, "backup", migrated], env=dict(env, NOTE_DATA_DIR=str(legacy)),
                   check=True, stdout=subprocess.DEVNULL)
    with closing(sqlite3.connect(migrated)) as db:
        assert db.execute("SELECT job_id,position,kind,source_id FROM work_job_sources").fetchall() == [
            ("job", 0, "file", "local")]
        assert db.execute("SELECT job_id,turn,state,result_note_id FROM work_job_turns").fetchall() == [
            ("job", 1, "completed", "R")]
        assert db.execute("SELECT token_hash FROM work_jobs").fetchall() == [(None,)]
    print("旧任务资料、首轮结果关联和凭据检查通过")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="note-drill-test-") as directory:
        exercise(Path(directory))
