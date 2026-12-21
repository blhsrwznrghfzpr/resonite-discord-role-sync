#!/usr/bin/env python3
"""Install the approved GHCR image in an existing, single-bot Compose project."""
import argparse
import fcntl
import json
import os
from pathlib import Path
import re
import sqlite3
import subprocess
import tempfile
import time
from urllib.request import Request, urlopen

IMAGE = "ghcr.io/blhsrwznrghfzpr/resonite-discord-role-sync"
COMPOSE = Path("compose.yaml")
DB = Path("data/bot.sqlite")
STATE = Path("backups/releases")
PENDING = STATE / "pending.json"
LAST = STATE / "previous.json"


def run(*args, timeout=60):
    return subprocess.run(args, text=True, stdout=subprocess.PIPE, check=True,
                          timeout=timeout).stdout.strip()


def compose(*args):
    return run("docker", "compose", *args)


def atomic(path, content):
    with tempfile.NamedTemporaryFile(dir=path.parent, mode="w", delete=False) as f:
        f.write(content)
        f.flush()
        os.fsync(f.fileno())
    os.replace(f.name, path)


def service():
    config = json.loads(compose("config", "--format", "json"))["services"]["bot"]
    mount = next(v for v in config["volumes"] if v["target"] == "/app/data")
    if mount["type"] != "bind" or Path(mount["source"]) != Path("data").resolve():
        raise RuntimeError("Unexpected data mount")
    if config["environment"].get("DATABASE_PATH", "data/bot.sqlite") != "data/bot.sqlite":
        raise RuntimeError("Unexpected database path")
    return config


def container():
    cid = compose("ps", "-aq", "bot")
    if not re.fullmatch("[0-9a-f]{12,64}", cid):
        raise RuntimeError("Expected exactly one bot container")
    return cid


def inspect(cid):
    fields = "{{.State.Status}} {{.RestartCount}} {{.Image}}"
    return run("docker", "inspect", "-f", fields, cid).split()


def approved():
    # Resolve the public tag without moving any local tags or pulling unchanged layers.
    repo = IMAGE.removeprefix("ghcr.io/")
    with urlopen(f"https://ghcr.io/token?service=ghcr.io&scope=repository:{repo}:pull", timeout=15) as r:
        token = json.load(r)["token"]
    request = Request(f"https://ghcr.io/v2/{repo}/manifests/production", method="HEAD", headers={
        "Authorization": "Bearer " + token,
        "Accept": "application/vnd.oci.image.manifest.v1+json, application/vnd.docker.distribution.manifest.v2+json",
    })
    with urlopen(request, timeout=15) as r:
        digest = r.headers.get("Docker-Content-Digest", "")
    if not re.fullmatch("sha256:[a-f0-9]{64}", digest):
        raise RuntimeError("Missing production digest")
    return IMAGE + "@" + digest


def image_id(ref):
    return run("docker", "image", "inspect", "-f", "{{.Id}}", ref)


def pinned(source, ref):
    # Change only the bot image. Keep the server's existing Compose overrides.
    pattern = r"^    (?:build: \.|image: " + re.escape(IMAGE) + r"@sha256:[a-f0-9]{64})$"
    result, count = re.subn(pattern, "    image: " + ref, source, flags=re.MULTILINE)
    if count != 1:
        raise RuntimeError("Expected the original build or one pinned GHCR image")
    return result


def check_db(db):
    if db.execute("PRAGMA integrity_check").fetchall() != [("ok",)]:
        raise RuntimeError("SQLite failed integrity_check")


def backup(directory):
    with sqlite3.connect(DB.resolve().as_uri() + "?mode=ro", uri=True) as src, \
            sqlite3.connect(directory / "bot.sqlite") as dest:
        src.backup(dest)
        check_db(dest)


def messages_ready(logs):
    required = {"Discord ready", "SignalR connected", "Resonite session extended"}
    for line in logs.splitlines():
        try:
            entry = json.loads(line)
        except json.JSONDecodeError:
            continue
        if not isinstance(entry, dict):
            continue
        if entry.get("level", 0) >= 40:
            return False
        required.discard(entry.get("msg"))
    return not required


def verify(expected):
    cid = container()
    start = time.monotonic()
    while time.monotonic() - start < 90:
        status, restarts, actual = inspect(cid)
        if (status, restarts, actual) != ("running", "0", expected):
            raise RuntimeError("Unexpected image, restart or stopped container")
        logs = subprocess.run(["docker", "logs", "--tail", "200", cid], check=True,
                              capture_output=True, text=True, timeout=10).stdout
        if time.monotonic() - start >= 12 and messages_ready(logs):
            with sqlite3.connect(DB.resolve().as_uri() + "?mode=ro", uri=True) as db:
                check_db(db)
            return
        time.sleep(3)
    raise RuntimeError("Readiness timed out")


def start():
    compose("up", "-d", "--no-build", "--pull", "never", "--force-recreate", "bot")


def rejected(ref):
    return STATE / ("failed-" + ref.split("@sha256:")[1])


def restore(record):
    # Never restore the database automatically: members may have changed consent.
    previous = Path(record["directory"]) / "compose.yaml"
    if image_id(record["old_ref"]) != record["old_id"]:
        raise RuntimeError("Rollback image changed. Manual recovery required")
    atomic(rejected(record["candidate"]), "rejected\n")
    atomic(COMPOSE, previous.read_text())
    start()
    PENDING.unlink(missing_ok=True)
    verify(record["old_id"])
    print("Restored", record["old_ref"], flush=True)


def update(mode):
    if PENDING.exists():
        if mode == "check":
            raise RuntimeError("Interrupted deployment needs recovery")
        print("Interrupted deployment, recovering previous image", flush=True)
        restore(json.loads(PENDING.read_text()))
        return
    if mode == "rollback":
        record = json.loads(LAST.read_text())
        if service().get("image") != record["candidate"]:
            raise RuntimeError("Current deployment does not match the last update")
        atomic(PENDING, json.dumps(record))
        restore(record)
        return

    candidate = approved()
    if rejected(candidate).exists() and mode == "update":
        return
    cfg = service()
    cid = container()
    status, _, old_id = inspect(cid)
    if status != "running":
        raise RuntimeError("Existing bot is not running")
    if cfg.get("image") == candidate and image_id(candidate) == old_id:
        return

    old_ref = run("docker", "inspect", "-f", "{{.Config.Image}}", cid)
    if image_id(old_ref) != old_id:
        raise RuntimeError("Current image reference has changed")
    original = COMPOSE.read_text()
    updated = pinned(original, candidate)
    print("Checking", candidate, flush=True)
    run("docker", "pull", "--platform", "linux/arm64", candidate, timeout=240)
    expected = image_id(candidate)
    if mode != "check":
        atomic(rejected(candidate), "preflight\n")
    run("bash", "deploy/smoke.sh", candidate, cfg.get("user", ""))
    if mode == "check":
        print("Preflight passed")
        return

    directory = Path(tempfile.mkdtemp(prefix=time.strftime("%Y%m%dT%H%M%SZ-", time.gmtime()), dir=STATE))
    atomic(directory / "compose.yaml", original)
    record = {"directory": str(directory), "old_id": old_id, "old_ref": old_ref,
              "candidate": candidate}
    atomic(PENDING, json.dumps(record))
    try:
        compose("stop", "bot")
        backup(directory)
        atomic(COMPOSE, updated)
        if service().get("image") != candidate:
            raise RuntimeError("Compose override changed the requested image")
        start()
        verify(expected)
    except BaseException:
        restore(record)
        raise
    rejected(candidate).unlink()
    os.replace(PENDING, LAST)
    print("Healthy", candidate, "backup", directory, flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("mode", choices=["update", "check", "retry", "rollback"], nargs="?", default="update")
    args = parser.parse_args()
    os.umask(0o077)
    os.chdir(Path(__file__).resolve().parent.parent)
    STATE.mkdir(parents=True, exist_ok=True)
    with open(".setup.lock", "a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        update(args.mode)


if __name__ == "__main__":
    main()
