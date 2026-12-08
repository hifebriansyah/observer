# cc.situs.id — Command Center

A dashboard on Cloudflare (Worker + D1, free plan) that monitors and controls registered **Windows** PCs from anywhere.

Repo: [hifebriansyah/observer](https://github.com/hifebriansyah/observer) (this folder, `for-fun/cc/`; branch `main`). `.env` with the
agent key is git-ignored; the deploy tools still read `for-fun/.env` and `auth/.env` from outside the repo.

Open **https://cc.situs.id/**. It asks for the shared situs.id Google sign-in (auth.situs.id), and only the accounts in
`OWNER_EMAILS` (worker/cc.jsonc, now `hifebriansyah@gmail.com`) get in. Everyone else gets "Not allowed".

## Look

Warm light theme (cream cards, Crimson Pro headings, Commissioner text, Spline Sans Mono numbers, from Google Fonts), an icon
rail on the left, the same on every page (Devices, Am I brain rot?, add device, who is signed in, sign out; a top bar with the same
buttons on narrow screens; `web/shell.js` draws it, and Add on another page opens the dashboard with the add panel open), Lucide icons.
Each PC is one card with boxed sections: **Computer stats** and **Last hour**, **Media** and **Recent media**, **Focus**, **Open apps**,
**Recent apps**, **Recent browser tabs** and **Recent Roblox games**, **Commands**, and one box with **System**, **Services** and **Sites**.
The card header shows only the status dot, the name and the IP (lined up under the name); System lists the Windows series
(Windows 10/11), edition, feature version (e.g. 24H2, from agent `win-2.8`), build (with the update number from `win-2.8`) and
the agent version. The **⋯** button on a card opens a small drop-down menu: Rename or Remove.
Each list on a card shows at most 8 items (open apps, recent media, recent apps, Roblox games, commands, services, sites), with no
scrolling inside. Open apps lists the app in front first (marked "in front"), then the rest with an ✕ to close one, and "and N more" past 8. Nothing on the site scrolls inside a box: the window scrolls, with a thin cream-and-tan scrollbar. The **Open app** window lists
the first 8 matches, and typing narrows them. An offline card has a dashed border and gray meters. Meters turn amber at 75% and red at 90%.

## What it shows per PC

- Online / offline and last seen (online = synced within 45 seconds)
- Focused app and window title, open apps, now-playing media (title, artist, app, playing or paused)
- Health: CPU, memory, every fixed disk, battery, uptime, LAN IP, OS
- CPU temperature: the hottest ACPI thermal zone that changes (a firmware sensor near the CPU, not per core; readable without admin)
- NVIDIA GPU temperature, load and memory via `nvidia-smi` (every 60 seconds, since each query can wake a laptop GPU)
- Recent media: the last 15 tracks per PC (title, artist, app), saved when a new track starts playing and kept forever
- Roblox games: which game is being played and for how long, one row per play session, kept forever. The agent reads the game's place id from the Roblox client log (`%LOCALAPPDATA%\Roblox\logs`) and the Worker looks the name up once from Roblox's public API. Needs agent `win-2.1` or newer (`win-2.2` adds the browser page links, `win-2.4` reads the whole Roblox log incrementally): reinstall with a new install code on each PC.
- Recent apps and Recent browser tabs ("what they used"): what was in front, one line per stretch with its length, kept forever. **Recent apps**
  lists every app by name only (a browser is just `Chrome`, Roblox just `Roblox` since its games have their own list; back-to-back stretches of the same app under 5 minutes apart are one row).
  **Recent browser tabs** lists the tabs themselves (an unread count like "(4)" is dropped from the title; the browser's name shows only
  when more than one was used). The Worker sends the newest 60 stretches so both lists can fill to 8. A tab shows its title, a link to the page when the agent could read the address bar (UI Automation; saved without the query string, so tokens are not kept from the address; search words still are, in the tab title: Google shows `<words> - Google Search`, a YouTube search `<words> - YouTube`) (Chrome, Edge, Firefox, Brave, Opera, Vivaldi; only the tab in front), every other app shows only its name (no window titles). A stretch continues while the same thing is reported within 2 minutes.
- Last hour, one point a minute, as two charts so each has one scale: **Load %** (CPU, memory) and **Temperature °C** (CPU, GPU,
  20–100 °C). Colors follow the part (CPU blue, memory orange, GPU aqua; checked for color blindness). Hover a chart for the time and values.
- Services: Windows `sshd`, IIS, MySQL and Apache if present, plus WSL services when WSL is installed
- Sites: each `/var/www/<folder>` in WSL as `<folder>.<domain>.local`, with HTTP status and git commit (WSL only)

## Am I brain rot?

**Am I brain rot?** (the brain icon in the rail) opens `/behavior` (locally http://localhost/for-fun/cc/behavior): a just-for-fun score of
how rotted one PC's screen time is, from the same *Recent apps* stretches and *Recent media* tracks. Pick the PC and 24 hours,
7 days or 30 days.

- Every stretch goes into one of nine groups. Entertainment: short form (TikTok, Reels, YouTube Shorts), games (Roblox and other
  games), non-productive video (YouTube, Netflix, Twitch…), social scrolling (Facebook, X, Reddit, Instagram feed…). Productivity:
  working (work and study apps and sites), learning video, chat. Neutral, shown but never scored: music (Spotify, YouTube Music,
  SoundCloud…, and YouTube music videos by title) and everything else. The rules are lists of sites and app names at
  the top of `web/behavior.js`; a title with brain rot words (skibidi, rizz, tung tung sahur…) counts as short form, and a video
  whose title has study words (tutorial, math, belajar, soal, rumus, UTBK…) or maker/tech/science words (ESP32, Arduino, DIY, robot,
  science, how to, built…) and no game words is a learning video. YouTube pages that never name the video (YouTube on TV, the home page,
  history, playlists) go to everything else, not scored.
- The scoring follows `CLAUDE.md`: every criterion is rated Great, Normal, Caution, Warning or Danger on its own scale, from time
  **a day** (the period's total divided by the days the data covers, at least 1), never from shares of screen time. Only three totals
  give points: total entertainment (0 / +20 / +40 / +60 / +80), total productivity (rated Great, Good, Fair, Low or Idle, since it is a bonus: −20 / −10 / −5 / 0 / 0) and total behavior, the
  average level of focus span, time after bedtime (23:00–05:00) and the longest entertainment streak (0 / +5 / +10 / +15 / +20).
  Rot score = their sum, kept between 0 and 100, then a verdict from *Big brain* to *Fully brainrotted* with a tip or two.
  *How the score adds up* shows every row with its value, level and scale. Click a row (or press Enter on it) to open its history
  underneath: time per day, the top items, and every stretch newest first (20 at a time, "Show more" adds 20, up to the latest 150; the page scrolls, not a box) with its time, length and a link to the
  page. Totals open all of their group, *After bedtime* the stretches that started 23:00–05:00, *Longest streak* the streak itself,
  and *Tab hopping* shows how much time falls in stretches of each length. Focus span is time-weighted: half the screen time was in
  stretches at least this long (a count median was mostly the agent's 10-second minimum).
- Layout, top to bottom: the PC and period picker; a hero card with the score in a donut gauge, the verdict (with the five verdict
  bands, the current one in bold), its one-liner, the time a day and the two biggest scored groups, and up to three tips; four stat
  cards (focus span, entertainment a day, after bedtime, longest streak) each with its level; *Where the time went* (one stacked bar
  and a legend with time and share); *By hour of the day* and *By day* side by side on wide screens (hover for details, *Table*
  for the numbers); the scorecard as a table; then four cards: Top things, Exhibit A (the rot titles), Roblox games and the
  soundtrack (plays per artist), 8 items each.
- Hours and days are in the browser's local time. It sees only what was in front while someone was logged in, so a video left playing counts,
  unless the PC is locked or Windows turned the screen off (agent `win-2.9`): that time is not activity at all.
- The Worker only hands out the rows (`GET /api/behavior?device=&days=`, at most 30 days and 50,000 stretches); the sorting and scoring
  happen in the browser. A rule change shows locally on reload; cc.situs.id needs `deploy_worker.py`, since `behavior.js` is bundled into the Worker. On a Worker without that endpoint the page falls back to the
  dashboard's latest 30 stretches per PC and says so.

## Remote control

- **Close an app**: click it in *Open apps*. **Close** works like clicking ✕ (the app may ask to save); **Force close** ends every process of that app.
- **Open an app**: *Open app* lists the PC's Start menu apps (sent every 10 minutes). Search and click.
- **Media**: previous, play/pause, next.
- **Activity**: the last 6 commands per PC with result, kept 24 hours with who sent them.

Commands arrive with the PC's next sync, so they take up to about 10 seconds. Unanswered commands fail after 2 minutes
(PC offline or logged out). Only these fixed actions exist; "open" accepts only an app id from that PC's own list, and the agent
checks it again before launching.

## Adding a PC

1. On cc.situs.id click **Add device**. It shows a one-time command, e.g. `irm https://cc.situs.id/i/K7P2QXMA | iex` (always https: plain http is redirected and never carries the key).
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
In Task Manager it is a hidden `powershell.exe` (under a `conhost.exe`) whose command line contains `cc-agent.ps1`.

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
| `web/` | Dashboard (`index.html`, `app.js`, `style.css`), bundled into the Worker. Refreshes every 5 seconds, not while the tab is hidden. Each refresh asks only for rows newer than the ones it holds (`/api/devices?cur=`, through the indexes), since D1's free plan allows 5 million row reads a day and a refresh that ranked whole tables used about 16,000 (the limit ran out on 8 Dec 2026: every API call and agent sync failed until midnight UTC). |
| `CLAUDE.md` | Rules for the brain rot page: what each criterion measures, its five-level scale, the points and their sources. |
| `web/behavior.html`, `web/behavior.js` | The *Am I brain rot?* page (`/behavior`): classification rules, score and charts, all in the browser. Shares `style.css`. |
| `web/shell.js` | The sidebar and narrow-screen top bar, the same on every page. A page sets `<body data-page="…">` and loads it before its own script. |
| `agents/cc-agent.ps1` | The Windows agent (PowerShell 5.1). Syncs every 10 seconds. Log: `%LOCALAPPDATA%\cc-agent\agent.log`. |
| `agents/wsl-status.sh` | Run inside WSL by the agent: services and sites. |
| `db/schema.sql` | D1 tables: devices, history, media_history, roblox_history, roblox_games, activity, commands, install_codes. `db/d1.json` has the database id. |
| `tools/setup_db.py` | Creates the D1 database "cc" and applies the schema (safe to rerun). |
| `tools/dev_server.py` | Local dev of the dashboard on prod data: http://localhost/for-fun/cc/. |
| `tools/deploy_worker.py` | Uploads the Worker, sets the secrets, attaches cc.situs.id, turns workers.dev off. `--dry-run` sends nothing. |

Deploy (stdlib Python, no wrangler), from `for-fun/`:

```bash
python3 cc/tools/setup_db.py && python3 cc/tools/deploy_worker.py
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
Unregister-ScheduledTask -TaskName 'CC Agent' -Confirm:$false; Get-CimInstance Win32_Process | ? { $_.CommandLine -like '*cc-agent.ps1*' } | % { Stop-Process -Id $_.ProcessId -Force }; Remove-Item -Recurse "$env:LOCALAPPDATA\cc-agent"
```

Then remove the PC from the dashboard with the bin icon.
