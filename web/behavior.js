// "Am I brain rot?": scores one PC's activity (what was in front: apps, browser tabs, Roblox games) and its tracks.
// Everything is classified and scored here in the browser; the Worker only hands out the raw rows (api/behavior).
const API = 'api'; // relative: /api on cc.situs.id, /for-fun/cc/api on local Apache
const DAY = 86400;
const MIN_STRETCH = 10; // a stretch seen in one sync only still lasted about one sync (10 seconds)

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (name) => `<i data-lucide="${name}"></i>`;
// ---- scales and points: keep in step with cc/CLAUDE.md
const M = 60, HR = 3600;
const LEVELS = ['Great', 'Normal', 'Caution', 'Warning', 'Danger'];
// Productivity only takes points off, so its levels name the bonus, not a risk.
const HIST_STEP = 20;   // history rows shown at first, and added per "Show more"
const BONUS_LEVELS = ['Great', 'Good', 'Fair', 'Low', 'Idle'];
// up: the value may be at most this for Great, Normal, Caution, Warning (above the last is Danger).
// down: the value must be at least this (below the last is Danger).
const SCALES = {
  rot: { up: [15 * M, HR, 1.5 * HR, 3 * HR] },
  games: { up: [30 * M, 1.5 * HR, 2.5 * HR, 4 * HR] },
  video: { up: [30 * M, 1.5 * HR, 2.5 * HR, 4 * HR] },
  social: { up: [15 * M, 45 * M, 1.5 * HR, 2.5 * HR] },
  ent: { up: [HR, 3 * HR, 4 * HR, 6 * HR] },
  work: { down: [4 * HR, 2 * HR, HR, 15 * M], bonus: true },
  learn: { down: [HR, 30 * M, 15 * M, 5 * M], bonus: true },
  chat: { down: [HR, 30 * M, 15 * M, 5 * M], bonus: true },
  prod: { down: [5 * HR, 3 * HR, 1.5 * HR, 30 * M], bonus: true },
  focus: { down: [20 * M, 10 * M, 5 * M, 2 * M] },
  bedtime: { up: [5 * M, 20 * M, 45 * M, 1.5 * HR] },
  streak: { up: [30 * M, HR, 2 * HR, 3 * HR] },
  behavior: { up: [0.5, 1.5, 2.5, 3.5], plain: true },
};
const POINTS = { ent: [0, 20, 40, 60, 80], prod: [-20, -10, -5, 0, 0], behavior: [0, 5, 10, 15, 20] };
const BEDTIME = 23;          // after bedtime = 23:00 to 05:00
const WAKE = 5;
const STREAK_BREAK = 5 * M;  // 5 minutes without entertainment ends a streak
const CHAT_CAP = 3 * HR;     // chat counts toward productivity up to 3 hours a day, and above that is Normal
function levelOf(key, v) {
  const sc = SCALES[key];
  const i = sc.up ? sc.up.findIndex((t) => v <= t) : sc.down.findIndex((t) => v >= t);
  return i < 0 ? 4 : i;
}
/** "≤ 15m · ≤ 1h · …" for a row, so the level can be checked. */
function scaleText(key) {
  const sc = SCALES[key];
  const f = (t) => (sc.plain ? String(t) : short(t));
  return (sc.up ? sc.up.map((t) => `≤ ${f(t)}`) : sc.down.map((t) => `≥ ${f(t)}`)).join(' · ');
}
function short(s) {
  s = Math.round(s);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m${s % 60 ? ` ${s % 60}s` : ''}`;
  return `${Math.floor(s / 3600)}h${Math.floor(s % 3600 / 60) ? ` ${Math.floor(s % 3600 / 60)}m` : ''}`;
}
const pct = (x) => `${Math.round(x * 100)}%`;
function duration(s) {
  s = Math.max(0, Math.round(s));
  const d = Math.floor(s / DAY), h = Math.floor(s % DAY / 3600), m = Math.floor(s % 3600 / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  if (m) return `${m}m`;
  return `${s}s`;
}

// ---- categories: fixed order and fixed colors (light-mode categorical slots, validated on the cream card #faf1e2)
const CATS = [
  { key: 'work', label: 'Working', icon: 'briefcase', color: '#257de0' },
  { key: 'rot', label: 'Short form', icon: 'smartphone', color: '#f47230' },
  { key: 'video', label: 'Non-productive video', icon: 'tv', color: '#00b894' },
  { key: 'games', label: 'Games', icon: 'gamepad-2', color: '#f2a600' },
  { key: 'chat', label: 'Chat', icon: 'message-circle', color: '#ee7fac' },
  { key: 'learn', label: 'Learning video', icon: 'graduation-cap', color: '#008a17' },
  { key: 'social', label: 'Social scrolling', icon: 'newspaper', color: '#6a4ce2' },
  { key: 'music', label: 'Music', icon: 'music', color: '#ec4647' },
  { key: 'other', label: 'Everything else', icon: 'shapes', color: '#989082' },
];
const ENT = ['rot', 'social', 'video', 'games'];
const NEUTRAL = ['music', 'other']; // shown, never scored
const CAT = Object.fromEntries(CATS.map((c) => [c.key, c]));

// Brain rot slang: in a tab title, a game name or a track, each hit is evidence.
const SLANG = /\b(skibidi|rizz|sigma|gyatt|fanum|mewing|mogg?(ing|ed)?|ohio|brain ?rot|tralalero|tralala|bombardiro|crocodilo|tung tung|sahur|ballerina cappuccina|chimpanzini|lirili|aura farming|delulu|npc|sus|grimace shake)\b/i;
// Study words in a tab title (English and Indonesian) turn a video into a learning video and an unlisted page into working,
// e.g. a math lecture on YouTube or a Google search for a formula. Not when the title is about a game.
const STUDY = /\b(tutorial|tutorials|lecture|lesson|lessons|course|crash course|homework|exam|worksheet|revision|study|studying|learn|learning|math|maths|mathematics|physics|chemistry|biology|calculus|algebra|geometry|trigonometry|statistics|grammar|vocabulary|programming|coding|python|javascript|belajar|pelajaran|materi|soal|pembahasan|latihan|ujian|ulangan|tugas|kuliah|matematika|fisika|kimia|biologi|sejarah|geografi|ekonomi|akuntansi|bahasa inggris|bahasa indonesia|rumus|kelas \d{1,2}|utbk|snbt|tka)\b/i;
// Knowledge words: maker, tech and science videos that have no school word, e.g. "Building a Tiny OLED Keychain | ESP32 project".
// Videos only (a page title with "DIY" is not work). Not when the title is about a game ("Mech Build in Trailmakers").
const KNOWLEDGE = /\b(esp|esp32|esp8266|arduino|raspberry pi|microcontrollers?|electronics?|pcb|solder(ing)?|3d print(ing|ed|er)?|diy|robots?|robotics|engineering|engineer|science|scientists?|documentary|explained|how to|how (it|they|this|that) works?|built|building|laptop|gpu|cpu|devices?|gadgets?|technology|inventions?|inventors?)\b/i;
const GAME_WORDS = /\b(roblox|robux|obby|minecraft|fortnite|free fire|mobile legends|mlbb|valorant|genshin|gta|brawl stars|clash|pubg|plane crazy|brookhaven|rivals|trailmakers|terraria|gorilla tag|mm2|fnf)\b/i;
const SHORT_HOSTS = /(^|\.)(tiktok\.com|likee\.video|kwai\.com)$/;
const SOCIAL_HOSTS = /(^|\.)(instagram\.com|facebook\.com|fb\.com|x\.com|twitter\.com|threads\.(net|com)|reddit\.com|9gag\.com|snapchat\.com|pinterest\.[a-z.]+|tumblr\.com|linkedin\.com)$/;
const VIDEO_HOSTS = /(^|\.)(youtube\.com|youtu\.be|netflix\.com|twitch\.tv|kick\.com|disneyplus\.com|hotstar\.com|primevideo\.com|vidio\.com|viu\.com|iq\.com|bilibili\.(com|tv)|crunchyroll\.com|wetv\.vip|dailymotion\.com|vimeo\.com)$/;
const GAME_HOSTS = /(^|\.)(roblox\.com|poki\.com|crazygames\.com|miniclip\.com|itch\.io|chess\.com|lichess\.org|y8\.com|friv\.com|krunker\.io|slither\.io|agar\.io|steampowered\.com|epicgames\.com)$/;
// Music is neutral: music apps and sites, and YouTube videos whose title says it is a music video or a song.
// Loose words like "ft.", "cover", "remix" or "mix" are left out on purpose: on YouTube they are mostly gaming videos.
const MUSIC_HOSTS = /(^|\.)(music\.youtube\.com|open\.spotify\.com|spotify\.com|soundcloud\.com|music\.apple\.com|deezer\.com|joox\.com|resso\.com|tidal\.com|bandcamp\.com|music\.amazon\.[a-z.]+)$/;
const MUSIC_APPS = /spotify|apple music|itunes|deezer|joox|resso|tidal|soundcloud|youtube music|amazon music|winamp|musicbee|foobar|aimp/i;
const MUSIC_TITLE = /official (music |lyric )?video|official audio|official mv|lyric video|\blyrics?\b|visuali[sz]er|[(\[](audio|mv|m\/v)[)\]]/i;
const CHAT_HOSTS = /(^|\.)(web\.whatsapp\.com|whatsapp\.com|discord\.com|telegram\.org|messenger\.com|line\.me)$/;
const WORK_HOSTS = /(^|\.)(github\.com|gitlab\.com|bitbucket\.org|stackoverflow\.com|stackexchange\.com|docs\.google\.com|classroom\.google\.com|drive\.google\.com|sheets\.google\.com|slides\.google\.com|meet\.google\.com|mail\.google\.com|wikipedia\.org|chatgpt\.com|claude\.ai|gemini\.google\.com|khanacademy\.org|duolingo\.com|coursera\.org|udemy\.com|edx\.org|w3schools\.com|developer\.mozilla\.org|ruangguru\.com|zenius\.net|quizizz\.com|wayground\.com|kahoot\.(it|com)|brainly\.(co\.id|com)|canva\.com|notion\.so|figma\.com|scholar\.google\.com|overleaf\.com|desmos\.com|geogebra\.org|codecademy\.com|leetcode\.com|replit\.com|codepen\.io|office\.com|microsoft365\.com|sharepoint\.com|cloudflare\.com|situs\.id)$/;
const GAME_APPS = /roblox|steam|epic games|minecraft|valorant|genshin|honkai|zenless|fortnite|league of legends|riot client|battle\.net|osu!?|pubg|counter-strike|cs2|dota|among us|stumble guys|rocket league|apex|overwatch|gta|grand theft|terraria|stardew|hoyoplay|xbox|game ?bar|bluestacks|mobile legends|free fire|clash/i;
const CHAT_APPS = /whatsapp|discord|telegram|^line$|messenger|signal|wechat/i;
const SHORT_APPS = /tiktok/i;
const SOCIAL_APPS = /instagram|facebook|snapchat|threads|reddit|^x$/i;
const VIDEO_APPS = /netflix|vlc|media player|movies & tv|mpc-hc|potplayer|disney|prime video|plex|stremio/i;
const WORK_APPS = /code|visual studio|cursor|windsurf|terminal|powershell|command prompt|windows command|word|excel|powerpoint|onenote|outlook|teams|slack|zoom|notion|obsidian|figma|photoshop|illustrator|premiere|davinci|blender|unity|godot|android studio|intellij|pycharm|webstorm|sublime|notepad\+\+|acrobat|libreoffice|anki|geogebra|matlab|rstudio|jupyter|github desktop|postman|dbeaver|putty|wsl|ubuntu|claude|chatgpt|canva|autocad|sketchup|krita|gimp|inkscape|audacity|fl studio|ableton|obs/i;

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\.|^m\./, '').toLowerCase(); } catch { return ''; }
}
/** One stretch -> {cat, label, host, slang}. */
function classify(app, detail, url, game) {
  const host = hostOf(url);
  const path = (() => { try { return new URL(url).pathname.toLowerCase(); } catch { return ''; } })();
  const text = `${detail} ${game}`;
  const label = app === 'Roblox' ? (game ? `Roblox: ${game}` : 'Roblox')
    : detail ? `${host ? host.replace(/\.(com|org|net|io|tv|co\.id)$/, '') : app}: ${detail}` : app;
  const slang = SLANG.test(text);
  let cat = 'other';
  if (/\/(shorts|reels?)\//.test(path) || /#shorts\b|\bshorts\b.*- youtube$/i.test(detail) || SHORT_HOSTS.test(host) || SHORT_APPS.test(app)
      || /\s-\stiktok$/i.test(detail) || /^tiktok\b/i.test(detail)) cat = 'rot';
  else if (SOCIAL_HOSTS.test(host) || SOCIAL_APPS.test(app) || /\s[-|•]\s(instagram|facebook|reddit|x|threads)$/i.test(detail) || /^(instagram|facebook|reddit)\b/i.test(detail)) cat = 'social';
  else if (app === 'Roblox' || GAME_APPS.test(app) || GAME_HOSTS.test(host)) cat = 'games';
  else if (MUSIC_HOSTS.test(host) || MUSIC_APPS.test(app)) cat = 'music';
  else if (VIDEO_HOSTS.test(host) || VIDEO_APPS.test(app) || /\s-\s(youtube|netflix|twitch)$/i.test(detail)) cat = 'video';
  else if (CHAT_HOSTS.test(host) || CHAT_APPS.test(app) || /whatsapp|discord|telegram/i.test(detail)) cat = 'chat';
  else if (WORK_HOSTS.test(host) || WORK_APPS.test(app)) cat = 'work';
  // Slang in a video title is short-form rot in long-form clothing.
  if (slang && (cat === 'video' || cat === 'other' || cat === 'social')) cat = 'rot';
  else if (cat === 'video' && MUSIC_TITLE.test(detail)) cat = 'music';
  else if (cat === 'video' && host.endsWith('youtube.com') && (/^\/tv$|^\/feed\/|^\/playlist$/.test(path) || /^youtube( on tv)?$/i.test(detail))) cat = 'other'; // no video title: cannot judge
  else if ((cat === 'video' || cat === 'other') && STUDY.test(detail) && !GAME_WORDS.test(detail)) cat = cat === 'video' ? 'learn' : 'work';
  else if (cat === 'video' && KNOWLEDGE.test(detail) && !GAME_WORDS.test(detail)) cat = 'learn';
  return { cat, label, host, slang };
}

// ---- analysis
const dayStart = (ts) => { const d = new Date(ts * 1000); d.setHours(0, 0, 0, 0); return d.getTime() / 1000; };
function analyze(data) {
  const since = data.since, end = data.now;
  const stretches = [];
  for (const [app, detail, url, game, started, lastSeen] of data.activity) {
    const a = Math.max(started, since), b = Math.min(end, Math.max(lastSeen, started + MIN_STRETCH));
    if (b <= a) continue;
    // "(3) Title" is the unread count of the tab, not part of the title.
    const title = String(detail || '').replace(/^\(\d+\+?\)\s*/, '');
    stretches.push({ app, detail: title, url, game, start: a, end: b, secs: b - a, ...classify(app, title, url || '', game || '') });
  }
  const total = stretches.reduce((s, x) => s + x.secs, 0);
  const byCat = Object.fromEntries(CATS.map((c) => [c.key, 0]));
  const hours = Array.from({ length: 24 }, () => Object.fromEntries(CATS.map((c) => [c.key, 0])));
  const dayKeys = [];
  const days = {};
  for (let d = dayStart(since); d < end; d = dayStart(d + DAY + 3600)) { dayKeys.push(d); days[d] = Object.fromEntries(CATS.map((c) => [c.key, 0])); }
  let night = 0;
  const things = {};
  for (const x of stretches) {
    byCat[x.cat] += x.secs;
    const key = x.cat === 'games' && x.app === 'Roblox' ? x.label : x.host || x.app;
    const t = (things[key] ??= { label: x.app === 'Roblox' ? x.label : x.host || x.app, cat: x.cat, secs: 0, n: 0 });
    t.secs += x.secs; t.n++;
    // Split the stretch over clock hours (local time) for the hour and day charts.
    for (let t0 = x.start; t0 < x.end;) {
      const d = new Date(t0 * 1000);
      const nextHour = new Date(d); nextHour.setMinutes(60, 0, 0);
      const t1 = Math.min(x.end, nextHour.getTime() / 1000);
      const h = d.getHours();
      hours[h][x.cat] += t1 - t0;
      if (h >= BEDTIME || h < WAKE) night += t1 - t0;
      const dk = dayStart(t0);
      if (days[dk]) days[dk][x.cat] += t1 - t0;
      t0 = t1;
    }
  }
  // Focus span, time-weighted: half the screen time was spent in stretches at least this long. (A plain median by count
  // was mostly the agent's 10-second minimum, since every tab title change starts a new stretch.)
  const lens = stretches.map((x) => x.secs).sort((a, b) => a - b);
  let median = 0;
  for (let i = 0, acc = 0; i < lens.length; i++) { acc += lens[i]; if (acc >= total / 2) { median = lens[i]; break; } }
  const longest = stretches.reduce((a, x) => (!a || x.secs > a.secs ? x : a), null);
  const longestRot = stretches.filter((x) => x.cat === 'rot' || x.cat === 'games').reduce((a, x) => (!a || x.secs > a.secs ? x : a), null);
  const switchesPerHour = total > 600 ? stretches.length / (total / 3600) : 0;
  const slangHits = stretches.filter((x) => x.slang);
  const tracks = (data.media || []).map(([ts, title, artist, app]) => ({ ts, title, artist, app, slang: SLANG.test(`${title} ${artist}`) || /phonk/i.test(`${title} ${artist}`) }));
  // Per day, never per share: 1 hour of Shorts scores the same whether the PC was used 1 hour or 10 that day.
  // Days = the stretch of the period the data covers (history starts when logging began), at least 1.
  const first = stretches.reduce((m, x) => Math.min(m, x.start), end);
  const perDay = Math.max(1, (end - first) / DAY);
  const daily = (secs) => secs / perDay;

  // Longest streak: entertainment back to back; 5 minutes without it ends the streak.
  let streak = null, run = null;
  for (const x of stretches.filter((x) => ENT.includes(x.cat)).sort((a, b) => a.start - b.start)) {
    if (run && x.start - run.end < STREAK_BREAK) run.end = Math.max(run.end, x.end);
    else run = { start: x.start, end: x.end };
    if (!streak || run.end - run.start > streak.end - streak.start) streak = { ...run };
  }
  const streakSecs = streak ? streak.end - streak.start : 0;

  // Rows (rated, shown) and totals (rated and scored), as in cc/CLAUDE.md.
  const row = (key, label, value, shown, lvl = levelOf(key, value)) => ({ key, label, value, shown, level: lvl, bonus: !!SCALES[key].bonus, scale: scaleText(key) });
  const dayRow = (key, label, secs) => row(key, label, daily(secs), `${short(daily(secs))} a day`);
  const chatDay = daily(byCat.chat);
  const entDay = daily(ENT.reduce((t, k) => t + byCat[k], 0));
  const prodDay = daily(byCat.work + byCat.learn) + Math.min(CHAT_CAP, chatDay);
  const behaviorRows = [
    row('focus', 'Tab hopping (focus span)', median, `${short(median)} stretches`),
    row('bedtime', 'After bedtime (23:00–05:00)', daily(night), `${short(daily(night))} a day`),
    row('streak', 'Longest streak', streakSecs, short(streakSecs)),
  ];
  const behaviorAvg = behaviorRows.reduce((t, r) => t + r.level, 0) / behaviorRows.length;
  const groups = [
    { key: 'ent', title: 'Entertainment', icon: 'gamepad-2', note: 'time a day, at most',
      rows: [dayRow('rot', 'Short form', byCat.rot), dayRow('games', 'Games', byCat.games), dayRow('video', 'Non-productive video', byCat.video), dayRow('social', 'Social media scrolling', byCat.social)],
      total: row('ent', 'Total entertainment', entDay, `${short(entDay)} a day`) },
    { key: 'prod', title: 'Productivity', icon: 'briefcase', note: 'time a day, at least; it takes points off',
      rows: [dayRow('work', 'Working', byCat.work), dayRow('learn', 'Learning video', byCat.learn),
        row('chat', 'Chat (socialize)', chatDay, `${short(chatDay)} a day`, chatDay > CHAT_CAP ? 1 : levelOf('chat', chatDay))],
      total: row('prod', 'Total productivity', prodDay, `${short(prodDay)} a day`) },
    { key: 'behavior', title: 'Behavior', icon: 'activity', note: 'the total is the average level (Great 0 … Danger 4)',
      rows: behaviorRows,
      total: row('behavior', 'Total behavior', behaviorAvg, `average ${behaviorAvg.toFixed(1)}`) },
  ];
  for (const g of groups) g.total.pts = POINTS[g.key][g.total.level];
  const score = total ? Math.max(0, Math.min(100, groups.reduce((t, g) => t + g.total.pts, 0))) : null;
  return {
    total, byCat, hours, dayKeys, days, night, perDay, median, longest, longestRot, switchesPerHour, count: stretches.length,
    groups, streak, streakSecs, entDay, stretches,
    things: Object.values(things).sort((a, b) => b.secs - a.secs),
    rotTitles: topBy(stretches.filter((x) => (x.cat === 'rot' || x.slang) && x.detail), (x) => x.detail, 8),
    games: topBy(stretches.filter((x) => x.app === 'Roblox' && x.game), (x) => x.game, 8),
    tracks, score,
  };
}
function topBy(list, keyOf, n = 6) {
  const m = {};
  for (const x of list) { const k = keyOf(x); (m[k] ??= { label: k, secs: 0, n: 0 }); m[k].secs += x.secs; m[k].n++; }
  return Object.values(m).sort((a, b) => b.secs - a.secs).slice(0, n);
}

const VERDICTS = [
  { max: 19, icon: 'brain', title: 'Big brain', line: 'Barely a trace of rot. Touch grass anyway, as a treat.' },
  { max: 39, icon: 'sprout', title: 'Mostly fresh', line: 'A few sprouts of rot, nothing a walk outside can\'t fix.' },
  { max: 59, icon: 'flame', title: 'Lightly toasted', line: 'The algorithm knows your name. It does not yet know your blood type.' },
  { max: 79, icon: 'cooking-pot', title: 'Cooked', line: 'Certified rot. Put the phone-shaped thing down and drink some water.' },
  { max: 100, icon: 'skull', title: 'Fully brainrotted', line: 'Skibidi-certified. Your attention span has left the chat.' },
];
const TIPS = {
  rot: 'Short-form is the main ingredient: try one feed-free evening.',
  games: 'Games carry the score: set a stop time before starting, not after.',
  video: 'Lots of video: pick the next one on purpose instead of autoplay.',
  social: 'Feeds never end by design: set a timer before you open one.',
  streak: 'Long streaks: stand up once an hour, the game will wait.',
  night: 'The late nights add up: sleep is the cheapest brain upgrade.',
  hop: 'Very hoppy: one tab at a time for 25 minutes is a good experiment.',
};

// ---- rendering
const MAX_ITEMS = 8; // longest list in a card; the window scrolls, never a box

function stackedBar(byCat, total) {
  if (!total) return '';
  return `<div class="br-stack" role="img" aria-label="Time by category">${CATS.filter((c) => byCat[c.key] > 0).map((c) =>
    `<span style="flex:${byCat[c.key]};background:${c.color}" data-tip="${esc(`${c.label}: ${duration(byCat[c.key])} (${pct(byCat[c.key] / total)})`)}"></span>`).join('')}</div>
    <div class="br-legend">${CATS.map((c) => `<div class="br-leg"><span class="v"><span class="sw" style="background:${c.color}"></span>${esc(c.label)}</span>
      <span class="mono muted">${duration(byCat[c.key])} · ${pct(byCat[c.key] / total)}</span></div>`).join('')}</div>`;
}

/** Columns of stacked categories: one per hour of the day or per day, with a table behind a "Table" button. */
function columns(rows, labels, tipLabel, labelEvery = 1) {
  const max = Math.max(1, ...rows.map((r) => CATS.reduce((s, c) => s + r[c.key], 0)));
  const H = 140;
  const cols = rows.map((r, i) => {
    const sum = CATS.reduce((s, c) => s + r[c.key], 0);
    const segs = CATS.filter((c) => r[c.key] > 0).map((c) => `<span style="height:${(r[c.key] / max * H).toFixed(1)}px;background:${c.color}"></span>`).reverse().join('');
    const tip = `${tipLabel(i)}: ${sum ? duration(sum) : 'nothing'}${sum ? '\n' + CATS.filter((c) => r[c.key] > 0).map((c) => `${c.label} ${duration(r[c.key])}`).join('\n') : ''}`;
    return `<div class="br-col" data-tip="${esc(tip)}"><div class="br-bars" style="height:${H}px">${segs}</div><div class="br-x">${i % labelEvery === 0 ? esc(labels[i]) : ''}</div></div>`;
  }).join('');
  const used = CATS.filter((c) => rows.some((r) => r[c.key] > 0));
  const table = `<div class="br-table hidden"><table><thead><tr><th></th><th>Total</th>${used.map((c) => `<th>${esc(c.label)}</th>`).join('')}</tr></thead><tbody>${
    rows.map((r, i) => {
      const sum = CATS.reduce((s, c) => s + r[c.key], 0);
      return `<tr><th>${esc(tipLabel(i))}</th><td>${sum ? duration(sum) : ''}</td>${used.map((c) => `<td>${r[c.key] ? duration(r[c.key]) : ''}</td>`).join('')}</tr>`;
    }).join('')}</tbody></table></div>`;
  return `<div class="br-cols" style="--n:${rows.length}">${cols}</div>${table}`;
}

function list(items, empty, catOf) {
  if (!items.length) return `<p class="muted small">${esc(empty)}</p>`;
  const max = items[0].secs || 1;
  return `<div class="br-list">${items.map((x) => {
    const c = CAT[catOf ? catOf(x) : 'other'];
    return `<div class="br-item"><span class="v" title="${esc(x.label)}">${esc(x.label)}</span><span class="mono muted">${duration(x.secs)}</span>
      <div class="br-meter"><span style="width:${(x.secs / max * 100).toFixed(1)}%;background:${c.color}"></span></div></div>`;
  }).join('')}</div>`;
}

/** Name and time per line, no bar. */
function plainList(items, empty, right) {
  if (!items.length) return `<p class="muted small">${esc(empty)}</p>`;
  return `<ul class="br-plain">${items.map((x) => `<li><span class="v" title="${esc(x.label)}">${esc(x.label)}</span><span class="mono muted">${right(x)}</span></li>`).join('')}</ul>`;
}

const chip = (level, bonus) => `<span class="lvl lvl-${bonus ? 'b' : ''}${level}">${(bonus ? BONUS_LEVELS : LEVELS)[level]}</span>`;

function stat(label, value, sub, level) {
  return `<article class="br-stat"><div class="br-stat-top"><span class="muted">${esc(label)}</span>${level == null ? '' : chip(level)}</div>
    <div><div class="br-big">${esc(value)}</div>${sub ? `<div class="muted small br-sub" title="${esc(sub)}">${esc(sub)}</div>` : ''}</div></article>`;
}

/** Donut gauge: the arc is the score out of 100. */
function gauge(score) {
  const C = 2 * Math.PI * 50;
  return `<div class="br-gauge"><svg viewBox="0 0 120 120" role="img" aria-label="Rot score ${score} out of 100">
    <circle cx="60" cy="60" r="50" class="br-gauge-track"></circle>
    ${score > 0 ? `<circle cx="60" cy="60" r="50" class="br-gauge-arc" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(C * (1 - score / 100)).toFixed(2)}"></circle>` : ''}</svg>
    <div class="br-gauge-in"><div class="br-score">${score}</div><div class="mono muted">/ 100</div></div></div>`;
}

const cardHead = (title, right) => `<div class="br-cardhead"><h2>${esc(title)}</h2>${right || ''}</div>`;
const tableBtn = `<button class="br-tbtn" type="button" aria-expanded="false">${icon('table')}Table</button>`;

function render(data, r, limited) {
  const out = document.getElementById('out');
  const dev = data.devices.find((d) => d.id === data.device);
  if (!r.total) {
    out.innerHTML = `<section class="panel br-empty">${icon('ghost')}<h2>Nothing to judge yet</h2><p class="muted">${esc(dev?.name || 'This PC')} has no activity in this period. Either it was off, or you are suspiciously well-adjusted.</p></section>`;
    lucide.createIcons();
    return;
  }
  const vi = VERDICTS.findIndex((x) => r.score <= x.max);
  const v = VERDICTS[vi];
  const lv = Object.fromEntries(r.groups.flatMap((g) => [...g.rows, g.total]).map((x) => [x.key, x.level]));
  const tips = [];
  for (const [key, tip] of [['rot', TIPS.rot], ['games', TIPS.games], ['video', TIPS.video], ['social', TIPS.social], ['bedtime', TIPS.night], ['focus', TIPS.hop], ['streak', TIPS.streak]]) {
    if (lv[key] >= 2) tips.push(tip);
  }
  if (!tips.length) tips.push('Nothing to fix. Screenshot this before the algorithm notices.');

  const period = data.days === 1 ? 'the last 24 hours' : `the last ${data.days} days`;
  const hourLabel = (h) => `${String(h).padStart(2, '0')}:00`;
  const dayLabel = (i) => new Date(r.dayKeys[i] * 1000).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' });
  const shortDay = (i) => new Date(r.dayKeys[i] * 1000).toLocaleDateString([], data.days > 7 ? { day: 'numeric' } : { weekday: 'short' });
  const range = (i) => `${i ? VERDICTS[i - 1].max + 1 : 0}–${VERDICTS[i].max}`;
  const mostly = CATS.filter((c) => !NEUTRAL.includes(c.key) && r.byCat[c.key] > 0).sort((a, b) => r.byCat[b.key] - r.byCat[a.key]).slice(0, 2).map((c) => c.label.toLowerCase());
  const byDay = r.dayKeys.length > 1;
  const pts = (n) => (n > 0 ? '+' : n < 0 ? '−' : '') + Math.abs(n);

  out.innerHTML = `
  <section class="panel br-hero">
    <div class="br-hero-top">
      ${gauge(r.score)}
      <div class="br-verdict">
        <div class="br-vline"><span class="br-vpill">${icon(v.icon)}${esc(v.title)}</span>
          <span class="muted small">${VERDICTS.map((x, i) => (i === vi ? `<b>${esc(x.title)} (${range(i)})</b>` : esc(x.title))).join(' · ')}</span></div>
        <h2>${esc(v.line)}</h2>
        <p><b>${duration(r.total / r.perDay)} a day</b> in front of the screen${mostly.length ? `, mostly ${esc(mostly.join(' and '))}` : ''}.</p>
        <p class="muted small">${esc(dev?.name || 'This PC')}, ${esc(period)}: ${duration(r.total)} over ${r.perDay < 1.05 ? '1 day' : `${r.perDay.toFixed(1)} days`}, ${r.count} stretches.${limited ? ' Only the latest stretches (see the note above).' : ''}</p>
      </div>
    </div>
    <ul class="br-tips">${tips.slice(0, 3).map((t) => `<li>${icon('lightbulb')}<span>${esc(t)}</span></li>`).join('')}</ul>
  </section>

  <div class="br-stats">
    ${stat('Focus span', short(r.median), 'half the time in stretches this long or longer', lv.focus)}
    ${stat('Entertainment a day', short(r.entDay), 'short form, games, video, feeds', lv.ent)}
    ${stat('After bedtime', `${short(r.night / r.perDay)} a day`, '23:00 to 05:00', lv.bedtime)}
    ${stat('Longest streak', r.streakSecs ? short(r.streakSecs) : '–', r.streak ? `without a real break, from ${new Date(r.streak.start * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' })}` : 'no entertainment', lv.streak)}
  </div>

  <section class="panel">
    ${cardHead('Where the time went', `<span class="mono muted">Total: ${duration(r.total)}</span>`)}
    ${stackedBar(r.byCat, r.total)}
  </section>

  <div class="br-pair${byDay ? '' : ' one'}">
    <section class="panel">
      ${cardHead('By hour of the day', tableBtn)}
      ${columns(r.hours, r.hours.map((_, h) => hourLabel(h)), hourLabel, 6)}
    </section>
    ${byDay ? `<section class="panel">
      ${cardHead('By day', tableBtn)}
      ${columns(r.dayKeys.map((k) => r.days[k]), r.dayKeys.map((_, i) => shortDay(i)), dayLabel, data.days > 7 ? 5 : 1)}
    </section>` : ''}
  </div>

  <section class="panel br-card">
    <div class="br-cardhead pad">${`<h2>How the score adds up</h2>`}<span class="mono muted">Rot score ${r.score}</span></div>
    <p class="muted small pad">Click a row to see what is behind it. Every row gets a level; only the three totals give points.</p>
    <div class="br-row br-th"><span>Criterion</span><span>Value</span><span>Level</span><span class="br-scale">Scale</span><span class="pts">Points</span></div>
    ${r.groups.map((g) => `<div class="br-glabel">${esc(g.title)} <span>· ${esc(g.note)}</span></div>
      ${[...g.rows, g.total].map((x) => `<div class="br-row${x === g.total ? ' total' : ''}"${x.key === 'behavior' ? '' : ` data-key="${x.key}" role="button" tabindex="0" aria-expanded="false"`}>
        <span class="v">${esc(x.label)}${x.key === 'behavior' ? '' : icon('chevron-down')}</span><span class="mono">${esc(x.shown)}</span>${chip(x.level, x.bonus)}
        <span class="mono muted br-scale" title="${x.bonus ? 'Great · Good · Fair · Low; below the last is Idle' : 'Great · Normal · Caution · Warning; past the last is Danger'}">${esc(x.scale)}</span>
        <span class="mono pts">${x === g.total ? pts(x.pts) : ''}</span></div>`).join('')}`).join('')}
    <div class="br-glabel">Not scored <span>· shown for the full picture</span></div>
    ${NEUTRAL.map((k) => `<div class="br-row" data-key="${k}" role="button" tabindex="0" aria-expanded="false"><span class="v">${esc(CAT[k].label)}${icon('chevron-down')}</span><span class="mono">${short(r.byCat[k] / r.perDay)} a day</span><span></span><span class="muted small br-scale">${k === 'music' ? 'music apps, YouTube Music, music videos' : 'File Explorer, settings, unlisted sites…'}</span><span class="pts"></span></div>`).join('')}
    <div class="br-row grand"><span class="v">Rot score</span><span></span><span></span><span class="mono muted br-scale">${r.groups.map((g) => `${esc(g.title.toLowerCase())} ${pts(g.total.pts)}`).join(' · ')}</span><span class="pts">${r.score}</span></div>
  </section>

  <div class="br-four">
    <section class="panel"><h3>Top things</h3>${list(r.things.slice(0, MAX_ITEMS), 'Nothing yet.', (x) => x.cat)}</section>
    <section class="panel"><h3>Exhibit A: the rot</h3>${r.rotTitles.length
      ? `<ul class="br-quotes">${r.rotTitles.slice(0, MAX_ITEMS).map((x) => `<li title="${esc(x.label)}"><span class="v">“${esc(x.label)}”</span><span class="mono muted">${short(x.secs)}</span></li>`).join('')}</ul>`
      : '<p class="muted small">No short-form or skibidi-grade titles found. Suspicious, but congratulations.</p>'}</section>
    <section class="panel"><h3>Roblox games</h3>${plainList(r.games.slice(0, MAX_ITEMS), 'No Roblox in this period.', (x) => duration(x.secs))}</section>
    <section class="panel"><h3>Soundtrack</h3>${tracksBlock(r.tracks)}</section>
  </div>

  <p class="muted small br-foot">For fun, not a diagnosis. It sees only what was in front on this PC while someone was logged in and it was unlocked with the screen on: browser tabs by title and address, Roblox by game, other apps by name. A video left playing while you made dinner still counts.</p>`;
  lucide.createIcons();
}

function tracksBlock(tracks) {
  if (!tracks.length) return '<p class="muted small">No music played in this period.</p>';
  const artists = topBy(tracks.map((t) => ({ ...t, secs: 1 })), (t) => t.artist || t.app || 'Unknown', MAX_ITEMS);
  const rot = tracks.filter((t) => t.slang);
  return `<p class="muted small">${tracks.length} track${tracks.length === 1 ? '' : 's'} played${rot.length ? `, <b>${rot.length}</b> of them phonk or brain rot` : ''}.</p>
    ${plainList(artists, '', (a) => `${a.n} play${a.n === 1 ? '' : 's'}`)}`;
}

// ---- tooltip (one for every chart; text only)
const tip = document.getElementById('tip');
document.addEventListener('mousemove', (e) => {
  const el = e.target.closest?.('[data-tip]');
  if (!el) { tip.classList.add('hidden'); return; }
  tip.textContent = el.dataset.tip;
  tip.classList.remove('hidden');
  const w = tip.offsetWidth, h = tip.offsetHeight;
  tip.style.left = `${Math.min(window.innerWidth - w - 8, e.clientX + 14)}px`;
  tip.style.top = `${Math.max(8, e.clientY - h - 12)}px`;
});

// ---- data
let days = 7;
let device = new URLSearchParams(location.search).get('device') || '';

/** Until the Worker with api/behavior is deployed, fall back to the dashboard's own data (the latest 30 stretches). */
async function fromDevices() {
  const res = await fetch(`${API}/devices`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`api/devices: HTTP ${res.status}`);
  const d = await res.json();
  const devs = [...d.devices].sort((a, b) => b.last_seen - a.last_seen);
  const dev = devs.find((x) => x.id === device) || devs[0];
  const since = d.now - days * DAY;
  return {
    now: d.now, days, since, device: dev?.id || '', truncated: false, fallback: true,
    devices: devs.map((x) => ({ id: x.id, name: x.name, online: x.online })),
    activity: (dev?.activity || []).filter((a) => a.last_seen >= since).reverse()
      .map((a) => [a.app, a.detail, a.url, a.place_id ? (a.name || `Game ${a.place_id}`) : '', a.started, a.last_seen]),
    media: (dev?.media_history || []).filter((m) => m.ts >= since).map((m) => [m.ts, m.title, m.artist, m.app]),
  };
}

async function load() {
  const status = document.getElementById('status');
  const note = document.getElementById('note');
  status.textContent = 'loading…';
  try {
    const res = await fetch(`${API}/behavior?days=${days}&device=${encodeURIComponent(device)}`, { cache: 'no-store' });
    if (res.status === 401 || res.status === 403) { location.reload(); return; }
    const data = res.status === 404 ? await fromDevices() : await res.json();
    if (data.me) ccShell.setMe(data.me.email);
    if (!res.ok && res.status !== 404) throw new Error(data.error || `HTTP ${res.status}`);
    device = data.device;
    const sel = document.getElementById('device');
    sel.innerHTML = data.devices.map((d) => `<option value="${esc(d.id)}"${d.id === device ? ' selected' : ''}>${esc(d.name)}${d.online ? '' : ' (offline)'}</option>`).join('');
    sel.disabled = data.devices.length < 2;
    note.classList.toggle('hidden', !data.fallback && !data.truncated);
    note.innerHTML = data.fallback
      ? `${icon('info')}This server does not have the history endpoint yet, so only the latest 30 stretches per PC are scored. Deploy the Worker (<code>python3 cc/tools/deploy_worker.py</code>) for the full ${days === 1 ? '24 hours' : days + ' days'}.`
      : data.truncated ? `${icon('info')}Too much activity to load it all: only the oldest 50,000 stretches are scored. Pick a shorter period.` : '';
    if (!data.devices.length) {
      document.getElementById('out').innerHTML = `<section class="panel br-empty">${icon('monitor-off')}<h2>No PCs yet</h2><p class="muted">Add one on the dashboard first.</p></section>`;
      status.textContent = '';
      lucide.createIcons();
      return;
    }
    const r = analyze(data);
    current = r;
    render(data, r, !!data.fallback);
    status.textContent = `updated ${new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`;
  } catch (e) {
    status.textContent = 'cannot reach the API';
    console.warn(e);
  }
  lucide.createIcons();
}

// ---- drill-down: a click on a scorecard row shows what is behind it
let current = null; // the analysis on screen
const PROD = ['work', 'learn', 'chat'];
const FILTERS = {
  ent: (x) => ENT.includes(x.cat),
  prod: (x) => PROD.includes(x.cat),
  bedtime: (x) => { const h = new Date(x.start * 1000).getHours(); return h >= BEDTIME || h < WAKE; },
  streak: (x, r) => !!r.streak && ENT.includes(x.cat) && x.start >= r.streak.start && x.start < r.streak.end,
  focus: () => true,
};
const when = (ts) => new Date(ts * 1000).toLocaleString([], { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const safeUrl = (u) => (/^https?:\/\//.test(u || '') ? u : '');

function drill(key, r) {
  const list = r.stretches.filter((x) => (FILTERS[key] ? FILTERS[key](x, r) : x.cat === key));
  if (!list.length) return `<div class="br-drill"><p class="muted small">Nothing recorded for this in the period.</p></div>`;
  const color = CAT[key]?.color || '#257de0';
  const total = list.reduce((t, x) => t + x.secs, 0);
  // Time per day (split at midnight, local time).
  const perDay = Object.fromEntries(r.dayKeys.map((k) => [k, 0]));
  for (const x of list) {
    for (let t0 = x.start; t0 < x.end;) {
      const k = dayStart(t0), t1 = Math.min(x.end, dayStart(k + DAY + 3600)); // next midnight, safe across DST
      if (k in perDay) perDay[k] += t1 - t0;
      t0 = t1;
    }
  }
  const dayMax = Math.max(1, ...Object.values(perDay));
  const bars = (rows) => rows.map(([label, secs, extra]) => `<div class="br-dbar"><span class="muted">${esc(label)}</span>
    <div class="br-meter"><span style="width:${(secs / dayMax * 100).toFixed(1)}%;background:${color}"></span></div><span>${extra ?? short(secs)}</span></div>`).join('');
  let left;
  if (key === 'focus') {
    // Screen time by stretch length, on the focus span scale: explains the time-weighted span.
    const edges = [[0, 2 * M, 'Under 2m', 4], [2 * M, 5 * M, '2–5m', 3], [5 * M, 10 * M, '5–10m', 2], [10 * M, 20 * M, '10–20m', 1], [20 * M, Infinity, '20m and more', 0]];
    const times = edges.map(([a, b]) => list.filter((x) => x.secs >= a && x.secs < b).reduce((t, x) => t + x.secs, 0));
    const tmax = Math.max(1, ...times);
    left = `<div><h4>Time in stretches of each length</h4>${edges.map(([, , label, lvl], i) => `<div class="br-dbar"><span class="muted">${label}</span>
      <div class="br-meter"><span style="width:${(times[i] / tmax * 100).toFixed(1)}%" class="lvl-fill-${lvl}"></span></div><span>${short(times[i])}</span></div>`).join('')}</div>`;
  } else {
    left = `<div><h4>Per day</h4>${bars(r.dayKeys.map((k) => [new Date(k * 1000).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }), perDay[k]]))}</div>`;
  }
  const top = topBy(list, (x) => x.label, 8);
  const topMax = top[0]?.secs || 1;
  const recent = [...list].sort((a, b) => b.start - a.start);
  const shown = recent.slice(0, 150);
  return `<div class="br-drill">
    <div class="br-drill-cols">
      ${left}
      <div><h4>Top</h4>${top.map((t) => `<div class="br-dbar wide"><span class="v" title="${esc(t.label)}">${esc(t.label)}</span>
        <div class="br-meter"><span style="width:${(t.secs / topMax * 100).toFixed(1)}%;background:${color}"></span></div><span>${short(t.secs)}</span></div>`).join('')}</div>
    </div>
    <div><h4>History · ${list.length} stretch${list.length === 1 ? '' : 'es'}, ${short(total)}</h4>
      <div class="br-hist">${shown.map((x, i) => {
        const url = safeUrl(x.url);
        const label = url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer" title="${esc(url)}">${esc(x.label)}</a>` : esc(x.label);
        return `<div class="br-h${i >= HIST_STEP ? ' hidden' : ''}"><span class="muted">${when(x.start)}</span><span class="sw" style="background:${CAT[x.cat].color}" title="${esc(CAT[x.cat].label)}"></span><span class="v">${label}</span><span class="muted">${short(x.secs)}</span></div>`;
      }).join('')}</div>
      ${shown.length > HIST_STEP ? `<button class="link-btn br-more" type="button">${icon('chevrons-down')}Show ${Math.min(HIST_STEP, shown.length - HIST_STEP)} more</button>` : ''}
      ${recent.length > shown.length ? `<p class="muted small br-older hidden">and ${recent.length - shown.length} older</p>` : ''}
    </div>
  </div>`;
}

// History opens with HIST_STEP rows; "Show more" adds HIST_STEP at a time, so the page scrolls, not a box.
function showMore(btn) {
  const wrap = btn.parentElement;
  const hidden = [...wrap.querySelectorAll('.br-h.hidden')];
  hidden.slice(0, HIST_STEP).forEach((h) => h.classList.remove('hidden'));
  const left = hidden.length - HIST_STEP;
  if (left > 0) { btn.lastChild.textContent = `Show ${Math.min(HIST_STEP, left)} more`; return; }
  btn.remove();
  wrap.querySelector('.br-older')?.classList.remove('hidden');
}

function toggleDrill(row) {
  const next = row.nextElementSibling;
  if (next?.classList.contains('br-drill')) { next.remove(); row.setAttribute('aria-expanded', 'false'); return; }
  row.insertAdjacentHTML('afterend', drill(row.dataset.key, current));
  row.setAttribute('aria-expanded', 'true');
  lucide.createIcons();
}
const outEl = document.getElementById('out');
outEl.addEventListener('click', (e) => {
  const more = e.target.closest('.br-more');
  if (more) { showMore(more); return; }
  const tb = e.target.closest('.br-tbtn');
  if (tb) {
    const t = tb.closest('.panel').querySelector('.br-table');
    tb.setAttribute('aria-expanded', String(t.classList.toggle('hidden') === false));
    return;
  }
  const row = e.target.closest('.br-row[data-key]');
  if (row && current) toggleDrill(row);
});
outEl.addEventListener('keydown', (e) => {
  const row = e.target.closest?.('.br-row[data-key]');
  if (row && current && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); toggleDrill(row); }
});

document.getElementById('device').addEventListener('change', (e) => {
  device = e.target.value;
  history.replaceState(null, '', `?device=${encodeURIComponent(device)}`);
  load();
});
document.getElementById('range').addEventListener('click', (e) => {
  const b = e.target.closest('[data-days]');
  if (!b) return;
  days = Number(b.dataset.days);
  document.querySelectorAll('#range .tab').forEach((t) => t.classList.toggle('active', t === b));
  load();
});

lucide.createIcons();
load();
