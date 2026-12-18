// cc.situs.id: the command center. Windows PCs run an agent (agents/cc-agent.ps1) that pings here every 10 seconds and
// syncs fully every minute (syncV2);
// the owner watches and controls them from the dashboard (web/).
//
//   GET  /                       dashboard            owner (situs.id Google sign-in + OWNER_EMAILS); else to the sign-in page
//   GET  /app.js, /style.css, /shell.js   dashboard files (shell.js: the sidebar on every page)   owner
//   GET  /behavior               "Am I brain rot?" page (behavior.js scores snapshots + today in the browser)   owner
//   GET  /flags                  the category rules (rules.js): sites, apps and words per category, and a title checker   owner
//   GET  /limits, /limits.js     Limits page: global category limits and short-form lock   owner
//   GET  /achievements, /achievements.js  Achievements page: manage morning check-in achievement options   owner
//   GET  /medal                  Medal page: available medals and unlocks by PC             owner
//   GET  /reward                 Reward page: reward list and Brain Points by PC            owner
//   GET  /simulator, /simulator.js  Simulator page: test limit alert popups and the morning check-in window on a PC   owner
//   GET  /add, /add.js           Add device page: pick a platform, get a one-time install command   owner
//   GET  /api/me                 {me: {email}}: who is signed in (the Flags page shows the initial from it)   owner
//   GET  /api/devices            all devices          owner
//   GET  /api/behavior?device=&days=   one PC's snapshots (past days) + live activity (today) over 1-30 days   owner
//   GET  /api/limits             global category limits   owner
//   POST /api/limits             update global category limits and short-form lock          owner
//   GET  /api/achievements       morning check-in achievement options                       owner
//   GET  /api/medal?device=      medals and unlock dates for one PC                         owner
//   GET  /api/reward?device=     Brain Point balance and reward history for one PC         owner
//   POST /api/reward             redeem a reward with Brain Points                        owner
//   POST /api/achievements       add, rename, reorder or remove achievement options         owner
//   GET  /api/simulator          PC list for the Simulator page                             owner
//   GET  /api/command?id=        status/result of one queued command (for simulator tests)  owner
//   POST /api/command            {device, action, arg}            owner; queue close | kill | open | media | alert | checkin | message
//   POST /api/rename             {id, name}                       owner
//   POST /api/delete             {id}                             owner
//   POST /api/install-code       -> {code, expires, command, me}  owner; one-time code for /i/<code>
//   POST /api/checkin-setting    {device, on}                     owner; turn the morning check-in window on that PC on or off
//   POST /api/voice-setting      {device, mode: off|on|debug}     owner; loud sound detection on that PC
//   GET  /i/<code>               installer with the agent key     anyone with a valid unused code (10 minutes, once)
//   GET  /agent/cc-agent.ps1, /agent/wsl-status.sh                public (no secrets in them)
//   POST /api/sync               agent: report + results + check-ins in, commands + limits + check-in out   Authorization: Bearer AGENT_KEY
//
// Owner POSTs must come from https://cc.situs.id with a JSON body, so another site cannot send commands in the owner's name.
// Commands are fixed actions only; "open" accepts only an app id from that PC's own Start menu list.
import {
  RULES_VERSION, LOW_SCORE_STREAK_DAYS, ROT_MEDALS, ROT_MEDAL_REQUIREMENT, BRAIN_POINTS_PER_MEDAL, SECONDS_PER_BRAIN_POINT,
  buildDaySnapshot, checkinDayOf, dayBounds, shiftDay, rotAchievements, pcMilestoneProgress, brainPointProgress,
} from "./rules.js";
import PAGE from "./index.html";
import APP_JS from "./app.js.txt";
import BEHAVIOR_PAGE from "./behavior.html";
import BEHAVIOR_JS from "./behavior.js.txt";
import RULES_JS from "./rules.js.txt";
import FLAGS_PAGE from "./flags.html";
import FLAGS_JS from "./flags.js.txt";
import LIMITS_PAGE from "./limits.html";
import LIMITS_JS from "./limits.js.txt";
import ACHIEVEMENTS_PAGE from "./achievements.html";
import ACHIEVEMENTS_JS from "./achievements.js.txt";
import MEDAL_PAGE from "./medal.html";
import REWARD_PAGE from "./reward.html";
import PC_PROGRESS_JS from "./pc-progress.js.txt";
import SIMULATOR_PAGE from "./simulator.html";
import SIMULATOR_JS from "./simulator.js.txt";
import ADD_PAGE from "./add.html";
import ADD_JS from "./add.js.txt";
import SHELL_JS from "./shell.js.txt";
import FAVICON_SVG from "./favicon.svg.txt";
import MANIFEST from "./manifest.webmanifest.txt";
import STYLE from "./style.css.txt";
import AGENT from "./cc-agent.ps1.txt";
import WSL_STATUS from "./wsl-status.sh.txt";
import ICON_192 from "./icon-192.png";
import ICON_512 from "./icon-512.png";
import APPLE_ICON from "./apple-touch-icon.png";
import AV_NEUTRAL from "./avatar-neutral.png";
import AV_OK from "./avatar-ok.png";
import AV_GREAT from "./avatar-great.png";
import AV_HAND_WAIST from "./avatar-hand-waist.png";
import AV_PREVENT from "./avatar-prevent.png";
import AV_SAD from "./avatar-sad.png";
import AV_CRY from "./avatar-cry.png";
import AV_DONT_KNOW from "./avatar-dont-know.png";

const AVATARS = {
  neutral: AV_NEUTRAL, ok: AV_OK, great: AV_GREAT, "hand-waist": AV_HAND_WAIST,
  prevent: AV_PREVENT, sad: AV_SAD, cry: AV_CRY, "dont-know": AV_DONT_KNOW,
};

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
// Default morning check-in achievement options (seeded until customized on /achievements).
const DEFAULT_ACHIEVEMENTS = [
  { key: "learned", label: "Learned something new", icon: "sparkles" },
  { key: "helped", label: "Helped parents", icon: "heart-handshake" },
  { key: "chore", label: "Did a chore", icon: "check" },
  { key: "homework", label: "Finished homework", icon: "book-open" },
  { key: "practised", label: "Practised a skill", icon: "dumbbell" },
];
const ACHIEVEMENT_ICONS = new Set(["sparkles", "heart-handshake", "check", "book-open", "dumbbell", "star", "music", "palette", "code", "bike"]);
// Default global limits (minutes for time, counts for searches and loud frames, percent for the output slider).
const DEFAULT_LIMITS = {
  rot: { limit: 60, lock: false },
  focus: { limit: 5, lock: false },
  bedtime: { limit: 20, lock: false },
  negative: { limit: 1, lock: false },
  games: { limit: 90, lock: false },
  audio: { limit: 0, lock: false },
  scream_frames: { limit: 4, lock: false },
  scream_db: { limit: -18, lock: false },
};
const ALERT_KINDS = { "5m": "5 minutes left", "1m": "1 minute left", limit: "Limit reached", locked: "Locked notice" };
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
      if (method === "GET") {
        const pubCache = { "Cache-Control": "public, max-age=86400" };
        if (path === "/favicon.svg") return text(FAVICON_SVG, "image/svg+xml; charset=utf-8", 200, pubCache);
        if (path === "/favicon.ico") return new Response(ICON_192, { status: 200, headers: { ...SECURITY, "Content-Type": "image/png", ...pubCache } });
        if (path === "/icon-192.png") return new Response(ICON_192, { status: 200, headers: { ...SECURITY, "Content-Type": "image/png", ...pubCache } });
        if (path === "/icon-512.png") return new Response(ICON_512, { status: 200, headers: { ...SECURITY, "Content-Type": "image/png", ...pubCache } });
        if (path === "/apple-touch-icon.png") return new Response(APPLE_ICON, { status: 200, headers: { ...SECURITY, "Content-Type": "image/png", ...pubCache } });
        if (path === "/manifest.webmanifest") return text(MANIFEST, "application/manifest+json; charset=utf-8", 200, pubCache);
      }
      if (path.startsWith("/avatars/") && path.endsWith(".png") && method === "GET") {
        const key = path.slice(9, -4);
        const bytes = AVATARS[key];
        if (!bytes) return json({ error: "not found" }, 404);
        return new Response(bytes, { status: 200, headers: { ...SECURITY, "Content-Type": "image/png", "Cache-Control": "public, max-age=86400" } });
      }
      if (path.startsWith("/i/") && method === "GET") return await installByCode(request, env, path.slice(3));

      // ---- owner
      const who = await whoIs(request, env);
      const page = {
        "/": PAGE, "/behavior": BEHAVIOR_PAGE, "/flags": FLAGS_PAGE,
        "/limits": LIMITS_PAGE, "/achievements": ACHIEVEMENTS_PAGE, "/medal": MEDAL_PAGE, "/simulator": SIMULATOR_PAGE, "/add": ADD_PAGE,
        "/reward": REWARD_PAGE,
      }[path];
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
        if (path === "/limits.js") return text(LIMITS_JS, "text/javascript; charset=utf-8");
        if (path === "/achievements.js") return text(ACHIEVEMENTS_JS, "text/javascript; charset=utf-8");
        if (path === "/pc-progress.js") return text(PC_PROGRESS_JS, "text/javascript; charset=utf-8");
        if (path === "/simulator.js") return text(SIMULATOR_JS, "text/javascript; charset=utf-8");
        if (path === "/add.js") return text(ADD_JS, "text/javascript; charset=utf-8");
        if (path === "/shell.js") return text(SHELL_JS, "text/javascript; charset=utf-8");
        if (path === "/api/me") return json({ me: { email: who.user.email } });   // for the static Flags page's initial; reads no row
        if (path === "/api/devices") return await devices(env, url, who.user);
        if (path === "/api/behavior") return await behavior(env, url, who.user);
        if (path === "/api/limits") return await getLimits(env, who.user);
        if (path === "/api/achievements") return await getAchievements(env, who.user);
        if (path === "/api/medal" || path === "/api/reward") return await getPcProgress(env, url, who.user);
        if (path === "/api/simulator") return await getSimulator(env, who.user);
        if (path === "/api/command") return await commandStatus(env, url);
      }
      if (method === "POST" && path.startsWith("/api/")) {
        // Only the dashboard itself may change things: right Origin and a JSON body (no cross-site form posts).
        if (request.headers.get("Origin") !== ORIGIN || !String(request.headers.get("Content-Type")).startsWith("application/json")) {
          return json({ error: "bad origin" }, 403);
        }
        const body = await readJson(request, 16384);
        if (path === "/api/command") return await command(env, body, who.user);
        if (path === "/api/rename") return await rename(env, body);
        if (path === "/api/delete") return await remove(env, body);
        if (path === "/api/install-code") return await newInstallCode(env, who.user);
        if (path === "/api/checkin-setting") return await checkinSetting(env, body);
        if (path === "/api/voice-setting") return await voiceSetting(env, body);
        if (path === "/api/limits") return await saveLimits(env, body);
        if (path === "/api/achievements") return await saveAchievements(env, body);
        if (path === "/api/reward") return await redeemReward(env, body);
      }
      return json({ error: "not found" }, 404);
    } catch (e) {
      if (e.status) return json({ error: e.message }, e.status);
      console.error(e);
      return json({ error: "server error" }, 500);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(runScheduledSnapshots(env.DB));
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
function inboxStmts(db, id, t, body, achNames = null) {
  const stmts = [];
  for (const r of Array.isArray(body.results) ? body.results : []) {
    if (!r || !Number.isInteger(Number(r.id))) continue;
    stmts.push(db.prepare("UPDATE commands SET status = ?, result = ?, done_at = ? WHERE id = ? AND device = ? AND status = 'sent'")
      .bind(r.ok ? "done" : "failed", String(r.message ?? "").slice(0, 300), t, Number(r.id), id));
  }

  const known = achNames || Object.fromEntries(DEFAULT_ACHIEVEMENTS.map((a) => [a.key, a.label]));
  // Morning check-ins the agent has not had confirmed yet (answers and skips, oldest first). Sent again until a sync succeeds,
  // so the same (device, ts) is ignored the second time. Its own clock: only plausible times are kept.
  for (const c of (Array.isArray(body.checkins) ? body.checkins : []).slice(0, 50)) {
    const ts = Number(c?.ts), day = String(c?.day ?? ""), status = c?.status === "done" ? "done" : c?.status === "skipped" ? "skipped" : "";
    if (!status || !DAY_RE.test(day) || !Number.isInteger(ts) || ts < t - 30 * 86400 || ts > t + 3600) continue;
    const rawChips = status === "done" ? (Array.isArray(c.chips) ? c.chips : []).map(String).filter((k) => /^[a-z0-9_-]{1,64}$/i.test(k)) : [];
    const chips = [...new Set(rawChips)].slice(0, 50);
    const givenLabels = c.chip_labels && typeof c.chip_labels === "object" ? c.chip_labels : {};
    const labels = {};
    for (const k of chips) {
      const lbl = String(givenLabels[k] || known[k] || "").trim().slice(0, 80);
      if (lbl) labels[k] = lbl;
    }
    const mood = status === "done" && Number.isInteger(Number(c.mood)) && c.mood >= 1 && c.mood <= 5 ? Number(c.mood) : null;
    const school = status === "done" ? String(c.school ?? "").trim().slice(0, 500) : "";
    stmts.push(db.prepare("INSERT OR IGNORE INTO checkins (device, day, ts, status, chips, mood, school, chip_labels) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .bind(id, day, ts, status, chips.join(","), mood, school, Object.keys(labels).length ? JSON.stringify(labels) : ""));
  }
  for (const v of (Array.isArray(body.voice_events) ? body.voice_events : []).slice(0, 50)) {
    const ts = Number(v?.ts), peakDb = Number(v?.peak_db), durMs = Math.round(Number(v?.duration_ms));
    if (!Number.isInteger(ts) || ts < t - 30 * 86400 || ts > t + 3600) continue;
    if (!Number.isFinite(peakDb) || !Number.isInteger(durMs) || durMs < 100 || durMs > 60000) continue;
    const dbClamped = Math.round(Math.max(-120, Math.min(0, peakDb)) * 10) / 10;
    const app = String(v?.app ?? "").trim().slice(0, 100);
    const detail = String(v?.detail ?? "").trim().slice(0, 200);
    stmts.push(db.prepare("INSERT OR IGNORE INTO voice_events (device, ts, peak_db, duration_ms, app, detail) VALUES (?, ?, ?, ?, ?, ?)")
      .bind(id, ts, dbClamped, durMs, app, detail));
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
  const achNames = Array.isArray(body.checkins) && body.checkins.length ? (await readSettings(db))[1].names : null;
  stmts.push(...inboxStmts(db, id, t, body, achNames));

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
  stmts.push(db.prepare("SELECT checkin, voice_detect, voice_debug FROM devices WHERE id = ?").bind(id));
  const results = await db.batch(stmts);
  const commands = results[results.length - 3].results.map((c) => ({ id: c.id, action: c.action, arg: c.arg }));
  const devFlags = results[results.length - 1].results[0];
  const checkin = !!devFlags?.checkin;
  const voice_detect = !!devFlags?.voice_detect, voice_debug = !!devFlags?.voice_debug, voice_debug_at = devFlags?.voice_debug || 0;

  // A new Roblox session started: look the game name up once (public Roblox API), without delaying the agent.
  if (robloxAt >= 0 && results[robloxAt].meta.changes) ctx.waitUntil(lookupGame(db, robloxPlace).catch((e) => console.error("roblox lookup", e)));
  for (const place of [...backlogPlaces].slice(0, 3)) ctx.waitUntil(lookupGame(db, place).catch((e) => console.error("roblox lookup", e)));
  // A new stretch on a YouTube video: look its channel up once (rules.js can sort a video by channel).
  const videos = new Set(backlogVideos);
  if (videoAt >= 0 && results[videoAt].meta.changes) videos.add(videoId);
  for (const vid of [...videos].slice(0, 10)) ctx.waitUntil(lookupVideo(db, vid).catch((e) => console.error("video lookup", e)));

  if (Math.random() < 0.01) ctx.waitUntil(cleanup(db, t));
  // checkins_ok: the check-ins in this request are stored, so the agent can forget them.
  return json({ commands, interval: SYNC_SECONDS, agent: AGENT_VERSION, checkin, voice_detect, voice_debug, voice_debug_at, checkins_ok: true, voice_ok: true, backlog_ok: !!bl });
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
  const achNames = Array.isArray(body.checkins) && body.checkins.length ? (await readSettings(db))[1].names : null;
  const stmts = inboxStmts(db, id, t, body, achNames);
  const pendingSql = "SELECT id, action, arg FROM commands WHERE device = ? AND status = 'pending' ORDER BY id";
  const report = body.report && typeof body.report === "object" ? body.report : null;

  if (!report) {
    const live = body.live && typeof body.live === "object" ? body.live : null;
    if (live) {
      const patch = Object.fromEntries(LIVE_KEYS.map((k) => [k, live[k] ?? null]));   // null: json_patch removes the key
      stmts.push(db.prepare("UPDATE devices SET report = json_patch(COALESCE(report, '{}'), ?2), last_seen = ?3, remote_ip = ?4 WHERE id = ?1")
        .bind(id, JSON.stringify(patch), t, ip));
    }
    stmts.push(
      db.prepare("SELECT act_id, act_seen, voice_detect, voice_debug FROM devices WHERE id = ?").bind(id),
      db.prepare(pendingSql).bind(id),
    );
    const res = await db.batch(stmts);
    const [flags, pending] = res.slice(-2);
    const dRow = flags.results[0];
    const cmds = pending.results;
    if (cmds.length) {
      await db.prepare("UPDATE commands SET status = 'sent', sent_at = ? WHERE device = ? AND status = 'pending' AND id <= ?")
        .bind(t, id, cmds[cmds.length - 1].id).run();
    }
    const reply = { commands: cmds.map((c) => ({ id: c.id, action: c.action, arg: c.arg })), interval: SYNC_SECONDS, full: FULL_SECONDS,
      agent: AGENT_VERSION, voice_detect: !!dRow?.voice_detect, voice_debug: !!dRow?.voice_debug,
      voice_debug_at: dRow?.voice_debug || 0, checkins_ok: true, voice_ok: true };
    if (cmds.some((c) => c.action === "checkin")) {
      const [, ach] = await readSettings(db);
      reply.achievements = ach.items;
      reply.yesterday = await buildYesterdayCheckin(db, id, dRow?.act_id, dRow?.act_seen, t);
    }
    return json(reply);
  }

  const pre = await db.prepare(`SELECT d.act_id, d.act_seen, d.rbx_id, d.rbx_seen, d.checkin, d.voice_detect, d.voice_debug,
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
  const [lim, ach] = await readSettings(db);
  const checkinOn = !!pre?.checkin;
  const reply = {
    commands, interval: SYNC_SECONDS, full: FULL_SECONDS, agent: AGENT_VERSION,
    checkin: checkinOn, voice_detect: !!pre?.voice_detect, voice_debug: !!pre?.voice_debug, voice_debug_at: pre?.voice_debug || 0, limits: lim.limits, limits_updated: lim.updated,
    checkins_ok: true, voice_ok: true, backlog_ok: true,
  };
  if (checkinOn || commands.some((c) => c.action === "checkin")) {
    reply.achievements = ach.items;
    reply.yesterday = await buildYesterdayCheckin(db, id, cur?.id ?? pre?.act_id, cur?.seen ?? pre?.act_seen, t);
  }
  return json(reply);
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
      if (Array.isArray(v) && (v.length === 4 || v.length === 5)) {
        const nums = v.map((x) => Math.max(0, Math.floor(Number(x)) || 0));
        out[id] = nums.length === 4 ? [...nums, 0] : nums;
      }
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
    db.prepare("SELECT id, name, first_seen, last_seen, remote_ip, report, start_apps, act_id, act_seen, rbx_id, rbx_seen, voice_detect FROM devices ORDER BY name COLLATE NOCASE"),
    db.prepare("SELECT id, device, action, arg, label, status, result, by_email, created, done_at FROM commands WHERE created > ? ORDER BY id DESC LIMIT 500").bind(t - KEEP_SECONDS),
  ]);
  const per = [];
  for (const d of devs.results) {
    const [act, med, rbx, hist, voice] = cur[d.id] || [0, 0, 0, 0, 0];
    per.push(
      db.prepare(`SELECT a.id, a.app, a.detail, a.place_id, a.url, a.started, a.last_seen, g.name
          FROM activity a LEFT JOIN roblox_games g ON g.place_id = a.place_id
          WHERE a.device = ?1 AND a.id >= ?2 ORDER BY a.id DESC LIMIT ?3`).bind(d.id, act, ACTIVITY_SHOWN),
      db.prepare("SELECT ts, title, artist, app FROM media_history WHERE device = ?1 AND ts > ?2 ORDER BY ts DESC LIMIT ?3").bind(d.id, med, MEDIA_SHOWN),
      db.prepare(`SELECT h.id, h.place_id, h.started, h.last_seen, g.name
          FROM roblox_history h LEFT JOIN roblox_games g ON g.place_id = h.place_id
          WHERE h.device = ?1 AND h.id >= ?2 ORDER BY h.id DESC LIMIT ?3`).bind(d.id, rbx, MEDIA_SHOWN),
      db.prepare("SELECT ts, cpu, mem, temp, gpu_temp FROM history WHERE device = ?1 AND ts > ?2 ORDER BY ts").bind(d.id, Math.max(hist, t - 3600)),
      db.prepare("SELECT ts, peak_db, duration_ms, app, detail FROM voice_events WHERE device = ?1 AND ts > ?2 ORDER BY ts DESC LIMIT 10").bind(d.id, voice),
    );
  }
  const rows = per.length ? await db.batch(per) : [];
  const out = devs.results.map((d, i) => ({
    id: d.id, name: d.name, first_seen: d.first_seen, last_seen: d.last_seen, remote_ip: d.remote_ip,
    online: t - d.last_seen <= ONLINE_SECONDS,
    voice_detect: !!d.voice_detect,
    inc: !!cur[d.id],   // the lists below hold only what is new since the page's cursor
    report: safeParse(d.report, {}),
    start_apps: safeParse(d.start_apps, []),
    commands: cmds.results.filter((c) => c.device === d.id).slice(0, 6).map(({ device, ...c }) => c),
    activity: running(rows[i * 5].results, d.act_id, d.act_seen),
    media_history: rows[i * 5 + 1].results,
    roblox_history: running(rows[i * 5 + 2].results, d.rbx_id, d.rbx_seen),
    history: rows[i * 5 + 3].results,
    voice_events: rows[i * 5 + 4].results,
  }));
  return json({ now: t, me: { email: user.email, name: user.name, picture: user.picture }, devices: out });
}
// ---- daily snapshots (one cached row per PC per Jakarta check-in day, 05:00-05:00 WIB)
const ACT_SELECT = `SELECT a.id, a.app, a.detail, a.url, a.place_id, g.name, a.started, a.last_seen, y.channel
      FROM activity a LEFT JOIN roblox_games g ON g.place_id = a.place_id
        LEFT JOIN youtube_videos y ON y.video_id = CASE WHEN instr(a.url, 'youtube.com/watch?v=') THEN substr(a.url, instr(a.url, '?v=') + 3, 11)
          WHEN instr(a.url, 'youtube.com/shorts/') THEN substr(a.url, instr(a.url, '/shorts/') + 8, 11) END`;

function toActivityTuple(a) {
  return [a.app, a.detail, a.url, a.place_id ? (a.name || `Game ${a.place_id}`) : "", a.started, a.last_seen, a.channel || ""];
}

function upsertSnapshotStmt(db, device, s, builtAt) {
  return db.prepare(`INSERT OR REPLACE INTO daily_snapshots (
      device, day, rules_version, built_at,
      total_secs, rot_secs, games_secs, video_secs, social_secs, work_secs, learn_secs, chat_secs, music_secs, other_secs,
      stretch_count, first_ts, focus_median, focus_buckets, focus_hist,
      bedtime_secs, neg_searches, pos_searches, other_searches, longest_streak, longest_streak_start, hourly, tops
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .bind(
      device, s.day, s.rules_version, builtAt,
      s.total_secs, s.rot_secs, s.games_secs, s.video_secs, s.social_secs, s.work_secs, s.learn_secs, s.chat_secs, s.music_secs, s.other_secs,
      s.stretch_count, s.first_ts, s.focus_median, JSON.stringify(s.focus_buckets), JSON.stringify(s.focus_hist),
      s.bedtime_secs, s.neg_searches, s.pos_searches, s.other_searches, s.longest_streak, s.longest_streak_start,
      JSON.stringify(s.hourly), JSON.stringify(s.tops),
    );
}

function parseSnapshotRow(r) {
  return {
    day: r.day, rules_version: r.rules_version, built_at: r.built_at,
    total_secs: r.total_secs, rot_secs: r.rot_secs, games_secs: r.games_secs, video_secs: r.video_secs,
    social_secs: r.social_secs, work_secs: r.work_secs, learn_secs: r.learn_secs, chat_secs: r.chat_secs,
    music_secs: r.music_secs, other_secs: r.other_secs,
    stretch_count: r.stretch_count, first_ts: r.first_ts,
    focus_median: r.focus_median, focus_buckets: safeParse(r.focus_buckets, [0, 0, 0, 0, 0]),
    focus_hist: safeParse(r.focus_hist, []), bedtime_secs: r.bedtime_secs,
    neg_searches: r.neg_searches, pos_searches: r.pos_searches, other_searches: r.other_searches,
    longest_streak: r.longest_streak, longest_streak_start: r.longest_streak_start,
    hourly: safeParse(r.hourly, []), tops: safeParse(r.tops, {}),
  };
}

/** Build and cache daily_snapshots for `daysList` (sorted oldest first) in one raw-data read + one batch write. */
async function rebuildDays(db, device, daysList, actId, actSeen, t) {
  if (!daysList.length) return [];
  const from = dayBounds(daysList[0]).from;
  const to = dayBounds(daysList[daysList.length - 1]).to;
  const [period, run, tracks] = await db.batch([
    db.prepare(`${ACT_SELECT} WHERE a.device = ?1 AND a.last_seen >= ?2 AND a.started < ?3 ORDER BY a.last_seen LIMIT ?4`)
      .bind(device, from, to, BEHAVIOR_MAX_ROWS),
    db.prepare(`${ACT_SELECT} WHERE a.id = ?1 AND a.device = ?2`).bind(actId ?? -1, device),
    db.prepare("SELECT ts, title, artist, app FROM media_history WHERE device = ? AND ts >= ? AND ts < ? ORDER BY ts LIMIT 10000")
      .bind(device, from, to),
  ]);
  const merged = period.results.concat(run.results.filter((r) => !period.results.some((p) => p.id === r.id))).sort((x, y) => x.id - y.id);
  const actTuples = running(merged, actId, actSeen).map(toActivityTuple);
  const medTuples = tracks.results.map((m) => [m.ts, m.title, m.artist, m.app]);
  const built = [];
  const stmts = [];
  for (const day of daysList) {
    const b = dayBounds(day);
    const dayActs = actTuples.filter((a) => a[5] >= b.from && a[4] < b.to);
    const dayMed = medTuples.filter((m) => m[0] >= b.from && m[0] < b.to);
    const snap = buildDaySnapshot(day, dayActs, dayMed);
    built.push(snap);
    stmts.push(upsertSnapshotStmt(db, device, snap, t));
  }
  if (stmts.length) await db.batch(stmts);
  return built;
}

/** Ensure every day in `daysList` has an up-to-date snapshot (current RULES_VERSION); returns them oldest first. */
async function ensureSnapshots(db, device, daysList, actId, actSeen, t, forceDays = null) {
  if (!daysList.length) return [];
  const existing = (await db.prepare("SELECT * FROM daily_snapshots WHERE device = ? AND day >= ? AND day <= ? ORDER BY day")
    .bind(device, daysList[0], daysList[daysList.length - 1]).all()).results;
  const byDay = new Map(existing.map((r) => [r.day, parseSnapshotRow(r)]));
  const missing = daysList.filter((d) => {
    if (forceDays && forceDays.has(d)) return true;
    const s = byDay.get(d);
    return !s || s.rules_version !== RULES_VERSION;
  });
  if (missing.length) {
    const rebuilt = await rebuildDays(db, device, missing, actId, actSeen, t);
    for (const s of rebuilt) byDay.set(s.day, s);
  }
  return daysList.map((d) => byDay.get(d)).filter(Boolean);
}

/** Nightly cron (05:10 Jakarta time): rebuild the last BACKLOG_DAYS (7) completed days per PC so late offline data lands,
 * plus catch up any missing or outdated snapshots in the last 30 days. */
async function runScheduledSnapshots(db) {
  const t = now();
  const today = checkinDayOf(t);
  const devs = (await db.prepare("SELECT id, act_id, act_seen FROM devices").all()).results;
  const recent = [];
  for (let i = BACKLOG_DAYS; i >= 1; i--) recent.push(shiftDay(today, -i));
  const older = [];
  for (let i = BEHAVIOR_MAX_DAYS; i > BACKLOG_DAYS; i--) older.push(shiftDay(today, -i));
  for (const d of devs) {
    try {
      await rebuildDays(db, d.id, recent, d.act_id, d.act_seen, t);
      const existing = (await db.prepare("SELECT day, rules_version FROM daily_snapshots WHERE device = ? AND day >= ? AND day <= ?")
        .bind(d.id, older[0], older[older.length - 1]).all()).results;
      const ok = new Set(existing.filter((r) => r.rules_version === RULES_VERSION).map((r) => r.day));
      const catchup = older.filter((day) => !ok.has(day)).slice(0, 10);
      if (catchup.length) await rebuildDays(db, d.id, catchup, d.act_id, d.act_seen, t);
    } catch (e) { console.error("snapshot cron", d.id, e); }
  }
}

// ---- shared owner settings: global limits and morning check-in achievements
function normalizeLimits(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const clamp = (v, max, def) => {
    const n = Number(v);
    if (!Number.isFinite(n) || n < 0) return def;
    return Math.min(max, Math.round(n));
  };
  const loudDb = src.scream_db?.limit;
  return {
    rot: { limit: clamp(src.rot?.limit, 1440, DEFAULT_LIMITS.rot.limit), lock: src.rot?.lock === true },
    focus: { limit: clamp(src.focus?.limit, 240, DEFAULT_LIMITS.focus.limit), lock: false },
    bedtime: { limit: clamp(src.bedtime?.limit, 360, DEFAULT_LIMITS.bedtime.limit), lock: false },
    negative: { limit: clamp(src.negative?.limit, 100, DEFAULT_LIMITS.negative.limit), lock: false },
    games: { limit: clamp(src.games?.limit, 1440, DEFAULT_LIMITS.games.limit), lock: false },
    audio: { limit: clamp(src.audio?.limit, 100, DEFAULT_LIMITS.audio.limit), lock: false },
    scream_frames: { limit: Math.max(1, clamp(src.scream_frames?.limit, 100, DEFAULT_LIMITS.scream_frames.limit)), lock: false },
    scream_db: { limit: Number.isFinite(loudDb) ? Math.max(-70, Math.min(0, Math.round(loudDb))) : DEFAULT_LIMITS.scream_db.limit, lock: false },
  };
}

function normalizeAchievements(raw) {
  const defaultNames = Object.fromEntries(DEFAULT_ACHIEVEMENTS.map((a) => [a.key, a.label]));
  if (!raw || typeof raw !== "object") return { items: DEFAULT_ACHIEVEMENTS, names: defaultNames };
  const items = Array.isArray(raw.items) && raw.items.length
    ? raw.items.filter((x) => x && typeof x.key === "string" && typeof x.label === "string" && x.label.trim())
        .map((x) => ({ key: x.key, label: x.label.trim().slice(0, 80), icon: ACHIEVEMENT_ICONS.has(x.icon) ? x.icon : "check" }))
    : DEFAULT_ACHIEVEMENTS;
  const names = { ...defaultNames, ...(raw.names && typeof raw.names === "object" ? raw.names : {}) };
  for (const it of items) names[it.key] = it.label;
  return { items, names };
}

async function readSettings(db) {
  const rows = (await db.prepare("SELECT key, value, updated FROM settings WHERE key IN ('limits', 'achievements')").all()).results;
  const limRow = rows.find((r) => r.key === "limits");
  const achRow = rows.find((r) => r.key === "achievements");
  return [
    { limits: normalizeLimits(limRow ? safeParse(limRow.value, null) : null), updated: limRow?.updated || 0 },
    normalizeAchievements(achRow ? safeParse(achRow.value, null) : null),
  ];
}

async function getSimulator(env, user) {
  const t = now();
  const devs = (await env.DB.prepare("SELECT id, name, last_seen, checkin, report FROM devices ORDER BY name COLLATE NOCASE").all()).results;
  return json({
    me: { email: user.email },
    devices: devs.map((d) => ({
      id: d.id, name: d.name, online: t - d.last_seen <= ONLINE_SECONDS,
      checkin: !!d.checkin, agent: safeParse(d.report, {}).agent || "",
    })),
  });
}

const REWARDS = new Map([
  ["dinner", { label: "Dinner outside", cost: 30, icon: "utensils" }],
  ["staycation", { label: "Hotel Staycation", cost: 100, icon: "hotel" }],
  ["toys", { label: "New Toys", cost: 50, icon: "gift" }],
  ["dessert", { label: "Dessert", cost: 15, icon: "ice-cream-cone" }],
  ["drink", { label: "Minimarket Drink", cost: 10, icon: "cup-soda" }],
]);

async function readPcMilestones(db, device) {
  const [days, accounts] = await db.batch([
    db.prepare(`
      WITH completed_checkins AS (
        SELECT DISTINCT day FROM checkins WHERE device = ?1 AND day < ?2 AND status = 'done'
      ), days AS (
        SELECT day FROM daily_snapshots WHERE device = ?1 AND day < ?2
        UNION SELECT day FROM completed_checkins
      )
      SELECT days.day, COALESCE(s.total_secs, 0) AS total_secs, s.rot_secs, s.games_secs, s.video_secs, s.social_secs,
             COALESCE(s.work_secs, 0) AS work_secs, COALESCE(s.learn_secs, 0) AS learn_secs,
             COALESCE(s.chat_secs, 0) AS chat_secs, COALESCE(s.pos_searches, 0) AS pos_searches,
             s.focus_median, s.bedtime_secs, s.neg_searches, c.day IS NOT NULL AS answered
      FROM days LEFT JOIN daily_snapshots s ON s.device = ?1 AND s.day = days.day
      LEFT JOIN completed_checkins c ON c.day = days.day ORDER BY days.day
    `).bind(device, checkinDayOf(now())),
    db.prepare("SELECT productive_seconds, medals FROM reward_accounts WHERE device = ?").bind(device),
  ]);
  const account = accounts.results[0];
  const savedMedals = safeParse(account?.medals, {});
  const progress = pcMilestoneProgress(days.results, savedMedals);
  const savedSeconds = account?.productive_seconds ?? 0;
  const productiveSeconds = Math.max(progress.productiveSeconds, savedSeconds);
  return {
    ...progress, productiveSeconds,
    changed: productiveSeconds > savedSeconds || Object.entries(progress.unlocked).some(([id, day]) => day !== savedMedals[id]),
  };
}

function saveRewardAccountStmt(db, device, progress) {
  return db.prepare(`
    INSERT INTO reward_accounts (device, productive_seconds, medals)
    SELECT id, ?2, ?3 FROM devices WHERE id = ?1
    ON CONFLICT(device) DO UPDATE SET productive_seconds = MAX(reward_accounts.productive_seconds, excluded.productive_seconds),
      medals = (SELECT json_group_object(id, day) FROM (
        SELECT id, MIN(day) AS day FROM (
          SELECT key AS id, value AS day FROM json_each(reward_accounts.medals)
          UNION ALL SELECT key, value FROM json_each(excluded.medals)
        ) GROUP BY id
      ))
  `).bind(device, progress.productiveSeconds, JSON.stringify(progress.unlocked));
}

async function getPcProgress(env, url, user) {
  const db = env.DB;
  const { results: devices } = await db.prepare("SELECT id, name FROM devices ORDER BY name COLLATE NOCASE").all();
  const device = (devices.find((d) => d.id === url.searchParams.get("device")) ?? devices[0])?.id ?? "";
  const progress = device ? await readPcMilestones(db, device) : pcMilestoneProgress([]);
  if (progress.changed) await saveRewardAccountStmt(db, device, progress).run();
  const info = { devices, device, me: { email: user.email } };
  if (url.pathname === "/api/medal") {
    return json({ ...info, groups: progress.groups, pointsPerMedal: BRAIN_POINTS_PER_MEDAL });
  }
  const [spending, history] = device ? await db.batch([
    db.prepare("SELECT COALESCE(SUM(cost), 0) AS spent FROM reward_redemptions WHERE device = ?").bind(device),
    db.prepare("SELECT reward, cost, ts FROM reward_redemptions WHERE device = ? ORDER BY ts DESC, request_id DESC LIMIT 10").bind(device),
  ]) : [{ results: [] }, { results: [] }];
  const credits = brainPointProgress(progress.productiveSeconds);
  const spent = spending.results[0]?.spent ?? 0;
  return json({
    ...info, ...credits, medalPoints: progress.medalPoints, spent,
    points: Math.max(0, credits.productivityPoints + progress.medalPoints - spent),
    rewards: Array.from(REWARDS, ([id, reward]) => ({ id, ...reward })),
    history: history.results.map((r) => ({ ...r, label: REWARDS.get(r.reward)?.label ?? r.reward })),
  });
}

async function redeemReward(env, body) {
  const { device, request_id: requestId, reward, cost } = body;
  const item = REWARDS.get(reward);
  if (!item || !Number.isSafeInteger(cost) || cost <= 0 || typeof device !== "string" || !device
      || typeof requestId !== "string" || !/^[a-f0-9-]{36}$/.test(requestId)) {
    return json({ error: "invalid redemption" }, 400);
  }
  const db = env.DB;
  if (!await db.prepare("SELECT id FROM devices WHERE id = ?").bind(device).first()) {
    return json({ error: "unknown device" }, 404);
  }
  const progress = await readPcMilestones(db, device);
  // D1 executes the batch atomically. The balance check and debit run in the same statement.
  const [, , receipt] = await db.batch([
    saveRewardAccountStmt(db, device, progress),
    db.prepare(`
      INSERT INTO reward_redemptions (device, request_id, reward, cost, ts)
      SELECT a.device, ?2, ?3, ?4, ?5 FROM reward_accounts a WHERE a.device = ?1 AND ?4 = ?8
        AND a.productive_seconds / ?7 + ?6 * (SELECT COUNT(*) FROM json_each(a.medals))
          >= ?4 + COALESCE((SELECT SUM(cost) FROM reward_redemptions WHERE device = ?1), 0)
      ON CONFLICT(device, request_id) DO NOTHING
    `).bind(device, requestId, reward, item.cost, now(), BRAIN_POINTS_PER_MEDAL, SECONDS_PER_BRAIN_POINT, cost),
    db.prepare("SELECT reward, cost FROM reward_redemptions WHERE device = ? AND request_id = ?").bind(device, requestId),
  ]);
  const saved = receipt.results[0];
  if (!saved && cost !== item.cost) return json({ error: "The reward price changed. Check the updated price and try again." }, 409);
  if (!saved) return json({ error: "Not enough Brain Points for this reward." }, 409);
  if (saved.reward !== reward) return json({ error: "This request already redeemed a different reward." }, 409);
  return json({ ok: true, label: item.label, cost: saved.cost });
}

async function getLimits(env, user) {
  const t = now();
  const [[lim], devs, events] = await Promise.all([
    readSettings(env.DB),
    env.DB.prepare("SELECT id, name, last_seen, voice_detect, voice_debug, report FROM devices ORDER BY name COLLATE NOCASE").all(),
    env.DB.prepare("SELECT v.device, d.name AS device_name, v.ts, v.peak_db, v.duration_ms, v.app, v.detail FROM voice_events v LEFT JOIN devices d ON d.id = v.device ORDER BY v.ts DESC LIMIT 15").all(),
  ]);
  return json({
    limits: lim.limits, updated: lim.updated, me: { email: user.email },
    devices: devs.results.map((d) => {
      const r = safeParse(d.report, {});
      return {
        id: d.id, name: d.name, online: t - d.last_seen <= ONLINE_SECONDS,
        voice_detect: !!d.voice_detect, voice_debug: !!d.voice_debug, agent: r.agent || "", voice: r.voice || null,
      };
    }),
    voice_events: events.results,
  });
}

async function saveLimits(env, body) {
  const limits = normalizeLimits(body?.limits ?? body);
  const t = now();
  await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value, updated) VALUES ('limits', ?, ?)")
    .bind(JSON.stringify(limits), t).run();
  return json({ ok: true, limits, updated: t });
}

async function getAchievements(env, user) {
  const [, ach] = await readSettings(env.DB);
  return json({ items: ach.items, icons: [...ACHIEVEMENT_ICONS], me: { email: user.email } });
}

async function saveAchievements(env, body) {
  const rawList = Array.isArray(body?.items) ? body.items : null;
  if (!rawList || !rawList.length) return json({ error: "add at least one achievement" }, 400);
  const [, existing] = await readSettings(env.DB);
  const names = { ...existing.names };
  const used = new Set();
  const items = [];
  for (const entry of rawList) {
    const label = String(entry?.label ?? "").trim().slice(0, 80);
    if (!label) continue;
    let key = String(entry?.key ?? "").trim().toLowerCase().replace(/[^a-z0-9_-]/g, "");
    if (!key) {
      const base = label.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "item";
      key = base;
      let n = 2;
      while (used.has(key) || (names[key] && names[key].toLowerCase() !== label.toLowerCase())) { key = `${base}_${n++}`; }
    }
    if (used.has(key)) continue;
    used.add(key);
    const icon = ACHIEVEMENT_ICONS.has(entry?.icon) ? entry.icon : "check";
    items.push({ key, label, icon });
    names[key] = label;
  }
  if (!items.length) return json({ error: "add at least one achievement" }, 400);
  await env.DB.prepare("INSERT OR REPLACE INTO settings (key, value, updated) VALUES ('achievements', ?, ?)")
    .bind(JSON.stringify({ items, names }), now()).run();
  return json({ ok: true, items });
}

// ---- morning check-in yesterday report + warm English greeting
function fmtMins(m) {
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60), rem = m % 60;
  return rem ? `${h}h ${rem}m` : `${h}h`;
}

function warmGreeting(day, totalMin, rotMin, gamesMin, prodMin, learnMin, workMin) {
  const idx = Math.abs(Math.floor(Date.parse(`${day}T00:00:00Z`) / 86400000));
  const pick = (arr) => arr[idx % arr.length];
  if (totalMin < 15) {
    return pick([
      "Good morning! Fresh day ahead — let's make this session a great one.",
      "Welcome back! Hope you had a good rest. Let's make today count.",
      "Hey there! Ready for a brand new day? You've got this.",
    ]);
  }
  if (prodMin >= 60 || (prodMin >= 30 && prodMin >= rotMin + gamesMin)) {
    const highlight = learnMin >= 30 ? `spending ${fmtMins(learnMin)} learning`
      : workMin >= 30 ? `putting ${fmtMins(workMin)} into focused work`
      : `putting in ${fmtMins(prodMin)} of productive time`;
    return pick([
      `Awesome job ${highlight} yesterday! You're smart — keep it up today.`,
      `You're doing great — ${highlight} yesterday really shows. Let's keep that momentum going!`,
      `Nice work ${highlight} yesterday! You're a good kid and it's paying off.`,
    ]);
  }
  if (rotMin >= 60 || gamesMin >= 90 || (rotMin + gamesMin >= 45 && rotMin + gamesMin > prodMin * 2)) {
    return pick([
      "You're a good kid — let's make this session more productive than yesterday!",
      "Yesterday had plenty of fun time. You're smart — let's start today with something productive!",
      "New day, fresh start! You're capable of great things — let's put some good focus into today.",
    ]);
  }
  return pick([
    "Nice balance yesterday! You're smart — let's make today another good one.",
    "Good morning! You're a good kid — let's make this session focused and fun.",
    "Welcome back! Yesterday looked steady. Let's aim for something you'll be proud of today.",
  ]);
}

async function buildYesterdayCheckin(db, device, actId, actSeen, t) {
  const yesterday = shiftDay(checkinDayOf(t), -1);
  const medalCatalog = { items: Object.values(ROT_MEDALS), requirement: ROT_MEDAL_REQUIREMENT };
  const days = Array.from({ length: LOW_SCORE_STREAK_DAYS }, (_, i) => shiftDay(yesterday, i + 1 - LOW_SCORE_STREAK_DAYS));
  const snapshots = await ensureSnapshots(db, device, days, actId, actSeen, t);
  const snap = snapshots.at(-1);
  if (!snap || snap.total_secs < 30) {
    return {
      day: yesterday, total_min: 0, rot_min: 0, games_min: 0, prod_min: 0, other_min: 0,
      rot_medals: medalCatalog,
      greeting: warmGreeting(yesterday, 0, 0, 0, 0, 0, 0),
    };
  }
  const rotMin = Math.round(snap.rot_secs / 60);
  const gamesMin = Math.round(snap.games_secs / 60);
  const prodMin = Math.round((snap.work_secs + snap.learn_secs + snap.chat_secs) / 60);
  const rawTotal = Math.round(snap.total_secs / 60);
  const totalMin = Math.max(rawTotal, rotMin + gamesMin + prodMin);
  const otherMin = totalMin - rotMin - gamesMin - prodMin;
  const answers = (await db.prepare("SELECT DISTINCT day FROM checkins WHERE device = ? AND day BETWEEN ? AND ? AND status = 'done'")
    .bind(device, days[0], yesterday).all()).results;
  return {
    day: yesterday,
    total_min: totalMin,
    rot_min: rotMin,
    games_min: gamesMin,
    prod_min: prodMin,
    other_min: otherMin,
    rot_medals: medalCatalog,
    rot_progress: rotAchievements(snapshots, new Set(answers.map((r) => r.day))),
    greeting: warmGreeting(yesterday, totalMin, rotMin, gamesMin, prodMin, Math.round(snap.learn_secs / 60), Math.round(snap.work_secs / 60)),
  };
}

// ---- the brain rot page: past days from daily_snapshots, today from raw stretches; behavior.js scores them
async function behavior(env, url, user) {
  const db = env.DB;
  const t = now();
  const days = Math.min(BEHAVIOR_MAX_DAYS, Math.max(1, Math.floor(Number(url.searchParams.get("days")) || 7)));
  const devs = (await db.prepare("SELECT id, name, last_seen, act_id, act_seen, checkin FROM devices ORDER BY last_seen DESC").all()).results;
  const asked = String(url.searchParams.get("device") ?? "");
  const sel = devs.find((d) => d.id === asked) ?? devs[0];
  const device = sel?.id ?? "";
  const [, ach] = await readSettings(db);

  if (days === 1 || !device) {
    const since = t - days * 86400;
    const [period, run, tracks, checks] = device ? await db.batch([
      db.prepare(`${ACT_SELECT} WHERE a.device = ?1 AND a.last_seen >= ?2 ORDER BY a.last_seen LIMIT ?3`).bind(device, since, BEHAVIOR_MAX_ROWS + 1),
      db.prepare(`${ACT_SELECT} WHERE a.id = ?1 AND a.device = ?2`).bind(sel.act_id ?? -1, device),
      db.prepare("SELECT ts, title, artist, app FROM media_history WHERE device = ? AND ts >= ? ORDER BY ts LIMIT 5000").bind(device, since),
      db.prepare("SELECT day, ts, status, chips, mood, school, chip_labels FROM checkins WHERE device = ? AND ts >= ? ORDER BY ts LIMIT 2000").bind(device, since),
    ]) : [{ results: [] }, { results: [] }, { results: [] }, { results: [] }];
    const acts = { results: period.results.concat(run.results.filter((r) => !period.results.some((p) => p.id === r.id))).sort((x, y) => x.id - y.id) };
    return json({
      now: t, days, since, live_since: since, device, me: { email: user.email },
      devices: devs.map((d) => ({ id: d.id, name: d.name, online: t - d.last_seen <= ONLINE_SECONDS })),
      truncated: acts.results.length > BEHAVIOR_MAX_ROWS,
      snapshots: [],
      activity: running(acts.results, sel?.act_id, sel?.act_seen).slice(0, BEHAVIOR_MAX_ROWS).map(toActivityTuple),
      media: tracks.results.map((m) => [m.ts, m.title, m.artist, m.app]),
      checkin: !!sel?.checkin,
      checkins: checks.results.map((c) => [c.day, c.ts, c.status, c.chips ? c.chips.split(",") : [], c.mood, c.school, safeParse(c.chip_labels, {})]),
      achievement_names: ach.names,
    });
  }

  // Multi-day report: read past completed check-in days from daily_snapshots (building any missing/outdated ones),
  // and read only today's check-in day live from raw activity & media_history.
  const today = checkinDayOf(t);
  const todayStart = dayBounds(today).from;
  const pastDays = [];
  for (let i = days - 1; i >= 1; i--) pastDays.push(shiftDay(today, -i));
  const since = dayBounds(pastDays[0]).from;
  const snapshots = await ensureSnapshots(db, device, pastDays, sel.act_id, sel.act_seen, t);

  const [period, run, tracks, checks] = await db.batch([
    db.prepare(`${ACT_SELECT} WHERE a.device = ?1 AND a.last_seen >= ?2 ORDER BY a.last_seen LIMIT ?3`).bind(device, todayStart, BEHAVIOR_MAX_ROWS + 1),
    db.prepare(`${ACT_SELECT} WHERE a.id = ?1 AND a.device = ?2`).bind(sel.act_id ?? -1, device),
    db.prepare("SELECT ts, title, artist, app FROM media_history WHERE device = ? AND ts >= ? ORDER BY ts LIMIT 5000").bind(device, todayStart),
    db.prepare("SELECT day, ts, status, chips, mood, school, chip_labels FROM checkins WHERE device = ? AND day >= ? ORDER BY ts LIMIT 2000").bind(device, pastDays[0]),
  ]);
  const acts = { results: period.results.concat(run.results.filter((r) => !period.results.some((p) => p.id === r.id))).sort((x, y) => x.id - y.id) };
  return json({
    now: t, days, since, live_since: todayStart, device, me: { email: user.email },
    devices: devs.map((d) => ({ id: d.id, name: d.name, online: t - d.last_seen <= ONLINE_SECONDS })),
    truncated: acts.results.length > BEHAVIOR_MAX_ROWS,
    snapshots,
    activity: running(acts.results, sel?.act_id, sel?.act_seen).slice(0, BEHAVIOR_MAX_ROWS).map(toActivityTuple),
    media: tracks.results.map((m) => [m.ts, m.title, m.artist, m.app]),
    checkin: !!sel?.checkin,
    checkins: checks.results.map((c) => [c.day, c.ts, c.status, c.chips ? c.chips.split(",") : [], c.mood, c.school, safeParse(c.chip_labels, {})]),
    achievement_names: ach.names,
  });
}

function safeParse(s, fallback) { try { return s ? JSON.parse(s) : fallback; } catch { return fallback; } }

async function commandStatus(env, url) {
  const id = Math.floor(Number(url.searchParams.get("id")));
  if (!Number.isInteger(id) || id <= 0) return json({ error: "invalid id" }, 400);
  const t = now();
  await expireStmt(env.DB, t).run();
  const row = await env.DB.prepare("SELECT id, device, action, arg, label, status, result, created, done_at FROM commands WHERE id = ?").bind(id).first();
  if (!row) return json({ error: "not found" }, 404);
  return json(row);
}

async function command(env, body, user) {
  const device = String(body.device ?? ""), action = String(body.action ?? "");
  let arg = typeof body.arg === "string" ? body.arg : "";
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
  } else if (action === "alert") {
    if (!ALERT_KINDS[arg]) return json({ error: "invalid alert kind" }, 400);
    label = `Test alert: ${ALERT_KINDS[arg]}`;
  } else if (action === "checkin") {
    if (arg !== "test") return json({ error: "invalid checkin action" }, 400);
    label = "Test morning check-in";
  } else if (action === "message") {
    const m = body.arg && typeof body.arg === "object" ? body.arg : safeParse(arg, null);
    const msgBody = String(m?.body ?? "").trim().slice(0, 300);
    if (!msgBody) return json({ error: "message cannot be empty" }, 400);
    const msgTitle = String(m?.title ?? "").trim().slice(0, 80) || "Message";
    const pose = Object.prototype.hasOwnProperty.call(AVATARS, m?.pose) ? m.pose : "neutral";
    const tone = ["ok", "warn", "limit"].includes(m?.tone) ? m.tone : "ok";
    arg = JSON.stringify({ title: msgTitle, body: msgBody, pose, tone });
    label = `Message: ${msgTitle}`.slice(0, 100);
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

/** {device, mode: off | on | debug} sets loud sound detection on that PC (Limits page). Debug also shows peak levels
 * in a local window. Older {device, on} still works. */
async function voiceSetting(env, body) {
  const mode = ["off", "on", "debug"].includes(body.mode) ? body.mode : body.on === true ? "on" : "off";
  // voice_debug holds when Debug was last picked (0: off): picking Debug again reopens a window closed by hand on the PC.
  const res = await env.DB.prepare("UPDATE devices SET voice_detect = ?, voice_debug = ? WHERE id = ?")
    .bind(mode === "off" ? 0 : 1, mode === "debug" ? now() : 0, String(body.device ?? "")).run();
  if (!res.meta.changes) return json({ error: "unknown device" }, 404);
  return json({ ok: true, mode, on: mode !== "off", debug: mode === "debug" });
}

async function remove(env, body) {
  const id = String(body.id ?? "");
  await env.DB.batch(["devices WHERE id", "history WHERE device", "commands WHERE device", "media_history WHERE device", "roblox_history WHERE device", "activity WHERE device", "checkins WHERE device", "daily_snapshots WHERE device", "voice_events WHERE device", "reward_accounts WHERE device", "reward_redemptions WHERE device"]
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
