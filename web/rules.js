// The rules that sort activity into categories and searches into negative or positive: the lists of sites, apps and title
// words, classify(), searchesOf(), and daily snapshot aggregation.
// Shared as one ES module by the Worker (worker/cc.js), the Report (behavior.js), and the Flags page (flags.js),
// so server snapshots and browser reports always agree. Bump RULES_VERSION whenever any rule changes.
export const RULES_VERSION = '2026-12-13.1';

// ---- categories: fixed order and fixed colors (light-mode categorical slots, validated on the cream card #faf1e2)
export const CATS = [
  { key: 'work', label: 'Working', icon: 'briefcase', color: '#257de0' },
  { key: 'rot', label: 'Short form', icon: 'smartphone', color: '#f47230' },
  { key: 'video', label: 'Video', icon: 'tv', color: '#00b894' },
  { key: 'games', label: 'Games', icon: 'gamepad-2', color: '#f2a600' },
  { key: 'chat', label: 'Socialize', icon: 'message-circle', color: '#ee7fac' },
  { key: 'learn', label: 'Learning', icon: 'graduation-cap', color: '#008a17' },
  { key: 'social', label: 'Social scrolling', icon: 'newspaper', color: '#6a4ce2' },
  { key: 'music', label: 'Music', icon: 'music', color: '#ec4647' },
  { key: 'other', label: 'Everything else', icon: 'shapes', color: '#989082' },
];
export const ENT = ['rot', 'social', 'video', 'games'];
export const NEUTRAL = ['music', 'other']; // shown, never scored
export const CAT = Object.fromEntries(CATS.map((c) => [c.key, c]));

export const MIN_STRETCH = 10;     // a stretch seen in one sync only still lasted about one sync (10 seconds)
export const BEDTIME = 23;         // after bedtime = 23:00 to 05:00
export const WAKE = 5;
export const STREAK_BREAK = 300;   // 5 minutes without entertainment ends a streak
export const TZ_OFFSET = 7 * 3600; // Jakarta time (UTC+7, no DST)
export const DAY_START_HOUR = 5;   // check-in day runs 05:00 to 05:00 Jakarta time

// ---- rot scoring shared by the report and PC check-in
const M = 60, HR = 3600;
export const SEARCH_CREDIT = 30;
export const CHECKIN_CREDIT = 15 * M;
export function dailyProductivity(workAndLearning, chat, positiveSearches, checkins, days = 1) {
  return (workAndLearning + positiveSearches * SEARCH_CREDIT + checkins * CHECKIN_CREDIT) / days
    + Math.min(CHAT_CAP, chat / days);
}

export const SCALES = {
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
  negative: { up: [0, 0.5, 1, 3], plain: true },
  positive: { down: [3, 1, 0.5, 0.1], bonus: true, plain: true },
  behavior: { up: [0.5, 1.5, 2.5, 3.5], plain: true },
  checkin: { down: [0.9, 0.7, 0.5, 0.2], bonus: true, share: true },
};
const POINTS = {
  ent: [[0, 0], [HR, 20], [3 * HR, 40], [4 * HR, 60], [6 * HR, 80]],
  prod: [[0, 0], [30 * M - 1, 0], [30 * M, -5], [1.5 * HR, -15], [3 * HR, -25], [5 * HR, -40]],
  behavior: [[0, 0], [0.5, 5], [1.5, 10], [2.5, 15], [3.5, 20]],
};
export function pointsOf(key, v) {
  const marks = POINTS[key];
  for (let i = 1; i < marks.length; i++) {
    const [x0, p0] = marks[i - 1], [x1, p1] = marks[i];
    if (v <= x1) return Math.round(p0 + (p1 - p0) * (v - x0) / (x1 - x0));
  }
  return marks[marks.length - 1][1];
}
export const CHAT_CAP = 3 * HR;
export function levelOf(key, v) {
  const sc = SCALES[key];
  const i = sc.up ? sc.up.findIndex((t) => v <= t) : sc.down.findIndex((t) => v >= t);
  return i < 0 ? 4 : i;
}

export function rotScore(points) {
  return Math.max(0, Math.min(100, points.reduce((sum, n) => sum + n, 0)));
}

const MIN_ACHIEVEMENT_ACTIVITY = 30 * M;
const IMPROVEMENT_POINTS = 5;
const LOW_SCORE = 20;
export const LOW_SCORE_STREAK_DAYS = 3;
export const ROT_MEDALS = {
  improvement: {
    label: 'Five points better',
    description: `Lower your rot score by at least ${IMPROVEMENT_POINTS} points from the previous day.`,
  },
  low: {
    label: 'Under 20 points',
    description: `Finish a day below ${LOW_SCORE} rot points.`,
  },
  streak: {
    label: 'Three days under 20 points',
    description: `Stay below ${LOW_SCORE} rot points for ${LOW_SCORE_STREAK_DAYS} consecutive days.`,
  },
};
export const ROT_MEDAL_REQUIREMENT = `Only days with at least ${MIN_ACHIEVEMENT_ACTIVITY / M} minutes of recorded activity count.`;

/** Evaluate repeatable milestones for the latest completed day, using snapshots in date order. */
export function rotAchievements(snapshots, answeredDays) {
  const latest = snapshots.at(-1);
  if (!latest || latest.total_secs < MIN_ACHIEVEMENT_ACTIVITY) return null;

  const scores = new Map();
  for (const snap of snapshots) {
    if (snap.total_secs < MIN_ACHIEVEMENT_ACTIVITY) continue;
    const entertainment = ENT.reduce((sum, key) => sum + snap[`${key}_secs`], 0);
    const productivity = dailyProductivity(
      snap.work_secs + snap.learn_secs, snap.chat_secs, snap.pos_searches, answeredDays.has(snap.day) ? 1 : 0,
    );
    const behavior = (levelOf('focus', snap.focus_median) + levelOf('bedtime', snap.bedtime_secs)
      + levelOf('negative', snap.neg_searches)) / 3;
    scores.set(snap.day, rotScore([
      pointsOf('ent', entertainment), pointsOf('prod', productivity), pointsOf('behavior', behavior),
    ]));
  }

  const score = scores.get(latest.day);
  const previous = scores.get(shiftDay(latest.day, -1));
  const earned = [];
  if (previous !== undefined && previous - score >= IMPROVEMENT_POINTS) earned.push(ROT_MEDALS.improvement.label);
  if (score < LOW_SCORE) {
    earned.push(ROT_MEDALS.low.label);
    if (Array.from({ length: LOW_SCORE_STREAK_DAYS - 1 }, (_, i) => scores.get(shiftDay(latest.day, -1 - i)))
      .every((prior) => prior !== undefined && prior < LOW_SCORE)) {
      earned.push(ROT_MEDALS.streak.label);
    }
  }
  return {
    score, earned,
    goal: score < LOW_SCORE ? `Aim to stay under ${LOW_SCORE} rot points today.`
      : `Aim for ${score - IMPROVEMENT_POINTS} rot points or less today.`,
  };
}

/** Return the first recorded unlock day for each medal, from snapshots ordered oldest first. */
export function rotMedalUnlocks(snapshots, answeredDays) {
  const unlocked = {};
  for (const [index, snap] of snapshots.entries()) {
    const recent = snapshots.slice(Math.max(0, index + 1 - LOW_SCORE_STREAK_DAYS), index + 1);
    for (const label of rotAchievements(recent, answeredDays)?.earned ?? []) unlocked[label] ??= snap.day;
    if (Object.keys(unlocked).length === Object.keys(ROT_MEDALS).length) break;
  }
  return unlocked;
}

export const BRAIN_POINTS_PER_MEDAL = 5;
export const SECONDS_PER_BRAIN_POINT = HR;
const MEDAL_STEP = 5;
const MEDAL_MAX = 50;
const MILESTONE_GROUPS = [
  ['productive', 'Productive', 'hours', HR, (s) =>
    dailyProductivity(s.work_secs + s.learn_secs, s.chat_secs, s.pos_searches, s.answered)],
  ['learning', 'Learning', 'hours', HR, (s) => s.learn_secs],
  ['working', 'Working', 'hours', HR, (s) => s.work_secs],
  ['socialize', 'Socialize', 'hours', HR, (s) => s.chat_secs],
  ['searches', 'Positive searches', 'searches', 1, (s) => s.pos_searches],
  ['checkins', 'Morning check-ins', 'days', 1, (s) => s.answered],
];

/** Evaluate one PC's completed days, oldest first, retaining any medal unlocks saved to its reward account. */
export function pcMilestoneProgress(snapshots, saved = {}) {
  const unlocked = { ...saved };
  const rot = rotMedalUnlocks(snapshots, new Set(snapshots.filter((s) => s.answered).map((s) => s.day)));
  const groups = MILESTONE_GROUPS.map(([key, label, unit, scale, valueOf]) => {
    const items = [];
    let total = 0;
    let next = MEDAL_STEP;
    for (const day of snapshots) {
      total += valueOf(day);
      for (; next <= MEDAL_MAX && next * scale <= total; next += MEDAL_STEP) {
        const id = `${key}:${next}`;
        if (!unlocked[id] || day.day < unlocked[id]) unlocked[id] = day.day;
      }
    }
    for (let target = MEDAL_STEP; target <= MEDAL_MAX; target += MEDAL_STEP) {
      items.push({
        label: unit === 'hours' ? `${target} Hours ${label}` : `${target} ${label}`,
        unlocked_on: unlocked[`${key}:${target}`] ?? null,
      });
    }
    return { key, label, unit, total, scale, items };
  });
  const productiveSeconds = groups[0].total;
  groups.push({
    key: 'rot', label: 'Rot score', unit: '', total: 0, scale: 1, requirement: ROT_MEDAL_REQUIREMENT,
    items: Object.entries(ROT_MEDALS).map(([key, medal]) => {
      const id = `rot:${key}`;
      const day = rot[medal.label];
      if (day && (!unlocked[id] || day < unlocked[id])) unlocked[id] = day;
      return { ...medal, unlocked_on: unlocked[id] ?? null };
    }),
  });
  return {
    groups,
    unlocked,
    productiveSeconds,
    medalPoints: BRAIN_POINTS_PER_MEDAL * groups.reduce((sum, g) => sum + g.items.filter((m) => m.unlocked_on).length, 0),
  };
}

/** Credit one Brain Point per completed productive hour, including time carried across days. */
export function brainPointProgress(seconds) {
  return {
    productivityPoints: Math.floor(seconds / SECONDS_PER_BRAIN_POINT),
    minutesTowardNext: Math.floor(seconds % SECONDS_PER_BRAIN_POINT / M),
  };
}

// Brain rot slang: in a tab title, a game name or a track, each hit is evidence.
export const SLANG = /\b(skibidi|rizz|sigma|gyatt|fanum|mewing|mogg?(ing|ed)?|ohio|brain ?rot|tralalero|tralala|bombardiro|crocodilo|tung tung|sahur|ballerina cappuccina|chimpanzini|lirili|aura farming|delulu|npc|sus|grimace shake)\b/i;
// Study words in a tab title (English and Indonesian) turn a video into a learning video and an unlisted page into working,
// e.g. a math lecture on YouTube or a Google search for a formula. Not when the title is about a game.
export const STUDY = /\b(tutorial|tutorials|lecture|lesson|lessons|course|crash course|homework|exam|worksheet|revision|study|studying|learn|learning|math|maths|mathematics|physics|chemistry|biology|calculus|algebra|geometry|trigonometry|statistics|grammar|vocabulary|programming|coding|python|javascript|belajar|pelajaran|materi|soal|pembahasan|latihan|ujian|ulangan|tugas|kuliah|matematika|fisika|kimia|biologi|sejarah|geografi|ekonomi|akuntansi|bahasa inggris|bahasa indonesia|rumus|kelas \d{1,2}|utbk|snbt|tka)\b/i;
// Knowledge words: maker, tech and science videos that have no school word, e.g. "Building a Tiny OLED Keychain | ESP32 project".
// Also cooking ("Every Way To Cook an Egg", "resep nasi goreng"), but not the slang "let him cook".
// Videos only (a page title with "DIY" is not work). Not when the title is about a game ("Mech Build in Trailmakers").
export const KNOWLEDGE = /\b(esp|esp32|esp8266|arduino|raspberry pi|microcontrollers?|electronics?|pcb|solder(ing)?|3d print(ing|ed|er)?|diy|robots?|robotics|engineering|engineer|science|scientists?|documentary|explained|how to|how (it|they|this|that) works?|built|building|laptop|gpu|cpu|devices?|gadgets?|technology|inventions?|inventors?|recipes?|(?<!let (him|her|them|me|bro|em) )cook|cooks|cooking|bake|baking|resep|masak|memasak|masakan)\b/i;
export const GAME_WORDS = /\b(roblox|robux|obby|minecraft|fortnite|free fire|mobile legends|mlbb|valorant|genshin|gta|brawl stars|clash|pubg|plane crazy|brookhaven|rivals|trailmakers|terraria|gorilla tag|mm2|fnf)\b/i;
export const SHORT_HOSTS = /(^|\.)(tiktok\.com|likee\.video|kwai\.com)$/;
export const SOCIAL_HOSTS = /(^|\.)(instagram\.com|facebook\.com|fb\.com|x\.com|twitter\.com|threads\.(net|com)|reddit\.com|9gag\.com|snapchat\.com|pinterest\.[a-z.]+|tumblr\.com|linkedin\.com)$/;
export const VIDEO_HOSTS = /(^|\.)(youtube\.com|youtu\.be|netflix\.com|twitch\.tv|kick\.com|disneyplus\.com|hotstar\.com|primevideo\.com|vidio\.com|viu\.com|iq\.com|bilibili\.(com|tv)|crunchyroll\.com|wetv\.vip|dailymotion\.com|vimeo\.com)$/;
export const GAME_HOSTS = /(^|\.)(roblox\.com|poki\.com|crazygames\.com|miniclip\.com|itch\.io|chess\.com|lichess\.org|y8\.com|friv\.com|krunker\.io|slither\.io|agar\.io|steampowered\.com|epicgames\.com)$/;
// Music is neutral: music apps and sites, and YouTube videos whose title says it is a music video or a song.
// Loose words like "ft.", "cover", "remix" or "mix" are left out on purpose: on YouTube they are mostly gaming videos.
export const MUSIC_HOSTS = /(^|\.)(music\.youtube\.com|open\.spotify\.com|spotify\.com|soundcloud\.com|music\.apple\.com|deezer\.com|joox\.com|resso\.com|tidal\.com|bandcamp\.com|music\.amazon\.[a-z.]+)$/;
export const MUSIC_APPS = /spotify|apple music|itunes|deezer|joox|resso|tidal|soundcloud|youtube music|amazon music|winamp|musicbee|foobar|aimp/i;
export const MUSIC_TITLE = /official (music |lyric )?video|official audio|official mv|lyric video|\blyrics?\b|visuali[sz]er|[(\[](audio|mv|m\/v)[)\]]/i;
export const CHAT_HOSTS = /(^|\.)(web\.whatsapp\.com|whatsapp\.com|discord\.com|telegram\.org|messenger\.com|line\.me)$/;
export const WORK_HOSTS = /(^|\.)(github\.com|gitlab\.com|bitbucket\.org|stackoverflow\.com|stackexchange\.com|docs\.google\.com|drive\.google\.com|sheets\.google\.com|slides\.google\.com|meet\.google\.com|mail\.google\.com|wikipedia\.org|chatgpt\.com|claude\.ai|gemini\.google\.com|khanacademy\.org|duolingo\.com|coursera\.org|udemy\.com|edx\.org|w3schools\.com|developer\.mozilla\.org|canva\.com|notion\.so|figma\.com|scholar\.google\.com|overleaf\.com|desmos\.com|geogebra\.org|codecademy\.com|leetcode\.com|replit\.com|codepen\.io|office\.com|microsoft365\.com|sharepoint\.com|cloudflare\.com|situs\.id)$/;
// School platforms count as learning, by site only ("sekolah" in a title is not enough: "prank di sekolah").
export const SCHOOL_HOSTS = /(^|\.)(sekolah\.mu|belajar\.id|kemdikbud\.go\.id|kemendikdasmen\.go\.id|classroom\.google\.com|ruangguru\.com|zenius\.net|quipper\.com|pahamify\.com|kelaspintar\.id|quizizz\.com|wayground\.com|kahoot\.(it|com)|brainly\.(co\.id|com))$/;
export const GAME_APPS = /roblox|steam|epic games|minecraft|valorant|genshin|honkai|zenless|fortnite|league of legends|riot client|battle\.net|osu!?|pubg|counter-strike|cs2|dota|among us|stumble guys|rocket league|apex|overwatch|gta|grand theft|terraria|stardew|hoyoplay|xbox|game ?bar|bluestacks|mobile legends|free fire|clash/i;
export const CHAT_APPS = /whatsapp|discord|telegram|^line$|messenger|signal|wechat/i;
export const SHORT_APPS = /tiktok/i;
export const SOCIAL_APPS = /instagram|facebook|snapchat|threads|reddit|^x$/i;
export const VIDEO_APPS = /netflix|vlc|media player|movies & tv|mpc-hc|potplayer|disney|prime video|plex|stremio|kodi/i;
export const WORK_APPS = /code|visual studio|cursor|windsurf|terminal|powershell|command prompt|windows command|word|excel|powerpoint|onenote|outlook|teams|slack|zoom|notion|obsidian|figma|photoshop|illustrator|premiere|davinci|blender|unity|godot|android studio|intellij|pycharm|webstorm|sublime|notepad\+\+|acrobat|libreoffice|anki|geogebra|matlab|rstudio|jupyter|github desktop|postman|dbeaver|putty|wsl|ubuntu|claude|chatgpt|canva|autocad|sketchup|krita|gimp|inkscape|audacity|fl studio|ableton|obs/i;

// YouTube channels that decide a video's category, whatever its title says (exact channel names, any case). The Worker looks each
// video's channel up once; a channel page (youtube.com/@…) names its channel in the tab title. A Short stays short form.
export const CHANNELS = {
  learn: ["Nick's Kitchen"],
  work: [],
  video: [],
  music: [],
  games: [],
  rot: [],
};
export const channelCat = (ch) => {
  const c = String(ch || '').trim().toLowerCase();
  return c ? Object.keys(CHANNELS).find((k) => CHANNELS[k].some((n) => n.toLowerCase() === c)) || '' : '';
};

export function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\.|^m\./, '').toLowerCase(); } catch { return ''; }
}
/** One stretch -> {cat, label, host, slang, why, channel}. why = {how, text, game}: what decided the category (the site, app,
 * address part, title word or YouTube channel that matched; how is 'site', 'app', 'address', 'title', 'channel' or '' for
 * Everything else), and game: the game word that kept a video from counting as learning. channel: the video's YouTube channel,
 * from the Worker's lookup, or the channel page's tab title. */
export function classify(app, detail, url, game, channel = '') {
  const host = hostOf(url);
  const path = (() => { try { return new URL(url).pathname.toLowerCase(); } catch { return ''; } })();
  const text = `${detail} ${game}`;
  const label = app === 'Roblox' ? (game ? `Roblox: ${game}` : 'Roblox')
    : detail ? `${host ? host.replace(/\.(com|org|net|io|tv|co\.id)$/, '') : app}: ${detail}` : app;
  const slangHit = SLANG.exec(text)?.[0] || '';
  const slang = !!slangHit;
  // The first rule that matches wins; why remembers it.
  let why = { how: '', text: '' };
  const by = (how, re, s) => { const x = re.exec(s); if (x) why = { how, text: how === 'site' ? host : how === 'app' ? app : x[0].trim() }; return !!x; };
  let cat = 'other';
  if (by('address', /\/(shorts|reels?)\//, path) || by('title', /#shorts\b|\bshorts\b.*- youtube$/i, detail) || by('site', SHORT_HOSTS, host) || by('app', SHORT_APPS, app)
      || by('title', /\s-\stiktok$/i, detail) || by('title', /^tiktok\b/i, detail)) cat = 'rot';
  else if (by('site', SOCIAL_HOSTS, host) || by('app', SOCIAL_APPS, app) || by('title', /\s[-|•]\s(instagram|facebook|reddit|x|threads)$/i, detail) || by('title', /^(instagram|facebook|reddit)\b/i, detail)) cat = 'social';
  else if (by('app', /^Roblox$/, app) || by('app', GAME_APPS, app) || by('site', GAME_HOSTS, host)) cat = 'games';
  else if (by('site', MUSIC_HOSTS, host) || by('app', MUSIC_APPS, app)) cat = 'music';
  else if (by('site', VIDEO_HOSTS, host) || by('app', VIDEO_APPS, app) || by('title', /\s-\s(youtube|netflix|twitch)$/i, detail)) cat = 'video';
  else if (by('site', CHAT_HOSTS, host) || by('app', CHAT_APPS, app) || by('title', /whatsapp|discord|telegram/i, detail)) cat = 'chat';
  else if (by('site', SCHOOL_HOSTS, host)) cat = 'learn';
  else if (by('site', WORK_HOSTS, host) || by('app', WORK_APPS, app)) cat = 'work';
  const gameHit = GAME_WORDS.exec(detail)?.[0] || '';
  // Slang in a video title is short-form rot in long-form clothing.
  if (slang && (cat === 'video' || cat === 'other' || cat === 'social')) { cat = 'rot'; why = { how: 'title', text: slangHit }; }
  else if (cat === 'video' && by('title', MUSIC_TITLE, detail)) cat = 'music';
  else if (cat === 'video' && host.endsWith('youtube.com') && (/^\/tv$|^\/feed\/|^\/playlist$/.test(path) || /^youtube( on tv)?$/i.test(detail))) { cat = 'other'; why = { how: 'address', text: 'a YouTube page with no video' }; } // no video title: cannot judge
  else if ((cat === 'video' || cat === 'other') && !gameHit && by('title', STUDY, detail)) cat = cat === 'video' ? 'learn' : 'work';
  else if (cat === 'video' && !gameHit && by('title', KNOWLEDGE, detail)) cat = 'learn';
  if (cat === 'video' && gameHit && (STUDY.test(detail) || KNOWLEDGE.test(detail))) why.game = gameHit;
  // A listed YouTube channel decides last, so it wins over title words; not for a Short (its address made it short form).
  if (!channel && host.endsWith('youtube.com') && /^\/@[^/]+/.test(path)) channel = detail.replace(/^\(\d+\)\s*/, '').replace(/\s-\sYouTube$/i, '').trim();
  const byChannel = host.endsWith('youtube.com') && !/^\/shorts\//.test(path) ? channelCat(channel) : '';
  if (byChannel) { cat = byChannel; why = { how: 'channel', text: channel }; }
  return { cat, label, host, slang, why, channel };
}

// Searches, from the tab title of a search results page (the address is saved without its query, so the title is the only
// place the words are). The title has to look like that site's results page; otherwise it is skipped (a stale title, a
// "Untitled" tab, a search inside one channel). Google's timer and stopwatch pages ("40:09 - Google Search") are not searches.
export const SEARCH_SITES = [
  { name: 'Google', host: /(^|\.)google\.[a-z.]+$/, path: /^\/search$/, title: /^(.+) - (?:Google Search|Penelusuran Google)$/, again: 'https://www.google.com/search?q=' },
  { name: 'YouTube', host: /(^|\.)youtube\.com$/, path: /^\/results$/, title: /^(?:\(\d+\) )?(.+) - YouTube$/, again: 'https://www.youtube.com/results?search_query=' },
  { name: 'Bing', host: /(^|\.)bing\.com$/, path: /^\/search$/, title: /^(.+) - (?:Search|Bing|Telusuri)$/, again: 'https://www.bing.com/search?q=' },
  { name: 'DuckDuckGo', host: /(^|\.)duckduckgo\.com$/, path: /^\/$/, title: /^(.+) at DuckDuckGo$/, again: 'https://duckduckgo.com/?q=' },
  { name: 'Tokopedia', host: /(^|\.)tokopedia\.com$/, path: /^\/search$/, title: /^Jual (.+) \| Tokopedia$/, again: 'https://www.tokopedia.com/search?st=product&q=' },
];
// A search is negative when its words have brain rot slang, adult words, swearing, gambling or self-harm in them (English and
// Indonesian; whole words only): a Behavior row. It is positive when it has the study or knowledge words that make a video
// learning, or school words, and no game words: a Productivity row, and each one adds SEARCH_CREDIT to total productivity.
// The rest are shown under Not scored. See cc/CLAUDE.md.
export const FLAGS = [
  ['brain rot', SLANG],
  ['adult', /\b(porn\w*|sex|sexy|nude\w*|naked|nsfw|hentai|xxx|onlyfans|boobs?|r34|rule ?34|bokep|ngentot|telanjang|bugil|mesum)\b/i],
  ['swearing', /\b(fuck\w*|shit\w*|bitch\w*|dick|pussy|asshole|bastard|kontol|memek|bangsat|goblok|tolol)\b/i],
  ['gambling', /\b(judi|slot ?gacor|gacor|togel|casino|betting)\b/i],
  ['self-harm', /\b(suicide|kill myself|self ?harm|bunuh diri)\b/i],
];
export const flagOf = (q) => FLAGS.find(([, re]) => re.test(q))?.[0] || '';
export const SCHOOL_WORDS = /\b(sekolah\w*|school|homework|kampus|campus|universit(y|as)|kuliah|guru|teacher)\b/i;
export const isPositive = (q) => (STUDY.test(q) || KNOWLEDGE.test(q) || SCHOOL_WORDS.test(q)) && !GAME_WORDS.test(q);

export function searchesOf(stretches) {
  const out = [];
  for (const x of [...stretches].sort((a, b) => a.start - b.start)) {
    let u;
    try { u = new URL(x.url); } catch { continue; }
    const site = SEARCH_SITES.find((s) => s.host.test(u.hostname) && s.path.test(u.pathname));
    const q = site && site.title.exec((x.detail || '').trim())?.[1]?.trim();
    if (!q || /^\d{1,2}(:\d{2}){1,2}$/.test(q)) continue;
    const last = out[out.length - 1];
    // The same words again right after (a new tab title for the same results) are one search.
    if (last && last.site === site && last.query.toLowerCase() === q.toLowerCase() && x.start - last.end < 120) {
      last.secs += x.secs; last.end = Math.max(last.end, x.end); continue;
    }
    const flag = flagOf(q);
    out.push({ site, query: q, start: x.start, end: x.end, secs: x.secs, cat: x.cat, flag, good: !flag && isPositive(q) });
  }
  return out.reverse();
}

// ---- Jakarta check-in day (05:00 to 05:00 WIB, UTC+7) and daily snapshot aggregation
// Jakarta 05:00 = 22:00 UTC of the previous calendar day, so ts + (TZ_OFFSET - DAY_START_HOUR * 3600) = ts + 7200s.
const DAY_SHIFT = TZ_OFFSET - DAY_START_HOUR * 3600;
export function checkinDayOf(ts) {
  return new Date((ts + DAY_SHIFT) * 1000).toISOString().slice(0, 10);
}
export function dayBounds(day) {
  const from = Math.floor(Date.parse(`${day}T00:00:00Z`) / 1000) - DAY_SHIFT;
  return { from, to: from + 86400 };
}
export function shiftDay(day, deltaDays) {
  const ms = Date.parse(`${day}T00:00:00Z`) + deltaDays * 86400000;
  return new Date(ms).toISOString().slice(0, 10);
}
function jakartaHour(ts) {
  return Math.floor((((ts + TZ_OFFSET) % 86400) + 86400) % 86400 / 3600);
}

// Fine-grained stretch-length histogram buckets (seconds) so multi-day snapshots reconstruct an accurate time-weighted median.
export const FOCUS_HIST_EDGES = [10, 20, 30, 45, 60, 90, 120, 180, 240, 300, 420, 600, 900, 1200, 1800, 2700, 3600, 5400, 7200, 10800];
export const FOCUS_BUCKETS = [[0, 120], [120, 300], [300, 600], [600, 1200], [1200, Infinity]];
function histBin(secs) {
  for (let i = 0; i < FOCUS_HIST_EDGES.length; i++) if (secs <= FOCUS_HIST_EDGES[i]) return FOCUS_HIST_EDGES[i];
  return Math.round(secs / 1800) * 1800;
}
export function medianFromHist(pairs) {
  const sorted = [...pairs].filter(([, s]) => s > 0).sort((a, b) => a[0] - b[0]);
  const total = sorted.reduce((t, [, s]) => t + s, 0);
  if (!total) return 0;
  let acc = 0;
  for (const [len, secs] of sorted) { acc += secs; if (acc >= total / 2) return len; }
  return sorted[sorted.length - 1][0];
}

function topN(list, keyOf, n) {
  const m = {};
  for (const x of list) {
    const k = keyOf(x);
    if (!k) continue;
    (m[k] ??= { label: k, secs: 0, n: 0 });
    m[k].secs += x.secs;
    m[k].n++;
  }
  return Object.values(m).sort((a, b) => b.secs - a.secs).slice(0, n);
}

/** Build one daily_snapshots record for a Jakarta check-in day (05:00-05:00 WIB) from raw activity and media rows.
 * activityRows: [[app, detail, url, game, started, lastSeen, channel], ...]
 * mediaRows: [[ts, title, artist, app], ...]
 * Ensures total_secs === sum of all 9 categories ("other" = total - rest). */
export function buildDaySnapshot(day, activityRows, mediaRows) {
  const { from, to } = dayBounds(day);
  const stretches = [];
  for (const [app, detail, url, game, started, lastSeen, channel] of activityRows) {
    const a = Math.max(started, from);
    const b = Math.min(to, Math.max(lastSeen, started + MIN_STRETCH));
    if (b <= a) continue;
    const title = String(detail || '').replace(/^\(\d+\+?\)\s*/, '');
    stretches.push({ app, detail: title, url: url || '', game: game || '', start: a, end: b, secs: b - a,
      ...classify(app, title, url || '', game || '', channel || '') });
  }
  const catIdx = Object.fromEntries(CATS.map((c, i) => [c.key, i]));
  const byCat = Object.fromEntries(CATS.map((c) => [c.key, 0]));
  const hourly = Array.from({ length: 24 }, () => Array(CATS.length).fill(0));
  let bedtime = 0;
  let firstTs = null;
  const things = {};
  const focusBuckets = [0, 0, 0, 0, 0];
  const histMap = new Map();

  for (const x of stretches) {
    if (firstTs === null || x.start < firstTs) firstTs = x.start;
    byCat[x.cat] += x.secs;
    const bi = FOCUS_BUCKETS.findIndex(([lo, hi]) => x.secs >= lo && x.secs < hi);
    if (bi >= 0) focusBuckets[bi] += x.secs;
    const bin = histBin(x.secs);
    histMap.set(bin, (histMap.get(bin) || 0) + x.secs);
    const tk = x.cat === 'games' && x.app === 'Roblox' ? x.label : x.host || x.app;
    const t = (things[tk] ??= { label: x.app === 'Roblox' ? x.label : x.host || x.app, cat: x.cat, secs: 0, n: 0 });
    t.secs += x.secs; t.n++;
    // Split across Jakarta clock hours.
    for (let t0 = x.start; t0 < x.end;) {
      const h = jakartaHour(t0);
      const nextHour = t0 - (((t0 + TZ_OFFSET) % 3600 + 3600) % 3600) + 3600;
      const t1 = Math.min(x.end, nextHour);
      const dt = t1 - t0;
      hourly[h][catIdx[x.cat]] += dt;
      if (h >= BEDTIME || h < WAKE) bedtime += dt;
      t0 = t1;
    }
  }

  // Round to integer seconds and keep other_secs = total_secs - sum(other 8) so breakdown always equals total.
  const round = (v) => Math.round(v);
  const rot = round(byCat.rot), games = round(byCat.games), video = round(byCat.video), social = round(byCat.social);
  const work = round(byCat.work), learn = round(byCat.learn), chat = round(byCat.chat), music = round(byCat.music);
  const rawTotal = round(stretches.reduce((s, x) => s + x.secs, 0));
  const nonOther = rot + games + video + social + work + learn + chat + music;
  const total = Math.max(rawTotal, nonOther);
  const other = total - nonOther;

  // Exact time-weighted median for this day.
  const lens = stretches.map((x) => x.secs).sort((a, b) => a - b);
  let median = 0;
  for (let i = 0, acc = 0; i < lens.length; i++) { acc += lens[i]; if (acc >= total / 2) { median = Math.round(lens[i]); break; } }

  // Longest entertainment streak.
  let streak = null, run = null;
  for (const x of stretches.filter((s) => ENT.includes(s.cat)).sort((a, b) => a.start - b.start)) {
    if (run && x.start - run.end < STREAK_BREAK) run.end = Math.max(run.end, x.end);
    else run = { start: x.start, end: x.end };
    if (!streak || run.end - run.start > streak.end - streak.start) streak = { ...run };
  }

  // Searches.
  const searches = searchesOf(stretches);
  const neg = searches.filter((s) => s.flag);
  const pos = searches.filter((s) => s.good);
  const restSearches = searches.filter((s) => !s.flag && !s.good);

  // Top lists per category + overall + tracks + channels + searches.
  const byCatTop = {};
  for (const c of CATS) {
    const items = topN(stretches.filter((x) => x.cat === c.key), (x) => x.label, 8);
    if (items.length) byCatTop[c.key] = items.map((x) => ({ label: x.label, secs: round(x.secs), n: x.n }));
  }
  const channels = topN(stretches.filter((x) => x.channel), (x) => x.channel, 10)
    .map((x) => ({ label: x.label, secs: round(x.secs), n: x.n }));
  const trackMap = {};
  for (const [ts, , artist, app] of mediaRows || []) {
    if (ts < from || ts >= to) continue;
    const k = artist || app || 'Unknown';
    (trackMap[k] ??= { label: k, n: 0 }).n++;
  }
  const tracks = Object.values(trackMap).sort((a, b) => b.n - a.n).slice(0, 15);
  // Keep negative & positive searches first, then other searches, up to 40 total for drill-down.
  const savedSearches = [...neg, ...pos, ...restSearches].slice(0, 40).map((s) => ({
    site: s.site.name, query: s.query, start: s.start, secs: round(s.secs), cat: s.cat, flag: s.flag || '', good: !!s.good,
  }));

  return {
    day,
    rules_version: RULES_VERSION,
    total_secs: total,
    rot_secs: rot,
    games_secs: games,
    video_secs: video,
    social_secs: social,
    work_secs: work,
    learn_secs: learn,
    chat_secs: chat,
    music_secs: music,
    other_secs: other,
    stretch_count: stretches.length,
    first_ts: firstTs,
    focus_median: median,
    focus_buckets: focusBuckets.map(round),
    focus_hist: [...histMap.entries()].sort((a, b) => a[0] - b[0]).map(([k, v]) => [k, round(v)]),
    bedtime_secs: round(bedtime),
    neg_searches: neg.length,
    pos_searches: pos.length,
    other_searches: restSearches.length,
    longest_streak: streak ? round(streak.end - streak.start) : 0,
    longest_streak_start: streak ? streak.start : null,
    hourly: hourly.map((row) => row.map(round)),
    tops: {
      things: Object.values(things).sort((a, b) => b.secs - a.secs).slice(0, 15)
        .map((x) => ({ label: x.label, cat: x.cat, secs: round(x.secs), n: x.n })),
      rotTitles: topN(stretches.filter((x) => (x.cat === 'rot' || x.slang) && x.detail), (x) => x.detail, 15)
        .map((x) => ({ label: x.label, secs: round(x.secs), n: x.n })),
      games: topN(stretches.filter((x) => x.app === 'Roblox' && x.game), (x) => x.game, 15)
        .map((x) => ({ label: x.label, secs: round(x.secs), n: x.n })),
      channels,
      tracks,
      byCatTop,
      searches: savedSearches,
    },
  };
}
