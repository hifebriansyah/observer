// The rules that sort activity into categories and searches into negative or positive: the lists of sites, apps and title
// words, and classify(). Shared by the Report (behavior.js) and the Flags page (flags.js), so both show the same rules.
// Keep in step with cc/CLAUDE.md. A classic script: its constants are globals for the page script loaded after it.
// ---- categories: fixed order and fixed colors (light-mode categorical slots, validated on the cream card #faf1e2)
const CATS = [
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
const ENT = ['rot', 'social', 'video', 'games'];
const NEUTRAL = ['music', 'other']; // shown, never scored
const CAT = Object.fromEntries(CATS.map((c) => [c.key, c]));

// Brain rot slang: in a tab title, a game name or a track, each hit is evidence.
const SLANG = /\b(skibidi|rizz|sigma|gyatt|fanum|mewing|mogg?(ing|ed)?|ohio|brain ?rot|tralalero|tralala|bombardiro|crocodilo|tung tung|sahur|ballerina cappuccina|chimpanzini|lirili|aura farming|delulu|npc|sus|grimace shake)\b/i;
// Study words in a tab title (English and Indonesian) turn a video into a learning video and an unlisted page into working,
// e.g. a math lecture on YouTube or a Google search for a formula. Not when the title is about a game.
const STUDY = /\b(tutorial|tutorials|lecture|lesson|lessons|course|crash course|homework|exam|worksheet|revision|study|studying|learn|learning|math|maths|mathematics|physics|chemistry|biology|calculus|algebra|geometry|trigonometry|statistics|grammar|vocabulary|programming|coding|python|javascript|belajar|pelajaran|materi|soal|pembahasan|latihan|ujian|ulangan|tugas|kuliah|matematika|fisika|kimia|biologi|sejarah|geografi|ekonomi|akuntansi|bahasa inggris|bahasa indonesia|rumus|kelas \d{1,2}|utbk|snbt|tka)\b/i;
// Knowledge words: maker, tech and science videos that have no school word, e.g. "Building a Tiny OLED Keychain | ESP32 project".
// Also cooking ("Every Way To Cook an Egg", "resep nasi goreng"), but not the slang "let him cook".
// Videos only (a page title with "DIY" is not work). Not when the title is about a game ("Mech Build in Trailmakers").
const KNOWLEDGE = /\b(esp|esp32|esp8266|arduino|raspberry pi|microcontrollers?|electronics?|pcb|solder(ing)?|3d print(ing|ed|er)?|diy|robots?|robotics|engineering|engineer|science|scientists?|documentary|explained|how to|how (it|they|this|that) works?|built|building|laptop|gpu|cpu|devices?|gadgets?|technology|inventions?|inventors?|recipes?|(?<!let (him|her|them|me|bro|em) )cook|cooks|cooking|bake|baking|resep|masak|memasak|masakan)\b/i;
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
const WORK_HOSTS = /(^|\.)(github\.com|gitlab\.com|bitbucket\.org|stackoverflow\.com|stackexchange\.com|docs\.google\.com|drive\.google\.com|sheets\.google\.com|slides\.google\.com|meet\.google\.com|mail\.google\.com|wikipedia\.org|chatgpt\.com|claude\.ai|gemini\.google\.com|khanacademy\.org|duolingo\.com|coursera\.org|udemy\.com|edx\.org|w3schools\.com|developer\.mozilla\.org|canva\.com|notion\.so|figma\.com|scholar\.google\.com|overleaf\.com|desmos\.com|geogebra\.org|codecademy\.com|leetcode\.com|replit\.com|codepen\.io|office\.com|microsoft365\.com|sharepoint\.com|cloudflare\.com|situs\.id)$/;
// School platforms count as learning, by site only ("sekolah" in a title is not enough: "prank di sekolah").
const SCHOOL_HOSTS = /(^|\.)(sekolah\.mu|belajar\.id|kemdikbud\.go\.id|kemendikdasmen\.go\.id|classroom\.google\.com|ruangguru\.com|zenius\.net|quipper\.com|pahamify\.com|kelaspintar\.id|quizizz\.com|wayground\.com|kahoot\.(it|com)|brainly\.(co\.id|com))$/;
const GAME_APPS = /roblox|steam|epic games|minecraft|valorant|genshin|honkai|zenless|fortnite|league of legends|riot client|battle\.net|osu!?|pubg|counter-strike|cs2|dota|among us|stumble guys|rocket league|apex|overwatch|gta|grand theft|terraria|stardew|hoyoplay|xbox|game ?bar|bluestacks|mobile legends|free fire|clash/i;
const CHAT_APPS = /whatsapp|discord|telegram|^line$|messenger|signal|wechat/i;
const SHORT_APPS = /tiktok/i;
const SOCIAL_APPS = /instagram|facebook|snapchat|threads|reddit|^x$/i;
const VIDEO_APPS = /netflix|vlc|media player|movies & tv|mpc-hc|potplayer|disney|prime video|plex|stremio|kodi/i;
const WORK_APPS = /code|visual studio|cursor|windsurf|terminal|powershell|command prompt|windows command|word|excel|powerpoint|onenote|outlook|teams|slack|zoom|notion|obsidian|figma|photoshop|illustrator|premiere|davinci|blender|unity|godot|android studio|intellij|pycharm|webstorm|sublime|notepad\+\+|acrobat|libreoffice|anki|geogebra|matlab|rstudio|jupyter|github desktop|postman|dbeaver|putty|wsl|ubuntu|claude|chatgpt|canva|autocad|sketchup|krita|gimp|inkscape|audacity|fl studio|ableton|obs/i;

// YouTube channels that decide a video's category, whatever its title says (exact channel names, any case). The Worker looks each
// video's channel up once; a channel page (youtube.com/@…) names its channel in the tab title. A Short stays short form.
const CHANNELS = {
  learn: ["Nick's Kitchen"],
  work: [],
  video: [],
  music: [],
  games: [],
  rot: [],
};
const channelCat = (ch) => {
  const c = String(ch || '').trim().toLowerCase();
  return c ? Object.keys(CHANNELS).find((k) => CHANNELS[k].some((n) => n.toLowerCase() === c)) || '' : '';
};

function hostOf(url) {
  try { return new URL(url).hostname.replace(/^www\.|^m\./, '').toLowerCase(); } catch { return ''; }
}
/** One stretch -> {cat, label, host, slang, why, channel}. why = {how, text, game}: what decided the category (the site, app,
 * address part, title word or YouTube channel that matched; how is 'site', 'app', 'address', 'title', 'channel' or '' for
 * Everything else), and game: the game word that kept a video from counting as learning. channel: the video's YouTube channel,
 * from the Worker's lookup, or the channel page's tab title. */
function classify(app, detail, url, game, channel = '') {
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
const SEARCH_SITES = [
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
const FLAGS = [
  ['brain rot', SLANG],
  ['adult', /\b(porn\w*|sex|sexy|nude\w*|naked|nsfw|hentai|xxx|onlyfans|boobs?|r34|rule ?34|bokep|ngentot|telanjang|bugil|mesum)\b/i],
  ['swearing', /\b(fuck\w*|shit\w*|bitch\w*|dick|pussy|asshole|bastard|kontol|memek|bangsat|goblok|tolol)\b/i],
  ['gambling', /\b(judi|slot ?gacor|gacor|togel|casino|betting)\b/i],
  ['self-harm', /\b(suicide|kill myself|self ?harm|bunuh diri)\b/i],
];
const flagOf = (q) => FLAGS.find(([, re]) => re.test(q))?.[0] || '';
const SCHOOL_WORDS = /\b(sekolah\w*|school|homework|kampus|campus|universit(y|as)|kuliah|guru|teacher)\b/i;
const isPositive = (q) => (STUDY.test(q) || KNOWLEDGE.test(q) || SCHOOL_WORDS.test(q)) && !GAME_WORDS.test(q);
