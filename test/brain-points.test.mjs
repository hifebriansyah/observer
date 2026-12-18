import assert from 'node:assert/strict';
import test from 'node:test';
import { brainPointProgress, pcMilestoneProgress } from '../web/rules.js';

const day = (date, activity = {}) => ({
  day: `2026-12-${date}`, total_secs: 0, work_secs: 0, learn_secs: 0, chat_secs: 0, pos_searches: 0, answered: 0,
  ...activity,
});

test('credits one Brain Point per full productive hour and carries the remainder across days', () => {
  const first = day(15, { work_secs: 3599 });
  const second = day(16, { learn_secs: 1801 });
  assert.deepEqual(brainPointProgress(pcMilestoneProgress([first]).productiveSeconds), {
    productivityPoints: 0, minutesTowardNext: 59,
  });
  assert.deepEqual(brainPointProgress(pcMilestoneProgress([first, second]).productiveSeconds), {
    productivityPoints: 1, minutesTowardNext: 30,
  });
});

test('uses daily chat cap, positive search and check-in credit for productivity', () => {
  const result = pcMilestoneProgress([day(15, { chat_secs: 14400, pos_searches: 2, answered: 1 })]);
  assert.deepEqual(brainPointProgress(result.productiveSeconds), { productivityPoints: 3, minutesTowardNext: 16 });
});

test('lists 5 through 50 for all six milestone categories and awards 5 Brain Points per unlock', () => {
  const snapshots = Array.from({ length: 5 }, (_, i) =>
    day(15 + i, { work_secs: 3600, learn_secs: 3600, chat_secs: 3600, pos_searches: 1, answered: 1 }));
  const { groups, medalPoints } = pcMilestoneProgress(snapshots);
  assert.deepEqual(groups.slice(0, 6).map((g) => [g.key, g.items.length, g.items.at(-1).label,
    g.items.filter((m) => m.unlocked_on).map((m) => m.unlocked_on)]), [
    ['productive', 10, '50 Hours Productive', ['2026-12-16', '2026-12-18', '2026-12-19']],
    ['learning', 10, '50 Hours Learning', ['2026-12-19']],
    ['working', 10, '50 Hours Working', ['2026-12-19']],
    ['socialize', 10, '50 Hours Socialize', ['2026-12-19']],
    ['searches', 10, '50 Positive searches', ['2026-12-19']],
    ['checkins', 10, '50 Morning check-ins', ['2026-12-19']],
  ]);
  assert.equal(medalPoints, 40);
});

test('records several milestones on the same day and stops at 50 hours', () => {
  const learning = pcMilestoneProgress([day(15, { learn_secs: 55 * 3600 })]).groups.find((g) => g.key === 'learning');
  assert.deepEqual(learning.items.map((m) => m.unlocked_on), Array(10).fill('2026-12-15'));
});

test('retains saved medals and does not award duplicate Brain Points', () => {
  const first = day(15, { work_secs: 5 * 3600 });
  const { unlocked } = pcMilestoneProgress([first]);
  assert.equal(pcMilestoneProgress([], unlocked).medalPoints, 10);
  assert.equal(pcMilestoneProgress([first], unlocked).medalPoints, 10);
});
