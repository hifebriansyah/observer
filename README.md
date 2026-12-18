# cc.situs.id — Command Center

A dashboard on Cloudflare (Worker + D1, free plan) that monitors and controls registered **Windows** PCs from anywhere.

Repo: [hifebriansyah/observer](https://github.com/hifebriansyah/observer) (this folder, `for-fun/cc/`; branch `main`). `.env` with the
agent key is git-ignored; the deploy tools still read `for-fun/.env` and `auth/.env` from outside the repo.

Open **https://cc.situs.id/**. It asks for the shared situs.id Google sign-in (auth.situs.id), and only the accounts in
`OWNER_EMAILS` (worker/cc.jsonc, now `hifebriansyah@gmail.com`, `arvin.sulaiman@gmail.com` and `basilsulaiman1917@gmail.com`) get in, all
with the same rights (every PC, commands, Add device, Report). Everyone else gets "Not allowed".

## Look

Warm light theme (cream cards, Crimson Pro headings, Commissioner text, Spline Sans Mono numbers, from Google Fonts), an icon
rail on the left, the same on every page (Devices, Report, Flags, Add device, who is signed in, sign out; a top bar with the same
buttons on narrow screens; `web/shell.js` draws it), Lucide icons. Every page has the same content width
(`--page-max`, 1440px, and `--page-pad` in `web/style.css`), so the title and the cards line up when you switch pages.
Each PC is one card with boxed sections: **Computer stats** and **Last hour**, **Media** and **Recent media**, **Focus**, **Open apps**,
**Recent apps**, **Recent browser tabs** and **Recent Roblox games**, **Commands**, and one box with **System**, **Services** and **Sites**.
The card header shows only the status dot, the name and the IP (lined up under the name); System lists the Windows series
(Windows 10/11), edition, feature version (e.g. 24H2, from agent `win-2.8`), build (with the update number from `win-2.8`) and
the agent version. The **⋯** button on a card opens a small drop-down menu: Rename or Remove.
Each list on a card shows at most 8 items (open apps, recent media, recent apps, Roblox games, commands, services, sites), with no
scrolling inside. Open apps lists the app in front first (marked "in front"), then the rest with an ✕ to close one, and "and N more" past 8. Nothing on the site scrolls inside a box: the window scrolls, with a thin cream-and-tan scrollbar. The **Open app** window lists
the first 8 matches, and typing narrows them. An offline card has a dashed border and gray meters. Meters turn amber at 75% and red at 90%.

## What it shows per PC

- Online / offline and last seen (online = synced within 90 seconds; a full sync comes every minute)
- Focused app and window title (for Roblox and Kodi, whose windows are only titled "Roblox" and "Kodi", the game being played or what Kodi plays), open apps, now-playing media (title, artist, app, playing or paused). Media comes from the Windows media session, except Kodi, which does not use it: from agent `win-3.3` the agent asks Kodi's JSON-RPC web API when "Allow remote control via HTTP" is on (Settings > Services > Control, port 8080: real titles, series and episode, paused or playing), else reads `kodi.log` for the file Kodi opened and makes a title from the file name (always shown as playing). `kodi_debug` in the report says which worked. A stretch or game shows as "now" when seen in the last 90 seconds (`LIVE_SECONDS`), since win-3.2 sends them once a minute
- Health: CPU, memory, every fixed disk, battery, uptime, LAN IP, OS
- CPU temperature: the hottest ACPI thermal zone that changes (a firmware sensor near the CPU, not per core; readable without admin)
- NVIDIA GPU temperature, load and memory via `nvidia-smi` (every 60 seconds, since each query can wake a laptop GPU)
- Recent media: the last 15 tracks per PC (title, artist, app), saved when a new track starts playing and kept forever
- Roblox games: which game is being played and for how long, one row per play session, kept forever. The agent reads the game's place id from the Roblox client log (`%LOCALAPPDATA%\Roblox\logs`) and the Worker looks the name up from Roblox's public API when a session starts, and again each minute while a game without a name is still running (Roblox sometimes refuses Cloudflare's lookups; the page then shows `Game <place id>`). Needs agent `win-2.1` or newer (`win-2.2` adds the browser page links, `win-2.4` reads the whole Roblox log incrementally): reinstall with a new install code on each PC.
- Recent apps and Recent browser tabs ("what they used"): what was in front, one line per stretch with its length, kept forever. **Recent apps**
  lists every app by name only (a browser is just `Chrome`, Roblox just `Roblox` since its games have their own list; back-to-back stretches of the same app under 5 minutes apart are one row).
  **Recent browser tabs** lists the tabs themselves (an unread count like "(4)" is dropped from the title; the browser's name shows only
  when more than one was used). The Worker sends the newest 60 stretches so both lists can fill to 8. A tab shows its title, a link to the page when the agent could read the address bar (UI Automation; saved without the query string, so tokens are not kept from the address, except the video id of a YouTube or Facebook `/watch?v=` page so its link opens that video; search words still are, in the tab title: Google shows `<words> - Google Search`, a YouTube search `<words> - YouTube`) (Chrome, Edge, Firefox, Brave, Opera, Vivaldi; only the tab in front), every other app shows only its name (no window titles). A stretch continues while the same thing is reported within 2 minutes.
- Last hour, one point a minute, as two charts so each has one scale: **Load %** (CPU, memory) and **Temperature °C** (CPU, GPU,
  20–100 °C). Colors follow the part (CPU blue, memory orange, GPU aqua; checked for color blindness). Hover a chart for the time and values.
- Services: Windows `sshd`, IIS, MySQL and Apache if present, plus WSL services when WSL is installed
- Sites: each `/var/www/<folder>` in WSL as `<folder>.<domain>.local`, with HTTP status and git commit (WSL only)

## Am I brain rot?

**Am I brain rot?** (the brain icon in the rail) opens `/behavior` (locally http://localhost/for-fun/cc/behavior): a just-for-fun score of
how rotted one PC's screen time is, from the same *Recent apps* stretches and *Recent media* tracks. Pick the PC and 24 hours,
7 days or 30 days; both are in the address (`/behavior?device=<id>&days=1|7|30`), and the three periods are links that keep the
PC, so a report can be bookmarked, shared or opened in a new tab.

- Every stretch goes into one of nine groups. Entertainment: short form (TikTok, Reels, YouTube Shorts), games (Roblox and other
  games), video (YouTube, Netflix, Twitch…), social scrolling (Facebook, X, Reddit, Instagram feed…). Productivity:
  working (work and study apps and sites), learning (school platforms by site: Sekolah.mu, belajar.id, Google Classroom,
  Ruangguru, Zenius, Quizizz…, and learning videos), socialize (chat apps). Neutral, shown but never scored: music (Spotify, YouTube Music,
  SoundCloud…, and YouTube music videos by title) and everything else. The rules are lists of sites and app names in
  `web/rules.js` (shown on the Flags page); a title with brain rot words (skibidi, rizz, tung tung sahur…) counts as short form, and a video
  whose title has study words (tutorial, math, belajar, soal, rumus, UTBK…) or maker/tech/science words (ESP32, Arduino, DIY, robot,
  science, how to, built…) or cooking words (recipe, cooking, baking, resep, masak…; not the slang "let him cook") and no game words counts as learning. YouTube pages that never name the video (YouTube on TV, the home page,
  history, playlists) go to everything else, not scored.
- The scoring follows `CLAUDE.md`: every criterion gets one of five levels on its own scale (entertainment and behavior Low, Fair,
  High, Warning, Danger; productivity Low, Fair, High, Great, Excellent), from time
  **a day** (the period's total divided by the days the data covers, at least 1), never from shares of screen time. Only three totals
  give points: total entertainment (0 to +80), total productivity (rated Low, Fair, High, Great or Excellent, since it is a bonus: 0 under 30m a day,
  then −5 at 30m up to −40 from 5h) and total behavior, the average level of focus span, time after bedtime (23:00–05:00) and
  negative searches (0 to +20). Points are smooth, not steps: straight lines between the band edges, so 5h 12m of entertainment a
  day is +72 and 2h of productivity is −18 (the marks are in `CLAUDE.md`).
  Rot score = their sum, kept between 0 and 100, then a verdict from *Big brain* to *Fully brainrotted*.
  *How the score adds up* shows every row with its value, level and scale. Click a row (or press Enter on it) to open its history
  underneath: time per day, the top items, and every stretch newest first (20 at a time, "Show more" adds 20, up to the latest 150; the page scrolls, not a box) with its time, length and a link to the
  page. Totals open all of their group, *After bedtime* the stretches that started 23:00–05:00, *Longest streak* (under Not scored) the streak itself,
  and *Tab hopping* shows how much time falls in stretches of each length. Focus span is time-weighted: half the screen time was in
  stretches at least this long (a count median was mostly the agent's 10-second minimum).
- Layout, top to bottom: the PC and period picker; a hero card with the score in a donut gauge, the verdict (with the five verdict
  bands, the current one in bold), its one-liner, the time a day and the two biggest scored groups; three stat
  cards, one per scored group (Entertainment and Productivity as their average a day, Behavior as its average level), each
  with its level and nothing else; the page title is followed by "Scored times are averages per day."; *Where the time went* (one stacked bar
  and a legend with time and share); *By hour of the day* and *By day* side by side on wide screens (hover for details, *Table*
  for the numbers); *How the score adds up* (a header strip with the rot score, one box per group with its points on top and its
  total last, the rot score in a footer strip); then four cards: Top things, Exhibit A (the rot titles), Roblox games and the
  soundtrack (plays per artist), 8 items each, all as the same plain list with the time or plays on the right.
- Searches: the words come from the results page's tab title, since the address is saved without its query (Google, YouTube,
  Bing, DuckDuckGo, Tokopedia; a title that does not look like that site's results page is skipped, and so are Google's timer
  pages). Searches with negative words (brain rot slang, adult words, swearing, gambling, self-harm) are the **Negative searches**
  row under Behavior; searches with study, knowledge or school words and no game words are the **Positive searches** row under
  Productivity, and each adds 30 seconds to total productivity; the rest are the **Searches** row under Not scored (the rules are in
  `CLAUDE.md`). Click a row for its list, newest first (20 at a time): the time, the site, the words (a link that runs the same
  search again, with the reason a negative one was flagged) and how long the results were open.
- **Morning check-in** (agent `win-3.0`): the *Morning check-in: on/off* button next to the period turns it on or off for the PC on
  screen (`POST /api/checkin-setting`, off by default). When it is on, the agent shows a full-screen window at login and at every
  unlock until it is answered for the day (the day starts at 05:00): *Hello, <first name>!*, which achievements of yesterday
  (Learned something new, Helped parents, Did a chore, Finished homework, Practised a skill: at least one), a mood from 1 to 5 and an
  optional *How was school?* note. **Submit** needs a chip and a mood; **Skip** always works at once, is recorded, and the window
  comes back at the next login or unlock. The window sits above everything on every monitor and ignores Alt+F4; ending it from Task
  Manager counts as a skip. Answers wait on the PC (`checkin-queue.json`) until the server confirms them, so being offline loses
  nothing and never keeps the PC closed. On the page it is the **Morning check-ins** row under Productivity (days answered out of
  the period's days; each answered day adds 15 minutes to total productivity, skips cost nothing); click it for the answers and
  skips, newest first.
- **Rot score achievements** appear in the PC's morning check-in alongside yesterday's activity. A PC can earn *Five points
  better* for lowering its score by at least five from the preceding day, *Under 20 points* for a score below 20 and *Three
  days under 20 points* for three consecutive days below 20. Only completed Jakarta check-in days with at least 30 minutes
  of recorded activity qualify. Open **View all medals** to see each medal and how to earn it, even before the first scored
  day. The panel also shows the daily score and a goal for today. Milestones are recalculated from the
  PC's snapshots and can be earned again. The owner-managed check-in choices remain separate.
- The website's **Medal** page shows the first unlock date for each medal on the selected PC. Milestones run from 5 to 50
  in steps of 5. Productive, Learning, Working and Socialize use hours. Positive searches count individual searches and
  Morning check-ins count days answered. The three rot score medals are also available. Each medal earns 5 Brain Points
  on its first unlock. Earned medals are saved to the PC's reward account when the website first sees them.
- The website's **Reward** page shows the selected PC's Brain Point balance, reward prices and recent redemptions.
  Brain Points are the reward currency. Every full hour of productivity earns 1 Brain Point in addition to medal bonuses,
  with partial hours carrying forward. Productivity uses completed days and the Report's rules, including capped chat time,
  positive searches and answered check-ins. Confirming a reward deducts its price and saves a receipt in CC. The owner
  arranges the reward separately.
- Hours and days are in the browser's local time. It sees only what was in front while someone was logged in, so a video left playing counts,
  unless the PC is locked or Windows turned the screen off (agent `win-2.9`): that time is not activity at all.
- The Worker only hands out the rows (`GET /api/behavior?device=&days=`, at most 30 days and 50,000 stretches); the sorting and scoring
  happen in the browser. A rule change shows locally on reload; cc.situs.id needs `deploy_worker.py`, since `behavior.js` and `rules.js` are bundled into the Worker. On a Worker without that endpoint the page falls back to the
  dashboard's latest 30 stretches per PC and says so.
- Reads: the stretches come through the `activity_device_seen` index (PC, end time), so a page open reads only the period's rows
  (before, it read every stretch the PC ever saved). They are not sorted in SQL, since D1 counts a sort as reading every row
  again; the Worker sorts them. For MFPC on 12 Dec 2026 one open read about 1,300 rows for 24 hours and 6,300 for 7 days, plus one
  row per music track in the period (about 2,800 in 7 days).

## Audio limits and loud sound detection

Set **Maximum audio level** on the Limits page (for example, 90%). The Windows agent checks the default output's volume
slider once a second while the PC is unlocked and the screen is on. It shows an alert above the limit and
re-arms when the slider returns to the limit or lower. Set 0 to turn it off. The agent leaves the volume setting unchanged.

Set **Loud sound detection** per PC on the Limits page with **Off | On | Debug**. The detector measures the microphone
peak in each 100 ms frame. **Loud sound threshold** defaults to −18 dBFS, and **Minimum loud frames** defaults to 4
with room for 2 quiet frames in the rolling window. The agent checks for a qualifying burst's local popup once a second.
The burst appears under
**Recent triggers** once it ends. The detector pauses while the PC is locked or the display is off. CC saves trigger
details (time, peak level, duration and foreground app) without recording or sending audio.

**Debug** also shows a borderless, always-on-top waveform of the last 10 seconds. Red frames reach the shared threshold.
The mirrored red guides mark that threshold, and the grey guides show a background estimate for reference. Select **On**
or **Off** on the Limits page, or click the wave and press **Esc** on the PC, to close it. Settings are stored in
`devices.voice_detect` and `devices.voice_debug` (when Debug was last picked, 0 for off), set through `POST /api/voice-setting {device, mode}`.

The debugger shows how many recent frames qualify and counts down the 10-second cooldown after a burst ends.
Frames can still turn red during the cooldown.

## Remote control

- **Close an app**: click it in *Open apps*. **Close** works like clicking ✕ (the app may ask to save); **Force close** ends every process of that app.
- **Open an app**: *Open app* lists the PC's Start menu apps (sent every 10 minutes). Search and click.
- **Media**: previous, play/pause, next.
- **Activity**: the last 6 commands per PC with result, kept 24 hours with who sent them.

Commands arrive with the PC's next sync, so they take up to about 10 seconds. Unanswered commands fail after 2 minutes
(PC offline or logged out). Only these fixed actions exist; "open" accepts only an app id from that PC's own list, and the agent
checks it again before launching.

## Adding a PC

1. On cc.situs.id click **Add device** (the + in the rail): the **Add device** page (`/add`). Pick the platform in the capsule under the title (Windows is picked
   already) and it makes a one-time command, e.g. `irm https://cc.situs.id/i/K7P2QXMA | iex` (always https: plain http is redirected
   and never carries the key), with a countdown to when it expires, **Copy command** and **New code**. Mac, Android, iPhone and Linux
   are listed but have no agent yet: picking one says so instead of showing a command (Linux inside WSL already shows on its Windows
   PC's card). Opening the page makes a code each time; old `./?add` links go there too.
2. On the PC, open PowerShell as the user who uses it and type that command.

The code works once and expires after 10 minutes, so it is short enough to type and the agent key is never shown. The installer puts the
agent in `%LOCALAPPDATA%\cc-agent` (config readable only by that user), registers the scheduled task **CC Agent** (starts at logon, in the
user's session, which is needed to see the focused window and media) and starts it. Running a new code on the same PC updates the agent and
keeps its device id.

The agent runs only while someone is logged in to Windows. After a restart the PC shows offline until you log in.
From `win-2.9` the agent sends nothing as in front while the PC is locked (the lock screen is up in its session) or the display is off
(Windows reports the display state to a hidden window). The card's Focus then says *Locked* or *Screen off*, Roblox time pauses, and
no activity is recorded, so neither counts as screen time on the brain rot page. Media keeps being recorded (music with the screen off is still music).
A monitor switched off at its own button is not seen.
In Task Manager it is a hidden `powershell.exe` (under a `conhost.exe`) whose command line contains `cc-agent.ps1`. While the morning
check-in window is up there is a second one running `checkin.ps1` (WPF, built into Windows: no .exe; the fonts are Crimson Pro and
Commissioner when installed, else Georgia and Segoe UI). The agent writes `checkin.ps1` next to itself at every start, and keeps
`checkin-on.txt` (the setting, for when the server cannot be reached), `checkin-done.txt` (the day last answered) and
`checkin-queue.json` there.

**YouTube channels**: a video's address keeps its id (`watch?v=`, `/shorts/`), and when a stretch on a video starts the Worker
looks its channel up once from YouTube's public oEmbed address (no key) and keeps it in `youtube_videos` (a removed or private
video is kept with no channel, so it is not asked again). `/api/behavior` sends the channel with each stretch, and `CHANNELS` in
`web/rules.js` puts a listed channel's videos in a category whatever their title says (a Short stays short form). A channel page
(`youtube.com/@…`) names its channel in the tab title. Videos saved before their id was kept (plain `youtube.com/watch`) have no channel.

**Sync, live ping and backlog** (agent `win-3.2`). The agent looks every 10 seconds and keeps what was in front as runs of the
same thing (the same thing again within 2 minutes extends the run), the tracks that started, and the Roblox games (the same
game within 5 minutes is one session), in `backlog.json` next to itself so a restart keeps them (7 days or 3,000 runs at most).
D1 sees two kinds of request (`v: 2` in the body; older agents keep the old one-report-every-10-seconds path):

- **Light ping, every 10 seconds**: fetches pending commands (0 rows read when there are none). When the live part changed (the
  app in front, the screen state, what plays and whether it plays, the open apps, the Roblox game) it carries that part, patched
  into the device row's report (1 row read, 1 written). A new tab title alone is not a change: a feed of Shorts would make one
  every look, so titles come with the full sync.
- **Full sync, every minute** (`FULL_SECONDS`; at once while more than one chunk waits): the whole report, one history row, and
  the runs, 100 of each at most, oldest first, with the agent's clock (`now`) so the Worker can correct for a PC clock that is
  off. The Worker reads the device row with its running stretch and session once, then writes finished runs as whole rows: a
  Short watched inside one minute costs 3 rows written (the row and its two indexes) and no reads, where a 10-second report cost 5.
  Only the stretch and session already running in D1 are continued or closed. A chunk sent again because its reply was lost is
  not written twice.

When syncs fail (no internet, server down) the backlog just keeps growing and goes up once they work again, so the Report shows
offline time as if it had been online. The device's health is not kept offline. Tested against the old protocol on simulated
days (identical stretches, tracks and sessions, also with lost replies, an outage, a skewed clock and a switch mid-stretch):
about 35-40% fewer rows written, and about 1 read per light ping instead of about 18 per report. The Report and the dashboard's
stretch list run up to a minute behind; what is in front and what plays show within 10 seconds.

## Agent self-update

Every sync reply carries the newest agent version (read from `agents/cc-agent.ps1`). An agent running another version downloads the script
from its own https server, checks that it parses and carries that version, keeps the old file as `cc-agent.ps1.bak`, and runs the new one as
a child process. If the new agent dies within a minute the old file is put back and the bad version is written to `update-failed.txt` so it is
not tried again. After that, **deploying the Worker updates every PC within a minute or two**, with no reinstall. Agents older than `win-2.3`
do not have this and need one more install code. Each update leaves one extra idle `powershell.exe` until the next logon or restart.
Self-update means whoever controls the Worker (your Cloudflare account and token) can run code on every PC, so protect them.

## Security

- Dashboard and its API: valid situs.id session cookie (HMAC-signed by auth.situs.id, checked with the same `SESSION_SECRET`) **and** an owner email.
- Changes (command, rename, delete, install code) must also come from `https://cc.situs.id` with a JSON body, so another site cannot act in your name.
- Agents authenticate with `AGENT_KEY` (Bearer header, compared in constant time). Install codes and failed agent keys are rate limited per IP.
- Strict security headers (CSP, no framing, no caching). The page loads only Lucide (pinned version) from unpkg and the three fonts
  from Google Fonts (`fonts.googleapis.com`, `fonts.gstatic.com`, allowed in the CSP).
- To rotate the agent key: delete `CC_AGENT_KEY` from `cc/.env`, deploy, then reinstall every PC with a new install code.

## Files

| Path | Role |
|---|---|
| `worker/cc.js` | The Worker: dashboard, API, agent sync, install codes. Routes are listed at the top. |
| `worker/cc.jsonc` | Name, domain, D1 binding, owner emails, rate limit, files bundled as text modules. |
| `web/` | Dashboard (`index.html`, `app.js`, `style.css`), bundled into the Worker. Refreshes every 5 seconds, not while the tab is hidden. Each refresh asks only for rows newer than the ones it holds (`/api/devices?cur=`, through the indexes), since D1's free plan allows 5 million row reads a day and a refresh that ranked whole tables used about 16,000 (the limit ran out on 8 Dec 2026: every API call and agent sync failed until midnight UTC). Writes are limited too (100,000 rows a day): a report that changes nothing but the time writes only the device row, which holds the running activity stretch and Roblox session (`act_id`/`act_seen`, `rbx_id`/`rbx_seen`); their own rows get their end time when they end. About 2.5 writes per report instead of 4, so 3 PCs on around the clock use about two thirds of the limit. |
| `CLAUDE.md` | Rules for the brain rot page: what each criterion measures, its five-level scale, the points and their sources. |
| `web/behavior.html`, `web/behavior.js` | The *Am I brain rot?* page (`/behavior`): score and charts, all in the browser (the classification rules are in `rules.js`). Shares `style.css`. |
| `web/rules.js` | The classification rules shared by the Report and Flags pages: the category sites, apps and title words, `classify()` (which also says which rule matched), the search sites and the negative and positive search words. Loaded before the page's own script. |
| `web/flags.html`, `web/flags.js` | The *Flags* page (`/flags`): every category's sites, apps and title words as lists read from `rules.js`, a find box, and one checker field that takes an app, a tab title, search words, a YouTube channel or an address and shows where each reading lands and the site, app, address, word or channel that decided it. The rules are not loaded from the server; the only call is `GET /api/me` (who is signed in), for the initial in the rail. |
| `web/add.html`, `web/add.js` | The *Add device* page (`/add`): platform picker, one-time install command (`POST /api/install-code`), countdown, copy. Shares `style.css`. |
| `web/shell.js` | The sidebar and narrow-screen top bar, the same on every page. A page sets `<body data-page="…">` and loads it before its own script. |
| `agents/cc-agent.ps1` | The Windows agent (PowerShell 5.1). Looks and pings every 10 seconds, full sync every minute. Log: `%LOCALAPPDATA%\cc-agent\agent.log`. |
| `agents/wsl-status.sh` | Run inside WSL by the agent: services and sites. |
| `db/schema.sql` | D1 tables: devices, history, media_history, roblox_history, roblox_games, youtube_videos, activity, commands, install_codes, checkins. `db/d1.json` has the database id. |
| `tools/setup_db.py` | Creates the D1 database "cc" and applies the schema (safe to rerun). |
| `tools/dev_server.py` | Local dev of the dashboard on prod data: http://localhost/for-fun/cc/. With `CC_LOCAL_API=http://127.0.0.1:8789` its `/api` goes to `local_api.mjs` instead. |
| `tools/d1_usage.py` | D1 rows read and written per day (last 7 days, UTC) and the queries that read the most (`d1_usage.py 6` for the last 6 hours), from Cloudflare's analytics. A query with far more rows read than runs is missing its index. |
| `tools/backup_db.py` | Downloads the whole D1 database (Cloudflare's SQL export, which works even when the daily read limit has run out) to `backups/cc-d1-<date>-<time>.sql` and loads it into `backups/cc.sqlite`. `backups/` is private data: mode 0600 and ignored by git. Cloudflare also keeps its own restore points (Time Travel, 7 days on the free plan). |
| `tools/local_api.mjs` | Read-only `/api/devices` and `/api/behavior` on `backups/cc.sqlite`, running the real `worker/cc.js` code on Node's SQLite (127.0.0.1:8789). For when D1 is unavailable: the pages show the copy, commands and changes answer 503, and the PCs keep reporting to cc.situs.id. |
| `tools/deploy_worker.py` | Uploads the Worker, sets the secrets, attaches cc.situs.id, turns workers.dev off. `--dry-run` sends nothing. |

Deploy (stdlib Python, no wrangler), from `for-fun/`:

```bash
python3 cc/tools/setup_db.py && python3 cc/tools/deploy_worker.py
```

When D1's daily limits have run out, view a local copy instead (from `for-fun/`):

```bash
python3 cc/tools/backup_db.py
node cc/tools/local_api.mjs &
CC_LOCAL_API=http://127.0.0.1:8789 python3 cc/tools/dev_server.py
```

It reads `CLOUDFLARE_API_TOKEN` and `CLOUDFLARE_ACCOUNT_ID` from `for-fun/.env`, `SITUS_SESSION_SECRET` from `auth/.env`, and makes
`CC_AGENT_KEY` in `cc/.env` on the first run. No secret is printed. The `.htaccess` is for local dev only (see below).

Free plan budget: each PC makes about 8,600 requests a day (one every 10 seconds) of the 100,000 a day Workers allow, so about 10 PCs fit
with the dashboard open now and then.

## Local dev (before prod)

```bash
python3 cc/tools/dev_server.py
```

Open http://localhost/for-fun/cc/ (or http://localhost:8788/ directly). Like `../ekg/.htaccess`, the `.htaccess` here proxies
`/for-fun/cc/` to that server, for this Mac only (other devices on the network get 403), and never serves `.env`; while the
server is not running the page answers 503. `web/` (the dashboard and `/behavior`) is served straight from disk (edit, reload), and `api/*` goes to
https://cc.situs.id, so the devices are real and **commands really run on those PCs**. It signs you in to prod with a one-hour
session it makes from `SITUS_SESSION_SECRET` (auth/.env) for the first `OWNER_EMAILS` address, and listens on 127.0.0.1 only.
The dashboard uses relative paths (`app.js`, `style.css`, `api/`) so it works both at `/` on cc.situs.id and under `/for-fun/cc/`.
`worker/cc.js` changes are not tried here; they take effect only after `deploy_worker.py`.

## Uninstall the agent on a PC

```powershell
Unregister-ScheduledTask -TaskName 'CC Agent' -Confirm:$false; Get-CimInstance Win32_Process | ? { $_.CommandLine -like '*cc-agent*' } | % { Stop-Process -Id $_.ProcessId -Force }; Remove-Item -Recurse "$env:LOCALAPPDATA\cc-agent"
```

Then remove the PC from the dashboard with the bin icon.
