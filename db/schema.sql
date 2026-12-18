-- D1 database "cc" for the command center Worker. Applied by: python3 cc/tools/setup_db.py (safe to run again).

-- One row per registered PC: its latest report, its Start menu apps and the running activity stretch and Roblox session.
CREATE TABLE IF NOT EXISTS devices (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  first_seen INTEGER NOT NULL,
  last_seen INTEGER NOT NULL,
  remote_ip TEXT,
  report TEXT,
  start_apps TEXT,
  hist_at INTEGER NOT NULL DEFAULT 0,  -- no longer used (the newest history row is the clock)
  act_id INTEGER,    -- the running activity stretch (its newest row) and when it was last seen: the stretch's own row gets
  act_seen INTEGER,  -- its last_seen only when it ends, so a report that changes nothing writes this row alone
  rbx_id INTEGER,    -- the same for the running Roblox session
  rbx_seen INTEGER,
  checkin INTEGER NOT NULL DEFAULT 0,      -- 1: the agent asks the morning check-in on this PC (set on the Report page)
  voice_detect INTEGER NOT NULL DEFAULT 0,  -- 1: local scream detector enabled on this PC (set on the Limits page)
  voice_debug INTEGER NOT NULL DEFAULT 0    -- when Debug was last picked, 0: off. The PC shows its mic debug window (in its memory only; Limits page)
);

-- CPU %, memory %, CPU and GPU temperature, one row a minute per device, kept 24 hours.
CREATE TABLE IF NOT EXISTS history (
  device TEXT NOT NULL,
  ts INTEGER NOT NULL,
  cpu REAL,
  mem REAL,
  temp REAL,
  gpu_temp REAL
);
CREATE INDEX IF NOT EXISTS history_device_ts ON history(device, ts);

-- Commands from the dashboard: close / kill / open / media. pending -> sent -> done | failed. Kept 24 hours.
CREATE TABLE IF NOT EXISTS commands (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device TEXT NOT NULL,
  action TEXT NOT NULL,
  arg TEXT,
  label TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  result TEXT,
  by_email TEXT,
  created INTEGER NOT NULL,
  sent_at INTEGER,
  done_at INTEGER
);
CREATE INDEX IF NOT EXISTS commands_device ON commands(device, status);

-- One-time install codes: work once, for 10 minutes.
CREATE TABLE IF NOT EXISTS install_codes (
  code TEXT PRIMARY KEY,
  expires INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0,
  by_email TEXT
);

-- Tracks played on each PC (title, artist, app), one row per track change while playing, kept forever.
CREATE TABLE IF NOT EXISTS media_history (
  device TEXT NOT NULL,
  ts INTEGER NOT NULL,
  title TEXT NOT NULL,
  artist TEXT NOT NULL DEFAULT '',
  app TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS media_history_device_ts ON media_history(device, ts);

-- Roblox sessions per PC: which game (place id) and for how long, one row per play session, kept forever.
-- A session continues while the same game is reported again within 5 minutes.
CREATE TABLE IF NOT EXISTS roblox_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device TEXT NOT NULL,
  place_id TEXT NOT NULL,
  started INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS roblox_history_device ON roblox_history(device, id);

-- Game names looked up from Roblox's public API, so each place id is fetched once.
CREATE TABLE IF NOT EXISTS roblox_games (
  place_id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  fetched INTEGER NOT NULL
);

-- The channel of each YouTube video (a watch page's v= or a Short's id), looked up once from YouTube's public oEmbed address,
-- so the Report can sort a video by its channel. channel is '' when YouTube had no answer (removed or private video).
CREATE TABLE IF NOT EXISTS youtube_videos (
  video_id TEXT PRIMARY KEY,
  channel TEXT NOT NULL DEFAULT '',
  channel_url TEXT NOT NULL DEFAULT '',
  fetched INTEGER NOT NULL
);

-- What was in front on each PC, one row per stretch: the app, plus the tab title for browsers or the game for Roblox
-- (no window titles for other apps). A stretch continues while the same thing is reported again within 2 minutes. Kept forever.
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  device TEXT NOT NULL,
  app TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  place_id TEXT NOT NULL DEFAULT '',
  url TEXT NOT NULL DEFAULT '',
  started INTEGER NOT NULL,
  last_seen INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS activity_device ON activity(device, id);
-- The brain rot page asks for one PC's stretches by period: without this it reads every stretch the PC ever saved.
CREATE INDEX IF NOT EXISTS activity_device_seen ON activity(device, last_seen);

-- Morning check-ins from the agent's window: one row per answer or skip. day is the PC's own day, which starts at 05:00
-- (so 01:00 still belongs to the day before). status 'done' (chips, mood 1-5, optional school note) or 'skipped'.
-- The agent resends until the server has it, so the same (device, ts) is stored once. Kept forever.
CREATE TABLE IF NOT EXISTS checkins (
  device TEXT NOT NULL,
  day TEXT NOT NULL,
  ts INTEGER NOT NULL,
  status TEXT NOT NULL,
  chips TEXT NOT NULL DEFAULT '',
  mood INTEGER,
  school TEXT NOT NULL DEFAULT '',
  chip_labels TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (device, ts)
);
CREATE INDEX IF NOT EXISTS checkins_device_day ON checkins(device, day);

-- Daily snapshots: one cached summary row per PC per Jakarta check-in day (05:00 to 05:00 WIB).
-- Raw activity/media stays forever so snapshots can be rebuilt whenever rules_version changes.
CREATE TABLE IF NOT EXISTS daily_snapshots (
  device TEXT NOT NULL,
  day TEXT NOT NULL,
  rules_version TEXT NOT NULL,
  built_at INTEGER NOT NULL,
  total_secs INTEGER NOT NULL DEFAULT 0,
  rot_secs INTEGER NOT NULL DEFAULT 0,
  games_secs INTEGER NOT NULL DEFAULT 0,
  video_secs INTEGER NOT NULL DEFAULT 0,
  social_secs INTEGER NOT NULL DEFAULT 0,
  work_secs INTEGER NOT NULL DEFAULT 0,
  learn_secs INTEGER NOT NULL DEFAULT 0,
  chat_secs INTEGER NOT NULL DEFAULT 0,
  music_secs INTEGER NOT NULL DEFAULT 0,
  other_secs INTEGER NOT NULL DEFAULT 0,
  stretch_count INTEGER NOT NULL DEFAULT 0,
  first_ts INTEGER,
  focus_median INTEGER NOT NULL DEFAULT 0,
  focus_buckets TEXT NOT NULL DEFAULT '[]',
  focus_hist TEXT NOT NULL DEFAULT '[]',
  bedtime_secs INTEGER NOT NULL DEFAULT 0,
  neg_searches INTEGER NOT NULL DEFAULT 0,
  pos_searches INTEGER NOT NULL DEFAULT 0,
  other_searches INTEGER NOT NULL DEFAULT 0,
  longest_streak INTEGER NOT NULL DEFAULT 0,
  longest_streak_start INTEGER,
  hourly TEXT NOT NULL DEFAULT '[]',
  tops TEXT NOT NULL DEFAULT '{}',
  PRIMARY KEY (device, day)
);

-- Shared owner settings (JSON): 'limits' (global limits/lock for all PCs) and 'achievements' (morning check-in options).
CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated INTEGER NOT NULL
);

-- Voice detector triggers (local scream detection on the PC): sent only when sustained screaming is detected.
-- Primary key (device, ts) deduplicates retries. Kept until the device is deleted.
CREATE TABLE IF NOT EXISTS voice_events (
  device TEXT NOT NULL,
  ts INTEGER NOT NULL,
  peak_db REAL NOT NULL,
  duration_ms INTEGER NOT NULL,
  app TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  PRIMARY KEY (device, ts)
);
CREATE INDEX IF NOT EXISTS voice_events_ts ON voice_events(ts DESC);

-- Record the earnings used for redemption so later snapshot revisions cannot claw back spent points.
CREATE TABLE IF NOT EXISTS reward_accounts (
  device TEXT PRIMARY KEY,
  productive_seconds INTEGER NOT NULL,
  medals TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS reward_redemptions (
  device TEXT NOT NULL,
  request_id TEXT NOT NULL,
  reward TEXT NOT NULL,
  cost INTEGER NOT NULL CHECK (cost > 0),
  ts INTEGER NOT NULL,
  PRIMARY KEY (device, request_id)
);
CREATE INDEX IF NOT EXISTS reward_redemptions_device_ts ON reward_redemptions(device, ts DESC);
