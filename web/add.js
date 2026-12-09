// The Add device page: pick a platform, get a one-time install command (POST /api/install-code), copy it.
// Only Windows has an agent; the other platforms say so instead of showing a command.
const API = 'api'; // relative: /api on cc.situs.id, /for-fun/cc/api on local Apache

const SOON = {
  mac: 'There is no Mac agent yet. Command Center only has an agent for Windows PCs for now.',
  android: 'There is no Android app yet. Command Center only has an agent for Windows PCs for now.',
  iphone: 'There is no iPhone app yet. Command Center only has an agent for Windows PCs for now.',
  linux: 'There is no Linux agent yet. Linux inside WSL on a Windows PC is already covered: its services and sites show on that PC\'s card.',
};
const HEADING = { mac: 'Mac', android: 'Android', iphone: 'iPhone', linux: 'Linux' };

const $ = (id) => document.getElementById(id);
let expires = 0;        // when the current code stops working (unix seconds); 0 = no code
let making = false;

function mmss(s) {
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function tick() {
  const t = $('timer');
  if (!expires) return;
  const left = expires - Math.floor(Date.now() / 1000);
  if (left > 0) {
    t.textContent = `works once · expires in ${mmss(left)}`;
    t.className = 'pill warn';
    $('cmd').classList.remove('expired');
  } else {
    t.textContent = 'expired · make a new code';
    t.className = 'pill bad';
    $('cmd').classList.add('expired');
  }
}

async function newCode() {
  if (making) return;
  making = true;
  expires = 0;
  $('cmd').textContent = '…';
  $('cmd').classList.remove('expired');
  $('timer').textContent = 'works once · making a code…';
  $('timer').className = 'pill warn';
  $('copy').disabled = true;
  try {
    const res = await fetch(`${API}/install-code`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (res.status === 401) { location.reload(); return; }
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    if (out.me) ccShell.setMe(out.me.email);
    $('cmd').textContent = out.command;
    expires = out.expires;
    $('copy').disabled = false;
    tick();
  } catch (e) {
    $('cmd').textContent = `Could not make a code: ${e.message}`;
    $('timer').textContent = 'no code';
  } finally {
    making = false;
  }
}

function pick(os) {
  document.querySelectorAll('.os-chip').forEach((c) => {
    const on = c.dataset.os === os;
    c.classList.toggle('on', on);
    c.setAttribute('aria-checked', on);
  });
  const win = os === 'windows';
  $('pair').classList.toggle('hidden', !win);
  $('foot').classList.toggle('hidden', !win);
  $('soon').classList.toggle('hidden', win);
  $('pair-heading').textContent = win ? 'Pair with PowerShell' : `${HEADING[os]}: not available yet`;
  if (!win) $('soonText').textContent = SOON[os];
  // A code is made only for Windows, and only when there is no working one already.
  if (win && expires - Math.floor(Date.now() / 1000) <= 0) newCode();
}

$('os').addEventListener('click', (e) => {
  const c = e.target.closest('.os-chip');
  if (c) pick(c.dataset.os);
});
// Arrow keys move between the platforms, like a radio group.
$('os').addEventListener('keydown', (e) => {
  const chips = [...document.querySelectorAll('.os-chip')];
  const i = chips.indexOf(document.activeElement);
  if (i < 0) return;
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
  if (!step) return;
  e.preventDefault();
  const next = chips[(i + step + chips.length) % chips.length];
  next.focus();
  pick(next.dataset.os);
});

$('newCode').addEventListener('click', newCode);
$('copy').addEventListener('click', async () => {
  const label = $('copy').querySelector('span');
  try {
    await navigator.clipboard.writeText($('cmd').textContent);
    label.textContent = 'Copied';
  } catch {
    label.textContent = 'Select and copy it';
  }
  setTimeout(() => { label.textContent = 'Copy command'; }, 1600);
});

setInterval(tick, 1000);
lucide.createIcons();
pick('windows');
