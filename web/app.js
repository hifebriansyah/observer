// Command center dashboard: polls the API and renders one card per device.
const API = 'api'; // relative: /api on cc.situs.id, /for-fun/cc/api on local Apache
window.CC_LOCAL = true; // the Worker only serves this page to the owner
const POLL_MS = 5000;
const MAX_ITEMS = 8;  // newest items shown per list on a card
const LIVE_SECONDS = 90; // a stretch or game counts as "now" within this (agents from win-3.2 send the stretches once a minute)
const BROWSER_APPS = new Set(['Chrome', 'Edge', 'Firefox', 'Brave', 'Opera', 'Vivaldi']); // the names the Worker gives browser stretches
let devicesById = {};
let fastUntil = 0;   // poll every second for a while after sending a command
let hover = null;    // the chart under the mouse, so a redraw keeps its crosshair

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (name) => `<i data-lucide="${name}"></i>`;

function bytes(n) {
  if (!n && n !== 0) return '–';
  const u = ['B', 'KB', 'MB', 'GB', 'TB'];
  let i = 0;
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${n.toFixed(n >= 100 || i === 0 ? 0 : 1)} ${u[i]}`;
}
function duration(s) {
  if (s == null) return '–';
  s = Math.floor(s);
  const d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60);
  return d ? `${d}d ${h}h` : h ? `${h}h ${m}m` : `${m}m`;
}
function ago(ts, now) {
  const s = Math.max(0, now - ts);
  if (s < 10) return 'just now';
  if (s < 60) return `${s}s ago`;
  return `${duration(s)} ago`;
}
const clock = (ts) => new Date(ts * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
// "Windows 10 Pro (10.0.19045)" -> "Windows 10 Pro": the build number in brackets is not shown.
const osName = (os) => String(os || '').replace(/\s*\([\d.]+\)\s*$/, '');
function level(p) { return p >= 90 ? 'bad' : p >= 75 ? 'warn' : ''; }

function meter(ic, label, pct, detail, opts = {}) {
  if (pct == null || isNaN(pct)) return '';
  pct = Math.max(0, Math.min(100, pct));
  const lv = level(opts.invert ? 100 - pct : pct);
  return `<div class="meter ${lv === 'bad' ? 'bad' : ''}"${opts.title ? ` title="${esc(opts.title)}"` : ''}>
    <div class="lbl"><span>${icon(ic)}${esc(label)}</span><span>${esc(detail ?? Math.round(pct) + '%')}</span></div>
    <div class="bar"><div class="fill ${lv}" style="width:${pct}%"></div></div></div>`;
}

// Last hour: two small charts, each on its own scale (load in %, temperature in °C).
// Colors follow the part (CPU blue, memory orange, GPU aqua) and were checked for color blindness on the cream card.
const SERIES = {
  load: { min: 0, max: 100, unit: '%', lines: [['cpu', 'CPU', '#257de0'], ['mem', 'Memory', '#f47230']] },
  temp: { min: 20, max: 100, unit: '°C', lines: [['temp', 'CPU', '#257de0'], ['gpu_temp', 'GPU', '#00b894']] },
};
const W = 300, H = 52;
function chart(d, kind) {
  const s = SERIES[kind];
  const pts = (d.history || []).filter((p) => s.lines.some(([k]) => p[k] != null));
  if (pts.length < 2) return '';
  const lines = s.lines.filter(([k]) => pts.some((p) => p[k] != null));
  const t0 = pts[0].ts, t1 = pts[pts.length - 1].ts;
  const x = (ts) => ((ts - t0) / Math.max(1, t1 - t0) * W).toFixed(1);
  const y = (v) => (H - 1 - (Math.min(s.max, Math.max(s.min, v)) - s.min) / (s.max - s.min) * (H - 2)).toFixed(1);
  const grid = [0.25, 0.5, 0.75].map((f) => `<line x1="0" x2="${W}" y1="${(H * f).toFixed(1)}" y2="${(H * f).toFixed(1)}" stroke="#cfc5b6" stroke-dasharray="2 3" vector-effect="non-scaling-stroke"/>`).join('');
  const paths = lines.map(([k, , c]) => `<polyline fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" points="${
    pts.filter((p) => p[k] != null).map((p) => `${x(p.ts)},${y(p[k])}`).join(' ')}"/>`).join('');
  const legend = lines.map(([, name, c]) => `<span><i style="border-color:${c}"></i>${name}</span>`).join('');
  const title = kind === 'load' ? 'Load %' : 'Temperature °C';
  return `<div><div class="chart-h"><span>${title}</span><span class="legend">${legend}</span></div>
    <svg class="spark" data-id="${esc(d.id)}" data-kind="${kind}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none" role="img"
      aria-label="${title}, last hour: ${lines.map(([k, name]) => `${name} now ${Math.round(pts.filter((p) => p[k] != null).pop()[k])}${s.unit}`).join(', ')}">
      ${grid}<line x1="0" x2="${W}" y1="${H - 0.5}" y2="${H - 0.5}" stroke="#cfc5b6" vector-effect="non-scaling-stroke"/>${paths}
      <line class="xh" x1="0" x2="0" y1="0" y2="${H}" stroke="#5f584c" stroke-width="1" vector-effect="non-scaling-stroke" visibility="hidden"/></svg></div>`;
}

const tip = document.getElementById('tip');
function showHover(svg, cx, cy) {
  const d = devicesById[svg.dataset.id];
  const s = SERIES[svg.dataset.kind];
  const pts = (d?.history || []).filter((p) => s.lines.some(([k]) => p[k] != null));
  if (pts.length < 2) return;
  const box = svg.getBoundingClientRect();
  const f = Math.max(0, Math.min(1, (cx - box.left) / box.width));
  const t0 = pts[0].ts, t1 = pts[pts.length - 1].ts;
  const want = t0 + f * (t1 - t0);
  const p = pts.reduce((a, q) => (Math.abs(q.ts - want) < Math.abs(a.ts - want) ? q : a));
  const xh = svg.querySelector('.xh');
  const px = ((p.ts - t0) / Math.max(1, t1 - t0) * W).toFixed(1);
  xh.setAttribute('x1', px); xh.setAttribute('x2', px); xh.setAttribute('visibility', 'visible');
  tip.textContent = `${clock(p.ts)}\n` + s.lines.filter(([k]) => p[k] != null).map(([k, name]) => `${name} ${Math.round(p[k])}${s.unit}`).join(' · ');
  tip.classList.remove('hidden');
  const tw = tip.offsetWidth;
  tip.style.left = `${Math.min(window.innerWidth - tw - 8, cx + 12)}px`;
  tip.style.top = `${cy + 14}px`;
}
function hideHover() {
  hover = null;
  tip.classList.add('hidden');
  document.querySelectorAll('.spark .xh').forEach((l) => l.setAttribute('visibility', 'hidden'));
}

function card(d, now) {
  const r = d.report || {};
  const ctl = window.CC_LOCAL && d.online;
  const memPct = r.mem?.total ? 100 * r.mem.used / r.mem.total : null;
  const disks = (r.disks || []).map((k) => meter('hard-drive', `Disk ${k.name}`, 100 * k.used / k.total, `${bytes(k.total - k.used)} free`)).join('');
  const zones = (r.temps || []);
  const live = zones.filter((z) => z.live);
  const hot = (live.length ? live : zones).reduce((a, z) => (!a || z.c > a.c ? z : a), null);
  const temp = hot ? meter('thermometer', 'CPU temp', hot.c, `${Math.round(hot.c)}°C`) : '';
  const gpus = (r.gpus || []).map((g) => g.temp != null
    ? meter('gpu', `GPU${g.util != null ? ` · ${Math.round(g.util)}%` : ''}`, g.temp, `${Math.round(g.temp)}°C`,
      { title: `${g.name}: ${Math.round(g.util ?? 0)}% load${g.mem?.total ? `, ${bytes(g.mem.used)} of ${bytes(g.mem.total)} memory` : ''}` })
    : meter('gpu', 'GPU load', g.util, null, { title: g.name })).join('');
  const bat = r.battery ? meter(r.battery.charging ? 'battery-charging' : 'battery', `Battery${r.battery.charging ? ' (charging)' : r.battery.ac ? ' (plugged in)' : ''}`, r.battery.pct, null, { invert: true }) : '';
  const charts = chart(d, 'load') + chart(d, 'temp');
  const stats = `<section class="box">
    <div class="part"><h3>Computer stats</h3><div class="meters">${meter('cpu', 'CPU', r.cpu)}${meter('memory-stick', 'Memory', memPct, r.mem ? `${bytes(r.mem.used)} / ${bytes(r.mem.total)}` : null)}${temp}${gpus}${disks}${bat}</div></div>
    ${charts ? `<div class="part"><h3>Last hour</h3><div class="charts">${charts}</div></div>` : ''}</section>`;

  // Media now playing, with controls, and the recent tracks.
  const m = r.media;
  const dis = ctl ? '' : ' disabled';
  const mediaNow = m?.title
    ? `<div class="now-row"><div><span class="t"><b>${esc(m.title)}</b>${m.artist ? ` · ${esc(m.artist)}` : ''}</span>${m.app ? `<span class="a">${esc(m.app)}${m.playing ? '' : ' · paused'}</span>` : ''}</div>
      <div class="mbtns">
        <button class="mbtn" data-act="media" data-arg="previous" data-id="${esc(d.id)}" aria-label="Previous track" title="Previous"${dis}>${icon('skip-back')}</button>
        <button class="mbtn main" data-act="media" data-arg="playpause" data-id="${esc(d.id)}" aria-label="${m.playing ? 'Pause' : 'Play'}" title="${m.playing ? 'Pause' : 'Play'}"${dis}>${icon(m.playing ? 'pause' : 'play')}</button>
        <button class="mbtn" data-act="media" data-arg="next" data-id="${esc(d.id)}" aria-label="Next track" title="Next"${dis}>${icon('skip-forward')}</button></div></div>`
    : '<p class="none">Nothing playing</p>';
  const tracks = (d.media_history || []).slice(0, MAX_ITEMS);
  const media = `<section class="box"><div class="part"><h3>Media</h3>${mediaNow}</div>
    ${tracks.length ? `<div class="part"><h3>Recent media</h3><ul class="list">${tracks.map((x) =>
      `<li class="li"><span class="v" title="${esc([x.title, x.artist, x.app].filter(Boolean).join(' · '))}">${esc(x.title)}${x.artist ? ` · ${esc(x.artist)}` : ''}${x.app ? ` <span class="muted">(${esc(x.app)})</span>` : ''}</span><span class="r">${ago(x.ts, now)}</span></li>`).join('')}</ul></div>` : ''}</section>`;

  // What is in front now, open apps, the recent stretches ("what they used") and Roblox games.
  // Roblox's window title is only "Roblox": while it is in front, show the game being played instead.
  const place = /roblox/i.test(r.focus?.app || '') && r.roblox?.place_id ? String(r.roblox.place_id) : '';
  const game = place ? ((d.roblox_history || []).find((x) => String(x.place_id) === place)?.name || `Game ${place}`) : '';
  // Kodi's window title is only "Kodi" too: show what it plays (the agent reads it from Kodi, win-3.3).
  const kodi = /kodi/i.test(r.focus?.app || '') && r.media?.app === 'Kodi' && r.media.title
    ? r.media.title + (r.media.artist ? ` · ${r.media.artist}` : '') : '';
  const focusSub = game || kodi || r.focus?.title || '';
  const focusNow = d.online
    ? (r.screen ? `<div><div class="focus-app">${r.screen === 'locked' ? 'Locked' : 'Screen off'}</div><div class="focus-sub">Not counted as screen time</div></div>`
      : r.focus?.app ? `<div><div class="focus-app">${esc(r.focus.app)}</div>${focusSub ? `<div class="focus-sub" title="${esc(focusSub)}">${esc(focusSub)}</div>` : ''}</div>` : '<p class="none">Nothing in front</p>')
    : `<div><div class="focus-app">Sleeping or powered off</div>${r.focus?.app ? `<div class="focus-sub">Last app: ${esc(r.focus.app)}${r.focus.title ? ` — ${esc(r.focus.title)}` : ''}</div>` : ''}</div>`;
  const appList = d.online ? (r.apps || []).map((a) => (typeof a === 'string' ? { name: a } : a)) : [];
  const openBtn = ctl && (d.start_apps || []).length
    ? `<button class="link-btn" data-act="launcher" data-id="${esc(d.id)}">${icon('square-plus')}Open app</button>` : '';
  // Open apps as a list like the others: the app in front first, then the rest; at most MAX_ITEMS rows.
  const front = appList.filter((a) => a.name === r.focus?.app);
  const ordered = [...front, ...appList.filter((a) => a.name !== r.focus?.app)];
  const shownApps = ordered.slice(0, MAX_ITEMS);
  const apps = `<div class="part"><h3>Open apps${appList.length ? ` (${appList.length})` : ''}${openBtn}</h3>${appList.length ? `<ul class="list">${
    shownApps.map((a) => {
      const inFront = a.name === r.focus?.app;
      const close = ctl && a.proc
        ? `<button class="li-x" data-act="app" data-id="${esc(d.id)}" data-proc="${esc(a.proc)}" data-name="${esc(a.name)}" aria-label="Close ${esc(a.name)}…" title="Close ${esc(a.name)}…">${icon('x')}</button>` : '';
      return `<li class="li"><span class="v" title="${esc(a.name)}">${esc(a.name)}</span>${inFront ? '<span class="r live">in front</span>' : ''}${close}</li>`;
    }).join('')}</ul>${ordered.length > shownApps.length ? `<p class="none small">and ${ordered.length - shownApps.length} more</p>` : ''}` : `<p class="none">${d.online ? 'None' : 'None running'}</p>`}</div>`;
  // Recent stretches, shown twice: Recent apps by app name, and Recent browser tabs with each tab.
  const all = d.activity || [];
  const stretchRow = (x, label, first = x === all[0]) => {
    const isLive = first && now - x.last_seen < LIVE_SECONDS;
    const len = x.last_seen - x.started < 60 ? Math.max(10, x.last_seen - x.started) + 's' : duration(x.last_seen - x.started);
    const text = /^https?:\/\//.test(x.url || '') ? `<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer" title="${esc(x.url)}">${label}</a>` : `<span>${label}</span>`;
    return `<li class="li"><span class="v">${text}</span><span class="r ${isLive ? 'live' : ''}">${len} · ${isLive ? 'now' : ago(x.started, now)}</span></li>`;
  };
  // Recent apps: every stretch by app name only (a browser is just "Chrome"); back-to-back stretches of the same app
  // (under 5 minutes apart) become one row.
  const appRows = [];
  for (const x of all) {
    const label = x.app; // Roblox is just "Roblox": its games are under Recent Roblox games
    const prev = appRows[appRows.length - 1];
    if (prev && prev.label === label && prev.started - x.last_seen < 300) { prev.started = Math.min(prev.started, x.started); prev.last_seen = Math.max(prev.last_seen, x.last_seen); prev.live ||= x === all[0]; continue; }
    if (appRows.length === MAX_ITEMS) break;
    appRows.push({ label, started: x.started, last_seen: x.last_seen, live: x === all[0] });
  }
  const tabRows = all.filter((x) => BROWSER_APPS.has(x.app)).slice(0, MAX_ITEMS);
  const recent = appRows.length ? `<div class="part"><h3>Recent apps</h3><ul class="list">${
    appRows.map((x) => stretchRow({ ...x, url: '' }, esc(x.label), x.live)).join('')}</ul></div>` : '';
  const manyBrowsers = new Set(tabRows.map((x) => x.app)).size > 1;
  const browser = tabRows.length ? `<div class="part"><h3>Recent browser tabs</h3><ul class="list">${
    tabRows.map((x) => stretchRow(x, `${esc((x.detail || '').replace(/^\(\d+\+?\)\s*/, '') || 'Untitled tab')}${manyBrowsers ? ` <span class="muted">(${esc(x.app)})</span>` : ''}`)).join('')}</ul></div>` : '';
  const games = (d.roblox_history || []).slice(0, MAX_ITEMS);
  const roblox = games.length ? `<div class="part"><h3>Recent Roblox games</h3><ul class="list">${
    games.map((x, i) => {
      const isLive = i === 0 && now - x.last_seen < LIVE_SECONDS;
      return `<li class="li"><span class="v">${esc(x.name || 'Game ' + x.place_id)}</span><span class="r ${isLive ? 'live' : ''}">${isLive ? 'playing now' : `${duration(Math.max(60, x.last_seen - x.started))} · ${ago(x.started, now)}`}</span></li>`;
    }).join('')}</ul></div>` : '';
  const vEvents = (d.voice_events || []).slice(0, MAX_ITEMS);
  const voice = vEvents.length ? `<div class="part"><h3>Voice alerts</h3><ul class="list">${
    vEvents.map((v) => {
      const app = [v.app, v.detail].filter(Boolean).join(' — ');
      const dur = `${(Number(v.duration_ms || 0) / 1000).toFixed(1)}s`;
      return `<li class="li"><span class="v" title="${esc(app)}">Loud sound · ${Math.round(Number(v.peak_db || 0))} dBFS · ${dur}${app ? ` <span class="muted">(${esc(app)})</span>` : ''}</span><span class="r">${ago(v.ts, now)}</span></li>`;
    }).join('')}</ul></div>` : '';
  const focus = `<section class="box"><div class="part"><h3>Focus</h3>${focusNow}</div>${apps}${recent}${browser}${roblox}${voice}</section>`;

  // Commands sent from here, and what came back.
  const actIcon = { pending: 'clock', sent: 'loader', done: 'circle-check', failed: 'circle-x' };
  const commands = window.CC_LOCAL && (d.commands || []).length ? `<section class="box"><div class="part"><h3>Commands</h3><ul class="list">${
    d.commands.slice(0, MAX_ITEMS).map((c) => `<li class="li ${c.status}">${icon(actIcon[c.status] || 'dot')}<span class="v"><b>${esc(c.label || c.action)}</b>${
      c.result ? ` — ${esc(c.result)}` : c.status === 'pending' ? ' — waiting for the device' : c.status === 'sent' ? ' — running' : ''}</span><span class="r">${ago(c.done_at || c.created, now)}</span></li>`).join('')}</ul></div></section>` : '';

  const svcList = (r.services || []).slice(0, MAX_ITEMS), siteList = (r.sites || []).slice(0, MAX_ITEMS);
  const svcs = svcList.length ? `<div class="part"><h3>Services</h3><ul class="list">${
    svcList.map((s) => {
      const up = /^(active|running)$/i.test(s.state);
      return `<li class="li"><span class="v mono">${esc(s.name)}</span><span class="dot ${up ? 'on' : ''}" role="img" aria-label="${esc(s.state)}" title="${esc(s.state)}"></span></li>`;
    }).join('')}</ul></div>` : '';
  const sites = siteList.length ? `<div class="part"><h3>Sites</h3><ul class="list">${
    siteList.map((s) => {
      const up = String(s.status) === '200';
      return `<li class="li"><span class="v mono"><a href="http://${esc(s.url)}/" target="_blank" rel="noopener noreferrer">${esc(s.url)}</a>${s.commit ? `<span class="site-commit">${esc(s.commit)}</span>` : ''}</span><span class="dot ${up ? 'on' : ''}" role="img" aria-label="HTTP ${esc(s.status)}" title="HTTP ${esc(s.status)}"></span></li>`;
    }).join('')}</ul></div>` : '';

  // System: Windows series, edition, feature version, build and the agent version, from the report.
  const osm = /^(.*?)\s*\(([\d.]+)\)\s*$/.exec(r.os || '') || [null, r.os || '', ''];
  const sm = /^(Windows(?: Server)? \S+)\s*(.*)$/.exec(osm[1]) || [null, osm[1], ''];
  const sysRows = [['Windows', sm[1]], ['Edition', sm[2]], ['Version', r.os_release], ['Build', r.os_build || osm[2]], ['Agent', r.agent]]
    .filter(([, v]) => v);
  const sys = sysRows.length ? `<div class="part"><h3>System</h3><ul class="list">${
    sysRows.map(([k, v]) => `<li class="li"><span class="v muted">${k}</span><span class="r">${esc(v)}</span></li>`).join('')}</ul></div>` : '';
  // System, services and sites share one box.
  const system = sys || svcs || sites ? `<section class="box">${sys}${svcs}${sites}</section>` : '';

  const status = d.online ? 'online' : `offline · ${ago(d.last_seen, now)}`;
  return `<article class="card ${d.online ? '' : 'offline'}">
    <header class="card-head">
      <div class="row1"><span class="dot ${d.online ? 'on' : ''}" role="img" aria-label="${status}" title="${status}"></span><h2 title="${esc(d.name)}">${esc(d.name)}</h2>
        ${window.CC_LOCAL ? `<button class="icon-btn" data-act="manage" data-id="${esc(d.id)}" aria-label="Device actions for ${esc(d.name)}" aria-haspopup="menu" title="Rename or remove">${icon('ellipsis')}</button>` : ''}</div>
      ${r.ip ? `<div class="sub mono">${esc(r.ip)}</div>` : ''}
    </header>
    <div class="card-body">${stats}${media}${focus}${commands}${system}</div>
    <footer class="card-foot mono"><span>up ${duration(r.uptime)}</span><span>${d.online ? `updated ${ago(d.last_seen, now)}` : `offline ${ago(d.last_seen, now)}`}</span></footer>
  </article>`;
}

// The lists the page already holds per device. Each poll sends the newest id/time of each list (a cursor) and the API returns only
// rows from there on (d.inc), so a poll reads a handful of database rows instead of whole tables (D1 free plan: 5M reads a day).
const ACTIVITY_KEEP = 60, MEDIA_KEEP = 15, VOICE_KEEP = 10;
let store = {};
function cursorQuery() {
  const c = {};
  for (const [id, s] of Object.entries(store)) {
    c[id] = [s.activity[0]?.id || 0, s.media_history[0]?.ts || 0, s.roblox_history[0]?.id || 0, s.history[s.history.length - 1]?.ts || 0, s.voice_events[0]?.ts || 0];
  }
  return Object.keys(c).length ? `?cur=${encodeURIComponent(JSON.stringify(c))}` : '';
}
function mergeLists(data) {
  const byId = (fresh, old, n) => {
    const ids = new Set(fresh.map((x) => x.id));
    return [...fresh, ...old.filter((x) => !ids.has(x.id))].sort((a, b) => b.id - a.id).slice(0, n);
  };
  const byTs = (fresh, old, n) => {
    const seen = new Set(fresh.map((x) => x.ts));
    return [...fresh, ...old.filter((x) => !seen.has(x.ts))].sort((a, b) => b.ts - a.ts).slice(0, n);
  };
  const next = {};
  for (const d of data.devices) {
    const s = store[d.id];
    const lists = !d.inc || !s
      ? { activity: d.activity || [], media_history: d.media_history || [], roblox_history: d.roblox_history || [], history: d.history || [], voice_events: d.voice_events || [] }
      : {
        activity: byId(d.activity || [], s.activity, ACTIVITY_KEEP),
        roblox_history: byId(d.roblox_history || [], s.roblox_history, MEDIA_KEEP),
        media_history: [...(d.media_history || []), ...s.media_history].slice(0, MEDIA_KEEP),
        history: [...s.history, ...(d.history || [])].filter((p) => p.ts > data.now - 3600),
        voice_events: byTs(d.voice_events || [], s.voice_events || [], VOICE_KEEP),
      };
    next[d.id] = lists;
    Object.assign(d, lists);
  }
  store = next;
}

async function refresh() {
  try {
    const res = await fetch(`${API}/devices${cursorQuery()}`, { cache: 'no-store' });
    if (res.status === 401 || res.status === 403) { location.reload(); return; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    mergeLists(data);
    if (data.me) ccShell.setMe(data.me.email);
    devicesById = Object.fromEntries(data.devices.map((d) => [d.id, d]));
    const online = data.devices.filter((d) => d.online).length;
    const summary = `${data.devices.length} device${data.devices.length === 1 ? '' : 's'} · ${online} online`;
    document.getElementById('summary').textContent = summary;
    ccShell.setSummary(summary);
    document.getElementById('grid').innerHTML = data.devices.map((d) => card(d, data.now)).join('');
    document.getElementById('empty').classList.toggle('hidden', data.devices.length > 0);
    lucide.createIcons();
    if (hover) {
      const svg = document.querySelector(`.spark[data-id="${CSS.escape(hover.id)}"][data-kind="${hover.kind}"]`);
      if (svg) showHover(svg, hover.x, hover.y); else hideHover();
    }
  } catch (e) {
    document.getElementById('summary').textContent = 'cannot reach the API';
  }
}

async function post(action, body) {
  const res = await fetch(`${API}/${action}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) alert(out.error || 'Request failed');
  refresh();
  return out;
}

function sendCommand(device, action, arg) {
  fastUntil = Date.now() + 20000;
  return post('command', { device, action, arg });
}

// One dialog for device actions, app actions and the app launcher.
const dlg = document.getElementById('dlg');
function openDialog(title, sub, body) {
  dlg.innerHTML = `<div class="dlg-head"><div><h2>${title}</h2>${sub ? `<p class="muted small">${sub}</p>` : ''}</div>
    <button class="icon-btn" data-cmd="cancel" aria-label="Close dialog">${icon('x')}</button></div><div class="dlg-body">${body}</div>`;
  lucide.createIcons();
  dlg.showModal();
}
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

// The ⋯ button on a card opens a small drop-down menu under it (outside the grid, so the 5-second redraw leaves it open).
const menu = document.getElementById('menu');
let menuDev = null;
function closeMenu() { menu.classList.add('hidden'); menuDev = null; }
function openMenu(btn, dev) {
  if (menuDev === dev.id) { closeMenu(); return; }
  menuDev = dev.id;
  menu.innerHTML = `<button type="button" role="menuitem" data-cmd="rename">${icon('pencil')}Rename</button>
    <button type="button" role="menuitem" class="danger" data-cmd="delete">${icon('trash-2')}Remove</button>`;
  lucide.createIcons({ root: menu });
  menu.classList.remove('hidden');
  const r = btn.getBoundingClientRect();
  const top = r.bottom + 4 + menu.offsetHeight > window.innerHeight ? Math.max(8, r.top - menu.offsetHeight - 4) : r.bottom + 4;
  menu.style.top = `${top}px`;
  menu.style.left = `${Math.max(8, r.right - menu.offsetWidth)}px`;
  menu.querySelector('button').focus({ preventScroll: true });
}
menu.addEventListener('click', (e) => {
  const b = e.target.closest('[data-cmd]');
  const dev = devicesById[menuDev];
  closeMenu();
  if (!b || !dev) return;
  if (b.dataset.cmd === 'rename') {
    const name = prompt('New name for this device:', dev.name || '');
    if (name) post('rename', { id: dev.id, name });
  } else if (confirm(`Remove ${dev.name}? The card comes back if its agent keeps reporting.`)) post('delete', { id: dev.id });
});
document.addEventListener('click', (e) => { if (menuDev && !menu.contains(e.target) && !e.target.closest('[data-act="manage"]')) closeMenu(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && menuDev) closeMenu(); });
window.addEventListener('scroll', () => { if (menuDev) closeMenu(); }, { passive: true });
window.addEventListener('resize', () => { if (menuDev) closeMenu(); });

function appDialog(dev, proc, name) {
  openDialog(`${icon('app-window')}${esc(name)}`, `on ${esc(dev.name)}`, `<div class="dlg-actions">
      <button class="btn ghost" data-cmd="close">${icon('x')}Close</button>
      <button class="btn danger" data-cmd="kill">${icon('octagon-x')}Force close</button></div>
    <p class="muted small">Close works like clicking ✕: the app may ask to save first. Force close ends it immediately; unsaved work is lost.</p>`);
  dlg.onclick = (e) => {
    const b = e.target.closest('[data-cmd]');
    if (!b) return;
    dlg.close();
    if (b.dataset.cmd !== 'cancel') sendCommand(dev.id, b.dataset.cmd, proc);
  };
}

function launcherDialog(dev) {
  const apps = dev.start_apps || [];
  openDialog(`${icon('square-plus')}Open an app on ${esc(dev.name)}`, 'Pick an installed app to start it on the PC.',
    `<div class="search-wrap">${icon('search')}<input id="appSearch" class="search" type="search" placeholder="Search ${apps.length} apps…" autocomplete="off" aria-label="Search apps"></div>
    <div class="app-list" id="appList"></div>`);
  const list = document.getElementById('appList');
  const render = (q) => {
    q = q.trim().toLowerCase();
    const all = apps.filter((a) => !q || a.name.toLowerCase().includes(q));
    const hits = all.slice(0, MAX_ITEMS);
    list.innerHTML = hits.map((a) => `<button class="app-item" data-app="${esc(a.id)}">${esc(a.name)}<span>Open</span></button>`).join('')
      + (all.length > hits.length ? `<p class="muted small">${all.length - hits.length} more: type to narrow it down</p>` : '')
      || '<p class="muted">No match</p>';
  };
  document.getElementById('appSearch').addEventListener('input', (e) => render(e.target.value));
  render('');
  dlg.onclick = (e) => {
    if (e.target.closest('[data-cmd="cancel"]')) { dlg.close(); return; }
    const b = e.target.closest('[data-app]');
    if (!b) return;
    dlg.close();
    sendCommand(dev.id, 'open', b.dataset.app);
  };
  document.getElementById('appSearch').focus();
}

const grid = document.getElementById('grid');
grid.addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const id = b.dataset.id;
  const dev = devicesById[id];
  switch (b.dataset.act) {
    case 'manage': e.stopPropagation(); openMenu(b, dev); break;
    case 'app': appDialog(dev, b.dataset.proc, b.dataset.name); break;
    case 'launcher': launcherDialog(dev); break;
    case 'media': sendCommand(id, 'media', b.dataset.arg); break;
  }
});
grid.addEventListener('mousemove', (e) => {
  const svg = e.target.closest('.spark');
  if (!svg) { if (hover) hideHover(); return; }
  document.querySelectorAll('.spark .xh').forEach((l) => { if (!svg.contains(l)) l.setAttribute('visibility', 'hidden'); });
  hover = { id: svg.dataset.id, kind: svg.dataset.kind, x: e.clientX, y: e.clientY };
  showHover(svg, e.clientX, e.clientY);
});
grid.addEventListener('mouseleave', hideHover);

// Old links to the dashboard's add panel (./?add) go to the add page.
if (new URLSearchParams(location.search).has('add')) location.replace('add');

lucide.createIcons();
refresh();
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });
let lastPoll = Date.now();
setInterval(() => {
  // Don't redraw under an open dialog; poll faster right after a command.
  if (dlg.open || document.hidden) return;   // free plan: no polling while the tab is hidden
  const every = Date.now() < fastUntil ? 1000 : POLL_MS;
  if (Date.now() - lastPoll >= every) { lastPoll = Date.now(); refresh(); }
}, 500);
