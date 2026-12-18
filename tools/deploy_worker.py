#!/usr/bin/env python3
"""Upload the command center Worker to Cloudflare. No Node, no wrangler, stdlib only.
    python3 cc/tools/setup_db.py           once (and after schema changes): the D1 database "cc"
    python3 cc/tools/deploy_worker.py      upload it
    python3 cc/tools/deploy_worker.py --dry-run   print what would be sent; needs no tokens, sends nothing
Reads worker/cc.jsonc, worker/cc.js and the files listed under "text_modules", uploads them as one module Worker with D1 bound,
sets the secrets, attaches cc.situs.id and turns the workers.dev address off.
Needs CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (for-fun/.env) and SITUS_SESSION_SECRET (auth/.env, made by the auth deploy).
CC_AGENT_KEY, the key the PC agents use, is made in cc/.env on the first deploy. No secret is ever printed.
The token needs Account > Workers Scripts > Edit, Account > D1 > Edit and Zone > Workers Routes > Edit for situs.id.
"""
import json
import os
import secrets
import sys
import urllib.error
import urllib.request
import uuid
from pathlib import Path

CC = Path(__file__).resolve().parent.parent
BASE = os.environ.get("CLOUDFLARE_API_BASE", "https://api.cloudflare.com/client/v4")


def load_env():
    for f in (CC / ".env", CC.parent / ".env", CC.parent / "auth" / ".env"):  # the first file that has a value wins
        if f.exists():
            for line in f.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.strip().strip("\"'"))


def agent_key(dry):
    value = os.environ.get("CC_AGENT_KEY")
    if value or dry:
        return value or "dry-run"
    value = secrets.token_urlsafe(32)
    env = CC / ".env"
    with env.open("a", encoding="utf-8") as f:
        f.write(("\n" if env.exists() and not env.read_text(encoding="utf-8").endswith("\n") else "") + f"CC_AGENT_KEY={value}\n")
    os.chmod(env, 0o600)
    os.environ["CC_AGENT_KEY"] = value
    print("Made CC_AGENT_KEY in cc/.env (not shown).")
    return value


def read_config():
    # the .jsonc file only has whole-line // comments, so this is enough.
    text = (CC / "worker" / "cc.jsonc").read_text(encoding="utf-8")
    return json.loads("\n".join(l for l in text.splitlines() if not l.strip().startswith("//")))


def call(token, method, path, body=None):
    req = urllib.request.Request(
        f"{BASE}{path}", method=method, data=json.dumps(body).encode() if body is not None else None,
        headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json", "User-Agent": "cc-deploy/1.0"},
    )
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            return json.loads(res.read())
    except urllib.error.HTTPError as e:
        try:
            return json.loads(e.read())
        except Exception:
            return {"success": False, "errors": [{"message": f"HTTP {e.code}"}]}


def main():
    dry = "--dry-run" in sys.argv[1:]
    load_env()
    token, account = os.environ.get("CLOUDFLARE_API_TOKEN"), os.environ.get("CLOUDFLARE_ACCOUNT_ID")
    session_secret = os.environ.get("SITUS_SESSION_SECRET")
    if not dry and not (token and account and session_secret):
        sys.exit("Set CLOUDFLARE_API_TOKEN and CLOUDFLARE_ACCOUNT_ID (for-fun/.env) and SITUS_SESSION_SECRET (auth/.env)")
    cfg = read_config()
    db_file = CC / "db" / "d1.json"
    if not db_file.exists() and not dry:
        sys.exit("db/d1.json is missing: run  python3 cc/tools/setup_db.py  first")
    db_id = json.loads(db_file.read_text())["database_id"] if db_file.exists() else "dry-run"

    modules = [(cfg["main"], "application/javascript+module", (CC / "worker" / cfg["main"]).read_text(encoding="utf-8"))]
    for name, rel in cfg.get("js_modules", {}).items():
        modules.append((name, "application/javascript+module", (CC / rel).read_text(encoding="utf-8")))
    for name, rel in cfg.get("text_modules", {}).items():
        modules.append((name, "text/plain", (CC / rel).read_text(encoding="utf-8")))
    for name, rel in cfg.get("data_modules", {}).items():
        modules.append((name, "application/octet-stream", (CC / rel).read_bytes()))

    bindings = [{"type": "d1", "name": cfg["d1"]["binding"], "id": db_id}]
    bindings += [{"type": "ratelimit", "name": r["name"], "namespace_id": r["namespace_id"], "simple": r["simple"]} for r in cfg.get("ratelimits", [])]
    bindings += [{"type": "plain_text", "name": k, "text": v} for k, v in cfg.get("vars", {}).items()]
    metadata = {"main_module": cfg["main"], "compatibility_date": cfg["compatibility_date"], "bindings": bindings, "keep_bindings": ["secret_text"]}
    key = agent_key(dry)

    if dry:
        print(f"Would upload worker '{cfg['name']}' to https://{cfg['domain']}/")
        for name, ctype, content in modules:
            nbytes = len(content) if isinstance(content, bytes) else len(content.encode("utf-8"))
            print(f"  {name} ({ctype}): {nbytes} bytes")
        print(f"  bindings: {', '.join(b['name'] for b in bindings)}; secrets: SESSION_SECRET, AGENT_KEY")
        if cfg.get("crons"):
            print(f"  crons: {', '.join(cfg['crons'])}")
        return

    boundary = uuid.uuid4().hex
    body = b""
    parts = [("metadata", None, "application/json", json.dumps(metadata))] + [(n, n, t, c) for n, t, c in modules]
    for name, filename, ctype, content in parts:
        disp = f'form-data; name="{name}"' + (f'; filename="{filename}"' if filename else "")
        raw = content if isinstance(content, bytes) else content.encode("utf-8")
        body += f"--{boundary}\r\nContent-Disposition: {disp}\r\nContent-Type: {ctype}\r\n\r\n".encode() + raw + b"\r\n"
    body += f"--{boundary}--\r\n".encode()
    req = urllib.request.Request(f"{BASE}/accounts/{account}/workers/scripts/{cfg['name']}", data=body, method="PUT", headers={
        "Authorization": f"Bearer {token}", "Content-Type": f"multipart/form-data; boundary={boundary}",
        "User-Agent": "cc-deploy/1.0",  # Cloudflare blocks the default Python user agent
    })
    try:
        with urllib.request.urlopen(req, timeout=60) as res:
            payload = json.loads(res.read())
    except urllib.error.HTTPError as e:
        sys.exit(f"Deploy failed: HTTP {e.code}\n{e.read().decode('utf-8', 'replace')[:800]}")
    if not payload.get("success"):
        sys.exit(f"Deploy failed: {payload.get('errors')}")
    print(f"Deployed worker '{cfg['name']}'.")
    for name, value in (("SESSION_SECRET", session_secret), ("AGENT_KEY", key)):  # never printed
        res = call(token, "PUT", f"/accounts/{account}/workers/scripts/{cfg['name']}/secrets", {"name": name, "text": value, "type": "secret_text"})
        print(f"Secret {name} {'set' if res.get('success') else 'NOT set: ' + str(res.get('errors'))} on the Worker.")

    domain = cfg["domain"]
    zones = call(token, "GET", f"/zones?name={'.'.join(domain.split('.')[-2:])}").get("result") or []
    if zones:
        res = call(token, "PUT", f"/accounts/{account}/workers/domains",
                   {"hostname": domain, "service": cfg["name"], "environment": "production", "zone_id": zones[0]["id"]})
        print(f"Domain https://{domain}/ -> {cfg['name']}" if res.get("success") else f"Domain {domain} NOT attached: {res.get('errors')}")
    else:
        print(f"Domain {domain}: the token cannot read its zone; attach it in the dashboard.")
    off = call(token, "POST", f"/accounts/{account}/workers/scripts/{cfg['name']}/subdomain", {"enabled": False})
    print("workers.dev address off" if off.get("success") else f"workers.dev not changed ({(off.get('errors') or [{}])[0].get('message')})")
    if cfg.get("crons"):
        sched = call(token, "PUT", f"/accounts/{account}/workers/scripts/{cfg['name']}/schedules", [{"cron": c} for c in cfg["crons"]])
        print(f"Cron schedules set: {', '.join(cfg['crons'])}" if sched.get("success") else f"Cron schedules NOT set: {sched.get('errors')}")


if __name__ == "__main__":
    main()
