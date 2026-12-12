// cc.situs.id: the command center. Windows PCs run an agent (agents/cc-agent.ps1) that pings here every 10 seconds and
// syncs fully every minute (syncV2);
// the owner watches and controls them from the dashboard (web/).
//
//   GET  /                       dashboard            owner (situs.id Google sign-in + OWNER_EMAILS); else to the sign-in page
//   GET  /app.js, /style.css, /shell.js   dashboard files (shell.js: the sidebar on every page)   owner
//   GET  /behavior               "Am I brain rot?" page (behavior.js scores one PC's activity in the browser)   owner
//   GET  /flags                  the category rules (rules.js): sites, apps and words per category, and a title checker   owner
//   GET  /add, /add.js           Add device page: pick a platform, get a one-time install command   owner
//   GET  /api/devices            all devices          owner
//   GET  /api/behavior?device=&days=   one PC's activity and tracks over the last 1-30 days (default: latest PC, 7)   owner
//   POST /api/command            {device, action, arg}            owner; queue close | kill | open | media
//   POST /api/rename             {id, name}                       owner
//   POST /api/delete             {id}                             owner
//   POST /api/install-code       -> {code, expires, command, me}  owner; one-time code for /i/<code>
//   POST /api/checkin-setting    {device, on}                     owner; turn the morning check-in window on that PC on or off
//   GET  /i/<code>               installer with the agent key     anyone with a valid unused code (10 minutes, once)
//   GET  /agent/cc-agent.ps1, /agent/wsl-status.sh                public (no secrets in them)
//   POST /api/sync               agent: report + results + check-ins in, commands + check-in setting out   Authorization: Bearer AGENT_KEY
//
// Owner POSTs must come from https://cc.situs.id with a JSON body, so another site cannot send commands in the owner's name.
// Commands are fixed actions only; "open" accepts only an app id from that PC's own Start menu list.
import PAGE from "./index.html";
import APP_JS from "./app.js.txt";
import BEHAVIOR_PAGE from "./behavior.html";
import BEHAVIOR_JS from "./behavior.js.txt";
import RULES_JS from "./rules.js.txt";
import FLAGS_PAGE from "./flags.html";
import FLAGS_JS from "./flags.js.txt";
import ADD_PAGE from "./add.html";
import ADD_JS from "./add.js.txt";
import SHELL_JS from "./shell.js.txt";
import STYLE from "./style.css.txt";
import AGENT from "./cc-agent.ps1.txt";
import WSL_STATUS from "./wsl-status.sh.txt";

const ORIGIN = "https://cc.situs.id";
const AGENT_VERSION = /\$AgentVersion = '([^']+)'/.exec(AGENT)?.[1] ?? "";  // agents running another version update themselves
const LOGIN = `https://auth.situs.id/login?return=${encodeURIComponent(ORIGIN + "/")}`;
const SESSION = "situs_session";
const SYNC_SECONDS = 10;         // how often agents sync (from win-3.2: how often they look, and send a light ping)
const FULL_SECONDS = 60;         // from win-3.2: the full report and the minute's runs (stretches, tracks, Roblox) this often
const ONLINE_SECONDS = 90;       // "online" = synced within this window (a full sync comes every minute)
const LIVE_KEYS = ["focus", "media", "apps", "screen", "roblox"]; // the report's live part, sent by win-3.2 only when it changes
const HISTORY_EVERY = 60;        // one history row a minute per device
const KEEP_SECONDS = 86400;      // history and commands are kept 24 hours
const ROBLOX_SESSION_GAP = 300;  // the same game reported again within 5 minutes is one session
const ACTIVITY_GAP = 120;        // the same app/tab/game reported again within 2 minutes is one stretch
const BACKLOG_MAX = 100;         // offline runs (and tracks) taken per sync; a batch is one D1 query however many statements it has
const BACKLOG_DAYS = 7;          // older offline runs are dropped
const ACTIVITY_SHOWN = 60;       // stretches per device the dashboard receives (enough for 8 apps and 8 browser tabs)
const MEDIA_SHOWN = 15;          // tracks per device the dashboard receives
const BEHAVIOR_MAX_DAYS = 30;    // the brain rot page looks back at most this far
const BEHAVIOR_MAX_ROWS = 50000; // activity stretches it receives at most
const COMMAND_TIMEOUT = 120;
const CODE_SECONDS = 600;
const MAX_BODY = 262144;
// The morning check-in's achievement chips (the agent's window and the Report page use the same keys).
const CHECKIN_CHIPS = ["learned", "helped", "chore", "homework", "practised"];
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const MEDIA = { playpause: "Play/pause", next: "Next track", previous: "Previous track" };
const ID_RE = /^[A-Za-z0-9_-]{8,64}$/;
const PROC_RE = /^[A-Za-z0-9 ._()+-]{1,100}$/;
const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"; // no 0/O, 1/I

const enc = new TextEncoder();
const now = () => Math.floor(Date.now() / 1000);

// ---- the shared situs.id session (same format as auth.situs.id: base64url(payload) "." base64url(HMAC-SHA256))
const unb64url = (s) => Uint8Array.from(atob(String(s).replace(/-/g, "+").replace(/_/g, "/").padEnd(Math.ceil(String(s).length / 4) * 4, "=")), (c) => c.charCodeAt(0));
async function verifySession(value, secret) {
  try {
    const [body, sig] = String(value).split(".");
    if (!body || !sig || !secret) return null;
    const key = await crypto.subtle.importKey("raw", enc.encode(secret), { name: "HMAC", hash: "SHA-256" }, false, ["verify"]);
    if (!(await crypto.subtle.verify("HMAC", key, unb64url(sig), enc.encode(body)))) return null;
    const p = JSON.parse(new TextDecoder().decode(unb64url(body)));
    return p.exp * 1000 > Date.now() && p.email ? p : null;
  } catch { return null; }
}
const cookieValue = (header, name) => (header ?? "").split(/;\s*/).map((c) => c.split(/=(.*)/s)).find(([k]) => k === name)?.[1] ?? "";

async function whoIs(request, env) {
  const user = await verifySession(cookieValue(request.headers.get("Cookie"), SESSION), env.SESSION_SECRET);
  if (!user) return { user: null, owner: false };
  const owners = String(env.OWNER_EMAILS || "").toLowerCase().split(",").map((s) => s.trim()).filter(Boolean);
  return { user, owner: owners.includes(String(user.email).toLowerCase()) };
}

async function sameSecret(given, secret) {
  if (!given || !secret) return false;
  const [a, b] = await Promise.all([given, secret].map((s) => crypto.subtle.digest("SHA-256", enc.encode(s))));
  return crypto.subtle.timingSafeEqual(a, b);
}

// ---- responses
const SECURITY = {
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "same-origin",
  "Cache-Control": "no-store",
};
const CSP = "default-src 'self'; script-src 'self' https://unpkg.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; " +
  "font-src https://fonts.gstatic.com; img-src 'self' data:; " +
  "connect-src 'self' https://auth.situs.id; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { ...SECURITY, "Content-Type": "application/json; charset=utf-8" } });
const text = (body, type, status = 200, extra = {}) => new Response(body, { status, headers: { ...SECURITY, "Content-Type": type, ...extra } });

async function readJson(request, max = MAX_BODY) {
  const raw = await request.text();
  if (raw.length > max) throw Object.assign(new Error("body too large"), { status: 413 });
  try {
    const v = JSON.parse(raw.replace(/^﻿/, ""));
    if (v && typeof v === "object") return v;
  } catch {}
  throw Object.assign(new Error("invalid json"), { status: 400 });
}

const limited = async (env, key) => env.LIMITER ? !(await env.LIMITER.limit({ key })).success : false;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const path = url.pathname;
    const method = request.method;
    // Plain http:// carries the install code, the installer (with the agent key) and the session in the clear: always https.
    if (url.protocol === "http:") {
      url.protocol = "https:";
      return method === "GET" || method === "HEAD" ? Response.redirect(url.href, 301) : json({ error: "use https" }, 400);
    }
    try {
      // ---- agents
      if (path === "/api/sync" && method === "POST") return await sync(request, env, ctx);
      if (path === "/agent/cc-agent.ps1" && method === "GET") return text(AGENT, "text/plain; charset=utf-8");
      if (path === "/agent/wsl-status.sh" && method === "GET") return text(WSL_STATUS, "text/plain; charset=utf-8");
      if (path.startsWith("/i/") && method === "GET") return await installByCode(request, env, path.slice(3));

      // ---- owner
      const who = await whoIs(request, env);
      const page = { "/": PAGE, "/behavior": BEHAVIOR_PAGE, "/flags": FLAGS_PAGE, "/add": ADD_PAGE }[path];
      if (page && method === "GET") {
        if (!who.user) return Response.redirect(path === "/" ? LOGIN : `https://auth.situs.id/login?return=${encodeURIComponent(ORIGIN + path)}`, 302);
        if (!who.owner) return text(forbiddenPage(who.user.email), "text/html; charset=utf-8", 403, { "Content-Security-Policy": CSP });
        return text(page, "text/html; charset=utf-8", 200, { "Content-Security-Policy": CSP });
      }
      if (!who.owner) return json({ error: who.user ? "not allowed" : "sign in first" }, who.user ? 403 : 401);
      if (method === "GET") {
        if (path === "/app.js") return text(APP_JS, "text/javascript; charset=utf-8");
        if (path === "/style.css") return text(STYLE, "text/css; charset=utf-8");
        if (path === "/behavior.js") return text(BEHAVIOR_JS, "text/javascript; charset=utf-8");
        if (path === "/rules.js") return text(RULES_JS, "text/javascript; charset=utf-8");
        if (path === "/flags.js") return text(FLAGS_JS, "text/javascript; charset=utf-8");
        if (path === "/add.js") return text(ADD_JS, "text/javascript; charset=utf-8");
        if (path === "/shell.js") return text(SHELL_JS, "text/javascript; charset=utf-8");
        if (path === "/api/devices") return await devices(env, url, who.user);
        if (path === "/api/behavior") return await behavior(env, url, who.user);
      }
      if (method === "POST" && path.startsWith("/api/")) {
        // Only the dashboard itself may change things: right Origin and a JSON body (no cross-site form posts).
        if (request.headers.get("Origin") !== ORIGIN || !String(request.headers.get("Content-Type")).startsWith("application/json")) {
          return json({ error: "bad origin" }, 403);
        }
        const body = await readJson(request, 8192);
        if (path === "/api/command") return await command(env, body, who.user);
        if (path === "/api/rename") return await rename(env, body);
        if (path === "/api/delete") return await remove(env, body);
        if (path === "/api/install-code") return await newInstallCode(env, who.user);
        if (path === "/api/checkin-setting") return await checkinSetting(env, body);
      }
      return json({ error: "not found" }, 404);
    } catch (e) {
      if (e.status) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "server error" }, 500);
    }
  },
};

function forbiddenPage(email) {
  const safe = String(email).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
  return `<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Command Center</title>
<body style="background:#0d1117;color:#e6edf3;font-family:system-ui;display:grid;place-items:center;height:100vh;margin:0">
<div style="text-align:center"><h1 style="font-size:18px">Not allowed</h1><p style="color:#8b949e">${safe} cannot open this page.</p>
<p><a style="color:#58a6ff" href="https://auth.situs.id/login?return=${encodeURIComponent(ORIGIN + "/")}">Sign in with another account</a></p></div></body>`;
}

// ---- agent sync: report and command results in, pending commands out
const dev = (col) => `(SELECT ${col} FROM devices WHERE id = ?1)`;
/** The two statements that keep the activity stretches for one report of `a` at time `at`: end the running stretch when this
 * is something else or comes after a gap, and start a new one then. The device row (act_id, act_seen) is the running stretch.
 * offline: a report from the agent's backlog, written only when it is newer than the running stretch, so a chunk sent again
 * (its reply was lost) is not written twice. */
function activityStmts(db, id, at, a, offline) {
  const same = `app = ?3 AND detail = ?4 AND place_id = ?5 AND url = ?7`;
  const newer = offline ? ` AND ?2 > COALESCE(${dev("act_seen")}, 0)` : "";
  return [
    db.prepare(`UPDATE activity SET last_seen = ${dev("act_seen")}
        WHERE id = ${dev("act_id")} AND last_seen < ${dev("act_seen")} AND NOT (${same} AND ${dev("act_seen")} >= ?2 - ?6)${newer}`)
      .bind(id, at, a.app, a.detail, a.place, ACTIVITY_GAP, a.url),
    db.prepare(`INSERT INTO activity (device, app, detail, place_id, url, started, last_seen)
        SELECT ?1, ?3, ?4, ?5, ?7, ?2, ?2 WHERE NOT EXISTS (SELECT 1 FROM activity a, devices d
          WHERE d.id = ?1 AND a.id = d.act_id AND a.${same.replace(/ AND /g, " AND a.")} AND d.act_seen >= ?2 - ?6)${newer}`)
      .bind(id, at, a.app, a.detail, a.place, ACTIVITY_GAP, a.url),
  ];
}
/** A media_history row when a different track starts playing: skipped when the device's newest row is the same title, artist and
 * app, or is not older than this one (an offline chunk sent again). It reads only that newest row, through the (device, ts) index:
 * an OR around the index condition once made every track read the device's whole history (4 million rows a day). */
function trackStmt(db, id, at, title, artist, app) {
  return db.prepare(`INSERT INTO media_history (device, ts, title, artist, app)
      SELECT ?1, ?2, ?3, ?4, ?5 WHERE NOT EXISTS (
        SELECT 1 FROM (SELECT ts, title, artist, app FROM media_history WHERE device = ?1 ORDER BY ts DESC LIMIT 1) m
        WHERE m.ts >= ?2 OR (m.title = ?3 AND m.artist = ?4 AND m.app = ?5))`)
    .bind(id, at, String(title).trim().slice(0, 200), String(artist ?? "").trim().slice(0, 200), String(app ?? "").trim().slice(0, 100));
}
/** Command results and morning check-ins from the agent (both protocols). */
function inboxStmts(db, id, t, body) {
  const stmts = [];
  for (const r of Array.isArray(body.results) ? body.results : []) {
    if (!r || !Number.isInteger(Number(r.id))) continue;
    stmts.push(db.prepare("UPDATE commands SET status = ?, result = ?, done_at = ? WHERE id = ? AND device = ? AND status = 'sent'")
      .bind(r.ok ? "done" : "failed", String(r.message ?? "").slice(0, 300), t, Number(r.id), id));
  }

  // Morning check-ins the agent has not had confirmed yet (answers and skips, oldest first). Sent again until a sync succeeds,
  // so the same (device, ts) is ignored the second time. Its own clock: only plausible times are kept.
  for (const c of (Array.isArray(body.checkins) ? body.checkins : []).slice(0, 50)) {
    const ts = Number(c?.ts), day = String(c?.day ?? ""), status = c?.status === "done" ? "done" : c?.status === "skipped" ? "skipped" : "";
    if (!status || !DAY_RE.test(day) || !Number.isInteger(ts) || ts < t - 30 * 86400 || ts > t + 3600) continue;
    const chips = status === "done" ? (Array.isArray(c.chips) ? c.chips : []).map(String).filter((k) => CHECKIN_CHIPS.includes(k)) : [];
    const mood = status === "done" && Number.isInteger(Number(c.mood)) && c.mood >= 1 && c.mood <= 5 ? Number(c.mood) : null;
    const school = status === "done" ? String(c.school ?? "").trim().slice(0, 500) : "";
    stmts.push(db.prepare("INSERT OR IGNORE INTO checkins (device, day, ts, status, chips, mood, school) VALUES (?, ?, ?, ?, ?, ?, ?)")
      .bind(id, day, ts, status, [...new Set(chips)].join(","), mood, school));
  }
  return stmts;
}
async function sync(request, env, ctx) {
  const ip = request.headers.get("CF-Connecting-IP") || "";
  const auth = request.headers.get("Authorization") || "";
  if (!(await sameSecret(auth.replace(/^Bearer\s+/i, ""), env.AGENT_KEY))) {
    await limited(env, `agent:${ip}`);
    return json({ error: "bad key" }, 401);
  }
  const body = await readJson(request);
  const id = String(body.id ?? "");
  if (!ID_RE.test(id)) return json({ error: "invalid id" }, 400);
  const t = now();
  const db = env.DB;
  const stmts = [];
  let robloxAt = -1, robloxPlace = "", videoAt = -1, videoId = "";

  if (body.v === 2) return await syncV2(env, ctx, body, id, t, ip);
  stmts.push(...inboxStmts(db, id, t, body));

  // The offline backlog: what was in front while syncs failed (runs of the same thing, oldest first) and the tracks that started,
  // sent in chunks of up to BACKLOG_MAX once the agent is back. Replayed at their own times through the same statements as a live
  // report, so the stretches come out as if every report had arrived. Times are the agent's clock, moved by its offset from ours.
  const bl = body.backlog && typeof body.backlog === "object" ? body.backlog : null;
  const backlogPlaces = new Set(), backlogVideos = new Set();
  if (bl) {
    const skew = Number.isInteger(body.now) && Math.abs(t - body.now) < 86400 ? t - body.now : 0;
    const lo = t - BACKLOG_DAYS * 86400;
    const at = (v) => { const x = Number(v); return Number.isInteger(x) && x + skew >= lo && x + skew <= t ? x + skew : null; };
    for (const r of (Array.isArray(bl.tracks) ? bl.tracks : []).slice(0, BACKLOG_MAX)) {
      const ts = at(r?.ts);
      if (ts !== null && typeof r.title === "string" && r.title.trim()) stmts.push(trackStmt(db, id, ts, r.title, r.artist, r.app));
    }
    for (const r of (Array.isArray(bl.acts) ? bl.acts : []).slice(0, BACKLOG_MAX)) {
      const from = at(r?.from), to = at(r?.to);
      if (from === null || to === null || to < from) continue;
      const a = activityOf({ focus: { app: r.app, title: r.title, url: r.url }, roblox: { place_id: r.place } });
      if (!a) continue;
      stmts.push(...activityStmts(db, id, from, a, true));
      stmts.push(db.prepare(`UPDATE devices SET act_id = (SELECT MAX(id) FROM activity WHERE device = ?1), act_seen = ?2
          WHERE id = ?1 AND COALESCE(act_seen, 0) < ?2`).bind(id, to));
      if (a.place) backlogPlaces.add(a.place);
      if (videoIdOf(a.url)) backlogVideos.add(videoIdOf(a.url));
    }
  }

  const report = body.report && typeof body.report === "object" ? body.report : null;
  if (report) {
    const name = String(report.name || report.hostname || id).trim().slice(0, 64) || id;
    const startApps = Array.isArray(body.start_apps)
      ? JSON.stringify(body.start_apps.filter((a) => a && typeof a.id === "string" && typeof a.name === "string").slice(0, 2000)
          .map((a) => ({ id: a.id.slice(0, 300), name: a.name.slice(0, 200) })))
      : null;
    // Writes are what the free plan counts (100,000 rows a day), so a report that changes nothing but "still the same thing in front"
    // writes only the device row: the running activity stretch and Roblox session keep their latest time there (act_seen, rbx_seen),
    // and their own row gets its last_seen once, when the stretch ends. Readers take the time of the running one from the device row.
    // The statements below read the device row as it was before this report, so the device upsert comes last.
    // One history row a minute (the newest history row is the clock, through the (device, ts) index).
    const memPct = report.mem?.total > 0 ? Math.round(1000 * report.mem.used / report.mem.total) / 10 : null;
    const gpuTemps = (Array.isArray(report.gpus) ? report.gpus : []).map((g) => g?.temp).filter((v) => typeof v === "number");
    stmts.push(db.prepare(`INSERT INTO history (device, ts, cpu, mem, temp, gpu_temp)
        SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE NOT EXISTS (SELECT 1 FROM history WHERE device = ?1 AND ts > ?2 - ?7)`)
      .bind(id, t, num(report.cpu), memPct, mainTemp(report), gpuTemps.length ? Math.max(...gpuTemps) : null, HISTORY_EVERY - 5));
    // Media history: a row when a different track starts playing (same title, artist and app as the last row is skipped).
    const m = report.media;
    if (m && m.playing === true && typeof m.title === "string" && m.title.trim()) stmts.push(trackStmt(db, id, t, m.title, m.artist, m.app));
    // Roblox: one row per play session (same game, gaps under 5 minutes).
    const rb = report.roblox;
    const hasRb = !!(rb && /^\d{1,15}$/.test(String(rb.place_id ?? "")));
    if (hasRb) {
      const place = String(rb.place_id);
      // A different game, or a gap: the session that ran until now gets its end time.
      stmts.push(db.prepare(`UPDATE roblox_history SET last_seen = ${dev("rbx_seen")}
          WHERE id = ${dev("rbx_id")} AND last_seen < ${dev("rbx_seen")} AND NOT (place_id = ?3 AND ${dev("rbx_seen")} >= ?2 - ?4)`)
        .bind(id, t, place, ROBLOX_SESSION_GAP));
      robloxAt = stmts.length;
      stmts.push(db.prepare(`INSERT INTO roblox_history (device, place_id, started, last_seen)
          SELECT ?1, ?3, ?2, ?2 WHERE NOT EXISTS (SELECT 1 FROM roblox_history h, devices d
            WHERE d.id = ?1 AND h.id = d.rbx_id AND h.place_id = ?3 AND d.rbx_seen >= ?2 - ?4)`)
        .bind(id, t, place, ROBLOX_SESSION_GAP));
      robloxPlace = place;
    }
    // Activity: what is in front. Browsers keep the tab title, Roblox the game; other apps keep only the app name.
    const a = activityOf(report);
    if (a) {
      stmts.push(...activityStmts(db, id, t, a, false));
      if (videoIdOf(a.url)) { videoAt = stmts.length - 1; videoId = videoIdOf(a.url); }
    }
    // The device row: the report, and the running stretch and session (the newest row of each, seen now).
    const ACT = "(SELECT MAX(id) FROM activity WHERE device = ?1)", RBX = "(SELECT MAX(id) FROM roblox_history WHERE device = ?1)";
    stmts.push(db.prepare(`INSERT INTO devices (id, name, first_seen, last_seen, remote_ip, report, start_apps, act_id, act_seen, rbx_id, rbx_seen)
        VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6, CASE WHEN ?7 THEN ${ACT} END, CASE WHEN ?7 THEN ?3 END, CASE WHEN ?8 THEN ${RBX} END, CASE WHEN ?8 THEN ?3 END)
        ON CONFLICT(id) DO UPDATE SET last_seen = ?3, remote_ip = ?4, report = ?5, start_apps = COALESCE(?6, start_apps),
          act_id = CASE WHEN ?7 THEN ${ACT} ELSE act_id END, act_seen = CASE WHEN ?7 THEN ?3 ELSE act_seen END,
          rbx_id = CASE WHEN ?8 THEN ${RBX} ELSE rbx_id END, rbx_seen = CASE WHEN ?8 THEN ?3 ELSE rbx_seen END`)
      .bind(id, name, t, ip, JSON.stringify(report), startApps, a ? 1 : 0, hasRb ? 1 : 0));
  } else {
    stmts.push(db.prepare("UPDATE devices SET last_seen = ? WHERE id = ?").bind(t, id));
  }

  stmts.push(expireStmt(db, t));
  // Hand out pending commands and mark them sent in the same batch (a batch runs as one transaction).
  stmts.push(db.prepare("SELECT id, action, arg FROM commands WHERE device = ? AND status = 'pending' ORDER BY id").bind(id));
  stmts.push(db.prepare("UPDATE commands SET status = 'sent', sent_at = ? WHERE device = ? AND status = 'pending'").bind(t, id));
  stmts.push(db.prepare("SELECT checkin FROM devices WHERE id = ?").bind(id));
  const results = await db.batch(stmts);
  const commands = results[results.length - 3].results.map((c) => ({ id: c.id, action: c.action, arg: c.arg }));
  const checkin = !!results[results.length - 1].results[0]?.checkin;

  // A new Roblox session started: look the game name up once (public Roblox API), without delaying the agent.
  if (robloxAt >= 0 && results[robloxAt].meta.changes) ctx.waitUntil(lookupGame(db, robloxPlace).catch((e) => console.error("roblox lookup", e)));
  for (const place of [...backlogPlaces].slice(0, 3)) ctx.waitUntil(lookupGame(db, place).catch((e) => console.error("roblox lookup", e)));
  // A new stretch on a YouTube video: look its channel up once (rules.js can sort a video by channel).
  const videos = new Set(backlogVideos);
  if (videoAt >= 0 && results[videoAt].meta.changes) videos.add(videoId);
  for (const vid of [...videos].slice(0, 10)) ctx.waitUntil(lookupVideo(db, vid).catch((e) => console.error("video lookup", e)));

  if (Math.random() < 0.01) ctx.waitUntil(cleanup(db, t));
  // checkins_ok: the check-ins in this request are stored, so the agent can forget them.
  return json({ commands, interval: SYNC_SECONDS, agent: AGENT_VERSION, checkin, checkins_ok: true, backlog_ok: !!bl });
}

/** History and commands older than KEEP_SECONDS, and expired install codes. */
const cleanup = (db, t) => db.batch([
  db.prepare("DELETE FROM history WHERE device IN (SELECT id FROM devices) AND ts < ?").bind(t - KEEP_SECONDS),
  db.prepare("DELETE FROM commands WHERE created < ?").bind(t - KEEP_SECONDS),
  db.prepare("DELETE FROM install_codes WHERE expires < ?").bind(t - KEEP_SECONDS),
]);

/** Sync from agent win-3.2 on (body.v = 2). The agent looks every SYNC_SECONDS and keeps what was in front, the tracks and the
 * Roblox sessions as runs (its backlog); D1 sees two kinds of request:
 * - a light ping every SYNC_SECONDS: only the live part of the report (LIVE_KEYS) when it changed, patched into the device row
 *   (1 row read, 1 written), else nothing but the look for pending commands (0 rows read when there are none);
 * - a full sync every FULL_SECONDS (more often while it catches up after an outage): the whole report, one history row, and the
 *   runs, written as finished rows. Only the stretch and session already running in D1 (read once, with the device row) can be
 *   continued or closed, so a Short watched inside one minute costs 3 rows written (row and two indexes) and no reads. */
async function syncV2(env, ctx, body, id, t, ip) {
  const db = env.DB;
  const stmts = inboxStmts(db, id, t, body);
  const pendingSql = "SELECT id, action, arg FROM commands WHERE device = ? AND status = 'pending' ORDER BY id";
  const report = body.report && typeof body.report === "object" ? body.report : null;

  if (!report) {
    const live = body.live && typeof body.live === "object" ? body.live : null;
    if (live) {
      const patch = Object.fromEntries(LIVE_KEYS.map((k) => [k, live[k] ?? null]));   // null: json_patch removes the key
      stmts.push(db.prepare("UPDATE devices SET report = json_patch(COALESCE(report, '{}'), ?2), last_seen = ?3, remote_ip = ?4 WHERE id = ?1")
        .bind(id, JSON.stringify(patch), t, ip));
    }
    stmts.push(db.prepare(pendingSql).bind(id));
    const res = await db.batch(stmts);
    const cmds = res[res.length - 1].results;
    if (cmds.length) {
      await db.prepare("UPDATE commands SET status = 'sent', sent_at = ? WHERE device = ? AND status = 'pending' AND id <= ?")
        .bind(t, id, cmds[cmds.length - 1].id).run();
    }
    return json({ commands: cmds.map((c) => ({ id: c.id, action: c.action, arg: c.arg })), interval: SYNC_SECONDS, full: FULL_SECONDS,
      agent: AGENT_VERSION, checkins_ok: true });
  }

  const pre = await db.prepare(`SELECT d.act_id, d.act_seen, d.rbx_id, d.rbx_seen, d.checkin,
      a.app, a.detail, a.place_id, a.url, a.last_seen AS act_last, h.place_id AS rbx_place, h.last_seen AS rbx_last, g.name AS rbx_game
      FROM devices d LEFT JOIN activity a ON a.id = d.act_id LEFT JOIN roblox_history h ON h.id = d.rbx_id
        LEFT JOIN roblox_games g ON g.place_id = h.place_id WHERE d.id = ?`).bind(id).first();

  // The runs, at our clock (the agent's moved by its offset from ours), oldest first.
  const bl = body.backlog && typeof body.backlog === "object" ? body.backlog : {};
  const skew = Number.isInteger(body.now) && Math.abs(t - body.now) < 86400 ? t - body.now : 0;
  const lo = t - BACKLOG_DAYS * 86400;
  const at = (v) => { const x = Number(v); return Number.isInteger(x) && x + skew >= lo && x + skew <= t ? x + skew : null; };
  const list = (k) => (Array.isArray(bl[k]) ? bl[k] : []).slice(0, BACKLOG_MAX);
  const places = new Set(), videos = new Set();

  for (const r of list("tracks")) {
    const ts = at(r?.ts);
    if (ts !== null && typeof r.title === "string" && r.title.trim()) stmts.push(trackStmt(db, id, ts, r.title, r.artist, r.app));
  }

  // Stretches. cur is the running one: the device row's (existing) or the newest of this sync.
  const sameAct = (x, y) => x.app === y.app && x.detail === y.detail && x.place === y.place && x.url === y.url;
  let cur = pre?.act_id != null && pre.app != null
    ? { a: { app: pre.app, detail: pre.detail, place: pre.place_id, url: pre.url }, seen: pre.act_seen ?? pre.act_last, last: pre.act_last, id: pre.act_id }
    : null;
  const actRow = (c, last) => db.prepare("INSERT INTO activity (device, app, detail, place_id, url, started, last_seen) VALUES (?, ?, ?, ?, ?, ?, ?)")
    .bind(id, c.a.app, c.a.detail, c.a.place, c.a.url, c.from, last);
  let actNew = false;
  const endAct = (c) => {
    if (!c) return;
    if (c.id != null) { if (c.seen > c.last) stmts.push(db.prepare("UPDATE activity SET last_seen = ? WHERE id = ?").bind(c.seen, c.id)); }
    else stmts.push(actRow(c, c.seen));
  };
  for (const r of list("acts")) {
    let from = at(r?.from), to = at(r?.to);
    if (from === null || to === null || to < from || (cur && to <= cur.seen)) continue;   // already written (a chunk sent again)
    const a = activityOf({ focus: { app: r.app, title: r.title, url: r.url }, roblox: { place_id: r.place } });
    if (!a) continue;
    if (cur && sameAct(cur.a, a) && from - cur.seen <= ACTIVITY_GAP) { cur.seen = to; continue; }
    if (cur) from = Math.max(from, cur.seen);
    endAct(cur);
    cur = { a, from, seen: to };
    if (videoIdOf(a.url)) videos.add(videoIdOf(a.url));
  }
  if (cur && cur.id == null) { stmts.push(actRow(cur, cur.from)); actNew = true; }   // the running one: its end time lives on the device row

  // Roblox sessions, the same way (a gap under ROBLOX_SESSION_GAP on the same game is one session).
  let rb = pre?.rbx_id != null && pre.rbx_place != null ? { place: pre.rbx_place, seen: pre.rbx_seen ?? pre.rbx_last, last: pre.rbx_last, id: pre.rbx_id } : null;
  const rbRow = (c, last) => db.prepare("INSERT INTO roblox_history (device, place_id, started, last_seen) VALUES (?, ?, ?, ?)").bind(id, c.place, c.from, last);
  let rbNew = false;
  for (const r of list("rbx")) {
    let from = at(r?.from), to = at(r?.to);
    const place = String(r?.place ?? "");
    if (from === null || to === null || to < from || !/^\d{1,15}$/.test(place) || (rb && to <= rb.seen)) continue;
    if (rb && rb.place === place && from - rb.seen <= ROBLOX_SESSION_GAP) { rb.seen = to; continue; }
    if (rb) {
      from = Math.max(from, rb.seen);
      if (rb.id != null) { if (rb.seen > rb.last) stmts.push(db.prepare("UPDATE roblox_history SET last_seen = ? WHERE id = ?").bind(rb.seen, rb.id)); }
      else stmts.push(rbRow(rb, rb.seen));
    }
    rb = { place, from, seen: to };
    places.add(place);
  }
  if (rb && rb.id == null) { stmts.push(rbRow(rb, rb.from)); rbNew = true; }
  // The running game still has no name (Roblox refused the first lookup, as it sometimes does to Cloudflare): ask again.
  if (rb && rb.id != null && !pre.rbx_game && rb.seen > t - 600) places.add(rb.place);

  const memPct = report.mem?.total > 0 ? Math.round(1000 * report.mem.used / report.mem.total) / 10 : null;
  const gpuTemps = (Array.isArray(report.gpus) ? report.gpus : []).map((g) => g?.temp).filter((v) => typeof v === "number");
  stmts.push(db.prepare(`INSERT INTO history (device, ts, cpu, mem, temp, gpu_temp)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE NOT EXISTS (SELECT 1 FROM history WHERE device = ?1 AND ts > ?2 - ?7)`)
    .bind(id, t, num(report.cpu), memPct, mainTemp(report), gpuTemps.length ? Math.max(...gpuTemps) : null, HISTORY_EVERY - 5));

  const name = String(report.name || report.hostname || id).trim().slice(0, 64) || id;
  const startApps = Array.isArray(body.start_apps)
    ? JSON.stringify(body.start_apps.filter((a) => a && typeof a.id === "string" && typeof a.name === "string").slice(0, 2000)
        .map((a) => ({ id: a.id.slice(0, 300), name: a.name.slice(0, 200) })))
    : null;
  stmts.push(db.prepare(`INSERT INTO devices (id, name, first_seen, last_seen, remote_ip, report, start_apps, act_id, act_seen, rbx_id, rbx_seen)
      VALUES (?1, ?2, ?3, ?3, ?4, ?5, ?6,
        CASE WHEN ?8 THEN (SELECT MAX(id) FROM activity WHERE device = ?1) ELSE ?7 END, ?9,
        CASE WHEN ?11 THEN (SELECT MAX(id) FROM roblox_history WHERE device = ?1) ELSE ?10 END, ?12)
      ON CONFLICT(id) DO UPDATE SET last_seen = ?3, remote_ip = ?4, report = ?5, start_apps = COALESCE(?6, start_apps),
        act_id = excluded.act_id, act_seen = excluded.act_seen, rbx_id = excluded.rbx_id, rbx_seen = excluded.rbx_seen`)
    .bind(id, name, t, ip, JSON.stringify(report), startApps,
      cur?.id ?? null, actNew ? 1 : 0, cur?.seen ?? null, rb?.id ?? null, rbNew ? 1 : 0, rb?.seen ?? null));

  stmts.push(expireStmt(db, t));
  stmts.push(db.prepare(pendingSql).bind(id));
  stmts.push(db.prepare("UPDATE commands SET status = 'sent', sent_at = ? WHERE device = ? AND status = 'pending'").bind(t, id));
  const results = await db.batch(stmts);
  const commands = results[results.length - 2].results.map((c) => ({ id: c.id, action: c.action, arg: c.arg }));

  for (const place of [...places].slice(0, 3)) ctx.waitUntil(lookupGame(db, place).catch((e) => console.error("roblox lookup", e)));
  for (const vid of [...videos].slice(0, 10)) ctx.waitUntil(lookupVideo(db, vid).catch((e) => console.error("video lookup", e)));
  if (Math.random() < 0.05) ctx.waitUntil(cleanup(db, t));
  return json({ commands, interval: SYNC_SECONDS, full: FULL_SECONDS, agent: AGENT_VERSION, checkin: !!pre?.checkin,
    checkins_ok: true, backlog_ok: true });
}

const BROWSERS = [[/chrome/i, "Chrome", /\s-\sGoogle Chrome$/i], [/edge/i, "Edge", /\s-\sMicrosoft.{0,2}Edge$/i], [/firefox/i, "Firefox", /\s[-—]\sMozilla Firefox$/i],
  [/brave/i, "Brave", /\s-\sBrave$/i], [/opera/i, "Opera", /\s-\sOpera$/i], [/vivaldi/i, "Vivaldi", /\s-\sVivaldi$/i]];
// Query parameters that only name the page (a video id), kept so the link opens that page. Every other parameter is dropped.
const KEEP_PARAMS = [[/^((www|m|music)\.)?youtube\.com$/i, /^\/watch\/?$/i, ["v"]], [/^((www|m|web)\.)?facebook\.com$/i, /^\/watch\/?$/i, ["v"]]];
/** The page address the agent read from the address bar: http(s) only, no login, no fragment, and no query string (search words
 * and tokens stay out) except a KEEP_PARAMS id that is only letters, digits, - and _. */
function cleanUrl(raw) {
  const v = String(raw ?? "").trim();
  if (!v || /\s/.test(v)) return "";
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(v) ? v : `https://${v}`);
    if (u.protocol !== "http:" && u.protocol !== "https:") return "";
    const keep = KEEP_PARAMS.find(([host, path]) => host.test(u.hostname) && path.test(u.pathname))?.[2] ?? [];
    const q = keep.map((k) => [k, u.searchParams.get(k) ?? ""]).filter(([, x]) => /^[\w-]{1,64}$/.test(x));
    return (u.origin + u.pathname + (q.length ? `?${new URLSearchParams(q)}` : "")).slice(0, 300);
  } catch { return ""; }
}
/** What is in front: {app, detail, place}. Tab title for browsers, the game for Roblox, the app name only for the rest. */
function activityOf(report) {
  const f = report.focus;
  const app = String(f?.app ?? "").trim().slice(0, 100);
  if (!app) return null;
  const title = String(f?.title ?? "").trim();
  if (/roblox/i.test(app)) {
    const place = /^\d{1,15}$/.test(String(report.roblox?.place_id ?? "")) ? String(report.roblox.place_id) : "";
    return { app: "Roblox", detail: "", place, url: "" };
  }
  const b = BROWSERS.find(([re]) => re.test(app));
  if (b) {
    const tab = title.replace(b[2], "").replace(/\sand \d+ more pages?(\s-\s(Personal|Work|Profile \d+))?$/i, "").replace(/\s-\s(Personal|Work|Profile \d+)$/i, "").trim();
    return { app: b[1], detail: tab.slice(0, 200), place: "", url: cleanUrl(f?.url) };
  }
  return { app, detail: "", place: "", url: "" };
}

/** The YouTube video id in a saved address: youtube.com/watch?v=<id> or youtube.com/shorts/<id>; "" for anything else. */
function videoIdOf(url) {
  const m = /^https:\/\/(?:(?:www|m)\.)?youtube\.com\/(?:watch\?v=|shorts\/)([\w-]{11})(?:$|[/?])/.exec(String(url ?? ""));
  return m ? m[1] : "";
}
/** Look a video's channel up once (YouTube's public oEmbed address, no key) and keep it in youtube_videos. A video YouTube has
 * no answer for (removed, private) is kept with no channel, so it is not asked about again. */
async function lookupVideo(db, vid) {
  if (await db.prepare("SELECT 1 FROM youtube_videos WHERE video_id = ?").bind(vid).first()) return;
  const r = await fetch(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${vid}`)}`);
  if (r.status >= 500 || r.status === 429) return;   // try again with the next report of it
  const o = r.ok ? await r.json().catch(() => null) : null;
  const channel = String(o?.author_name ?? "").trim().slice(0, 200);
  const curl = /^https:\/\/www\.youtube\.com\/[\w@%./-]{1,200}$/.test(String(o?.author_url ?? "")) ? o.author_url : "";
  await db.prepare("INSERT OR IGNORE INTO youtube_videos (video_id, channel, channel_url, fetched) VALUES (?, ?, ?, ?)").bind(vid, channel, curl, now()).run();
}
async function lookupGame(db, place) {
  if (await db.prepare("SELECT 1 FROM roblox_games WHERE place_id = ?").bind(place).first()) return;
  const get = async (u) => { const r = await fetch(u, { headers: { Accept: "application/json" } }); return r.ok ? r.json() : null; };
  const uni = await get(`https://apis.roblox.com/universes/v1/places/${place}/universe`);
  if (!uni?.universeId) return;
  const game = await get(`https://games.roblox.com/v1/games?universeIds=${uni.universeId}`);
  const name = String(game?.data?.[0]?.name ?? "").slice(0, 200);
  if (name) await db.prepare("INSERT OR REPLACE INTO roblox_games (place_id, name, fetched) VALUES (?, ?, ?)").bind(place, name, now()).run();
}

const num = (v) => (typeof v === "number" && isFinite(v) ? v : null);
/** Hottest thermal zone that is known to change; else the hottest of all. */
function mainTemp(r) {
  const zones = (Array.isArray(r.temps) ? r.temps : []).filter((z) => typeof z?.c === "number");
  if (!zones.length) return null;
  const live = zones.filter((z) => z.live);
  return Math.max(...(live.length ? live : zones).map((z) => z.c));
}
const expireStmt = (db, t) => db.prepare(`UPDATE commands SET status = 'failed', done_at = ?1, result = CASE status
    WHEN 'pending' THEN 'Timed out: the PC did not pick it up (offline or logged out?)' ELSE 'Timed out: the PC did not answer' END
  WHERE status IN ('pending', 'sent') AND created < ?2`).bind(t, t - COMMAND_TIMEOUT);

// ---- dashboard data
/** The running activity stretch or Roblox session keeps its latest time on the device row (see sync): put it on the row. */
function running(rows, id, seen) {
  for (const r of rows) if (r.id === id && seen > r.last_seen) r.last_seen = seen;
  return rows;
}
// D1's free plan allows 5 million row reads a day, and the dashboard polls every 5 seconds, so every query here goes through an
// index and reads only rows the page does not have yet: the page sends, per device, the newest activity id, track time, Roblox
// session id and history time it holds (?cur={"<id>":[act,med,rbx,hist]}), and gets back only rows from there on
// (the newest activity and Roblox rows again, since their last_seen moves). A device without a cursor gets its full lists.
function cursors(url) {
  let raw = {};
  try { raw = JSON.parse(url.searchParams.get("cur") || "{}"); } catch {}
  const out = {};
  if (raw && typeof raw === "object") {
    for (const [id, v] of Object.entries(raw).slice(0, 100)) {
      if (Array.isArray(v) && v.length === 4) out[id] = v.map((x) => Math.max(0, Math.floor(Number(x)) || 0));
    }
  }
  return out;
}
async function devices(env, url, user) {
  const db = env.DB;
  const t = now();
  const cur = cursors(url);
  const [, devs, cmds] = await db.batch([
    expireStmt(db, t),
    db.prepare("SELECT id, name, first_seen, last_seen, remote_ip, report, start_apps, act_id, act_seen, rbx_id, rbx_seen FROM devices ORDER BY name COLLATE NOCASE"),
    db.prepare("SELECT id, device, action, arg, label, status, result, by_email, created, done_at FROM commands WHERE created > ? ORDER BY id DESC LIMIT 500").bind(t - KEEP_SECONDS),
  ]);
  const per = [];
  for (const d of devs.results) {
    const [act, med, rbx, hist] = cur[d.id] || [0, 0, 0, 0];
    per.push(
      db.prepare(`SELECT a.id, a.app, a.detail, a.place_id, a.url, a.started, a.last_seen, g.name
          FROM activity a LEFT JOIN roblox_games g ON g.place_id = a.place_id
          WHERE a.device = ?1 AND a.id >= ?2 ORDER BY a.id DESC LIMIT ?3`).bind(d.id, act, ACTIVITY_SHOWN),
      db.prepare("SELECT ts, title, artist, app FROM media_history WHERE device = ?1 AND ts > ?2 ORDER BY ts DESC LIMIT ?3").bind(d.id, med, MEDIA_SHOWN),
      db.prepare(`SELECT h.id, h.place_id, h.started, h.last_seen, g.name
          FROM roblox_history h LEFT JOIN roblox_games g ON g.place_id = h.place_id
          WHERE h.device = ?1 AND h.id >= ?2 ORDER BY h.id DESC LIMIT ?3`).bind(d.id, rbx, MEDIA_SHOWN),
      db.prepare("SELECT ts, cpu, mem, temp, gpu_temp FROM history WHERE device = ?1 AND ts > ?2 ORDER BY ts").bind(d.id, Math.max(hist, t - 3600)),
    );
  }
  const rows = per.length ? await db.batch(per) : [];
  const out = devs.results.map((d, i) => ({
    id: d.id, name: d.name, first_seen: d.first_seen, last_seen: d.last_seen, remote_ip: d.remote_ip,
    online: t - d.last_seen <= ONLINE_SECONDS,
    inc: !!cur[d.id],   // the lists below hold only what is new since the page's cursor
    report: safeParse(d.report, {}),
    start_apps: safeParse(d.start_apps, []),
    commands: cmds.results.filter((c) => c.device === d.id).slice(0, 6).map(({ device, ...c }) => c),
    activity: running(rows[i * 4].results, d.act_id, d.act_seen),
    media_history: rows[i * 4 + 1].results,
    roblox_history: running(rows[i * 4 + 2].results, d.rbx_id, d.rbx_seen),
    history: rows[i * 4 + 3].results,
  }));
  return json({ now: t, me: { email: user.email, name: user.name, picture: user.picture }, devices: out });
}
// ---- the brain rot page: one PC's raw activity stretches and tracks; behavior.js classifies and scores them
async function behavior(env, url, user) {
  const db = env.DB;
  const t = now();
  const days = Math.min(BEHAVIOR_MAX_DAYS, Math.max(1, Math.floor(Number(url.searchParams.get("days")) || 7)));
  const since = t - days * 86400;
  const devs = (await db.prepare("SELECT id, name, last_seen, act_id, act_seen, checkin FROM devices ORDER BY last_seen DESC").all()).results;
  const asked = String(url.searchParams.get("device") ?? "");
  const sel = devs.find((d) => d.id === asked) ?? devs[0];
  const device = sel?.id ?? "";
  // The period's stretches come by the (device, last_seen) index in its own order: an ORDER BY id would sort them in a temp
  // table, which D1 counts as reading every row twice. The running stretch (its row's last_seen is stale until it ends) comes by id.
  const ACT = `SELECT a.id, a.app, a.detail, a.url, a.place_id, g.name, a.started, a.last_seen, y.channel
        FROM activity a LEFT JOIN roblox_games g ON g.place_id = a.place_id
          LEFT JOIN youtube_videos y ON y.video_id = CASE WHEN instr(a.url, 'youtube.com/watch?v=') THEN substr(a.url, instr(a.url, '?v=') + 3, 11)
            WHEN instr(a.url, 'youtube.com/shorts/') THEN substr(a.url, instr(a.url, '/shorts/') + 8, 11) END`;
  const [period, run, tracks, checks] = device ? await db.batch([
    db.prepare(`${ACT} WHERE a.device = ?1 AND a.last_seen >= ?2 ORDER BY a.last_seen LIMIT ?3`).bind(device, since, BEHAVIOR_MAX_ROWS + 1),
    db.prepare(`${ACT} WHERE a.id = ?1 AND a.device = ?2`).bind(sel.act_id ?? -1, device),
    db.prepare("SELECT ts, title, artist, app FROM media_history WHERE device = ? AND ts >= ? ORDER BY ts LIMIT 5000").bind(device, since),
    db.prepare("SELECT day, ts, status, chips, mood, school FROM checkins WHERE device = ? AND ts >= ? ORDER BY ts LIMIT 2000").bind(device, since),
  ]) : [{ results: [] }, { results: [] }, { results: [] }, { results: [] }];
  const acts = { results: period.results.concat(run.results.filter((r) => !period.results.some((p) => p.id === r.id))).sort((x, y) => x.id - y.id) };
  return json({
    now: t, days, since, device, me: { email: user.email },
    devices: devs.map((d) => ({ id: d.id, name: d.name, online: t - d.last_seen <= ONLINE_SECONDS })),
    truncated: acts.results.length > BEHAVIOR_MAX_ROWS,
    // Arrays, not objects: a month of stretches is thousands of rows.
    activity: running(acts.results, sel?.act_id, sel?.act_seen).slice(0, BEHAVIOR_MAX_ROWS).map((a) => [a.app, a.detail, a.url, a.place_id ? (a.name || `Game ${a.place_id}`) : "", a.started, a.last_seen, a.channel || ""]),
    media: tracks.results.map((m) => [m.ts, m.title, m.artist, m.app]),
    checkin: !!sel?.checkin,
    checkins: checks.results.map((c) => [c.day, c.ts, c.status, c.chips ? c.chips.split(",") : [], c.mood, c.school]),
  });
}

function safeParse(s, fallback) { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } }

async function command(env, body, user) {
  const device = String(body.device ?? ""), action = String(body.action ?? ""), arg = String(body.arg ?? "");
  const dev = await env.DB.prepare("SELECT name, report, start_apps FROM devices WHERE id = ?").bind(device).first();
  if (!dev) return json({ error: "unknown device" }, 404);
  let label;
  if (action === "close" || action === "kill") {
    if (!PROC_RE.test(arg)) return json({ error: "invalid process name" }, 400);
    const app = (safeParse(dev.report, {}).apps || []).find((a) => a && a.proc === arg);
    label = `${action === "kill" ? "Force close" : "Close"} ${app?.name || arg}`;
  } else if (action === "open") {
    const app = safeParse(dev.start_apps, []).find((a) => a.id === arg);
    if (!app) return json({ error: "not in this PC's app list" }, 400);
    label = `Open ${app.name}`;
  } else if (action === "media") {
    if (!MEDIA[arg]) return json({ error: "invalid media action" }, 400);
    label = MEDIA[arg];
  } else {
    return json({ error: "unknown action" }, 400);
  }
  const res = await env.DB.prepare("INSERT INTO commands (device, action, arg, label, by_email, created) VALUES (?, ?, ?, ?, ?, ?)")
    .bind(device, action, arg, label, user.email, now()).run();
  return json({ ok: true, id: res.meta.last_row_id });
}

async function rename(env, body) {
  const name = String(body.name ?? "").trim().slice(0, 64);
  if (!name) return json({ error: "empty name" }, 400);
  await env.DB.prepare("UPDATE devices SET name = ? WHERE id = ?").bind(name, String(body.id ?? "")).run();
  return json({ ok: true });
}

async function checkinSetting(env, body) {
  const res = await env.DB.prepare("UPDATE devices SET checkin = ? WHERE id = ?").bind(body.on === true ? 1 : 0, String(body.device ?? "")).run();
  if (!res.meta.changes) return json({ error: "unknown device" }, 404);
  return json({ ok: true, on: body.on === true });
}

async function remove(env, body) {
  const id = String(body.id ?? "");
  await env.DB.batch(["devices WHERE id", "history WHERE device", "commands WHERE device", "media_history WHERE device", "roblox_history WHERE device", "activity WHERE device", "checkins WHERE device"]
    .map((w) => env.DB.prepare(`DELETE FROM ${w} = ?`).bind(id)));
  return json({ ok: true });
}

// ---- install codes
async function newInstallCode(env, user) {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  const code = Array.from(bytes, (b) => CODE_ALPHABET[b % CODE_ALPHABET.length]).join("");
  const expires = now() + CODE_SECONDS;
  await env.DB.prepare("INSERT INTO install_codes (code, expires, by_email) VALUES (?, ?, ?)").bind(code, expires, user.email).run();
  return json({ code, expires, command: `irm ${ORIGIN}/i/${code} | iex`, me: { email: user.email } });
}

async function installByCode(request, env, raw) {
  const ip = request.headers.get("CF-Connecting-IP") || "";
  if (await limited(env, `code:${ip}`)) return text("Too many attempts, wait a minute.\n", "text/plain; charset=utf-8", 429);
  const code = raw.toUpperCase();
  if (!/^[A-Z0-9]{8}$/.test(code)) return text("Write-Error 'Invalid install code'\n", "text/plain; charset=utf-8", 404);
  // Use the code: only succeeds once, and only before it expires.
  const res = await env.DB.prepare("UPDATE install_codes SET used = 1 WHERE code = ? AND used = 0 AND expires > ?").bind(code, now()).run();
  if (!res.meta.changes) return text("Write-Error 'This install code is used or expired. Make a new one on cc.situs.id.'\n", "text/plain; charset=utf-8", 404);
  return text(installer(env.AGENT_KEY), "text/plain; charset=utf-8");
}

function installer(key) {
  const k = String(key).replace(/'/g, "''");
  return `# Command center agent installer for Windows. Run as the PC's normal user.
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12
$server = '${ORIGIN}'
$dir = Join-Path $env:LOCALAPPDATA 'cc-agent'
New-Item -ItemType Directory -Force -Path $dir | Out-Null
foreach ($f in 'cc-agent.ps1', 'wsl-status.sh') { Invoke-WebRequest -UseBasicParsing "$server/agent/$f" -OutFile (Join-Path $dir $f) }
$cfgPath = Join-Path $dir 'config.json'
$id = $null
if (Test-Path $cfgPath) { try { $id = (Get-Content $cfgPath -Raw | ConvertFrom-Json).id } catch {} }
if (-not $id) { $id = [guid]::NewGuid().ToString('N') }
@{ servers = @($server); key = '${k}'; id = $id; name = $env:COMPUTERNAME } | ConvertTo-Json | Set-Content -Path $cfgPath -Encoding ascii
# Only this user may read the key.
icacls $cfgPath /inheritance:r /grant:r "$($env:USERNAME):(R,W)" | Out-Null
$me = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$ps = "$env:SystemRoot\\System32\\WindowsPowerShell\\v1.0\\powershell.exe"
$arg = "--headless \`"$ps\`" -NoProfile -ExecutionPolicy Bypass -File \`"$(Join-Path $dir 'cc-agent.ps1')\`""
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\\System32\\conhost.exe" -Argument $arg
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $me
$principal = New-ScheduledTaskPrincipal -UserId $me -LogonType Interactive
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'CC Agent' -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Reports to cc.situs.id' -Force | Out-Null
Stop-ScheduledTask -TaskName 'CC Agent' -ErrorAction SilentlyContinue
# Stopping the task only ends conhost; also stop any agent still running from an earlier install.
Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -like '*cc-agent.ps1*' -and $_.ProcessId -ne $PID } |
  ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
Start-ScheduledTask -TaskName 'CC Agent'
"Installed. $env:COMPUTERNAME now reports to cc.situs.id while you are logged in."
`;
}
