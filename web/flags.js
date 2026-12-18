// Flags: the rules from rules.js shown as lists per category (sites, apps, title words), and a box that runs classify() on a
// title so you can see which category it lands in and which word or site decided it. Nothing is loaded from the server.
import {
  CATS, ENT, NEUTRAL, CAT, SLANG, STUDY, KNOWLEDGE, GAME_WORDS, SHORT_HOSTS, SOCIAL_HOSTS, VIDEO_HOSTS, GAME_HOSTS,
  MUSIC_HOSTS, MUSIC_APPS, MUSIC_TITLE, CHAT_HOSTS, WORK_HOSTS, SCHOOL_HOSTS, GAME_APPS, CHAT_APPS, SHORT_APPS,
  SOCIAL_APPS, VIDEO_APPS, WORK_APPS, CHANNELS, channelCat, classify, SEARCH_SITES, FLAGS, flagOf, SCHOOL_WORDS, isPositive,
} from './rules.js';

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
const withChannels = (k) => (CHANNELS[k]?.length ? [...RULES[k], ['YouTube channels (any title; not Shorts)', CHANNELS[k]]] : RULES[k]);
document.getElementById('lists').innerHTML = CATS.map((c) => card(c.key, c.label, c.icon, c.color, GROUP(c.key), withChannels(c.key))).join('')
  + card('search', 'Searches', 'search', 'var(--muted)', 'Behavior and Productivity', SEARCH_RULES);
document.getElementById('order').textContent = 'Checked top to bottom: the first match wins, then title words can move a video, and a listed YouTube channel last of all.';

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

// ---- check one text: an address when it looks like one, else as an app, a tab title, search words and a YouTube channel
const HOW = { site: 'the site is', app: 'the app is', address: 'the address has', title: 'the title has', channel: 'the channel is' };
const LOOKS_URL = /^(https?:\/\/)?(localhost|([\w-]+\.)+[a-z]{2,})(:\d+)?([/?#]\S*)?$/i;
function verdict(as, r) {
  const c = CAT[r.cat];
  const because = r.why.how ? `because ${HOW[r.why.how]} <b class="mono">${esc(r.why.text)}</b>` : '<span class="muted">no list has it</span>';
  const game = r.why.game ? ` <span class="muted">(would be learning, but it has the game word <b class="mono">${esc(r.why.game)}</b>)</span>` : '';
  return `<div class="fl-as">${esc(as)}</div><div class="fl-verdict"><span class="fl-dot" style="background:${c.color}"></span><b>${esc(c.label)}</b>
    <span class="muted">${esc(GROUP(r.cat))}</span><span>${because}${game}</span></div>`;
}
function check() {
  const v = document.getElementById('tText').value.trim();
  const out = document.getElementById('result');
  if (!v) { out.innerHTML = '<span class="muted">Type something to see where it goes.</span>'; return; }
  if (LOOKS_URL.test(v)) {
    const url = /^https?:\/\//i.test(v) ? v : `https://${v}`;
    out.innerHTML = verdict('As an address', classify('Chrome', '', url, ''))
      + (/youtube\.com\/(watch|shorts)/i.test(v) ? '<div></div><div class="muted">A video\'s channel is looked up by the server, so a listed channel can still move it on the Report.</div>' : '');
    return;
  }
  const q = v.replace(/\s-\s(Google Search|Penelusuran Google|YouTube|Search|Bing)$/i, '').replace(/^\(\d+\)\s*/, '');
  const flag = flagOf(q);
  const search = flag ? `<span class="lvl lvl-4">negative: ${esc(flag)}</span>` : isPositive(q) ? '<span class="lvl lvl-b0">positive</span>' : '<span class="lvl lvl-b2">neither</span>';
  const ch = channelCat(v);
  out.innerHTML = verdict('As an app', classify(v, '', '', ''))
    + verdict('As a tab title', classify('Chrome', v, '', ''))
    + `<div class="fl-as">As search words</div><div class="fl-verdict">${search}</div>`
    + (ch ? verdict('As a YouTube channel', classify('Chrome', v, 'https://www.youtube.com/watch?v=x', '', v))
      : '<div class="fl-as">As a YouTube channel</div><div class="fl-verdict muted">not in a channel list</div>');
}
document.getElementById('tText').addEventListener('input', check);
check();
if (window.lucide) lucide.createIcons();

// The sidebar's initial: this page makes no other API call, so ask who is signed in.
fetch('api/me').then((r) => (r.ok ? r.json() : null)).then((d) => { if (d?.me) ccShell.setMe(d.me.email); }).catch(() => {});
