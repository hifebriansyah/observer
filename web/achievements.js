// Achievements page: add, rename, reorder and remove morning check-in achievement options.
const API = 'api';
const $ = (id) => document.getElementById(id);
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const ICONS = [
  ['check', 'Check'],
  ['sparkles', 'Sparkles'],
  ['heart-handshake', 'Helping'],
  ['book-open', 'Book'],
  ['dumbbell', 'Practice'],
  ['star', 'Star'],
  ['music', 'Music'],
  ['palette', 'Art'],
  ['code', 'Code'],
  ['bike', 'Exercise'],
];

let items = [];
let dirty = false;

function markDirty() {
  dirty = true;
  $('achStatus').textContent = 'Unsaved changes.';
}

function render() {
  $('count').textContent = `${items.length} option${items.length === 1 ? '' : 's'}`;
  const el = $('achList');
  if (!items.length) {
    el.innerHTML = '<p class="muted small">No achievements yet. Add at least one below.</p>';
    return;
  }
  el.innerHTML = items.map((it, i) => `
    <div class="ach-row" data-index="${i}">
      <span class="ach-ico"><i data-lucide="${esc(it.icon || 'check')}"></i></span>
      <select class="ach-icon-sel" data-act="icon" aria-label="Icon for ${esc(it.label)}">
        ${ICONS.map(([k, name]) => `<option value="${k}"${(it.icon || 'check') === k ? ' selected' : ''}>${name}</option>`).join('')}
      </select>
      <input type="text" class="ach-label" data-act="label" value="${esc(it.label)}" maxlength="80" aria-label="Achievement label">
      <div class="ach-btns">
        <button type="button" class="icon-btn" data-act="up" title="Move up" aria-label="Move up"${i === 0 ? ' disabled' : ''}><i data-lucide="arrow-up"></i></button>
        <button type="button" class="icon-btn" data-act="down" title="Move down" aria-label="Move down"${i === items.length - 1 ? ' disabled' : ''}><i data-lucide="arrow-down"></i></button>
        <button type="button" class="icon-btn danger" data-act="del" title="Remove" aria-label="Remove"${items.length <= 1 ? ' disabled' : ''}><i data-lucide="trash-2"></i></button>
      </div>
    </div>`).join('');
  lucide.createIcons();
}

$('achList').addEventListener('input', (e) => {
  const row = e.target.closest('.ach-row');
  if (!row) return;
  const i = Number(row.dataset.index);
  if (e.target.dataset.act === 'label') {
    items[i].label = e.target.value;
    markDirty();
  }
});

$('achList').addEventListener('change', (e) => {
  const row = e.target.closest('.ach-row');
  if (!row) return;
  const i = Number(row.dataset.index);
  if (e.target.dataset.act === 'icon') {
    items[i].icon = e.target.value;
    markDirty();
    render();
  }
});

$('achList').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-act]');
  const row = e.target.closest('.ach-row');
  if (!btn || !row) return;
  const i = Number(row.dataset.index);
  const act = btn.dataset.act;
  if (act === 'up' && i > 0) {
    [items[i - 1], items[i]] = [items[i], items[i - 1]];
    markDirty();
    render();
  } else if (act === 'down' && i < items.length - 1) {
    [items[i], items[i + 1]] = [items[i + 1], items[i]];
    markDirty();
    render();
  } else if (act === 'del' && items.length > 1) {
    items.splice(i, 1);
    markDirty();
    render();
  }
});

$('addForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const label = $('newLabel').value.trim();
  if (!label) return;
  items.push({ key: '', label: label.slice(0, 80), icon: $('newIcon').value });
  $('newLabel').value = '';
  markDirty();
  render();
  $('newLabel').focus();
});

$('saveBtn').addEventListener('click', async () => {
  const cleaned = items.map((it) => ({ key: it.key || '', label: String(it.label || '').trim(), icon: it.icon || 'check' })).filter((it) => it.label);
  if (!cleaned.length) {
    $('achStatus').textContent = 'Add at least one achievement before saving.';
    return;
  }
  const btn = $('saveBtn');
  btn.disabled = true;
  $('achStatus').textContent = 'Saving…';
  try {
    const res = await fetch(`${API}/achievements`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: cleaned }),
    });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    items = out.items || cleaned;
    dirty = false;
    render();
    $('achStatus').textContent = 'Saved. PCs pick up the updated list within a minute.';
  } catch (err) {
    $('achStatus').textContent = `Save failed: ${err.message}`;
  } finally {
    btn.disabled = false;
  }
});

async function load() {
  $('achStatus').textContent = 'Loading…';
  try {
    const res = await fetch(`${API}/achievements`, { cache: 'no-store' });
    if (res.status === 401 || res.status === 403) { location.reload(); return; }
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    if (data.me) ccShell.setMe(data.me.email);
    items = data.items || [];
    dirty = false;
    render();
    $('achStatus').textContent = '';
  } catch (e) {
    $('achStatus').textContent = `Could not load achievements: ${e.message}`;
  }
}

lucide.createIcons();
load();
