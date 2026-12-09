#!/usr/bin/env python3
"""Download the D1 database "cc" to this machine. Stdlib only.
    python3 cc/tools/backup_db.py
Asks Cloudflare for a full SQL export (works even when D1's daily read limit has run out), saves it as
cc/backups/cc-d1-<date>-<time>.sql and loads it into cc/backups/cc.sqlite (replaced each time), which tools/local_api.mjs
serves. The files hold every PC's activity, tracks and reports: private data, readable only by you (0600) and ignored by git.
Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (for-fun/.env).
"""
import json
import os
import sqlite3
import sys
import time
import urllib.error
import urllib.request
from pathlib import Path

CC = Path(__file__).resolve().parent.parent
BACKUPS = CC / "backups"
BASE = "https://api.cloudflare.com/client/v4"


def load_env():
    for f in (CC / ".env", CC.parent / ".env"):
        if f.exists():
            for line in f.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.strip().strip("\"'"))


def export(token, account, db_id, bookmark=None):
    body = {"output_format": "polling"}
    if bookmark:
        body["current_bookmark"] = bookmark
    req = urllib.request.Request(f"{BASE}/accounts/{account}/d1/database/{db_id}/export", data=json.dumps(body).encode(),
                                 headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"})
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return json.loads(res.read())
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read())
        except Exception:
            return {"success": False, "errors": [{"message": f"HTTP {e.code}"}]}


def main():
    load_env()
    token, account = os.environ.get("CLOUDFLARE_API_TOKEN"), os.environ.get("CLOUDFLARE_ACCOUNT_ID")
    if not (token and account):
        sys.exit("Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (for-fun/.env)")
    db_id = json.loads((CC / "db" / "d1.json").read_text())["database_id"]
    r = export(token, account, db_id)
    for _ in range(100):  # Cloudflare builds the dump in the background; ask again until it is ready
        res = r.get("result") or {}
        if not r.get("success") or res.get("error"):
            sys.exit(f"Export failed: {r.get('errors') or res.get('error')}")
        if res.get("status") == "complete":
            break
        time.sleep(3)
        r = export(token, account, db_id, res.get("at_bookmark"))
    else:
        sys.exit("Export did not finish in 5 minutes")
    url = res["result"]["signed_url"]
    BACKUPS.mkdir(exist_ok=True)
    out = BACKUPS / f"cc-d1-{time.strftime('%Y%m%d-%H%M')}.sql"
    with urllib.request.urlopen(url, timeout=120) as src:
        out.write_bytes(src.read())
    out.chmod(0o600)
    print(f"Saved {out.relative_to(CC.parent)} ({out.stat().st_size:,} bytes, restore point {res.get('at_bookmark')})")

    db = BACKUPS / "cc.sqlite"
    tmp = db.with_suffix(".tmp")
    tmp.unlink(missing_ok=True)
    con = sqlite3.connect(tmp)
    con.executescript(out.read_text(encoding="utf-8"))
    counts = {t: con.execute(f"SELECT COUNT(*) FROM {t}").fetchone()[0] for t in ("devices", "activity", "media_history", "roblox_history", "history")}
    con.close()
    tmp.chmod(0o600)
    tmp.replace(db)
    print(f"Loaded into {db.relative_to(CC.parent)}: " + ", ".join(f"{n} {t}" for t, n in counts.items()))


if __name__ == "__main__":
    main()
