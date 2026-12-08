// Command center dashboard: polls the API and renders one card per device.
const API = 'api'; // relative: /api on cc.situs.id, /for-fun/cc/api on local Apache
window.CC_LOCAL = true; // the Worker only serves this page to the owner
const POLL_MS = 5000;
let setup = null;
let devicesById = {};
let fastUntil = 0;   // poll every second for a while after sending a command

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
function osIcon(os = '') {
  os = os.toLowerCase();
  if (os.includes('mac')) return 'laptop';
  if (os.includes('windows')) return 'monitor';
  if (os.includes('linux')) return 'server';
  return 'cpu';
}
function level(p) { return p >= 90 ? 'bad' : p >= 75 ? 'warn' : ''; }

function meter(label, pct, detail, invert = false) {
  if (pct == null || isNaN(pct)) return '';
  pct = Math.max(0, Math.min(100, pct));
  return `<div class="meter"><div class="lbl"><span>${esc(label)}</span><span>${esc(detail ?? Math.round(pct) + '%')}</span></div>
    <div class="bar"><div class="fill ${level(invert ? 100 - pct : pct)}" style="width:${pct}%"></div></div></div>`;
}

function spark(history) {
  const pts = (history || []).filter((h) => h.cpu != null);
  if (pts.length < 2) return '';
  const w = 300, h = 36;
  const t0 = pts[0].ts, t1 = pts[pts.length - 1].ts || t0 + 1;
  const line = (key) => pts.filter((p) => p[key] != null).map((p) =>
    `${((p.ts - t0) / Math.max(1, t1 - t0) * w).toFixed(1)},${(h - (p[key] / 100) * (h - 2) - 1).toFixed(1)}`).join(' ');
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" aria-label="CPU and memory, last hour">
    <polyline fill="none" stroke="#58a6ff" stroke-width="1.5" vector-effect="non-scaling-stroke" points="${line('cpu')}"/>
    <polyline fill="none" stroke="#d29922" stroke-width="1.5" vector-effect="non-scaling-stroke" points="${line('mem')}"/>
    <polyline fill="none" stroke="#f85149" stroke-width="1.5" vector-effect="non-scaling-stroke" points="${line('temp')}"/>
    <polyline fill="none" stroke="#bc8cff" stroke-width="1.5" vector-effect="non-scaling-stroke" points="${line('gpu_temp')}"/></svg>
    <div class="small muted">last hour · <span style="color:#58a6ff">CPU %</span> · <span style="color:#d29922">memory %</span>${pts.some((p) => p.temp != null) ? ' · <span style="color:#f85149">CPU °C</span>' : ''}${pts.some((p) => p.gpu_temp != null) ? ' · <span style="color:#bc8cff">GPU °C</span>' : ''}</div>`;
}

function card(d, now) {
  const r = d.report || {};
  const memPct = r.mem?.total ? 100 * r.mem.used / r.mem.total : null;
  const disks = (r.disks || []).map((k) => meter(`Disk ${k.name}`, 100 * k.used / k.total, `${bytes(k.total - k.used)} free`)).join('');
  const zones = (r.temps || []);
  const live = zones.filter((z) => z.live);
  const hot = (live.length ? live : zones).reduce((a, z) => (!a || z.c > a.c ? z : a), null);
  const temp = hot ? meter('CPU temp', hot.c, `${Math.round(hot.c)}°C`) : '';
  const gpus = (r.gpus || []).map((g) =>
    meter(`GPU temp (${g.name})`, g.temp, `${Math.round(g.temp)}°C`) +
    meter(`GPU load (${g.name})`, g.util, `${Math.round(g.util)}%${g.mem?.total ? ` · ${bytes(g.mem.used)}` : ''}`)).join('');
  const bat = r.battery ? meter(`Battery${r.battery.charging ? ' (charging)' : r.battery.ac ? ' (plugged in)' : ''}`, r.battery.pct, null, true) : '';

  const focus = r.focus?.app
    ? `<div class="row">${icon('app-window')}<span class="v">Focused: <b>${esc(r.focus.app)}</b>${r.focus.title ? ` — ${esc(r.focus.title)}` : ''}</span></div>` : '';
  const ctl = window.CC_LOCAL && d.online;
  const m = r.media;
  const mediaBtns = ctl && m?.title ? `<span class="media-btns">
      <button class="icon-btn" data-act="media" data-arg="previous" data-id="${esc(d.id)}" title="Previous">${icon('skip-back')}</button>
      <button class="icon-btn" data-act="media" data-arg="playpause" data-id="${esc(d.id)}" title="${m.playing ? 'Pause' : 'Play'}">${icon(m.playing ? 'pause' : 'play')}</button>
      <button class="icon-btn" data-act="media" data-arg="next" data-id="${esc(d.id)}" title="Next">${icon('skip-forward')}</button></span>` : '';
  const media = m?.title
    ? `<div class="row ${m.playing ? 'playing' : ''}">${icon(m.playing ? 'circle-play' : 'circle-pause')}<span class="v"><b>${esc(m.title)}</b>${m.artist ? ` · ${esc(m.artist)}` : ''}${m.app ? ` <span class="muted">(${esc(m.app)})</span>` : ''}</span>${mediaBtns}</div>`
    : `<div class="row">${icon('music')}<span class="v muted">Nothing playing</span></div>`;

  const tracks = d.media_history || [];
  const mediaLog = tracks.length ? `<div class="section"><h3>${icon('music')}Recently played</h3><div class="activity">${
    tracks.map((x) => `<div class="act"><span class="v"><b>${esc(x.title)}</b>${x.artist ? ` · ${esc(x.artist)}` : ''}${x.app ? ` <span class="muted">(${esc(x.app)})</span>` : ''}</span><span class="muted">${ago(x.ts, now)}</span></div>`).join('')}</div></div>` : '';

  const stretches = d.activity || [];
  const usageLog = stretches.length ? `<div class="section"><h3>${icon('monitor')}What they used</h3><div class="activity">${
    stretches.map((x, i) => {
      const label = x.app === 'Roblox' ? (x.place_id ? `Roblox game: ${x.name || 'Game ' + x.place_id}` : 'Roblox') : x.detail ? `${x.app}: ${x.detail}` : x.app;
      const live = i === 0 && now - x.last_seen < 60;
      const link = /^https?:\/\//.test(x.url || '') ? `<a href="${esc(x.url)}" target="_blank" rel="noopener noreferrer" title="${esc(x.url)}">${esc(label)}</a>` : esc(label);
      return `<div class="act"><span class="v"><b>${link}</b> <span class="muted">${live ? '· now' : '· ' + (x.last_seen - x.started < 60 ? Math.max(10, x.last_seen - x.started) + 's' : duration(x.last_seen - x.started))}</span></span><span class="muted">${ago(x.started, now)}</span></div>`;
    }).join('')}</div></div>` : '';

  const games = d.roblox_history || [];
  const robloxLog = games.length ? `<div class="section"><h3>${icon('gamepad-2')}Roblox games</h3><div class="activity">${
    games.map((x, i) => {
      const live = i === 0 && now - x.last_seen < 60;
      return `<div class="act"><span class="v"><b>${esc(x.name || 'Game ' + x.place_id)}</b>${live ? ' <span class="muted">(playing now)</span>' : ` <span class="muted">· ${duration(Math.max(60, x.last_seen - x.started))}</span>`}</span><span class="muted">${ago(x.started, now)}</span></div>`;
    }).join('')}</div></div>` : '';

  const appList = (r.apps || []).map((a) => (typeof a === 'string' ? { name: a } : a));
  const openBtn = ctl && (d.start_apps || []).length
    ? `<button class="link-btn" data-act="launcher" data-id="${esc(d.id)}">${icon('square-plus')}Open app</button>` : '';
  const apps = appList.length || openBtn ? `<div class="section"><h3>${icon('layout-grid')}Open apps (${appList.length})${openBtn}</h3><div class="chips">${
    appList.map((a) => {
      const cls = `chip ${a.name === r.focus?.app ? 'focus' : ''}`;
      return ctl && a.proc
        ? `<button class="${cls} chip-btn" data-act="app" data-id="${esc(d.id)}" data-proc="${esc(a.proc)}" data-name="${esc(a.name)}" title="Close…">${esc(a.name)}${icon('x')}</button>`
        : `<span class="${cls}">${esc(a.name)}</span>`;
    }).join('')}</div></div>` : '';
  const svcs = (r.services || []).length ? `<div class="section"><h3>${icon('activity')}Services</h3><div class="chips">${
    r.services.map((s) => `<span class="chip ${/^(active|running)$/i.test(s.state) ? 'ok' : 'bad'}" title="${esc(s.state)}">${esc(s.name)}</span>`).join('')}</div></div>` : '';
  const sites = (r.sites || []).length ? `<div class="section"><h3>${icon('globe')}Sites</h3><div class="sites">${
    r.sites.map((s) => `<div class="site"><span class="dot ${String(s.status) === '200' ? 'on' : ''}" title="HTTP ${esc(s.status)}"></span>
      <a href="http://${esc(s.url)}/" target="_blank" rel="noopener">${esc(s.url)}</a><code>${esc(s.commit || '')}</code></div>`).join('')}</div></div>` : '';

  const actIcon = { pending: 'clock', sent: 'loader', done: 'circle-check', failed: 'circle-x' };
  const activity = window.CC_LOCAL && (d.commands || []).length ? `<div class="section"><h3>${icon('history')}Activity</h3><div class="activity">${
    d.commands.map((c) => `<div class="act ${c.status}">${icon(actIcon[c.status] || 'dot')}<span class="v"><b>${esc(c.label || c.action)}</b>${
      c.result ? ` — ${esc(c.result)}` : c.status === 'pending' ? ' — waiting for the device' : c.status === 'sent' ? ' — running' : ''}</span><span class="muted">${ago(c.done_at || c.created, now)}</span></div>`).join('')}</div></div>` : '';

  const manage = window.CC_LOCAL ? `<button class="icon-btn" data-act="rename" data-id="${esc(d.id)}" title="Rename">${icon('pencil')}</button>
      <button class="icon-btn" data-act="delete" data-id="${esc(d.id)}" title="Remove">${icon('trash-2')}</button>` : '';

  return `<article class="card ${d.online ? '' : 'offline'}">
    <div class="head"><span class="os">${icon(osIcon(r.os))}</span>
      <div class="title"><div class="name">${esc(d.name)}</div><div class="sub">${esc(r.os || 'unknown OS')}${r.ip ? ` · ${esc(r.ip)}` : ''}</div></div>
      <span class="status"><span class="dot ${d.online ? 'on' : ''}"></span>${d.online ? 'online' : 'offline · ' + ago(d.last_seen, now)}</span>${manage}</div>
    <div class="now">${focus}${media}</div>
    <div class="meters">${meter('CPU', r.cpu)}${meter('Memory', memPct, r.mem ? `${bytes(r.mem.used)} / ${bytes(r.mem.total)}` : null)}${temp}${gpus}${disks}${bat}</div>
    ${spark(d.history)}${usageLog}${mediaLog}${robloxLog}${apps}${activity}${svcs}${sites}
    <div class="foot"><span>up ${duration(r.uptime)}</span><span>updated ${ago(d.last_seen, now)}</span></div>
  </article>`;
}

async function refresh() {
  try {
    const res = await fetch(`${API}/devices`, { cache: 'no-store' });
    if (res.status === 401 || res.status === 403) { location.reload(); return; }
    const data = await res.json();
    if (data.me) document.getElementById('me').textContent = data.me.email;
    devicesById = Object.fromEntries(data.devices.map((d) => [d.id, d]));
    const online = data.devices.filter((d) => d.online).length;
    document.getElementById('summary').textContent =
      `${data.devices.length} device${data.devices.length === 1 ? '' : 's'} · ${online} online`;
    document.getElementById('grid').innerHTML = data.devices.map((d) => card(d, data.now)).join('');
    document.getElementById('empty').classList.toggle('hidden', data.devices.length > 0);
    lucide.createIcons();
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

// One dialog for app actions and the app launcher.
const dlg = document.getElementById('dlg');
function openDialog(html) {
  dlg.innerHTML = html;
  lucide.createIcons();
  dlg.showModal();
}
dlg.addEventListener('click', (e) => { if (e.target === dlg) dlg.close(); });

function appDialog(dev, proc, name) {
  openDialog(`<h2>${icon('app-window')}${esc(name)}</h2>
    <p class="muted">on ${esc(dev.name)}</p>
    <div class="dlg-actions">
      <button class="btn" data-cmd="close">${icon('x')}Close</button>
      <button class="btn danger" data-cmd="kill">${icon('octagon-x')}Force close</button>
      <button class="btn ghost" data-cmd="cancel">Cancel</button>
    </div>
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
  openDialog(`<h2>${icon('square-plus')}Open an app on ${esc(dev.name)}</h2>
    <input id="appSearch" class="search" placeholder="Search ${apps.length} apps…" autocomplete="off">
    <div class="app-list" id="appList"></div>`);
  const list = document.getElementById('appList');
  const render = (q) => {
    q = q.trim().toLowerCase();
    const hits = apps.filter((a) => !q || a.name.toLowerCase().includes(q)).slice(0, 200);
    list.innerHTML = hits.map((a) => `<button class="app-item" data-app="${esc(a.id)}">${esc(a.name)}</button>`).join('')
      || '<p class="muted">No match</p>';
  };
  document.getElementById('appSearch').addEventListener('input', (e) => render(e.target.value));
  render('');
  dlg.onclick = (e) => {
    const b = e.target.closest('[data-app]');
    if (!b) return;
    dlg.close();
    sendCommand(dev.id, 'open', b.dataset.app);
  };
  document.getElementById('appSearch').focus();
}

document.getElementById('grid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const id = b.dataset.id;
  const dev = devicesById[id];
  switch (b.dataset.act) {
    case 'rename': {
      const name = prompt('New name for this device:', dev?.name || '');
      if (name) post('rename', { id, name });
      break;
    }
    case 'delete':
      if (confirm('Remove this device? It comes back if its agent keeps reporting.')) post('delete', { id });
      break;
    case 'app': appDialog(dev, b.dataset.proc, b.dataset.name); break;
    case 'launcher': launcherDialog(dev); break;
    case 'media': sendCommand(id, 'media', b.dataset.arg); break;
  }
});

async function newCode() {
  document.getElementById('cmd').textContent = '…';
  const res = await fetch(`${API}/install-code`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
  const out = await res.json();
  if (!res.ok) { document.getElementById('cmd').textContent = out.error || 'failed'; return; }
  document.getElementById('cmd').textContent = out.command;
  const until = new Date(out.expires * 1000).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  document.getElementById('cmdNote').textContent = `Valid until ${until}, once. Installs to %LOCALAPPDATA%\\cc-agent and starts at logon.`;
}

document.getElementById('addBtn').addEventListener('click', () => {
  const p = document.getElementById('addPanel');
  p.classList.toggle('hidden');
  if (!p.classList.contains('hidden')) newCode();
});
document.getElementById('newCodeBtn').addEventListener('click', newCode);
document.getElementById('copyBtn').addEventListener('click', () =>
  navigator.clipboard.writeText(document.getElementById('cmd').textContent));
document.getElementById('logoutBtn').addEventListener('click', async () => {
  await fetch('https://auth.situs.id/logout', { method: 'POST', credentials: 'include' }).catch(() => {});
  location.reload();
});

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
