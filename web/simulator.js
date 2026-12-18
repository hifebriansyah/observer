// Simulator page: preview limit alert popups and the morning check-in window on a chosen PC.
const API = 'api';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

let devices = [];
let selectedPc = '';
let selectedKind = '5m';
let selectedPose = 'neutral';
let selectedTone = 'ok';
const timers = { alert: null, checkin: null, message: null };

const POSES = [
  ['neutral', 'Neutral'],
  ['ok', 'Thumbs up'],
  ['great', 'Great'],
  ['hand-waist', 'Reminder'],
  ['prevent', 'Stop'],
  ['sad', 'Sad'],
  ['cry', 'Cry'],
  ['dont-know', 'Shrug'],
];

const dotOf = (d) => `<span class="dot${d.online ? ' on' : ''}" role="img" aria-label="${d.online ? 'online' : 'offline'}"></span>`;

function renderPcPicker() {
  const cur = devices.find((d) => d.id === selectedPc) || devices[0];
  selectedPc = cur?.id || '';
  $('simPcName').textContent = cur ? cur.name : 'No PCs yet';
  $('simPcDot').className = `dot${cur?.online ? ' on' : ''}${cur ? '' : ' hidden'}`;
  $('simPc').disabled = devices.length < 2;
  $('sendAlertBtn').disabled = !cur;
  $('sendCheckinBtn').disabled = !cur;
  $('sendMsgBtn').disabled = !cur;
  if (cur) {
    const parts = [cur.online ? 'online' : 'offline'];
    if (cur.agent) parts.push(cur.agent);
    parts.push(`check-in ${cur.checkin ? 'on' : 'off'}`);
    $('simPcMeta').textContent = parts.join(' · ');
  } else {
    $('simPcMeta').textContent = '';
  }
  $('simPcList').innerHTML = devices.map((d) =>
    `<button type="button" role="option" data-id="${esc(d.id)}" aria-selected="${d.id === selectedPc}"${d.id === selectedPc ? ' class="on"' : ''}>${dotOf(d)}<span>${esc(d.name)}</span></button>`).join('');
}

function closePcList() {
  $('simPcList').classList.add('hidden');
  $('simPc').setAttribute('aria-expanded', 'false');
}
$('simPc').addEventListener('click', () => {
  const open = $('simPcList').classList.toggle('hidden') === false;
  $('simPc').setAttribute('aria-expanded', String(open));
});
$('simPcList').addEventListener('click', (e) => {
  const b = e.target.closest('[data-id]');
  if (!b) return;
  selectedPc = b.dataset.id;
  closePcList();
  renderPcPicker();
});
document.addEventListener('click', (e) => { if (!e.target.closest('.br-pick')) closePcList(); });

const ALERT_PREVIEW = {
  '5m': { pose: 'prevent', title: 'Test · 5 minutes left', body: 'Short form: 5 minutes left for today (resets at 05:00).', tone: 'warn' },
  '1m': { pose: 'prevent', title: 'Test · 1 minute left', body: 'Short form: 1 minute left for today (resets at 05:00).', tone: 'warn' },
  limit: { pose: 'prevent', title: 'Test · Limit reached', body: 'Short form: daily limit reached for today.', tone: 'limit' },
  locked: { pose: 'prevent', title: 'Test · Short form locked', body: 'Short form is locked until 05:00. (Test only: no tab closed.)', tone: 'limit' },
};
function renderAlertPreview() {
  const p = ALERT_PREVIEW[selectedKind] || ALERT_PREVIEW['5m'];
  $('alertAvatar').src = `avatars/${p.pose}.png`;
  $('alertPreviewTitle').textContent = p.title;
  $('alertPreviewBody').textContent = p.body;
  $('alertToast').className = `sim-toast ${p.tone}`;
}

$('alertKind').addEventListener('click', (e) => {
  const b = e.target.closest('[data-kind]');
  if (!b) return;
  selectedKind = b.dataset.kind;
  $('alertKind').querySelectorAll('[data-kind]').forEach((el) => {
    const on = el.dataset.kind === selectedKind;
    el.classList.toggle('active', on);
    el.setAttribute('aria-checked', String(on));
  });
  renderAlertPreview();
});
renderAlertPreview();

function setStatus(el, text, kind = '') {
  el.textContent = text;
  el.className = kind ? `pill ${kind}` : 'small muted';
}

async function runSimCommand(slot, btn, statusEl, action, arg, doneFallback) {
  if (!selectedPc) return;
  if (timers[slot]) { clearTimeout(timers[slot]); timers[slot] = null; }
  btn.disabled = true;
  setStatus(statusEl, 'Sending to PC…', 'warn');
  try {
    const res = await fetch(`${API}/command`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ device: selectedPc, action, arg }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    setStatus(statusEl, 'Queued · waiting for PC…', 'warn');
    const poll = async (tries = 0) => {
      try {
        const r = await fetch(`${API}/command?id=${out.id}`, { cache: 'no-store' });
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        const cmd = await r.json();
        if (cmd.status === 'done') {
          setStatus(statusEl, cmd.result || doneFallback, 'ok');
          btn.disabled = false;
          return;
        }
        if (cmd.status === 'failed') {
          const offline = /did not pick it up|offline/i.test(cmd.result || '');
          setStatus(statusEl, offline ? 'PC is offline' : (cmd.result || 'Failed'), 'bad');
          btn.disabled = false;
          return;
        }
        if (tries >= 90) {
          setStatus(statusEl, 'Timed out waiting for PC', 'bad');
          btn.disabled = false;
          return;
        }
        timers[slot] = setTimeout(() => poll(tries + 1), 1500);
      } catch (e) {
        setStatus(statusEl, `Error checking status: ${e.message}`, 'bad');
        btn.disabled = false;
      }
    };
    poll();
  } catch (e) {
    setStatus(statusEl, `Failed: ${e.message}`, 'bad');
    btn.disabled = false;
  }
}

$('sendAlertBtn').addEventListener('click', () => {
  runSimCommand('alert', $('sendAlertBtn'), $('alertStatus'), 'alert', selectedKind, 'Shown');
});

$('sendCheckinBtn').addEventListener('click', () => {
  runSimCommand('checkin', $('sendCheckinBtn'), $('checkinStatus'), 'checkin', 'test', 'Opened');
});

// ---- custom message card
function renderPoseGrid() {
  $('poseGrid').innerHTML = POSES.map(([key, label]) => `
    <button type="button" class="pose-btn${key === selectedPose ? ' on' : ''}" data-pose="${key}" role="radio" aria-checked="${key === selectedPose}" title="${esc(label)}">
      <img src="avatars/${key}.png" alt="${esc(label)}">
      <span>${esc(label)}</span>
    </button>`).join('');
}

function renderMsgPreview() {
  const title = $('msgTitle').value.trim() || 'Message';
  const body = $('msgBody').value.trim() || 'Type a message above to preview it here.';
  $('msgAvatar').src = `avatars/${selectedPose}.png`;
  $('msgPreviewTitle').textContent = title;
  $('msgPreviewBody').textContent = body;
  $('msgToast').className = `sim-toast ${selectedTone}`;
}

$('poseGrid').addEventListener('click', (e) => {
  const b = e.target.closest('[data-pose]');
  if (!b) return;
  selectedPose = b.dataset.pose;
  renderPoseGrid();
  renderMsgPreview();
});

$('msgTone').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tone]');
  if (!b) return;
  selectedTone = b.dataset.tone;
  $('msgTone').querySelectorAll('[data-tone]').forEach((el) => {
    const on = el.dataset.tone === selectedTone;
    el.classList.toggle('active', on);
    el.setAttribute('aria-checked', String(on));
  });
  renderMsgPreview();
});

$('msgTitle').addEventListener('input', renderMsgPreview);
$('msgBody').addEventListener('input', renderMsgPreview);

$('msgForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const body = $('msgBody').value.trim();
  if (!body) {
    setStatus($('msgStatus'), 'Enter a message first', 'bad');
    $('msgBody').focus();
    return;
  }
  const title = $('msgTitle').value.trim() || 'Message';
  runSimCommand('message', $('sendMsgBtn'), $('msgStatus'), 'message', { title, body, pose: selectedPose, tone: selectedTone }, 'Shown');
});

renderPoseGrid();
renderMsgPreview();

async function load() {
  try {
    const res = await fetch(`${API}/simulator`, { cache: 'no-store' });
    if (res.status === 401 || res.status === 403) { location.reload(); return; }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (data.me) ccShell.setMe(data.me.email);
    devices = data.devices || [];
    renderPcPicker();
  } catch (e) {
    setStatus($('alertStatus'), `Could not load PCs: ${e.message}`, 'bad');
  }
}

lucide.createIcons();
load();
