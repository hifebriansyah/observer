#!/usr/bin/env node
// Read-only API on a local copy of the D1 database, for when Cloudflare's database cannot be used (the free plan's daily limits).
//   node cc/tools/local_api.mjs [cc/backups/cc.sqlite]          then start dev_server.py with CC_LOCAL_API=http://127.0.0.1:8789
// Runs the real worker/cc.js code (devices() and behavior()) on node:sqlite, so the dashboard and the brain rot page show
// the copy exactly as prod would. Only GET /api/devices and /api/behavior: commands, rename, remove and install codes
// answer 503, and the PCs keep reporting to cc.situs.id, so the copy does not grow. Listens on 127.0.0.1 only.
// Make the copy:  python3 cc/tools/backup_db.py  (export from D1 to cc/backups/, loaded into cc/backups/cc.sqlite).
import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const CC = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const FILE = path.resolve(process.argv[2] || path.join(CC, "backups", "cc.sqlite"));
const PORT = Number(process.env.CC_LOCAL_API_PORT || 8789);
if (!fs.existsSync(FILE)) { console.error(`No database copy at ${FILE}: run  python3 cc/tools/backup_db.py  first`); process.exit(1); }

const cfg = JSON.parse(fs.readFileSync(path.join(CC, "worker", "cc.jsonc"), "utf8").split("\n").filter((l) => !l.trim().startsWith("//")).join("\n"));
const OWNER = cfg.vars.OWNER_EMAILS.split(",")[0].trim();

const sq = new DatabaseSync(FILE);
// The copy may predate columns the Worker code now uses: add them the way tools/setup_db.py does on D1.
const cols = new Set(sq.prepare("PRAGMA table_info(devices)").all().map((c) => c.name));
if (!cols.has("act_id")) {
  for (const c of ["act_id", "act_seen", "rbx_id", "rbx_seen"]) sq.exec(`ALTER TABLE devices ADD COLUMN ${c} INTEGER`);
  sq.exec(`UPDATE devices SET
    act_id = (SELECT MAX(id) FROM activity WHERE device = devices.id),
    act_seen = (SELECT last_seen FROM activity WHERE id = (SELECT MAX(id) FROM activity WHERE device = devices.id)),
    rbx_id = (SELECT MAX(id) FROM roblox_history WHERE device = devices.id),
    rbx_seen = (SELECT last_seen FROM roblox_history WHERE id = (SELECT MAX(id) FROM roblox_history WHERE device = devices.id))`);
  console.log("Added the running-stretch columns to the copy");
}

if (!cols.has("checkin")) sq.exec("ALTER TABLE devices ADD COLUMN checkin INTEGER NOT NULL DEFAULT 0");
sq.exec(`CREATE TABLE IF NOT EXISTS checkins (device TEXT NOT NULL, day TEXT NOT NULL, ts INTEGER NOT NULL, status TEXT NOT NULL,
  chips TEXT NOT NULL DEFAULT '', mood INTEGER, school TEXT NOT NULL DEFAULT '', PRIMARY KEY (device, ts))`);

sq.exec(`CREATE TABLE IF NOT EXISTS youtube_videos (video_id TEXT PRIMARY KEY, channel TEXT NOT NULL DEFAULT '',
  channel_url TEXT NOT NULL DEFAULT '', fetched INTEGER NOT NULL)`);
sq.exec("CREATE INDEX IF NOT EXISTS activity_device_seen ON activity(device, last_seen)");

// A D1-shaped wrapper: prepare().bind().all()/first()/run() and batch().
const run = (s) => {
  const p = sq.prepare(s.sql);
  return /^\s*(SELECT|WITH|PRAGMA)/i.test(s.sql) ? p.all(...s.args) : p.run(...s.args);
};
const DB = {
  prepare(sql) {
    const s = { sql, args: [], bind(...a) { s.args = a.map((x) => (x === undefined ? null : x)); return s; },
      async all() { return { results: run(s) }; }, async first() { return run(s)[0] ?? null; },
      async run() { return { meta: { changes: Number(run(s).changes ?? 0) } }; } };
    return s;
  },
  async batch(list) {
    return list.map((s) => { const r = run(s); return Array.isArray(r) ? { results: r } : { results: [], meta: { changes: Number(r.changes) } }; });
  },
};

// The Worker module, with its bundled text files left empty (only the two API functions are used).
const src = fs.readFileSync(path.join(CC, "worker", "cc.js"), "utf8").replace(/^import (\w+) from .*$/gm, 'const $1 = "";')
  + "\nexport { devices, behavior };";
const W = await import(`data:text/javascript;base64,${Buffer.from(src).toString("base64")}`);
const env = { DB };
const user = { email: OWNER, name: OWNER, picture: null };

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${PORT}`);
  let out;
  try {
    if (req.method === "GET" && url.pathname === "/api/devices") out = await W.devices(env, url, user);
    else if (req.method === "GET" && url.pathname === "/api/behavior") out = await W.behavior(env, url, user);
    else out = new Response(JSON.stringify({ error: "Read-only local copy: commands and changes are off until Cloudflare's database is back." }), { status: 503 });
  } catch (e) {
    console.error(e);
    out = new Response(JSON.stringify({ error: "local copy: " + e.message }), { status: 500 });
  }
  const body = Buffer.from(await out.arrayBuffer());
  res.writeHead(out.status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", "Content-Length": body.length });
  res.end(body);
}).listen(PORT, "127.0.0.1", () => console.log(`cc local API: http://127.0.0.1:${PORT}/api/  (read-only copy ${path.relative(process.cwd(), FILE)}, as ${OWNER})`));
