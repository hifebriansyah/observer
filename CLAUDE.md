# cc: notes for Claude

The command center (README.md explains the whole project). This file holds the rules for the **"Am I brain rot?" page**
(`web/behavior.html`, `web/behavior.js`): what each criterion measures and the scale that rates it. Change the page to match this
file, and this file first when the rules change.

> Status: first version, in use on the page (`SCALES` and `POINTS` in `web/behavior.js`). Keep the two in step.

## Levels

Entertainment and behavior are rated on these five levels, best to worst (productivity has its own names, see below):

| Level | Meaning |
|---|---|
| **Great** | well under what most people do |
| **Normal** | about what most people do, or inside common health advice |
| **Caution** | above the typical user |
| **Warning** | heavy; worth changing |
| **Danger** | far beyond typical use |

How the time is counted:

- **A day** = the period's total divided by the days the data covers (from the first stretch in the period to now, at least 1 day).
  The same 1 hour scores the same whatever else was done that day: never rate a share of screen time.
- Times are the browser's local time. Only time with something in front while someone is logged in counts, and (from agent
  `win-2.9`) not while the PC is locked or the screen is off. A screen turned off with its own button is not seen; a lock shorter
  than 2 minutes on the same tab can still be counted, since the same tab within 2 minutes is one stretch.
- Boundaries: "≤ 1h" means up to and including 1 hour; the next level starts above it.

## Time based: entertainment (more time is worse)

Hours **a day**, up to:

| Criterion | Great | Normal | Caution | Warning | Danger |
|---|---|---|---|---|---|
| Short form | ≤ 15m | ≤ 1h | ≤ 1h 30m | ≤ 3h | > 3h |
| Games | ≤ 30m | ≤ 1h 30m | ≤ 2h 30m | ≤ 4h | > 4h |
| Non-productive video | ≤ 30m | ≤ 1h 30m | ≤ 2h 30m | ≤ 4h | > 4h |
| Social media scrolling | ≤ 15m | ≤ 45m | ≤ 1h 30m | ≤ 2h 30m | > 2h 30m |
| **Total entertainment** | ≤ 1h | ≤ 3h | ≤ 4h | ≤ 6h | > 6h |

**Total entertainment** is the four rows above added up, rated on its own. Each row can look fine while the sum does not:
the four Normal limits add up to 4h 45m a day, and the four Caution limits to 8h.

What counts:

- **Short form**: TikTok, Instagram Reels, YouTube Shorts, Facebook Reels (by address: `/shorts/`, `/reel/`, `/reels/`, tiktok.com,
  the TikTok app), and video titles with brain rot words (skibidi, rizz, tung tung sahur…).
- **Games**: Roblox and other game apps (Steam, Minecraft, Valorant…), browser game sites (poki, crazygames…).
- **Non-productive video**: YouTube (not Shorts), Netflix, Twitch, Disney+, Vidio, anime sites, video players, unless it is a learning video.
- **Social media scrolling**: feeds that are not short form: Facebook, X/Twitter, Reddit, Threads, Instagram feed and profiles, 9gag, Pinterest.

Why these numbers: TikTok users average about 1h 30m a day (Sensor Tower 95 min, DataReportal 1h 37m), so that is the edge of
Caution; health advice from a large Chinese survey is under 1 hour for adults (under 30 minutes for teens), and above
4 hours a third or more reported depressive symptoms. US adult gamers average about 1h 20m a day (9h a week); heavy teen gamers
reach about 5 hours. Social media overall averages about 2h 20m–2h 40m a day across all devices and apps; on a PC, scrolling
feeds is a smaller part of that, so its scale is tighter.

Total entertainment: the Canadian 24-Hour Movement Guidelines for adults (18–64) set recreational screen time at 3 hours or
less a day, the only official adult limit found, so that is Normal. Canadian adults average 3.2 hours a day (self-reported), so
Caution starts just above it. In the US, TV alone averages 2.6 hours a day (American Time Use Survey 2025), and
teens add about 1.5 hours of games or leisure computer use. Great (≤ 1h), Warning (≤ 6h, twice the guideline) and Danger
are not from a source. The guideline counts every screen in the day (TV, phone, PC) while this page sees only the PC, so 3 hours
on the PC alone already uses the whole budget; lower Normal to 2 hours if the scale should leave room for the phone and TV.

## Time based: productivity (a bonus: more time takes points off)

Hours **a day**, at least:

| Criterion | Great | Good | Fair | Low | Idle |
|---|---|---|---|---|---|
| Working | ≥ 4h | ≥ 2h | ≥ 1h | ≥ 15m | < 15m |
| Learning video | ≥ 1h | ≥ 30m | ≥ 15m | ≥ 5m | < 5m |
| Chat (socialize) | ≥ 1h | ≥ 30m | ≥ 15m | ≥ 5m | < 5m |
| **Total productivity** | ≥ 5h | ≥ 3h | ≥ 1h 30m | ≥ 30m | < 30m |

**Total productivity** is the three rows above added up, rated on its own (chat counted only up to 3 hours). The three Good
limits add up to 3h and the three Fair limits to 1h 30m; Good ≥ 3h also matches the 2h 50m of real work a day office workers
report. Great (≥ 5h) is a pick, not from a source.

Productivity only takes points off (a bonus), so it has its own five levels, named for the bonus and not as a risk:
**Great, Good, Fair, Low, Idle**. Low and Idle give no bonus; neither is a penalty. On the page they are green, blue, plain, gray
and dashed gray, never the warning colors.

What counts:

- **Working**: work and study apps and sites (code editors, terminals, Office, Notion, Figma, Google Docs/Classroom, GitHub,
  Stack Overflow, ChatGPT/Claude, Ruangguru, Zenius, Quizizz, Wikipedia…), and pages whose title has study words.
- **Learning video**: a video (YouTube etc.) whose title has study words (tutorial, lecture, math, python, belajar, soal,
  pembahasan, materi, rumus, kelas 10, UTBK…) or knowledge words for maker, tech and science videos (ESP32, Arduino, Raspberry Pi,
  electronics, DIY, robot, 3D print, engineering, science, documentary, explained, how to, how it works, built/building, laptop, GPU,
  device, gadget, technology, invention), and no game words (Roblox, Minecraft, Plane Crazy, Brookhaven, Rivals, Trailmakers…).
  Knowledge words only count for videos: a web page with "DIY" in its title stays where it is.
- **Chat (socialize)**: WhatsApp, Discord, Telegram, LINE, Messenger. More than 3 hours of chat a day is rated Good, not Great.

Why: office workers report about 2h 50m of real work a day (VoucherCloud survey), so 2 hours is Good and 4 is Great.

## Behavior based

| Criterion | Measured as | Great | Normal | Caution | Warning | Danger |
|---|---|---|---|---|---|---|
| Tab hopping (focus span) | half the screen time is in stretches at least this long (time-weighted median) | ≥ 20m | ≥ 10m | ≥ 5m | ≥ 2m | < 2m |
| After bedtime | screen time a day between 23:00 and 05:00 | ≤ 5m | ≤ 20m | ≤ 45m | ≤ 1h 30m | > 1h 30m |
| Longest streak | longest run of entertainment in the period | ≤ 30m | ≤ 1h | ≤ 2h | ≤ 3h | > 3h |
| **Total behavior** | average level of the three rows (Great 0 … Danger 4) | ≤ 0.5 | ≤ 1.5 | ≤ 2.5 | ≤ 3.5 | > 3.5 |

**Total behavior**: the three rows measure different things (seconds, minutes a day, one longest run), so they cannot be added
up; instead each row's level becomes a number (Great 0, Normal 1, Caution 2, Warning 3, Danger 4) and the average of the three is
rated. Example: focus span Warning (3), after bedtime Great (0), longest streak Caution (2) average 1.67, so Total behavior is Caution.

- **Focus span**: one stretch = one app, tab title or game in front without a change. Sort the stretches by length and add up their
  time from the shortest: the stretch where the sum passes half the screen time is the focus span. So one 2-hour video and three
  10-second tab changes give 2 hours, not 10 seconds. A plain median by count was tried first and did not work: every tab title change
  starts a stretch and the agent reports every 10 seconds, so about 45% of all stretches were exactly 10s and every PC was Danger.
  The scale is a pick, not from a source: under 2 minutes is a feed of short clips, 20 minutes is a long video or a work session.
  (Research measures the other way, by count: people average 47 seconds on one screen before switching, Gloria Mark, 2016–2020.)
- **After bedtime**: bedtime is 23:00 (a constant; change it here and in the code together). Any category counts.
- **Longest streak**: entertainment (short form, games, non-productive video, social scrolling) back to back; a gap of 5 minutes or
  more, or 5 minutes of anything else, ends the streak. This is the longest single streak in the period, not a daily average.

## Neutral (not scored)

| Group | What counts |
|---|---|
| **Music** | music apps (Spotify, Apple Music, JOOX, Resso…), music sites (YouTube Music, SoundCloud, Deezer, Bandcamp…), and YouTube videos whose title says it is a song: "Official Music Video", "Official Audio", "Lyric Video", "Lyrics", "Visualizer", "(Audio)", "(MV)". |
| **Everything else** | anything not in another group: File Explorer, settings, unlisted sites, and YouTube pages that never name the video: "YouTube on TV" (youtube.com/tv), the YouTube home page, history, playlists. The page cannot tell what was watched there, so it is not scored. |

Neutral time is shown in the charts and on the scorecard but is in no total, so it neither adds nor takes off points.
Music is mostly background, so it is not entertainment. Loose title words ("ft.", "cover", "remix", "mix") do not make a video
music: on the PCs' real data they were nearly all gaming videos. A music video with brain rot words still counts as short form.

## Score

Only the three totals are scored; the other rows are shown with their level so the total can be explained.

| Total | Great | Normal | Caution | Warning | Danger |
|---|---|---|---|---|---|
| Total entertainment | 0 | +20 | +40 | +60 | +80 |
| Total productivity (Great, Good, Fair, Low, Idle) | −20 | −10 | −5 | 0 | 0 |
| Total behavior | 0 | +5 | +10 | +15 | +20 |

**Rot score** = entertainment + behavior + productivity, kept between 0 and 100. Each entertainment level lands in its own verdict
band before the rest is added; no work is no discount, not a penalty (a gaming PC or a weekend just gets nothing off).

| Rot score | Verdict |
|---|---|
| 0–19 | Big brain |
| 20–39 | Mostly fresh |
| 40–59 | Lightly toasted |
| 60–79 | Cooked |
| 80–100 | Fully brainrotted |

## Not decided yet

- **Floor for Danger entertainment.** Today work can lower it: 7h of games (+80) and 5h of work (−20) is 60, Cooked. Option: with
  more than 6h of entertainment the score never goes under 80.
- The scales and points are a first version, to be tuned on real data.

## Sources

- TikTok daily time: [Exploding Topics](https://explodingtopics.com/blog/time-spent-on-tiktok), [eMarketer](https://www.emarketer.com/content/tiktok-will-top-social-app-daily-minutes-2025)
- Short video advice and survey: [China Daily](https://www.chinadaily.com.cn/a/202504/25/WS680ae7b0a3104d9fd38217e4.html)
- Short-form statistics (Shorts watch time, Reels share): [Kapwing](https://www.kapwing.com/resources/short-form-video-statistics-tiktok-reels-and-shorts-by-the-numbers-in-2026/)
- Social media daily time: [Al Jazeera (DataReportal 2026)](https://www.aljazeera.com/news/2026/6/30/social-media-calculator-how-much-of-your-life-is-spent-on-social-media), [Statista](https://statista.com/statistics/433871/daily-social-media-usage-worldwide/)
- Gaming time: [Icon Era](https://icon-era.com/statistics/time-spent-gaming-by-country), [Fast Company (UK teen boys)](https://www.fastcompany.com/91409039/teenage-boys-uk-gaming-school), [Plarium](https://plarium.com/en/blog/average-time-spent-playing-video-games-per-day)
- Attention on one screen: [UC Newsroom, Gloria Mark](https://www.universityofcalifornia.edu/news/how-sharpen-your-attention-and-meet-your-goals-2024)
- Recreational screen time guideline for adults: [CBC](https://www.cbc.ca/1.5763154), [CSEP guidelines, adults 18–64](https://csepguidelines.ca/adults-18-64/)
- Canadian adults' screen time and adherence: [Statistics Canada, Health Reports](https://www150.statcan.gc.ca/n1/pub/82-003-x/2022011/article/00001-eng.htm), [Public Health Infobase, PASS indicators](https://health-infobase.canada.ca/pass/key-findings.html)
- US TV and leisure time: [BLS, American Time Use Survey 2025](https://www.bls.gov/news.release/archives/atus_06252026.htm), [BLS, leisure and sports 2024](https://www.bls.gov/opub/ted/2025/time-spent-in-leisure-and-sports-in-2024.htm)
- Productive hours: [Inc. (VoucherCloud survey)](https://inc.com/melanie-curtin/in-an-8-hour-day-the-average-worker-is-productive-for-this-many-hours.html)

Most figures come from surveys and marketing summaries, not clinical studies; there is no scientific cutoff for any of them.
The scales are a reasonable starting point for a for-fun page, meant to be tuned.
