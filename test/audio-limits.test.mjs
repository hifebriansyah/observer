import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const rulesUrl = new URL('../web/rules.js', import.meta.url).href;
const source = readFileSync(new URL('../worker/cc.js', import.meta.url), 'utf8')
  .replace('from "./rules.js"', 'from ' + JSON.stringify(rulesUrl))
  .replace(/^import (\w+) from .*$/gm, 'const $1 = "";');
const { normalizeLimits, saveLimits, syncV2, voiceSetting } = await import(
  'data:text/javascript;base64,' + Buffer.from(source + '\nexport { normalizeLimits, saveLimits, syncV2, voiceSetting };').toString('base64')
);

test('leaves audio alerts off for existing settings and bounds audio to 0–100%', () => {
  assert.deepEqual([undefined, -1, 0, 89.9, 150].map((limit) =>
    normalizeLimits({ audio: { limit, lock: true } }).audio),
  [0, 0, 0, 90, 100].map((limit) => ({ limit, lock: false })));
});

test('saves an audio threshold alongside the other limits', async () => {
  let saved;
  const DB = { prepare: () => ({ bind: (value) => ({ async run() { saved = JSON.parse(value); } }) }) };
  const response = await saveLimits({ DB }, { limits: { audio: { limit: 90 }, games: { limit: 45 } } });
  assert.deepEqual((await response.json()).limits, saved);
  assert.deepEqual([saved.audio.limit, saved.games.limit], [90, 45]);
});

test('defaults to four loud frames and supports a bounded custom threshold', () => {
  assert.deepEqual([undefined, 0, 8, 150].map((limit) => normalizeLimits({ scream_frames: { limit } }).scream_frames.limit),
    [4, 1, 8, 100]);
});

test('preserves the saved microphone loudness threshold', () => {
  assert.deepEqual([undefined, -50, -120, 6].map((limit) =>
    normalizeLimits({ scream_db: { limit } }).scream_db.limit),
  [-18, -50, -70, 0]);
});

test('the next light sync receives Debug, On and Off mode changes', async () => {
  let device;
  const DB = {
    prepare(sql) {
      return { bind(on, debug) {
        return { sql, async run() {
          assert.match(sql, /^UPDATE devices SET voice_detect/);
          device = { voice_detect: on, voice_debug: debug };
          return { meta: { changes: 1 } };
        } };
      } };
    },
    async batch(stmts) {
      return stmts.map(({ sql }) => {
        if (sql.startsWith('SELECT act_id, act_seen, voice_detect, voice_debug')) return { results: [device] };
        assert.match(sql, /^SELECT id, action, arg FROM commands/);
        return { results: [] };
      });
    },
  };
  for (const [mode, on, debug] of [['debug', true, true], ['on', true, false], ['off', false, false]]) {
    await voiceSetting({ DB }, { device: 'example-pc', mode });
    const reply = await (await syncV2({ DB }, {}, {}, 'example-pc', 100, '')).json();
    assert.deepEqual([reply.voice_detect, reply.voice_debug, reply.voice_debug_at > 0], [on, debug, debug]);
  }
});
