import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import test from 'node:test';
import { RULES_VERSION } from '../web/rules.js';

const rulesUrl = new URL('../web/rules.js', import.meta.url).href;
const source = readFileSync(new URL('../worker/cc.js', import.meta.url), 'utf8')
  .replace('from "./rules.js"', 'from ' + JSON.stringify(rulesUrl))
  .replace(/^import (\w+) from .*$/gm, 'const $1 = "";');
const { getPcProgress, redeemReward } = await import(
  'data:text/javascript;base64,' + Buffer.from(source + '\nexport { getPcProgress, redeemReward };').toString('base64')
);

test('charges a chosen PC atomically, preserves receipts on retries and retains earned credits', async () => {
  const sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync(new URL('../db/schema.sql', import.meta.url), 'utf8'));
  sqlite.exec("INSERT INTO devices (id, name, first_seen, last_seen) VALUES ('one', 'One', 0, 0), ('two', 'Two', 0, 0)");
  sqlite.prepare(`INSERT INTO daily_snapshots (device, day, rules_version, built_at, total_secs, work_secs, focus_median)
    VALUES ('one', '2020-01-01', ?, 0, 18000, 18000, 1200)`).run(RULES_VERSION);
  // These answers have no daily snapshots. Only distinct answered days count.
  const checkin = sqlite.prepare("INSERT INTO checkins (device, day, ts, status) VALUES ('two', ?, ?, ?)");
  for (let i = 1; i <= 5; i++) checkin.run(`2020-01-0${i}`, i, 'done');
  checkin.run('2020-01-05', 6, 'done');
  checkin.run('2020-01-06', 7, 'skipped');
  const db = {
    prepare(sql) {
      const stmt = sqlite.prepare(sql);
      const statement = (...args) => ({
        all: async () => ({ results: stmt.all(...args) }),
        first: async () => stmt.get(...args),
        run: async () => stmt.run(...args),
        execute() { return /^\s*(SELECT|WITH)/i.test(sql) ? { results: stmt.all(...args) } : stmt.run(...args); },
      });
      return { ...statement(), bind: (...args) => statement(...args) };
    },
    async batch(list) {
      sqlite.exec('BEGIN');
      try {
        const result = list.map((stmt) => stmt.execute());
        sqlite.exec('COMMIT');
        return result;
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
  };
  const read = async (pc) =>
    (await getPcProgress({ DB: db }, new URL(`https://test.invalid/api/reward?device=${pc}`), { email: 'owner@example.test' })).json();
  const redeem = (device, reward, request_id, cost = reward === 'dessert' ? 15 : 10) =>
    redeemReward({ DB: db }, { device, reward, request_id, cost });

  const original = await read('one');
  assert.deepEqual([original.points, original.productivityPoints, original.medalPoints], [20, 5, 15]);
  const other = await read('two');
  assert.deepEqual([other.points, other.productivityPoints, other.medalPoints, other.minutesTowardNext], [6, 1, 5, 15]);
  assert.equal((await redeem('one', 'dessert', crypto.randomUUID(), 12)).status, 409);
  const requests = [crypto.randomUUID(), crypto.randomUUID()];
  const results = await Promise.all(requests.map((id) => redeem('one', 'dessert', id)));
  assert.deepEqual(results.map((r) => r.status).sort(), [200, 409]);

  const paid = requests[results.findIndex((r) => r.ok)];
  assert.equal((await redeem('one', 'dessert', paid)).status, 200);
  assert.equal((await redeem('one', 'drink', paid)).status, 409);
  assert.equal((await redeem('one', 'drink', crypto.randomUUID())).status, 409);
  assert.equal((await redeem('two', 'drink', crypto.randomUUID())).status, 409);

  sqlite.exec("DELETE FROM daily_snapshots WHERE device = 'one'");
  const after = await read('one');
  assert.deepEqual([after.points, after.spent, after.history.length, after.history[0].label], [5, 15, 1, 'Dessert']);
  assert.equal((await read('two')).points, 6);
  sqlite.close();
});
