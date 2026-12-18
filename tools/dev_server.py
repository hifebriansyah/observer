#!/usr/bin/env python3
"""Local dev for the dashboard, on live data from prod. Stdlib only, no Node, no wrangler.
    python3 cc/tools/dev_server.py            then open http://localhost/for-fun/cc/ (Apache, see .htaccess) or http://localhost:8788/
Serves web/ (index.html, app.js, style.css, behavior.html, behavior.js, rules.js, flags.html, flags.js, add.html, add.js, shell.js) straight from disk (edit, reload, see it) and passes /api/* to
https://cc.situs.id, so the devices, commands and install codes are the real ones: a command sent here really runs on that PC.
It signs you in to prod with a one-hour situs.id session it makes itself from SITUS_SESSION_SECRET (auth/.env), for the
first address in OWNER_EMAILS. That session is as strong as your Google sign-in, so the server listens on 127.0.0.1 only.
Worker changes (worker/cc.js) are not tried here: they run only after  python3 cc/tools/deploy_worker.py .
With CC_LOCAL_API=http://127.0.0.1:8789 the /api/* calls go to tools/local_api.mjs instead: a read-only local copy of the
database (for when D1's daily limits have run out). Commands and changes are refused there.
"""
import base64
import hashlib
import hmac
import json
import os
import sys
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

CC = Path(__file__).resolve().parent.parent
PROD = "https://cc.situs.id"
PORT = int(os.environ.get("CC_DEV_PORT", "8788"))
LOCAL_API = os.environ.get("CC_LOCAL_API", "").rstrip("/")   # e.g. http://127.0.0.1:8789 (tools/local_api.mjs)
FILES = {"/": ("index.html", "text/html; charset=utf-8"),
         "/index.html": ("index.html", "text/html; charset=utf-8"),  # Apache asks for this one (DirectoryIndex)
         "/app.js": ("app.js", "text/javascript; charset=utf-8"),
         "/style.css": ("style.css", "text/css; charset=utf-8"),
         "/behavior": ("behavior.html", "text/html; charset=utf-8"),
         "/behavior.js": ("behavior.js", "text/javascript; charset=utf-8"),
         "/rules.js": ("rules.js", "text/javascript; charset=utf-8"),
         "/flags": ("flags.html", "text/html; charset=utf-8"),
         "/flags.js": ("flags.js", "text/javascript; charset=utf-8"),
         "/limits": ("limits.html", "text/html; charset=utf-8"),
         "/limits.js": ("limits.js", "text/javascript; charset=utf-8"),
         "/achievements": ("achievements.html", "text/html; charset=utf-8"),
         "/achievements.js": ("achievements.js", "text/javascript; charset=utf-8"),
         "/medal": ("medal.html", "text/html; charset=utf-8"),
         "/reward": ("reward.html", "text/html; charset=utf-8"),
         "/pc-progress.js": ("pc-progress.js", "text/javascript; charset=utf-8"),
         "/simulator": ("simulator.html", "text/html; charset=utf-8"),
         "/simulator.js": ("simulator.js", "text/javascript; charset=utf-8"),
         "/add": ("add.html", "text/html; charset=utf-8"),
         "/add.js": ("add.js", "text/javascript; charset=utf-8"),
         "/shell.js": ("shell.js", "text/javascript; charset=utf-8"),
         "/favicon.svg": ("favicon.svg", "image/svg+xml; charset=utf-8"),
         "/favicon.ico": ("icon-192.png", "image/png"),
         "/icon-192.png": ("icon-192.png", "image/png"),
         "/icon-512.png": ("icon-512.png", "image/png"),
         "/apple-touch-icon.png": ("apple-touch-icon.png", "image/png"),
         "/manifest.webmanifest": ("manifest.webmanifest", "application/manifest+json; charset=utf-8")}


def load_env():
    for f in (CC / ".env", CC.parent / ".env", CC.parent / "auth" / ".env"):
        if f.exists():
            for line in f.read_text(encoding="utf-8").splitlines():
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.strip().strip("\"'"))


def owner_email():
    text = (CC / "worker" / "cc.jsonc").read_text(encoding="utf-8")
    cfg = json.loads("\n".join(l for l in text.splitlines() if not l.strip().startswith("//")))
    return cfg["vars"]["OWNER_EMAILS"].split(",")[0].strip()


def b64url(data):
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


class Session:
    """A situs.id session cookie, same format as auth.situs.id; made again when it is close to expiring."""
    def __init__(self, secret, email):
        self.secret, self.email, self.value, self.exp = secret.encode(), email, "", 0

    def cookie(self):
        if self.exp - time.time() < 300:
            iat = int(time.time())
            self.exp = iat + 3600
            body = b64url(json.dumps({"sub": "local-dev", "email": self.email, "name": self.email, "picture": None,
                                      "iat": iat, "exp": self.exp}, separators=(",", ":")).encode())
            self.value = f"{body}.{b64url(hmac.new(self.secret, body.encode(), hashlib.sha256).digest())}"
        return f"situs_session={self.value}"


class Handler(BaseHTTPRequestHandler):
    session = None

    def do_GET(self):
        path = self.path.split("?", 1)[0]
        if path in FILES:
            name, ctype = FILES[path]
            return self.reply(200, ctype, (CC / "web" / name).read_bytes())
        if path.startswith("/avatars/") and path.endswith(".png"):
            name = path.split("/")[-1]
            fp = CC / "web" / "avatars" / name
            if fp.is_file():
                return self.reply(200, "image/png", fp.read_bytes())
        if path.startswith("/api/"):
            return self.proxy()
        self.reply(404, "application/json", b'{"error":"not found"}')

    def do_POST(self):
        if self.path.startswith("/api/"):
            return self.proxy()
        self.reply(404, "application/json", b'{"error":"not found"}')

    def proxy(self):
        length = int(self.headers.get("Content-Length") or 0)
        if length > 262144:
            return self.reply(413, "application/json", b'{"error":"body too large"}')
        body = self.rfile.read(length) if length else None
        headers = {"Cookie": self.session.cookie(), "User-Agent": "cc-dev/1.0", "Accept": "application/json"}
        if self.command == "POST":
            # Only JSON from this page goes on; prod checks the Origin, so the proxy says it is the dashboard.
            if not str(self.headers.get("Content-Type")).startswith("application/json"):
                return self.reply(403, "application/json", b'{"error":"bad content type"}')
            headers.update({"Content-Type": "application/json", "Origin": PROD})
        if LOCAL_API:
            headers = {"Accept": "application/json", "Content-Type": "application/json"}
        req = urllib.request.Request((LOCAL_API or PROD) + self.path, data=body, method=self.command, headers=headers)
        try:
            with urllib.request.urlopen(req, timeout=30) as res:
                status, ctype, data = res.status, res.headers.get("Content-Type", "application/json"), res.read()
        except urllib.error.HTTPError as e:
            status, ctype, data = e.code, e.headers.get("Content-Type", "application/json"), e.read()
        except urllib.error.URLError as e:
            status, ctype, data = 502, "application/json", json.dumps({"error": f"prod unreachable: {e.reason}"}).encode()
        self.reply(status, ctype, data)

    def reply(self, status, ctype, data):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)

    def log_message(self, fmt, *args):
        sys.stderr.write(f"{self.command} {self.path.split('?', 1)[0]} {args[1] if len(args) > 1 else ''}\n")


def main():
    load_env()
    secret = os.environ.get("SITUS_SESSION_SECRET")
    if not secret:
        sys.exit("SITUS_SESSION_SECRET is missing (auth/.env)")
    Handler.session = Session(secret, owner_email())
    server = ThreadingHTTPServer(("127.0.0.1", PORT), Handler)
    print(f"cc dev: http://localhost:{PORT}/  (web/ from disk, /api from {LOCAL_API + ' (local copy)' if LOCAL_API else PROD}, signed in as {Handler.session.email})")
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
