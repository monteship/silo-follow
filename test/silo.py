"""A throw-away Silo with the plugin installed: own library, own ports, only on localhost."""

import json
import os
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

import fakes
from fakes import mag

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BINARY = os.environ.get("SILO_BINARY", "/opt/silo/silo")
HELPER = ROOT + "/helper/silo-follow"
P = "/plugins/follow/api/"
S = P + "settings"

TMP = tempfile.mkdtemp(prefix="silo-test-")
KEY = secrets.token_hex(32)  # the helper's key
PASSWORD = secrets.token_hex(12)  # of this Silo's owner
BOUNDARY = secrets.token_hex(8)

sites = {}  # the sites.json in use
state = {"web": "", "url": "", "token": "", "process": None, "log": None, "failed": 0}


def ok(name, good, info=""):
    state["failed"] += not good
    print("ok  " if good else "FAIL", name, "" if good else info, flush=True)


def until(f, seconds):
    end = time.time() + seconds
    while time.time() < end:
        if f():
            return True
        time.sleep(2)
    return False


def call(path, body=None, auth=True, token=None, raw=None, ctype="application/json", method=None):
    """-> (status, answer)"""
    data = raw if raw is not None else None if body is None else json.dumps(body).encode()
    headers = {"Content-Type": ctype}
    if auth and state["token"]:
        headers["Authorization"] = "Bearer " + (token or state["token"])
    try:
        with urllib.request.urlopen(urllib.request.Request(state["url"] + path, data, headers, method=method), timeout=30) as r:
            code, text = r.status, r.read().decode()
    except urllib.error.HTTPError as e:
        code, text = e.code, e.read().decode()
    try:
        return code, json.loads(text)
    except ValueError:
        return code, text


def post_form(path, fields, file=None):
    """fields: name -> text; file: (field, file name, bytes)"""
    parts = [(f'name="{name}"', value.encode()) for name, value in fields.items()]
    if file:
        parts.append((f'name="{file[0]}"; filename="{file[1]}"', file[2]))
    body = b"".join(
        f"--{BOUNDARY}\r\nContent-Disposition: form-data; {head}\r\n\r\n".encode() + value + b"\r\n" for head, value in parts
    )
    return call(path, raw=body + f"--{BOUNDARY}--\r\n".encode(), ctype="multipart/form-data; boundary=" + BOUNDARY)


def add(h, **fields):
    """Add a torrent the way Silo's own page does."""
    return post_form("/api/torrents", {"link": mag(h), **fields})


def remove(h):
    """Remove a torrent the way Silo's own page does."""
    return call("/api/torrents/" + h, method="DELETE")


def lib():
    """-> {hash: torrent}"""
    r = call("/api/torrents")[1]
    if isinstance(r, dict):
        r = next((v for v in r.values() if isinstance(v, list)), [])
    return {t["hash"].lower(): t for t in r or []}


def subs():
    return call(P + "list")[1]["subs"]


def health():
    return call(P + "health", auth=False)[1]


def tick():
    return call(P + "tick", {}, auth=False)


def follow(link, **more):
    return call(P + "add", {"topic": link, **more})


def stop_following(topic, tracker):
    return call(P + "remove", {"topic": topic, "tracker": tracker})


def use_key():
    """What silo-follow.service does before each run."""
    with open(TMP + "/plugins/follow/helper.key", "w") as f:
        f.write(KEY)


def helper_env(**more):
    return {
        **os.environ,
        "SILO_URL": state["url"],
        "CREDENTIALS_DIRECTORY": TMP + "/cred",
        "STATE_DIRECTORY": TMP + "/state",
        **more,
    }


def helper(every="0"):
    """One run of the helper. every: seconds between two looks at a page"""
    env = helper_env(FOLLOW_EVERY=every, FOLLOW_PAUSE="0")
    r = subprocess.run([sys.executable, HELPER], capture_output=True, text=True, timeout=60, env=env)
    if r.returncode:
        print(r.stderr[-800:])
    return r.returncode


def build(extra_sites):
    """The plugin as a zip, with the sites' addresses pointing at the fakes and shorter waits."""
    with open(ROOT + "/follow/service.js", encoding="utf-8") as f:
        code = f.read()
    for a, b in {
        "https://api.telegram.org": state["web"],
        "FEED_EVERY = 30 * 60": "FEED_EVERY = 0",
        "IDLE_LIMIT = 12 * 3600": "IDLE_LIMIT = 15",
        "GONE_AFTER = 10 * 60": "GONE_AFTER = 6",
        "COMPLETE_AFTER = 14 * 86400": "COMPLETE_AFTER = 8",
    }.items():
        assert a in code, a
        code = code.replace(a, b)
    with open(ROOT + "/follow/sites.json", encoding="utf-8") as f:
        described = f.read()
    for a in ("https://aniliberty.top", "https://toloka.to", "https://feed.rutracker.cc/atom/f", "https://api.tvmaze.com"):
        assert a in described, a
        described = described.replace(a, state["web"])
    sites.update(json.loads(described))
    sites.update(extra_sites(state["web"], sites))
    shutil.copytree(ROOT + "/follow", TMP + "/src/follow")
    with open(TMP + "/src/follow/service.js", "w", encoding="utf-8") as f:
        f.write(code)
    with open(TMP + "/src/follow/sites.json", "w", encoding="utf-8") as f:
        json.dump(sites, f, ensure_ascii=False)
    with open(shutil.make_archive(TMP + "/follow", "zip", TMP + "/src"), "rb") as f:
        return f.read()


def start(port, extra_sites):
    """Fakes on port, Silo on port + 1."""
    state.update(web=f"http://127.0.0.1:{port}", url=f"http://127.0.0.1:{port + 1}")
    fakes.serve(port)
    for folder in ("plugins", "cred", "state"):
        os.makedirs(f"{TMP}/{folder}")
    with open(TMP + "/cred/key", "w") as f:
        f.write(KEY)
    with open(TMP + "/config.yaml", "w") as f:
        f.write(
            f"server:\n  host: 127.0.0.1\n  port: {port + 1}\n"
            f"storage:\n  data_dir: {TMP}/data\n  db_name: t.db\n"
            f"auth:\n  owner_password: {PASSWORD}\n"
        )
    package = build(extra_sites)
    state["log"] = open(TMP + "/log", "w")
    command = [BINARY, "-c", TMP + "/config.yaml"]
    state["process"] = subprocess.Popen(command, cwd=TMP, stdout=state["log"], stderr=state["log"])

    def up():
        try:
            return call("/api/system/ping")[0] < 500
        except OSError:
            return False

    assert until(up, 20), "the test Silo did not start"
    code, r = call("/api/auth/login", {"username": "owner", "password": PASSWORD})
    assert code == 200, r
    state["token"] = r["token"]
    code, r = post_form("/api/plugins/upload", {}, ("plugin", "follow.zip", package))
    ok("zip installs", code == 200, r)
    time.sleep(2)


def stop():
    if state["process"]:
        state["process"].terminate()
        state["process"].wait(15)
        state["log"].close()
        with open(TMP + "/log", encoding="utf-8", errors="replace") as f:
            print("".join(line for line in f if "follow" in line.lower() or "ERROR" in line)[-2500:])
    shutil.rmtree(TMP)
