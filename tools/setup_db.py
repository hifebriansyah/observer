#!/usr/bin/env python3
"""Create (or find) the Cloudflare D1 database "cc" and apply db/schema.sql to it.
Stdlib only, no wrangler. Safe to run again: the schema is all IF NOT EXISTS.
    python3 cc/tools/setup_db.py        (writes cc/db/d1.json with the database id)
Reads CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID from the environment or from for-fun/.env.
The token needs Account > D1 > Edit.
"""
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

CC = Path(__file__).resolve().parent.parent
BASE = "https://api.cloudflare.com/client/v4"
DB_NAME = "cc"


def load_env():
    for f in (CC / ".env", CC.parent / ".env"):  # the first file that has a value wins
        if f.exists():
            for line in f.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.strip().strip("\"'"))


def api(method, path, token, body=None):
    req = urllib.request.Request(
        f"{BASE}{path}", method=method, data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json", "User-Agent": "cc-setup/1.0"},
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return json.loads(res.read())
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read())
        except Exception:
            return {"success": False, "errors": [{"message": f"HTTP {e.code}"}]}


def need(payload, what):
    if not payload.get("success"):
        sys.exit(f"{what} failed: " + "; ".join(e.get("message", "?") for e in payload.get("errors", [])))
    return payload["result"]


def main():
    load_env()
    token, account = os.environ.get("CLOUDFLARE_API_TOKEN"), os.environ.get("CLOUDFLARE_ACCOUNT_ID")
    if not (token and account):
        sys.exit("Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID in for-fun/.env")
    db_id = None
    for db in need(api("GET", f"/accounts/{account}/d1/database?name={DB_NAME}", token), "Listing D1 databases"):
        if db["name"] == DB_NAME:
            db_id = db["uuid"]
            print(f"D1 database '{DB_NAME}' exists ({db_id[:8]}...)")
    if not db_id:
        db_id = need(api("POST", f"/accounts/{account}/d1/database", token, {"name": DB_NAME}), "Creating the D1 database")["uuid"]
        print(f"Created D1 database '{DB_NAME}' ({db_id[:8]}...)")
    schema = (CC / "db" / "schema.sql").read_text(encoding="utf-8")
    need(api("POST", f"/accounts/{account}/d1/database/{db_id}/query", token, {"sql": schema}), "Applying db/schema.sql")
    print("Schema applied.")
    # Columns added after a table was first created (CREATE TABLE IF NOT EXISTS does not add them): add when missing.
    added = set()
    for table, column, ddl in (("activity", "url", "ALTER TABLE activity ADD COLUMN url TEXT NOT NULL DEFAULT ''"),
                               ("devices", "act_id", "ALTER TABLE devices ADD COLUMN act_id INTEGER"),
                               ("devices", "act_seen", "ALTER TABLE devices ADD COLUMN act_seen INTEGER"),
                               ("devices", "rbx_id", "ALTER TABLE devices ADD COLUMN rbx_id INTEGER"),
                               ("devices", "rbx_seen", "ALTER TABLE devices ADD COLUMN rbx_seen INTEGER"),
                               ("devices", "checkin", "ALTER TABLE devices ADD COLUMN checkin INTEGER NOT NULL DEFAULT 0"),
                               ("devices", "voice_detect", "ALTER TABLE devices ADD COLUMN voice_detect INTEGER NOT NULL DEFAULT 0"),
                               ("devices", "voice_debug", "ALTER TABLE devices ADD COLUMN voice_debug INTEGER NOT NULL DEFAULT 0"),
                               ("checkins", "chip_labels", "ALTER TABLE checkins ADD COLUMN chip_labels TEXT NOT NULL DEFAULT ''")):
        cols = need(api("POST", f"/accounts/{account}/d1/database/{db_id}/query", token, {"sql": f"PRAGMA table_info({table})"}), f"Reading {table}")
        if column not in {c["name"] for c in cols[0]["results"]}:
            need(api("POST", f"/accounts/{account}/d1/database/{db_id}/query", token, {"sql": ddl}), f"Adding {table}.{column}")
            print(f"Added column {table}.{column}")
            added.add(column)
    if "act_id" in added:
        # Existing PCs: the running stretch and session are their newest rows, so the next report continues them.
        need(api("POST", f"/accounts/{account}/d1/database/{db_id}/query", token, {"sql": """UPDATE devices SET
            act_id = (SELECT MAX(id) FROM activity WHERE device = devices.id),
            act_seen = (SELECT last_seen FROM activity WHERE id = (SELECT MAX(id) FROM activity WHERE device = devices.id)),
            rbx_id = (SELECT MAX(id) FROM roblox_history WHERE device = devices.id),
            rbx_seen = (SELECT last_seen FROM roblox_history WHERE id = (SELECT MAX(id) FROM roblox_history WHERE device = devices.id))"""}),
            "Pointing devices at their running stretch")
        print("Set each device's running stretch and Roblox session")
    (CC / "db" / "d1.json").write_text(json.dumps({"database_id": db_id, "name": DB_NAME}, indent=2) + "\n", encoding="utf-8")
    print("Wrote cc/db/d1.json")


if __name__ == "__main__":
    main()
