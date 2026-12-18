// "Am I brain rot?": scores one PC's activity (what was in front: apps, browser tabs, Roblox games) and its tracks.
// Past days come from daily_snapshots (cached once per Jakarta 05:00-05:00 day); today comes from live stretches.
// Scoring runs here in the browser, using the same rules.js module the Worker uses.
import {
  CATS, ENT, NEUTRAL, CAT, MIN_STRETCH, BEDTIME, WAKE, STREAK_BREAK, FOCUS_BUCKETS,
  SEARCH_SITES, classify, searchesOf, checkinDayOf, medianFromHist,
  SCALES, levelOf, pointsOf, CHAT_CAP, SEARCH_CREDIT, CHECKIN_CREDIT, rotScore, dailyProductivity,
} from './rules.js';

const API = 'api'; // relative: /api on cc.situs.id, /for-fun/cc/api on local Apache
const DAY = 86400;

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (name) => `<i data-lucide="${name}"></i>`;
// ---- scales and points: keep in step with cc/CLAUDE.md
const HIST_STEP = 20;   // history rows shown at first, and added per "Show more"
const LEVEL_NAMES = {
  ent: ['Low', 'Fair', 'High', 'Warning', 'Danger'],
  prod: ['Excellent', 'Great', 'High', 'Fair', 'Low'],
  beh: ['Low', 'Fair', 'High', 'Warning', 'Danger'],
};
const ENT_KEYS = ['rot', 'games', 'video', 'social', 'ent'];
const kindOf = (key) => (SCALES[key].bonus ? 'prod' : ENT_KEYS.includes(key) ? 'ent' : 'beh');
const SCALE_TIPS = {
  ent: 'Low · Fair · High · Warning; past the last is Danger',
  prod: 'Excellent · Great · High · Fair; below the last is Low',
  beh: 'Low · Fair · High · Warning; past the last is Danger',
};
function scaleText(key) {
  const sc = SCALES[key];
  const f = (t) => (sc.share ? pct(t) : sc.plain ? String(t) : short(t));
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

// ---- analysis (merges past daily snapshots with today's live stretches)
const dayStart = (ts) => { const d = new Date(ts * 1000); d.setHours(0, 0, 0, 0); return d.getTime() / 1000; };
const emptyCats = () => Object.fromEntries(CATS.map((c) => [c.key, 0]));
const SEARCH_BY_NAME = Object.fromEntries(SEARCH_SITES.map((s) => [s.name, s]));

function mergeTop(maps, items, keyFn = (x) => x.label) {
  for (const x of items || []) {
    const k = keyFn(x);
    if (!k) continue;
    const t = (maps[k] ??= { label: x.label, ...(x.cat ? { cat: x.cat } : {}), secs: 0, n: 0 });
    t.secs += x.secs || 0;
    t.n += x.n || 0;
  }
}

function analyze(data) {
  const snaps = Array.isArray(data.snapshots) ? data.snapshots : [];
  const hasSnaps = snaps.length > 0;
  const liveSince = data.live_since ?? data.since;
  const end = data.now;
  const stretches = [];
  for (const [app, detail, url, game, started, lastSeen, channel] of data.activity || []) {
    const a = Math.max(started, liveSince), b = Math.min(end, Math.max(lastSeen, started + MIN_STRETCH));
    if (b <= a) continue;
    const title = String(detail || '').replace(/^\(\d+\+?\)\s*/, '');
    stretches.push({ app, detail: title, url, game, start: a, end: b, secs: b - a, ...classify(app, title, url || '', game || '', channel || '') });
  }

  const byCat = emptyCats();
  const hours = Array.from({ length: 24 }, emptyCats);
  const dayKeys = [];
  const days = {};
  const bedtimeByDay = {};
  const todayDay = checkinDayOf(end);
  if (hasSnaps) {
    for (const s of snaps) {
      dayKeys.push(s.day);
      days[s.day] = emptyCats();
      bedtimeByDay[s.day] = s.bedtime_secs || 0;
    }
    if (!days[todayDay]) {
      dayKeys.push(todayDay);
      days[todayDay] = emptyCats();
      bedtimeByDay[todayDay] = 0;
    }
  } else {
    for (let d = dayStart(data.since); d < end; d = dayStart(d + DAY + 3600)) {
      dayKeys.push(d);
      days[d] = emptyCats();
      bedtimeByDay[d] = 0;
    }
  }

  let night = 0;
  let stretchCount = stretches.length;
  let first = stretches.reduce((m, x) => Math.min(m, x.start), end);
  const things = {};
  const rotTitleMap = {};
  const gameMap = {};
  const byCatTopMap = Object.fromEntries(CATS.map((c) => [c.key, {}]));
  const trackMap = {};
  const focusBuckets = [0, 0, 0, 0, 0];
  const histPairs = [];
  let streak = null;

  // 1. Fold in past daily snapshots.
  let snapNegCount = 0, snapPosCount = 0, snapOtherSearchCount = 0;
  const snapSearches = [];
  for (const s of snaps) {
    for (const c of CATS) {
      const v = s[`${c.key}_secs`] || 0;
      byCat[c.key] += v;
      if (days[s.day]) days[s.day][c.key] += v;
    }
    night += s.bedtime_secs || 0;
    stretchCount += s.stretch_count || 0;
    if (s.first_ts != null && s.first_ts < first) first = s.first_ts;
    const hArr = Array.isArray(s.hourly) ? s.hourly : [];
    for (let h = 0; h < 24 && h < hArr.length; h++) {
      const row = hArr[h] || [];
      for (let ci = 0; ci < CATS.length; ci++) hours[h][CATS[ci].key] += row[ci] || 0;
    }
    const fb = Array.isArray(s.focus_buckets) ? s.focus_buckets : [];
    for (let i = 0; i < 5; i++) focusBuckets[i] += fb[i] || 0;
    for (const pair of Array.isArray(s.focus_hist) ? s.focus_hist : []) {
      if (Array.isArray(pair) && pair[1] > 0) histPairs.push(pair);
    }
    if ((s.longest_streak || 0) > (streak ? streak.end - streak.start : 0)) {
      const st = s.longest_streak_start || 0;
      streak = { start: st, end: st + s.longest_streak };
    }
    snapNegCount += s.neg_searches || 0;
    snapPosCount += s.pos_searches || 0;
    snapOtherSearchCount += s.other_searches || 0;
    const tops = s.tops || {};
    mergeTop(things, tops.things, (x) => `${x.cat}|${x.label}`);
    mergeTop(rotTitleMap, tops.rotTitles);
    mergeTop(gameMap, tops.games);
    for (const c of CATS) mergeTop(byCatTopMap[c.key], tops.byCatTop?.[c.key]);
    for (const tr of tops.tracks || []) {
      if (!tr?.label) continue;
      (trackMap[tr.label] ??= { label: tr.label, secs: 0, n: 0 }).n += tr.n || 0;
    }
    for (const sr of tops.searches || []) {
      const site = SEARCH_BY_NAME[sr.site] || { name: sr.site || 'Search', again: 'https://www.google.com/search?q=' };
      snapSearches.push({ site, query: sr.query, start: sr.start, end: sr.start + (sr.secs || 0), secs: sr.secs || 0, cat: sr.cat || 'other', flag: sr.flag || '', good: !!sr.good });
    }
  }

  // 2. Fold in live stretches (today when snapshots are present, or full 24h window).
  for (const x of stretches) {
    byCat[x.cat] += x.secs;
    const bi = FOCUS_BUCKETS.findIndex(([lo, hi]) => x.secs >= lo && x.secs < hi);
    if (bi >= 0) focusBuckets[bi] += x.secs;
    histPairs.push([x.secs, x.secs]);
    const tk = x.cat === 'games' && x.app === 'Roblox' ? x.label : x.host || x.app;
    const tKey = `${x.cat}|${tk}`;
    const t = (things[tKey] ??= { label: x.app === 'Roblox' ? x.label : x.host || x.app, cat: x.cat, secs: 0, n: 0 });
    t.secs += x.secs; t.n++;
    if ((x.cat === 'rot' || x.slang) && x.detail) {
      const rt = (rotTitleMap[x.detail] ??= { label: x.detail, secs: 0, n: 0 });
      rt.secs += x.secs; rt.n++;
    }
    if (x.app === 'Roblox' && x.game) {
      const gm = (gameMap[x.game] ??= { label: x.game, secs: 0, n: 0 });
      gm.secs += x.secs; gm.n++;
    }
    const ct = (byCatTopMap[x.cat][x.label] ??= { label: x.label, secs: 0, n: 0 });
    ct.secs += x.secs; ct.n++;
    for (let t0 = x.start; t0 < x.end;) {
      const d = new Date(t0 * 1000);
      const nextHour = new Date(d); nextHour.setMinutes(60, 0, 0);
      const t1 = Math.min(x.end, nextHour.getTime() / 1000);
      const h = d.getHours();
      hours[h][x.cat] += t1 - t0;
      const isNight = h >= BEDTIME || h < WAKE;
      if (isNight) night += t1 - t0;
      const dk = hasSnaps ? todayDay : dayStart(t0);
      if (days[dk]) {
        days[dk][x.cat] += t1 - t0;
        if (isNight) bedtimeByDay[dk] = (bedtimeByDay[dk] || 0) + (t1 - t0);
      }
      t0 = t1;
    }
  }

  const total = CATS.reduce((s, c) => s + byCat[c.key], 0);

  // Focus span: exact over stretches when live-only, or combined histogram across snapshots + today.
  let median = 0;
  if (!hasSnaps) {
    const lens = stretches.map((x) => x.secs).sort((a, b) => a - b);
    for (let i = 0, acc = 0; i < lens.length; i++) { acc += lens[i]; if (acc >= total / 2) { median = lens[i]; break; } }
  } else {
    median = medianFromHist(histPairs);
  }

  // Live tracks.
  for (const [, , artist, app] of data.media || []) {
    const k = artist || app || 'Unknown';
    (trackMap[k] ??= { label: k, secs: 0, n: 0 }).n++;
  }
  const trackArtists = Object.values(trackMap).sort((a, b) => b.n - a.n);

  const perDay = Math.max(1, (end - first) / DAY);
  const daily = (secs) => secs / perDay;

  // Longest entertainment streak (live today vs past snapshots).
  let run = null;
  for (const x of stretches.filter((s) => ENT.includes(s.cat)).sort((a, b) => a.start - b.start)) {
    if (run && x.start - run.end < STREAK_BREAK) run.end = Math.max(run.end, x.end);
    else run = { start: x.start, end: x.end };
    if (!streak || run.end - run.start > streak.end - streak.start) streak = { ...run };
  }
  const streakSecs = streak ? streak.end - streak.start : 0;

  // Searches (live today + saved snapshot searches).
  const liveSearches = searchesOf(stretches);
  const liveNeg = liveSearches.filter((x) => x.flag);
  const livePos = liveSearches.filter((x) => x.good);
  const liveOtherS = liveSearches.filter((x) => !x.flag && !x.good);
  const negCount = snapNegCount + liveNeg.length;
  const posCount = snapPosCount + livePos.length;
  const otherSearchCount = snapOtherSearchCount + liveOtherS.length;
  const searches = [...liveSearches, ...snapSearches].sort((a, b) => b.start - a.start);
  const negative = searches.filter((x) => x.flag);
  const positive = searches.filter((x) => x.good);

  const row = (key, label, value, shown, lvl = levelOf(key, value)) => ({ key, label, value, shown, level: lvl, bonus: !!SCALES[key].bonus, kind: kindOf(key), scale: scaleText(key) });
  const dayRow = (key, label, secs) => row(key, label, daily(secs), `${short(daily(secs))} a day`);
  const chatDay = daily(byCat.chat);
  const entDay = daily(ENT.reduce((t, k) => t + byCat[k], 0));
  const negativeDay = daily(negCount), positiveDay = daily(posCount);

  const checkins = (data.checkins || []).map(([day, ts, status, chips, mood, school, chipLabels]) => ({
    day, ts, status, chips: chips || [], mood, school: school || '', chipLabels: chipLabels || {},
  }));
  const doneDays = new Set(checkins.filter((c) => c.status === 'done').map((c) => c.day));
  const checkinDays = Math.max(1, Math.ceil(perDay - 0.05), doneDays.size);
  const checkinShare = Math.min(1, doneDays.size / checkinDays);
  const prodDay = dailyProductivity(byCat.work + byCat.learn, byCat.chat, posCount, doneDays.size, perDay);
  const perDayText = (n, v) => (n ? `${n} · ${v.toFixed(1)} a day` : 'none');
  const behaviorRows = [
    row('focus', 'Tab hopping (focus span)', median, `${short(median)} stretches`),
    row('bedtime', 'After bedtime (23:00–05:00)', daily(night), `${short(daily(night))} a day`),
    row('negative', 'Negative searches', negativeDay, perDayText(negCount, negativeDay)),
  ];
  const behaviorAvg = behaviorRows.reduce((t, r) => t + r.level, 0) / behaviorRows.length;
  const groups = [
    { key: 'ent', title: 'Entertainment', icon: 'gamepad-2',
      rows: [dayRow('rot', 'Short form', byCat.rot), dayRow('games', 'Games', byCat.games), dayRow('video', 'Video', byCat.video), dayRow('social', 'Social media scrolling', byCat.social)],
      total: row('ent', 'Total entertainment', entDay, `${short(entDay)} a day`) },
    { key: 'prod', title: 'Productivity', icon: 'briefcase',
      rows: [dayRow('work', 'Working', byCat.work), dayRow('learn', 'Learning', byCat.learn),
        row('chat', 'Socialize', chatDay, `${short(chatDay)} a day`, chatDay > CHAT_CAP ? 1 : levelOf('chat', chatDay)),
        row('positive', 'Positive searches', positiveDay, perDayText(posCount, positiveDay)),
        ...(data.checkin || checkins.length ? [row('checkin', 'Morning check-ins', checkinShare, `${doneDays.size} of ${checkinDays} day${checkinDays === 1 ? '' : 's'}`)] : [])],
      total: row('prod', 'Total productivity', prodDay, `${short(prodDay)} a day`) },
    { key: 'behavior', title: 'Behavior', icon: 'activity',
      rows: behaviorRows,
      total: row('behavior', 'Total behavior', behaviorAvg, `average ${behaviorAvg.toFixed(1)}`) },
  ];
  for (const g of groups) g.total.pts = pointsOf(g.key, g.total.value);
  const score = total ? rotScore(groups.map((g) => g.total.pts)) : null;

  const byCatTop = Object.fromEntries(CATS.map((c) => [c.key, Object.values(byCatTopMap[c.key]).sort((a, b) => b.secs - a.secs).slice(0, 8)]));
  const achievementNames = { ...DEFAULT_CHECKIN_CHIPS, ...(data.achievement_names || {}) };

  return {
    total, byCat, hours, dayKeys, days, bedtimeByDay, night, perDay, median, focusBuckets, count: stretchCount,
    hasSnaps, snapCount: snaps.length,
    groups, streak, streakSecs, entDay, stretches,
    things: Object.values(things).sort((a, b) => b.secs - a.secs),
    rotTitles: Object.values(rotTitleMap).sort((a, b) => b.secs - a.secs).slice(0, 8),
    games: Object.values(gameMap).sort((a, b) => b.secs - a.secs).slice(0, 8),
    byCatTop, trackArtists, score, searches, negative, positive, negCount, posCount, otherSearchCount,
    checkins, achievementNames, checkinOn: !!data.checkin,
  };
}

const DEFAULT_CHECKIN_CHIPS = {
  learned: 'Learned something new',
  helped: 'Helped parents',
  chore: 'Did a chore',
  homework: 'Finished homework',
  practised: 'Practised a skill',
};
const MOODS = ['', 'sick', 'tired', 'okay', 'good', 'great'];

function topBy(list, keyOf, n = 6) {
  const m = {};
  for (const x of list) { const k = keyOf(x); (m[k] ??= { label: k, secs: 0, n: 0 }); m[k].secs += x.secs; m[k].n++; }
  return Object.values(m).sort((a, b) => b.secs - a.secs).slice(0, n);
}

const VERDICTS = [
  { max: 19, icon: 'brain', avatar: 'great', title: 'Big brain', line: 'Barely a trace of rot. Touch grass anyway, as a treat.' },
  { max: 39, icon: 'sprout', avatar: 'ok', title: 'Mostly fresh', line: 'A few sprouts of rot, nothing a walk outside can\'t fix.' },
  { max: 59, icon: 'flame', avatar: 'hand-waist', title: 'Lightly toasted', line: 'The algorithm knows your name. It does not yet know your blood type.' },
  { max: 79, icon: 'cooking-pot', avatar: 'sad', title: 'Cooked', line: 'Certified rot. Put the phone-shaped thing down and drink some water.' },
  { max: 100, icon: 'skull', avatar: 'cry', title: 'Fully brainrotted', line: 'Skibidi-certified. Your attention span has left the chat.' },
];

// ---- rendering
const MAX_ITEMS = 8;

function stackedBar(byCat, total) {
  if (!total) return '';
  return `<div class="br-stack" role="img" aria-label="Time by category">${CATS.filter((c) => byCat[c.key] > 0).map((c) =>
    `<span style="flex:${byCat[c.key]};background:${c.color}" data-tip="${esc(`${c.label}: ${duration(byCat[c.key])} (${pct(byCat[c.key] / total)})`)}"></span>`).join('')}</div>
    <div class="br-legend">${CATS.map((c) => `<div class="br-leg"><span class="v"><span class="sw" style="background:${c.color}"></span>${esc(c.label)}</span>
      <span class="mono muted">${duration(byCat[c.key])} · ${pct(byCat[c.key] / total)}</span></div>`).join('')}</div>`;
}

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

function plainList(items, empty, right) {
  if (!items.length) return `<p class="muted small">${esc(empty)}</p>`;
  return `<ul class="br-plain">${items.map((x) => `<li><span class="v" title="${esc(x.label)}">${esc(x.label)}</span><span class="mono muted">${right(x)}</span></li>`).join('')}</ul>`;
}

const chip = (level, kind = 'beh') => `<span class="lvl lvl-${kind === 'prod' ? 'b' : ''}${level}">${LEVEL_NAMES[kind][level]}</span>`;

function stat(label, value, level, kind) {
  return `<article class="br-stat"><div class="br-stat-top"><span class="muted">${esc(label)}</span>${level == null ? '' : chip(level, kind)}</div>
    <div class="br-big">${esc(value)}</div></article>`;
}

function gauge(score) {
  const C = 2 * Math.PI * 50;
  return `<div class="br-gauge"><svg viewBox="0 0 120 120" role="img" aria-label="Rot score ${score} out of 100">
    <circle cx="60" cy="60" r="50" class="br-gauge-track"></circle>
    ${score > 0 ? `<circle cx="60" cy="60" r="50" class="br-gauge-arc" stroke-dasharray="${C.toFixed(2)}" stroke-dashoffset="${(C * (1 - score / 100)).toFixed(2)}"></circle>` : ''}</svg>
    <div class="br-gauge-in"><div class="br-score">${score}</div><div class="mono muted">/ 100</div></div></div>`;
}

const cardHead = (title, right) => `<div class="br-cardhead"><h2>${esc(title)}</h2>${right || ''}</div>`;
const tableBtn = `<button class="br-tbtn" type="button" aria-expanded="false">${icon('table')}Table</button>`;

function formatDayKey(k, opts) {
  const d = typeof k === 'string' ? new Date(`${k}T12:00:00Z`) : new Date(k * 1000);
  return d.toLocaleDateString([], opts);
}

function render(data, r, limited) {
  const out = document.getElementById('out');
  const dev = data.devices.find((d) => d.id === data.device);
  if (!r.total) {
    out.innerHTML = `<section class="panel br-empty"><h2>Nothing to judge yet</h2><p class="muted">${esc(dev?.name || 'This PC')} has no activity in this period. Either it was off, or you are suspiciously well-adjusted.</p><img class="br-empty-avatar" src="avatars/dont-know.png" alt=""></section>`;
    lucide.createIcons();
    return;
  }
  const vi = VERDICTS.findIndex((x) => r.score <= x.max);
  const v = VERDICTS[vi];

  const period = data.days === 1 ? 'the last 24 hours' : `the last ${data.days} days`;
  const hourLabel = (h) => `${String(h).padStart(2, '0')}:00`;
  const dayLabel = (i) => formatDayKey(r.dayKeys[i], { weekday: 'short', day: 'numeric', month: 'short' });
  const shortDay = (i) => formatDayKey(r.dayKeys[i], data.days > 7 ? { day: 'numeric' } : { weekday: 'short' });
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
        <p class="muted small">${esc(dev?.name || 'This PC')}, ${esc(period)}: ${duration(r.total)} over ${r.perDay < 1.05 ? '1 day' : `${r.perDay.toFixed(1)} days`}, ${r.count} stretches.${r.hasSnaps ? ` (${r.snapCount} past day${r.snapCount === 1 ? '' : 's'} from daily snapshots + today live.)` : ''}${limited ? ' Only the latest stretches (see the note above).' : ''}</p>
      </div>
      <img class="br-avatar" src="avatars/${v.avatar}.png" alt="${esc(v.title)}">
    </div>
  </section>

  <div class="br-stats">
    ${(() => {
      const [ent, prod, beh] = r.groups.map((g) => g.total);
      return stat('Entertainment', short(ent.value), ent.level, 'ent')
        + stat('Productivity', short(prod.value), prod.level, 'prod')
        + stat('Behavior', `average ${beh.value.toFixed(1)}`, beh.level, 'beh');
    })()}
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
    <header class="br-scorehead"><h2>How the score adds up</h2><span class="mono muted">Rot score ${r.score}</span></header>
    <div class="br-groups">
    ${r.groups.map((g) => `<div class="br-group">
      <div class="br-glabel"><span>${esc(g.title)}</span><b class="mono">${pts(g.total.pts)}</b></div>
      ${[...g.rows, g.total].map((x) => `<div class="br-row${x === g.total ? ' total' : ''}"${x.key === 'behavior' ? '' : ` data-key="${x.key}" role="button" tabindex="0" aria-expanded="false"`}>
        <span class="v">${esc(x.label)}${x.key === 'behavior' ? '' : icon('chevron-down')}</span><span class="mono">${esc(x.shown)}</span>${chip(x.level, x.kind)}
        <span class="mono muted br-scale" title="${SCALE_TIPS[x.kind]}">${esc(x.scale)}</span></div>`).join('')}
    </div>`).join('')}
    <div class="br-group">
      <div class="br-glabel"><span>Not scored</span></div>
      ${NEUTRAL.map((k) => `<div class="br-row" data-key="${k}" role="button" tabindex="0" aria-expanded="false"><span class="v">${esc(CAT[k].label)}${icon('chevron-down')}</span><span class="mono">${short(r.byCat[k] / r.perDay)} a day</span><span></span><span class="muted small br-scale">${k === 'music' ? 'music apps, YouTube Music, music videos' : 'File Explorer, settings, unlisted sites…'}</span></div>`).join('')}
      <div class="br-row" data-key="streak" role="button" tabindex="0" aria-expanded="false"><span class="v">Longest streak${icon('chevron-down')}</span><span class="mono">${r.streakSecs ? short(r.streakSecs) : 'none'}</span><span></span><span class="muted small br-scale">${r.streak ? `entertainment back to back, from ${esc(new Date(r.streak.start * 1000).toLocaleString([], { weekday: 'short', hour: '2-digit', minute: '2-digit' }))}` : 'no entertainment'}</span></div>
      <div class="br-row" data-key="searches" role="button" tabindex="0" aria-expanded="false"><span class="v">Searches${icon('chevron-down')}</span><span class="mono">${r.otherSearchCount || 'none'}</span><span></span><span class="muted small br-scale">neither negative nor positive; Google, YouTube, Bing, DuckDuckGo, Tokopedia</span></div>
    </div>
    </div>
    <footer class="br-grand"><span>Rot score</span><b>${r.score}</b></footer>
  </section>

  <div class="br-four">
    <section class="panel"><h3>Top things</h3>${plainList(r.things.slice(0, MAX_ITEMS), 'Nothing yet.', (x) => duration(x.secs))}</section>
    <section class="panel"><h3>Exhibit A: the rot</h3>${plainList(r.rotTitles.slice(0, MAX_ITEMS), 'No short-form or skibidi-grade titles found. Suspicious, but congratulations.', (x) => duration(x.secs))}</section>
    <section class="panel"><h3>Roblox games</h3>${plainList(r.games.slice(0, MAX_ITEMS), 'No Roblox in this period.', (x) => duration(x.secs))}</section>
    <section class="panel"><h3>Soundtrack</h3>${tracksBlock(r.trackArtists)}</section>
  </div>

  <p class="muted small br-foot">For fun, not a diagnosis. It sees only what was in front on this PC while someone was logged in and it was unlocked with the screen on: browser tabs by title and address, Roblox by game, other apps by name. A video left playing while you made dinner still counts.</p>`;
  lucide.createIcons();
}

function searchList(list, empty) {
  if (!list.length) return `<p class="muted small">${empty}</p>`;
  return `<div><div class="br-hist br-search">${list.map((x, i) => `<div class="br-h${i >= HIST_STEP ? ' hidden' : ''}">
    <span class="muted">${when(x.start)}</span><span class="sw" style="background:${CAT[x.cat].color}" title="${esc(CAT[x.cat].label)}"></span>
    <span class="v"><a href="${esc(x.site.again + encodeURIComponent(x.query))}" target="_blank" rel="noopener noreferrer" title="Search ${esc(x.site.name)} for this again">${esc(x.query)}</a>${x.flag ? ` <span class="lvl lvl-4">${esc(x.flag)}</span>` : ''} <span class="muted">· ${esc(x.site.name)}</span></span>
    <span class="muted">${short(x.secs)}</span></div>`).join('')}</div>
    ${list.length > HIST_STEP ? `<button class="link-btn br-more" type="button">${icon('chevrons-down')}Show ${Math.min(HIST_STEP, list.length - HIST_STEP)} more</button>` : ''}</div>`;
}

function checkinList(list, names) {
  if (!list.length) return '<p class="muted small">No check-ins in this period. The window shows at login and unlock once it is turned on for this PC.</p>';
  return `<div class="br-hist br-search br-checkins">${[...list].reverse().map((c) => `<div class="br-h">
    <span class="muted">${when(c.ts)}</span><span></span>
    <span class="v">${c.status === 'done'
      ? `${c.chips.map((k) => `<span class="lvl lvl-b2">${esc(c.chipLabels?.[k] || names[k] || k)}</span>`).join(' ')}${c.mood ? ` <span class="muted">· feels ${esc(MOODS[c.mood] || c.mood)} (${c.mood}/5)</span>` : ''}${c.school ? `<br><span class="muted">School: ${esc(c.school)}</span>` : ''}`
      : '<span class="muted">Skipped</span>'}</span>
    <span></span></div>`).join('')}</div>`;
}

function tracksBlock(artists) {
  if (!artists.length) return '<p class="muted small">No music played in this period.</p>';
  return plainList(artists.slice(0, MAX_ITEMS), '', (a) => `${a.n} play${a.n === 1 ? '' : 's'}`);
}

// ---- tooltip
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
const PERIODS = [1, 7, 30];
let days = PERIODS.includes(Number(new URLSearchParams(location.search).get('days'))) ? Number(new URLSearchParams(location.search).get('days')) : 7;
let device = new URLSearchParams(location.search).get('device') || '';
const reportUrl = (d) => `?${new URLSearchParams({ ...(device ? { device } : {}), days: String(d) })}`;
function syncPeriod() {
  document.querySelectorAll('#range [data-days]').forEach((a) => {
    const on = Number(a.dataset.days) === days;
    a.href = reportUrl(Number(a.dataset.days));
    a.classList.toggle('active', on);
    if (on) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current');
  });
  history.replaceState(null, '', reportUrl(days));
}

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
    syncPeriod();
    showDevices(data.devices);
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
    showCheckinSetting(data);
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

// ---- morning check-in toggle
const checkinBtn = document.getElementById('checkinBtn');
let checkinOn = false;
function showCheckinSetting(data) {
  checkinOn = !!data.checkin;
  checkinBtn.classList.toggle('hidden', !!data.fallback || !('checkin' in data));
  checkinBtn.setAttribute('aria-pressed', String(checkinOn));
  checkinBtn.classList.toggle('on', checkinOn);
  checkinBtn.querySelector('span').textContent = `Morning check-in: ${checkinOn ? 'on' : 'off'}`;
  checkinBtn.title = checkinOn
    ? 'This PC asks what was achieved yesterday at login and unlock, until it is answered for the day. Click to turn it off.'
    : 'Click to make this PC ask what was achieved yesterday at login and unlock, until it is answered for the day.';
}
checkinBtn.addEventListener('click', async () => {
  const status = document.getElementById('status');
  checkinBtn.disabled = true;
  try {
    const res = await fetch(`${API}/checkin-setting`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device, on: !checkinOn }) });
    const out = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(out.error || `HTTP ${res.status}`);
    await load();
  } catch (e) {
    status.textContent = `check-in setting: ${e.message}`;
  } finally {
    checkinBtn.disabled = false;
  }
});

// ---- drill-down
let current = null;
const PROD = ['work', 'learn', 'chat'];
const FILTERS = {
  ent: (x) => ENT.includes(x.cat),
  prod: (x) => PROD.includes(x.cat),
  bedtime: (x) => { const h = new Date(x.start * 1000).getHours(); return h >= BEDTIME || h < WAKE; },
  focus: () => true,
  streak: (x, r) => !!r.streak && ENT.includes(x.cat) && x.start >= r.streak.start && x.start < r.streak.end,
};
const when = (ts) => new Date(ts * 1000).toLocaleString([], { weekday: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
const safeUrl = (u) => (/^https?:\/\//.test(u || '') ? u : '');

function perDayValues(key, r) {
  if (key === 'bedtime') return Object.fromEntries(r.dayKeys.map((k) => [k, r.bedtimeByDay[k] || 0]));
  if (key === 'ent') return Object.fromEntries(r.dayKeys.map((k) => [k, ENT.reduce((s, c) => s + (r.days[k]?.[c] || 0), 0)]));
  if (key === 'prod') return Object.fromEntries(r.dayKeys.map((k) => [k, PROD.reduce((s, c) => s + (r.days[k]?.[c] || 0), 0)]));
  if (CAT[key]) return Object.fromEntries(r.dayKeys.map((k) => [k, r.days[k]?.[key] || 0]));
  return null;
}

function topForKey(key, r, liveList) {
  if (CAT[key]) return r.byCatTop[key] || [];
  if (key === 'ent') {
    const m = {};
    for (const c of ENT) mergeTop(m, r.byCatTop[c]);
    return Object.values(m).sort((a, b) => b.secs - a.secs).slice(0, 8);
  }
  if (key === 'prod') {
    const m = {};
    for (const c of PROD) mergeTop(m, r.byCatTop[c]);
    return Object.values(m).sort((a, b) => b.secs - a.secs).slice(0, 8);
  }
  if (key === 'focus') return r.things.slice(0, 8);
  return topBy(liveList, (x) => x.label, 8);
}

function drill(key, r) {
  if (key === 'negative') return `<div class="br-drill"><div><h4>Negative searches · ${r.negCount}</h4>${searchList(r.negative, 'No negative searches in this period.')}</div></div>`;
  if (key === 'positive') return `<div class="br-drill"><div><h4>Positive searches · ${r.posCount}, each counts as ${short(SEARCH_CREDIT)} of productive time</h4>${searchList(r.positive, 'No positive searches in this period.')}</div></div>`;
  if (key === 'checkin') return `<div class="br-drill"><div><h4>Morning check-ins · ${r.checkins.length}, each answered day counts as ${short(CHECKIN_CREDIT)} of productive time</h4>${checkinList(r.checkins, r.achievementNames)}</div></div>`;
  if (key === 'searches') {
    const rest = r.searches.filter((x) => !x.flag && !x.good);
    return `<div class="br-drill"><div><h4>Searches · ${r.otherSearchCount}</h4>${searchList(rest, 'No searches in this period (Google, YouTube, Bing, DuckDuckGo, Tokopedia).')}</div></div>`;
  }
  const list = r.stretches.filter((x) => (FILTERS[key] ? FILTERS[key](x, r) : x.cat === key));
  if (key === 'streak' && r.hasSnaps && !list.length && r.streak) {
    return `<div class="br-drill"><p class="muted small">Longest streak was <b>${short(r.streakSecs)}</b> starting ${esc(when(r.streak.start))} (from a past daily snapshot).</p></div>`;
  }
  const dayVals = perDayValues(key, r);
  const totalForKey = dayVals ? Object.values(dayVals).reduce((s, v) => s + v, 0) : list.reduce((t, x) => t + x.secs, 0);
  if (!totalForKey && !list.length && !(key === 'streak' && r.streakSecs)) {
    return `<div class="br-drill"><p class="muted small">Nothing recorded for this in the period.</p></div>`;
  }
  const color = CAT[key]?.color || '#257de0';
  let left;
  if (key === 'focus') {
    const edges = [['Under 2m', 4], ['2–5m', 3], ['5–10m', 2], ['10–20m', 1], ['20m and more', 0]];
    const tmax = Math.max(1, ...r.focusBuckets);
    left = `<div><h4>Time in stretches of each length</h4>${edges.map(([label, lvl], i) => `<div class="br-dbar"><span class="muted">${label}</span>
      <div class="br-meter"><span style="width:${(r.focusBuckets[i] / tmax * 100).toFixed(1)}%" class="lvl-fill-${lvl}"></span></div><span>${short(r.focusBuckets[i])}</span></div>`).join('')}</div>`;
  } else {
    const perDay = dayVals || Object.fromEntries(r.dayKeys.map((k) => [k, 0]));
    if (!dayVals) {
      for (const x of list) {
        const k = r.hasSnaps ? checkinDayOf(x.start) : dayStart(x.start);
        if (k in perDay) perDay[k] += x.secs;
      }
    }
    const dayMax = Math.max(1, ...Object.values(perDay));
    left = `<div><h4>Per day</h4>${r.dayKeys.map((k) => {
      const secs = perDay[k] || 0;
      const lbl = formatDayKey(k, { weekday: 'short', day: 'numeric', month: 'short' });
      return `<div class="br-dbar"><span class="muted">${esc(lbl)}</span>
        <div class="br-meter"><span style="width:${(secs / dayMax * 100).toFixed(1)}%;background:${color}"></span></div><span>${short(secs)}</span></div>`;
    }).join('')}</div>`;
  }
  const top = topForKey(key, r, list);
  const topMax = top[0]?.secs || 1;
  const recent = [...list].sort((a, b) => b.start - a.start);
  const shown = recent.slice(0, 150);
  const histNote = r.hasSnaps
    ? `<p class="muted small">Showing today's live stretches; past days are from daily snapshots. Open 24 hours for full stretch history.</p>`
    : '';
  return `<div class="br-drill">
    <div class="br-drill-cols">
      ${left}
      <div><h4>Top</h4>${top.length ? top.map((t) => `<div class="br-dbar wide"><span class="v" title="${esc(t.label)}">${esc(t.label)}</span>
        <div class="br-meter"><span style="width:${(t.secs / topMax * 100).toFixed(1)}%;background:${color}"></span></div><span>${short(t.secs)}</span></div>`).join('')
        : '<p class="muted small">No breakdown saved.</p>'}</div>
    </div>
    <div><h4>${r.hasSnaps ? "Today's stretches" : 'History'} · ${list.length} stretch${list.length === 1 ? '' : 'es'}${!r.hasSnaps ? `, ${short(totalForKey)}` : ''}</h4>
      ${histNote}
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

// ---- PC picker
const pickBtn = document.getElementById('device');
const pickList = document.getElementById('deviceList');
const dotOf = (d) => `<span class="dot${d.online ? ' on' : ''}" role="img" aria-label="${d.online ? 'online' : 'offline'}" title="${d.online ? 'online' : 'offline'}"></span>`;
function showDevices(devs) {
  const cur = devs.find((d) => d.id === device);
  document.getElementById('deviceName').textContent = cur ? cur.name : 'No PCs';
  const dot = document.getElementById('deviceDot');
  dot.className = `dot${cur?.online ? ' on' : ''}${cur ? '' : ' hidden'}`;
  dot.title = cur?.online ? 'online' : 'offline';
  pickBtn.disabled = devs.length < 2;
  pickBtn.setAttribute('aria-label', cur ? `PC: ${cur.name}, ${cur.online ? 'online' : 'offline'}` : 'PC');
  pickList.innerHTML = devs.map((d) => `<button type="button" role="option" data-id="${esc(d.id)}" aria-selected="${d.id === device}"${d.id === device ? ' class="on"' : ''}>${dotOf(d)}<span>${esc(d.name)}</span></button>`).join('');
}
function closePick() {
  pickList.classList.add('hidden');
  pickBtn.setAttribute('aria-expanded', 'false');
}
pickBtn.addEventListener('click', () => {
  const open = pickList.classList.toggle('hidden') === false;
  pickBtn.setAttribute('aria-expanded', String(open));
  if (open) (pickList.querySelector('[aria-selected="true"]') || pickList.querySelector('button'))?.focus();
});
pickList.addEventListener('click', (e) => {
  const b = e.target.closest('[data-id]');
  if (!b) return;
  closePick();
  pickBtn.focus();
  if (b.dataset.id === device) return;
  device = b.dataset.id;
  syncPeriod();
  load();
});
pickList.addEventListener('keydown', (e) => {
  const opts = [...pickList.querySelectorAll('[data-id]')];
  const i = opts.indexOf(document.activeElement);
  const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
  if (step) { e.preventDefault(); opts[(i + step + opts.length) % opts.length].focus(); }
});
document.addEventListener('click', (e) => { if (!e.target.closest('.br-pick')) closePick(); });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !pickList.classList.contains('hidden')) { closePick(); pickBtn.focus(); } });
document.getElementById('range').addEventListener('click', (e) => {
  const b = e.target.closest('[data-days]');
  if (!b || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
  e.preventDefault();
  days = Number(b.dataset.days);
  syncPeriod();
  load();
});

lucide.createIcons();
syncPeriod();
load();
