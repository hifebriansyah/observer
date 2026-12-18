# cc plan

Notes from the discussion of 12-13 Dec 2026. Sections 1–4 and the Simulator page were built and deployed on 13 Dec 2026 (agent `win-3.5`). Background tab closing and "Ideas not decided" remain unbuilt.

## 1. Daily snapshots (done)

**Why**
- The Report page reads every stretch in the period (up to 50,000 rows) and classifies them in the browser. That costs D1 reads (the free plan ran out on 8 Dec) and gets slower every week.
- A past day never changes, so it is calculated once. Only today is read live.

**Design**
- A daily summary table: one row per PC per day. The day is the check-in day (05:00 to 05:00, Jakarta time).
- Each row holds:
  - Minutes per category: short form, games, video, social scrolling, working, learning, socializing, music, other. "Other" = total minus the rest, so the parts always add up to the total.
  - The numbers the scorecard needs: median focus span, after-bedtime minutes, negative and positive search counts, longest streak.
  - The top lists as small JSON (top games, sites, channels, tracks), so the Report page can still show what was behind each number without the raw rows.
- Raw data (activity, media, Roblox) stays forever. A summary is a cache, not a replacement, so it can be rebuilt after a rule change (new brain rot word, new channel).
- The Report page reads past days from the summaries and only today from the raw rows. A 30-day report becomes about 30 small rows instead of tens of thousands. Scoring still runs in the browser, over the summary rows.
- Each summary stores the version of the rules it used, so a rule change shows which days are out of date.

**When it is built**
- A scheduled Worker (cron trigger) shortly after 05:00, plus a catch-up for any missing day.
- A PC that was offline sends late data (up to 7 days of it), so the last few days are recalculated nightly instead of being treated as final.

**The design problem**
- The category rules are in `rules.js` (for the browser). The Worker has to run them too. Use one shared rules file for the page and the Worker: copies would drift apart and the numbers would stop matching.

**What it unlocks**
- The check-in's yesterday report, the daily digest and the limit alerts read one summary row instead of recalculating.

**Risks**
- The cron trigger needs a schedule in `cc.jsonc`, and the deploy script must set it.
- The summary and the live page must agree: the check that the total equals the breakdown applies here too.

## 2. Short-form lock (done)

**Decided**
- Counts short-form time only: 1 hour per PC per day by default.
- The day resets at 05:00, the same as the morning check-in day.
- The agent counts the time itself, so it works offline.
- The setting is the same for all PCs (see the Limits page). The count is per PC, not combined.

**What counts as short-form (address-based)**
- YouTube `/shorts/`, Instagram `/reel/` and `/reels/`, Facebook `/reel/`, and the tiktok.com, likee.video and kwai.com sites.
- Videos with brain rot words in the title are counted on the Report page but not locked: a title match could close a normal video.
- The TikTok desktop app is not a tab (Ctrl+W does not work on it), so it is not locked for now.
- Not short-form: regular YouTube videos, Instagram feed and profiles, Facebook, X, Reddit, Pinterest.

**Warnings (small popups)**
- 5 minutes left and 1 minute left, each once per day.
- A small popup that does not block anything and does not take focus. It closes itself after about 10 seconds. (The morning check-in is the full-screen one; this is not.)
- Shown only while a short-form tab is in front, so nothing pops up during homework or other browsing.
- Each warning is saved to a file, so a reboot or an agent restart does not show it again. Changing the limit re-arms them.
- Ignoring a warning does nothing: the video keeps playing until the total reaches the limit.

**At the limit (lock = yes)**
- The agent re-reads the focused window and its address right before closing, then sends Ctrl+W, and shows a "locked until 05:00" notice.
- After the limit, the agent looks every 2 seconds instead of 10, so a locked tab closes almost at once.
- If they reopen short-form, the tab closes again each time. The notice shows at most once every 30 seconds.
- It cannot pick a tab. It closes the one in front, so the re-check before the keypress, and another look after it, guard against closing the wrong one (a few tries in a row at most).
- Example: three short tabs A, B, C. The limit hits on B and B closes. A and C also close if they come to the front. D (not short) stays open. A opened 10 minutes later is checked and closed if it is still short-form.
- If the short-form tab is the only tab in the window, the whole window closes.
- No override button for now.

**At the limit (lock = no)**
- The alerts still show, including the limit alert, but no tab is closed.

**Background tabs (not in the first build)**
- Only the tab in front is counted and closed, since only its address can be read.
- Later option: the agent keeps a list of titles it saw together with a short-form address, then reads the tab strip titles and closes matching background tabs with their Close button (no flicker). Limits: a tab never looked at is missed, and a generic or shared title cannot be trusted.
- Proper long-term option: a browser extension (real URLs of every tab, closes instantly). It needs installing in each browser on each PC, and can be turned off by the user unless force-installed by policy (admin).

**Risks**
- Bypass: another browser, a phone, other sites, an embedded player, or stopping the agent from Task Manager (this applies to all of cc).
- A race between the check and the keypress could close another tab. The re-check makes it very unlikely, not impossible.
- The time is counted in stretches (the same tab within 120 s is one stretch), so it is not exact to the minute.
- PowerShell is untested on the Mac: the PCs self-update and run it. A bug in a tab-closing loop would be annoying, and rollback only covers a script that fails to parse.

## 3. Limits page (`/limits`, "Limits" in the sidebar) (done)

- One page sets the limit and the lock for every category. One setting for all PCs, with no PC picker.
- Stored by the Worker in one settings record and sent to the agent. It replaces the short-form button idea on the Report page.

| Category | Limit | Lock |
|---|---|---|
| Short form | x hours (default 1h) | yes or no (no: alerts only, nothing is closed) |
| Tab hopping | a focus span, e.g. at least 5 minutes | fixed at no (disabled for now) |
| After bedtime | minutes of screen time between 23:00 and 05:00 | fixed at no (disabled for now) |
| Negative searches | a count a day | fixed at no (disabled for now) |
| Games | hours a day | fixed at no (disabled for now) |

- When a limit is reached on the four non-locking categories, the agent shows an alert only and closes nothing.
- The 5-minute and 1-minute alerts apply to every category. Wording for the ones that are not time:
  - Short form, games, after bedtime: "5 / 1 minutes left".
  - Negative searches (a count): "1 search left" and "limit reached".
  - Tab hopping (a minimum span, not a budget): only a "limit reached" alert makes sense. To confirm.
- The agent needs to measure each category to alert on it:
  - Short form and games: classify by address or app (a PowerShell copy of the `rules.js` rules; keep the two in step).
  - Negative searches: read the words from the tab title (needs the word lists).
  - Tab hopping and after bedtime: a running tally of stretches over time.
- Simpler option: the Worker works out "limit reached" from the stored activity and sends a flag. It is easier to build, but lags up to about a minute and does not work offline. Short-form keeps the agent-side count so it can lock quickly.
- Build order inside this step: short-form first, then the other four.

**Test alert & daily check-in test (moved to Simulator page `/simulator`)**
- Moved into a dedicated **Simulator** page (`/simulator`, "Simulator" in the sidebar) with a shared Target PC picker:
  - **Limit alert popup**: sends the `alert` command (`5m`, `1m`, `limit`, `locked`). Shows the same non-intrusive popup with "Test · " in the title without touching counters, warning flags, or closing tabs.
  - **Daily check-in window**: sends a `checkin` (`test`) command that opens the full-screen check-in window immediately with the PC's real yesterday report, warm greeting, and current achievements list (with a "Test preview · not saved" badge; submitting or skipping is not saved).
- Both show live delivery status ("Shown" / "Opened" / "PC is offline") via `GET /api/command?id=`.

## 4. Morning check-in additions (done)

**Small report of yesterday's time on the computer**
- Total time on the computer, split into: short form, games, productivity (working + learning + socializing), and other things (video, social scrolling, music, everything else).
- The total equals the sum of the four rows. "Other" = total minus the other three, and rows are rounded to whole minutes with the leftover going to "Other".
- "Yesterday" is the PC's own day (starts at 05:00). Only yesterday: no today-so-far line.
- Built from the stored activity. The category rules are in `rules.js` (browser), so the Worker needs a copy or a shared version. The Worker adds the summary to what it sends the agent, and the window shows it with no extra call.
- If the PC was off or has no data, the report says so and the greeting stays generic.

**Warm greeting (English only)**
- Encouraging lines chosen from the report numbers, e.g. "you're smart", "you're a good kid", "let's make this session more productive".
  - Productivity high: praise, ask to keep it up.
  - Short form or games high: kind, no scolding, a goal for today.
  - Little data: a plain, friendly hello.
- Short, and rotated so it does not repeat the same sentence each day. Praise describes what they did ("you spent 1 hour learning yesterday"); no shaming about screen time, which would push them to skip.

**Achievements page (manage "yesterday's achievements" options)**
- Today there are five fixed options (learned, helped, chore, homework, practised) in the code (`CHECKIN_CHIPS`), which is too few.
- A new page (next to Limits) to add, rename, reorder and remove options. Stored in the database and sent to the agent; the Report page reads the same list.
- No limit on how many. The check-in window scrolls inside itself, so a long list never pushes the buttons off the screen.
- Old answers keep their saved names, so removing an option does not break past results; they show under the old name.

## Done already (this session)
- Third owner email changed to `basilsulaiman1917@gmail.com` (`worker/cc.jsonc`, README), deployed.
- The Flags page now shows the signed-in initial, through a new `GET /api/me`, deployed.
- **Daily snapshots**: `daily_snapshots` table (`db/schema.sql`, `tools/setup_db.py`), shared ES module `web/rules.js` (`RULES_VERSION = '2026-12-13.1'`) imported by both Worker and browser, nightly cron trigger `10 22 * * *` (05:10 WIB) in `worker/cc.jsonc` & `tools/deploy_worker.py`, lazy backfill & cached multi-day reads in `/api/behavior` and `web/behavior.js`, deployed.
- **Short-form lock & 5-category limits**: `settings` table, `/limits` page (`web/limits.html`, `web/limits.js`, `GET/POST /api/limits`), non-intrusive toast popups (`notify.ps1`), offline daily tracking for all 5 categories, 2-second fast lock polling with double re-check before `Ctrl+W`, and re-arming when limits change (`agents/cc-agent.ps1` `win-3.4`), deployed.
- **Morning check-in additions & Achievements page**: `/achievements` page (`web/achievements.html`, `web/achievements.js`, `GET/POST /api/achievements`), `checkins.chip_labels` column + preserved historical names, yesterday's 4-row report (exact minute sum) + rotated warm English greeting sent in sync replies, scrollable dynamic `checkin.ps1`, deployed.
- **Simulator page**: `/simulator` page (`web/simulator.html`, `web/simulator.js`, `GET /api/simulator`, `GET /api/command?id=`) combining the limit alert popup test (`action: 'alert'`) and a daily check-in test preview (`action: 'checkin'`, `checkin.ps1 -Test`, agent `win-3.5`), deployed.

## Ideas not decided (from the general review)
- Tamper alert: tell the owner when a PC stops reporting during normal usage time.
- Run the agent as a protected service, with the child on a standard account (the real fix against stopping it from Task Manager).
- A daily or weekly summary for the owner by email or push (reads the daily snapshots).
- Keep `history` and `commands` longer than 24 hours (the command history is an audit trail with three owners).
- Schedules for limits (school nights, bedtime, weekends) and earned time (an answered check-in adds minutes).
- A "give 15 more minutes" override button.
- A D1 usage indicator that warns at about 70% of the free limits.
- An audit log of owner actions (limit changes, closed apps, owner list).
- Test that the `backups/` copy restores.
- Tell the child what is tracked and show them their own daily report.
