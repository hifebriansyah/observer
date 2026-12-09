// Flags: the rules from rules.js shown as lists per category (sites, apps, title words), and a box that runs classify() on a
// title so you can see which category it lands in and which word or site decided it. Nothing is loaded from the server.
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** The alternatives of a word or host regex, readable: /\b(recipes?|cook)\b/ -> ['recipe(s)', 'cook']. */
function words(re) {
  let s = re.source.replace(/^\(\^\|\\\.\)\(/, '(').replace(/\)\$$/, ')').replace(/^\\b\(/, '(').replace(/\)\\b$/, ')');
  if (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1);
  const out = []; let depth = 0, cur = '';
  for (const ch of s) {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === '|' && depth === 0) { out.push(cur); cur = ''; } else cur += ch;
  }
  out.push(cur);
  // Optional parts become «…» first, so the next step (dropping plain grouping parentheses) leaves them alone.
  return out.map((w) => w
    .replace(/\(\?<!([^)]*\([^)]*\)[^)]*|[^)]*)\)/g, '')     // lookbehinds (an exception, shown in the label)
    .replace(/\[\(\\\[\]/g, '(').replace(/\[\)\\\]\]/g, ')')    // [(\[] and [)\]]: a bracket of either kind
    .replace(/\[a-z\.\]\+/g, '…').replace(/\[([a-z]{2,})\]/g, (_, g) => `«${g.split('').join('/')}»`)
    .replace(/\\d\{1,2\}/g, 'N').replace(/\\w\*/g, '…').replace(/\\s/g, ' ').replace(/\\b/g, '')
    .replace(/\(([^()]*)\)\?/g, (_, g) => `«${g.replace(/\|/g, '/')}»`)
    .replace(/(?<!\\)\(([^()]*)\)/g, (_, g) => (g.includes('|') ? `«${g.replace(/\|/g, '/')}»` : g))
    .replace(/([a-z0-9!])\?/gi, '«$1»').replace(/ \?/g, ' ')
    .replace(/\\(.)/g, '$1').replace(/\^|\$/g, '').replace(/«/g, '(').replace(/»/g, ')').trim()).filter(Boolean);
}
const list = (x) => (x instanceof RegExp ? words(x) : x);

// What decides each category, in the order classify() checks them. kind: how the text is matched.
const RULES = {
  rot: [
    ['Address', ['/shorts/', '/reel/', '/reels/']],
    ['Sites', SHORT_HOSTS], ['Apps', SHORT_APPS],
    ['Title', ['#shorts', '"Shorts … - YouTube"', '"… - TikTok"', '"TikTok …"']],
    ['Brain rot words: a video, feed or page whose title has one becomes short form', SLANG],
  ],
  social: [['Sites', SOCIAL_HOSTS], ['Apps', SOCIAL_APPS], ['Title', ['"… - Instagram"', '"… - Facebook"', '"… - Reddit"', '"… - X"', '"… - Threads"']]],
  games: [['Apps', ['Roblox', ...words(GAME_APPS)]], ['Sites', GAME_HOSTS],
    ['Game words: a video with one never counts as learning', GAME_WORDS]],
  music: [['Sites', MUSIC_HOSTS], ['Apps', MUSIC_APPS], ['Words in a video title', MUSIC_TITLE]],
  video: [['Sites', VIDEO_HOSTS], ['Apps', VIDEO_APPS], ['Title', ['"… - YouTube"', '"… - Netflix"', '"… - Twitch"']]],
  chat: [['Sites', CHAT_HOSTS], ['Apps', CHAT_APPS], ['Title', ['whatsapp', 'discord', 'telegram']]],
  learn: [['Sites', SCHOOL_HOSTS], ['Study words in a video title', STUDY],
    ['Knowledge words in a video title (not "let him cook")', KNOWLEDGE]],
  work: [['Sites', WORK_HOSTS], ['Apps', WORK_APPS], ['Study words in the title of a page in no other list', STUDY]],
  other: [['YouTube pages that name no video', ['youtube.com/tv', 'youtube.com/feed/…', 'youtube.com/playlist', '"YouTube"', '"YouTube on TV"']],
    ['And anything in no other list', ['File Explorer', 'Settings', 'unlisted sites']]],
};
const GROUP = (k) => (ENT.includes(k) ? 'Entertainment' : NEUTRAL.includes(k) ? 'Not scored' : 'Productivity');
const SEARCH_RULES = [
  ['Search sites (words read from the results tab title)', SEARCH_SITES.map((s) => s.name)],
  ...FLAGS.map(([name, re]) => [`Negative: ${name}`, re]),
  ['Positive: study words', STUDY], ['Positive: knowledge words', KNOWLEDGE], ['Positive: school words', SCHOOL_WORDS],
  ['Never positive with a game word', ['the game words under Games']],
];

function card(key, title, icon, color, group, rules) {
  return `<section class="card fl-card" data-key="${key}">
    <header class="fl-head"><span class="fl-dot" style="background:${color}"></span><i data-lucide="${icon}"></i><h2>${esc(title)}</h2><span class="muted small">${esc(group)}</span></header>
    <div class="fl-body">${rules.map(([label, x]) => `<div class="fl-sec"><div class="fl-label">${esc(label)}</div>
      <div class="fl-chips">${list(x).map((w) => `<span class="fl-chip mono">${esc(w)}</span>`).join('')}</div></div>`).join('')}</div>
  </section>`;
}
document.getElementById('lists').innerHTML = CATS.map((c) => card(c.key, c.label, c.icon, c.color, GROUP(c.key), RULES[c.key])).join('')
  + card('search', 'Searches', 'search', 'var(--muted)', 'Behavior and Productivity', SEARCH_RULES);
document.getElementById('order').textContent = 'Checked top to bottom: the first match wins, then title words can move a video.';

// ---- find: show only the chips (and cards) that have the text
document.getElementById('find').addEventListener('input', (e) => {
  const q = e.target.value.trim().toLowerCase();
  document.querySelectorAll('.fl-card').forEach((c) => {
    let any = false;
    c.querySelectorAll('.fl-sec').forEach((s) => {
      let n = 0;
      s.querySelectorAll('.fl-chip').forEach((ch) => { const on = !q || ch.textContent.toLowerCase().includes(q); ch.hidden = !on; n += on; });
      s.hidden = !n; any ||= n > 0;
    });
    c.hidden = !any;
  });
});

// ---- check a title
const HOW = { site: 'the site is', app: 'the app is', address: 'the address has', title: 'the title has' };
function check() {
  const title = document.getElementById('tTitle').value.trim();
  const url = document.getElementById('tUrl').value.trim();
  const app = document.getElementById('tApp').value.trim() || 'Chrome';
  const out = document.getElementById('result');
  if (!title && !url) { out.innerHTML = '<span class="muted">Type a title to see where it goes.</span>'; return; }
  const full = url && !/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? `https://${url}` : url;
  const r = classify(app, title, full, '');
  const c = CAT[r.cat];
  const because = r.why.how ? `because ${HOW[r.why.how]} <b class="mono">${esc(r.why.text)}</b>` : 'no list matched';
  const game = r.why.game ? `<div class="muted">Would be learning, but the title has the game word <b class="mono">${esc(r.why.game)}</b>.</div>` : '';
  const q = title.replace(/\s-\s(Google Search|Penelusuran Google|YouTube|Search|Bing)$/i, '').replace(/^\(\d+\)\s*/, '');
  const flag = flagOf(q);
  const search = flag ? `<span class="lvl lvl-4">negative: ${esc(flag)}</span>` : isPositive(q) ? '<span class="lvl lvl-b0">positive</span>' : '<span class="lvl lvl-b2">neither</span>';
  out.innerHTML = `<div class="fl-verdict"><span class="fl-dot" style="background:${c.color}"></span><b>${esc(c.label)}</b>
      <span class="muted">${esc(GROUP(r.cat))}</span><span>${because}</span></div>${game}
    <div class="fl-verdict"><span class="muted">As search words:</span>${search}</div>`;
}
['tTitle', 'tUrl', 'tApp'].forEach((id) => document.getElementById(id).addEventListener('input', check));
check();
if (window.lucide) lucide.createIcons();
