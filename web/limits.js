// Limits page: global limits, short-form lock, and per-PC loud sound detection switches.
const API = 'api';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function minsToHours(m) {
  return Math.round((Number(m || 0) / 60) * 100) / 100;
}

function updateLockLabel() {
  const on = $('lock-rot').checked;
  $('lock-rot-lbl').textContent = on ? 'Yes (closes short-form tab)' : 'No (alerts only)';
}
$('lock-rot').addEventListener('change', updateLockLabel);

function applyLimits(lim, updated) {
  $('lim-rot').value = minsToHours(lim.rot?.limit ?? 60);
  $('lock-rot').checked = !!lim.rot?.lock;
  updateLockLabel();
  $('lim-games').value = minsToHours(lim.games?.limit ?? 90);
  $('lim-bedtime').value = lim.bedtime?.limit ?? 20;
  $('lim-negative').value = lim.negative?.limit ?? 1;
  $('lim-focus').value = lim.focus?.limit ?? 5;
  $('lim-audio').value = lim.audio?.limit ?? 0;
  $('lim-loud-frames').value = lim.scream_frames?.limit ?? 4;
  $('lim-loud-db').value = lim.scream_db?.limit ?? -18;
  $('savedAt').textContent = updated
    ? `Saved ${new Date(updated * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`
    : 'Default settings';
}

function hasVoiceAgent(ver) {
  const m = /^win-(\d+)\.(\d+)$/.exec(ver || '');
  return !!m && (Number(m[1]) > 3 || (Number(m[1]) === 3 && Number(m[2]) >= 11));
}

function voiceStateText(d) {
  if (!d.online) return d.voice_detect ? 'Offline · turns on when online' : 'Offline';
  if (!d.voice_debug && d.voice?.debug) return 'Closing debug window…';
  const st = d.voice?.state;
  const mic = d.voice?.mic ? ` · ${d.voice.mic}` : '';
  if (st === 'listening') return `Listening${mic}${d.voice_debug ? (d.voice?.debug ? ' · debug window open' : ' · debug window closed on the PC: click Debug to reopen') : ''}`;
  if (st === 'paused') return 'Paused (locked or screen off)';
  if (st === 'no-mic') return 'No usable microphone found';
  if (st === 'no-audio') return 'Waiting for an audio input or output';
  if (st === 'error') return 'Audio detection unavailable';
  if (d.voice_detect) return d.agent && !hasVoiceAgent(d.agent) ? `Updating agent (${d.agent})…` : 'Starting…';
  return 'Off';
}

// Off | On | Debug per PC. Debug = the detector on, plus a window on that PC with live peak levels (the sound stays in
// that PC's memory: nothing is sent or saved).
const MODES = [['off', 'Off'], ['on', 'On'], ['debug', 'Debug']];
const modeOf = (d) => (!d.voice_detect ? 'off' : d.voice_debug ? 'debug' : 'on');

function renderVoiceDevices(devices) {
  const list = $('voiceList');
  if (!devices.length) {
    list.innerHTML = '<p class="muted small voice-empty">No PCs registered yet.</p>';
    $('voiceCount').textContent = '';
    return;
  }
  const onCount = devices.filter((d) => d.voice_detect).length;
  $('voiceCount').textContent = `${onCount} of ${devices.length} on`;
  list.innerHTML = devices.map((d) => `
    <div class="voice-row">
      <div class="voice-pc">
        <span class="dot ${d.online ? 'on' : ''}" title="${d.online ? 'online' : 'offline'}"></span>
        <div>
          <b>${esc(d.name)}</b>
          <span class="muted small">${esc(voiceStateText(d))}</span>
        </div>
      </div>
      <div class="seg" role="radiogroup" aria-label="Loud sound detection on ${esc(d.name)}">
        ${MODES.map(([m, label]) => `<button type="button" role="radio" class="seg-btn" data-id="${esc(d.id)}" data-name="${esc(d.name)}" data-mode="${m}"
          aria-checked="${modeOf(d) === m}"${m === 'debug' ? ' title="On, and a window on that PC shows its live mic level. Nothing is sent or saved."' : ''}>${label}</button>`).join('')}
      </div>
    </div>`).join('');

  list.querySelectorAll('.seg-btn').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const d = devices.find((x) => x.id === btn.dataset.id);
      const mode = btn.dataset.mode;
      // Debug again: reopens the PC's window if it was closed there.
      if (!d || (modeOf(d) === mode && !(mode === 'debug' && d.voice?.state === 'listening' && !d.voice?.debug))) return;
      const group = btn.closest('.seg');
      const status = $('voiceStatus');
      group.querySelectorAll('.seg-btn').forEach((b) => { b.disabled = true; b.setAttribute('aria-checked', String(b === btn)); });
      status.textContent = `Saving ${btn.dataset.name}…`;
      try {
        const res = await fetch(`${API}/voice-setting`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ device: d.id, mode }),
        });
        const out = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
        d.voice_detect = mode !== 'off'; d.voice_debug = mode === 'debug';
        if (mode === 'debug' && d.voice) d.voice.debug = true;
        status.textContent = mode === 'debug' ? `${d.name}: on, and its audio debugger opens on that PC on its next sync.`
          : `${d.name}: ${mode === 'on' ? 'on' : 'off'}. Picks up within a minute.`;
      } catch (err) {
        status.textContent = `Could not update ${btn.dataset.name}: ${err.message}`;
      }
      renderVoiceDevices(devices);
    });
  });
}

function renderVoiceEvents(events) {
  const wrap = $('voiceEventsWrap');
  const ul = $('voiceEvents');
  if (!events.length) {
    wrap.classList.add('hidden');
    ul.innerHTML = '';
    return;
  }
  wrap.classList.remove('hidden');
  ul.innerHTML = events.map((ev) => {
    const when = new Date(ev.ts * 1000).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
    const dur = `${(Number(ev.duration_ms || 0) / 1000).toFixed(1)}s`;
    const db = `${Math.round(Number(ev.peak_db || 0))} dBFS`;
    const app = [ev.app, ev.detail].filter(Boolean).join(' — ');
    return `<li class="li"><span class="v"><b>${esc(ev.device_name || ev.device)}</b> · ${db} · ${dur}${app ? ` <span class="muted">(${esc(app)})</span>` : ''}</span><span class="r mono">${esc(when)}</span></li>`;
  }).join('');
}

let timer = null;
function schedule() {
  clearInterval(timer);
  timer = setInterval(() => { if (!document.hidden) refreshVoice(); }, 15000);
}

async function refreshVoice() {
  if (document.querySelector('.seg-btn:disabled')) return;
  try {
    const res = await fetch(`${API}/limits`, { cache: 'no-store' });
    if (!res.ok || document.querySelector('.seg-btn:disabled')) return;
    const data = await res.json();
    renderVoiceDevices(data.devices || []);
    renderVoiceEvents(data.voice_events || []);
  } catch {}
}

async function load() {
  try {
    const res = await fetch(`${API}/limits`, { cache: 'no-store' });
    if (res.status === 401 || res.status === 403) { location.reload(); return; }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (data.me) ccShell.setMe(data.me.email);
    applyLimits(data.limits || {}, data.updated);
    renderVoiceDevices(data.devices || []);
    renderVoiceEvents(data.voice_events || []);
    schedule();
  } catch (e) {
    $('saveStatus').textContent = `Could not load limits: ${e.message}`;
  }
}

$('limitsForm').addEventListener('submit', async (e) => {
  e.preventDefault();
  const btn = $('saveBtn');
  const status = $('saveStatus');
  btn.disabled = true;
  status.textContent = 'Saving…';
  try {
    const payload = {
      limits: {
        rot: { limit: Math.round((Number($('lim-rot').value) || 0) * 60), lock: $('lock-rot').checked },
        games: { limit: Math.round((Number($('lim-games').value) || 0) * 60), lock: false },
        bedtime: { limit: Math.round(Number($('lim-bedtime').value) || 0), lock: false },
        negative: { limit: Math.round(Number($('lim-negative').value) || 0), lock: false },
        focus: { limit: Math.round(Number($('lim-focus').value) || 0), lock: false },
        audio: { limit: Math.round(Number($('lim-audio').value) || 0), lock: false },
        scream_frames: { limit: Number($('lim-loud-frames').value), lock: false },
        scream_db: { limit: Number($('lim-loud-db').value), lock: false },
      },
    };
    const res = await fetch(`${API}/limits`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    applyLimits(out.limits, out.updated);
    status.textContent = 'Saved. PCs pick up changes within a minute.';
  } catch (err) {
    status.textContent = `Save failed: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
});

lucide.createIcons();
load();
