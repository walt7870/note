#!/usr/bin/env python3
"""Seal a staged offline Note snapshot, or restore and exercise it on loopback."""

import argparse
import base64
import gzip
import hashlib
import hmac
import http.client
import json
import os
from pathlib import Path
import re
import secrets
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import time
import zlib
from contextlib import closing, contextmanager
from urllib.parse import quote


class Failure(Exception):
    """A message safe to print even for a private backup."""


def require(condition, message):
    if not condition:
        raise Failure(message)


def regular(root, relative, label):
    path = root
    for part in relative.split("/"):
        require(part not in ("", ".", "..") and "\\" not in part, f"{label}路径无效")
        path = path / part
        require(not path.is_symlink(), f"{label}包含符号链接")
    require(path.is_file(), f"缺少{label}")
    return path


def digest(stream, output=None):
    sha = hashlib.sha256()
    for block in iter(lambda: stream.read(1024 * 1024), b""):
        sha.update(block)
        if output:
            output.write(block)
    return sha.hexdigest()


def copy_checked(source, target, label, expected=None):
    target.parent.mkdir(parents=True, exist_ok=True)
    with source.open("rb") as src, target.open("xb") as dst:
        actual = digest(src, dst)
    if expected is not None:
        require(actual == expected, f"{label} SHA-256 不匹配")
    return actual


def inspect(db):
    require(db.execute("PRAGMA quick_check").fetchall() == [("ok",)], "quick_check 失败")
    require(db.execute("PRAGMA foreign_key_check").fetchone() is None, "外键检查失败")
    versions = db.execute("SELECT version FROM schema_version").fetchall()
    require(len(versions) == 1 and versions[0][0] >= 6, "需要含文件管理表的有效数据库版本")
    return {
        "schema": versions[0][0],
        "notes": db.execute("SELECT count(*) FROM notes WHERE kind != 'folder'").fetchone()[0],
        "attachments": db.execute("SELECT count(*) FROM attachments").fetchone()[0],
        "files": db.execute("SELECT count(*) FROM files WHERE kind='file' AND status='ready'").fetchone()[0],
    }


def restore_parts(bundle, keys, work):
    data = work / "data"
    data.mkdir()
    archive = regular(bundle, "note.db.gz", "数据库压缩包")
    try:
        with gzip.open(archive, "rb") as src, (data / "note.db").open("xb") as out:
            inventory = {"database": digest(src, out)}
    except (gzip.BadGzipFile, EOFError, zlib.error) as error:
        raise Failure("数据库压缩包损坏或截断") from error
    for name in ("signing-secret", "vault-key"):
        key = regular(keys, name, name)
        require(0 < key.stat().st_size <= 4096 and key.read_bytes().strip(), f"{name} 无效")
        inventory[name] = copy_checked(key, data / name, name)
    # Configuration is preserved and checked, but never evaluated or passed to the server.
    config = regular(bundle, "config/note.env", "配置 note.env")
    require(config.stat().st_size > 0, "配置 note.env 为空")
    inventory["config"] = {}
    for path in sorted(config.parent.rglob("*")):
        require(not path.is_symlink(), "配置包含符号链接")
        if path.is_dir():
            continue
        require(path.is_file(), "配置含非常规文件")
        rel = path.relative_to(bundle)
        inventory["config"][str(rel)] = copy_checked(path, work / rel, "配置")
    return inventory


def restore_blobs(db, bundle, data, limit):
    samples = []
    seen = set()
    rows = db.execute("""SELECT id, user_id, sha256, orig_sha256, thumb_sha256, preview_sha256,
                                media_state, size, orig_size
                         FROM attachments ORDER BY media_state='ready' DESC, id""")
    for aid, uid, sha, original, thumb, preview, state, size, orig_size in rows:
        for key, length in ((sha, size), (original, orig_size), (thumb, None), (preview, None)):
            if key is None:
                continue
            require(re.fullmatch("[a-f0-9]{64}", key), "图片附件摘要无效")
            rel = f"attachments/{key[:2]}/{key}"
            if key not in seen:
                copy_checked(regular(bundle, rel, "图片附件或派生图"), data / rel, "图片附件", key)
                seen.add(key)
            if length is not None:
                require((data / rel).stat().st_size == length, "图片附件长度不匹配")
        require(sha, "图片附件缺少摘要")
        if len(samples) < limit:
            samples.append(("attachments", aid, uid or "", sha, state == "ready"))

    # Each backend has its own object-key namespace. Only the private copy is remapped.
    per_node = {}
    rows = db.execute("""SELECT id, user_id, backend, object_key, size, sha256 FROM files
                         WHERE kind='file' AND status='ready' ORDER BY backend,id""")
    for fid, uid, backend, key, size, sha in rows:
        require(backend and re.fullmatch("[a-z0-9_]{1,32}", backend), "文件存储标识无效")
        require(key and sha, "文件缺少对象键或摘要")
        base = "files" if backend == "local" else f"objects/{backend}"
        label = "本地文件" if backend == "local" else "对象存储离线副本"
        source = regular(bundle, f"{base}/{key}", label)
        require(source.stat().st_size == size, f"{label}长度不匹配")
        local_key = f"{backend}/{key}"
        copy_checked(source, data / "files" / local_key, label, sha)
        db.execute("UPDATE files SET backend='local', object_key=? WHERE id=?", (local_key, fid))
        count = per_node.get(backend, 0)
        if count < limit:
            samples.append(("files", fid, uid, sha, True))
        per_node[backend] = count + 1
    return samples, per_node, len(seen)


def isolate(db):
    # No pending URL fetch, background conversion, or deletion from the source installation.
    db.execute("UPDATE sources SET enrich_status='none' WHERE enrich_status='pending'")
    db.execute("UPDATE attachments SET media_state='original_only' WHERE media_state='pending'")
    if db.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='file_deletions'").fetchone():
        db.execute("DELETE FROM file_deletions")
    db.execute("DELETE FROM tokens")
    db.commit()


def server_env(data):
    return {"NOTE_DATA_DIR": str(data), "WEB_DIST": str(data / "empty-web"),
            "HOST": "127.0.0.1", "PORT": "0", "BASE_PATH": "/drill",
            "HOME": str(data), "TMPDIR": str(data), "NO_COLOR": "1"}


def target_schema(binary, work):
    # Ask this exact binary to initialize a blank database, independent of the input version.
    probe = work / "probe"
    probe.mkdir()
    result = subprocess.run([binary, "backup", probe / "empty.db"], cwd=probe,
                            env=server_env(probe), stdout=subprocess.DEVNULL,
                            stderr=subprocess.DEVNULL, timeout=30)
    require(result.returncode == 0, "无法探测目标程序的迁移版本")
    with closing(sqlite3.connect(probe / "empty.db")) as db:
        return inspect(db)["schema"]


@contextmanager
def launch(binary, data):
    # The kernel selects the port. Parse only this process's loopback listener announcement.
    with tempfile.TemporaryFile(dir=data) as log:
        process = subprocess.Popen([binary, "serve"], cwd=data, env=server_env(data),
                                   stdin=subprocess.DEVNULL, stdout=log, stderr=log)
        try:
            deadline = time.monotonic() + 60
            while process.poll() is None and time.monotonic() < deadline:
                line = os.pread(log.fileno(), 16384, 0)
                match = re.search(rb"http://127\.0\.0\.1:(\d+)/drill/", line)
                if match:
                    port = int(match.group(1))
                    try:
                        with request(port, "health") as res:
                            require(json.load(res).get("ok"), "健康检查失败")
                    except (OSError, http.client.HTTPException):
                        pass
                    else:
                        yield port
                        return
                time.sleep(0.1)
            raise Failure("临时服务启动失败，请检查迁移、密钥箱密钥及程序版本")
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=7)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()


@contextmanager
def request(port, route, headers=None):
    # http.client neither uses proxy environment variables nor follows redirects.
    with closing(http.client.HTTPConnection("127.0.0.1", port, timeout=15)) as conn:
        conn.request("GET", "/drill/api/v1/" + route, headers=headers or {})
        with conn.getresponse() as res:
            require(res.status == 200, f"本机接口检查失败（HTTP {res.status}）")
            yield res


def check_samples(db, data, port, samples):
    secret = (data / "signing-secret").read_text().strip().encode()
    for kind, item, uid, expected, signed in samples:
        path = f"{kind}/{quote(item, safe='')}"
        headers = {}
        if signed:
            ident = item
            if kind == "files":
                path += "/download"
                ident = "file:" + item
            exp = int(time.time()) + 60
            mac = hmac.digest(secret, f"{uid}.{ident}.{exp}".encode(), "sha256")
            path += f"?exp={exp}&sig=" + base64.urlsafe_b64encode(mac).decode().rstrip("=")
        else:
            # Original-only images require owner authentication on the isolated copy.
            require(uid, "待认领原图无法抽样下载")
            token = secrets.token_urlsafe(32)
            db.execute("""INSERT INTO tokens(id,name,token_hash,scopes,kind,created_at,user_id)
                          VALUES(?,'drill',?,'read','api',datetime('now'),?)""",
                       (secrets.token_hex(16), hashlib.sha256(token.encode()).hexdigest(), uid))
            db.commit()
            headers["Authorization"] = "Bearer " + token
        with request(port, path, headers) as res:
            require(digest(res) == expected, "抽样下载 SHA-256 不匹配")


def drill(args, work):
    bundle = args.bundle.resolve(strict=True)
    keys = args.keys.resolve(strict=True)
    require(not (bundle / "note.db").exists(), "拒绝在服务数据目录演练，请提供离线备份集")
    manifest = bundle / "manifest.json"
    if args.action == "check":
        expected = json.loads(regular(bundle, "manifest.json", "备份清单").read_bytes())
    else:
        require(not manifest.exists(), "备份清单已存在，请使用 check")
    inventory = restore_parts(bundle, keys, work)
    data = work / "data"
    with closing(sqlite3.connect(data / "note.db")) as db:
        before = inspect(db)
        inventory["counts"] = before
        if args.action == "check":
            require(isinstance(expected, dict), "备份清单格式无效")
            for part, label in (("database", "数据库"), ("counts", "迁移版本或记录数"),
                                ("config", "配置文件"), ("signing-secret", "签名密钥"),
                                ("vault-key", "密钥箱密钥")):
                require(inventory[part] == expected.get(part), f"{label}与备份清单不符")
        samples, nodes, blobs = restore_blobs(db, bundle, data, args.samples)
        require(sum(nodes.values()) == before["files"], "恢复文件数量不符")
        isolate(db)
    print(f"源版本 v{before['schema']}，笔记 {before['notes']}，附件 {before['attachments']}，"
          f"图片对象 {blobs}，完成文件 {before['files']}，存储位置 {len(nodes)}")
    if args.action == "seal":
        # Publish only a complete inventory, without replacing an existing one.
        with tempfile.NamedTemporaryFile(dir=bundle, mode="w", encoding="utf-8") as out:
            json.dump(inventory, out, sort_keys=True)
            out.flush()
            os.fsync(out.fileno())
            os.link(out.name, manifest)
        print("离线清单已生成，请使用 check 验证目标程序")
        return
    binary = args.bin.resolve(strict=True)
    target = target_schema(binary, work)
    require(before["schema"] <= target, "目标程序版本过旧")
    with launch(binary, data) as port, closing(sqlite3.connect(data / "note.db")) as db:
        after = inspect(db)
        require(after == dict(before, schema=target), "迁移版本或恢复后的记录数不符")
        check_samples(db, data, port, samples)
    images = sum(kind == "attachments" for kind, *_ in samples)
    print(f"演练通过，目标 v{target}，quick_check 和外键正常，"
          f"抽样下载附件 {images}、文件 {len(samples)-images}，SHA-256 一致")
    return {"samples": len(samples), "locations": len(nodes), "schema": target}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("action", choices=("seal", "check"))
    parser.add_argument("bundle", type=Path)
    parser.add_argument("--keys", type=Path, required=True)
    parser.add_argument("--bin", type=Path)
    parser.add_argument("--samples", type=int, default=3, help="每类及每个文件位置的抽样数")
    parser.add_argument("--report", type=Path, help="在指定的新文件保存演练摘要，不含路径、文件名和凭据")
    args = parser.parse_args()
    if args.report and args.action != "check":
        parser.error("仅 check 支持 --report")
    if args.samples < 1 or (args.action == "check" and not args.bin):
        parser.error("抽样数必须为正，check 需要 --bin")
    os.umask(0o077)
    signal.signal(signal.SIGTERM, signal.default_int_handler)
    summary = None
    try:
        with tempfile.TemporaryDirectory(prefix="note-drill-") as temp:
            summary = drill(args, Path(temp).resolve())
    finally:
        if args.report:
            with args.report.open("x", encoding="utf-8") as out:
                json.dump({"passed": summary is not None, "at": int(time.time()), **(summary or {})}, out)


if __name__ == "__main__":
    try:
        main()
    except Failure as error:
        sys.exit(f"恢复演练失败：{error}")
    except (KeyboardInterrupt, EOFError, OSError, ValueError, TypeError, sqlite3.Error,
            subprocess.SubprocessError, http.client.HTTPException) as error:
        sys.exit(f"恢复演练失败，请检查备份格式、文件权限及程序兼容性（{type(error).__name__}）")
