import assert from 'node:assert/strict';
import test from 'node:test';
import { ROT_MEDALS, rotAchievements, rotMedalUnlocks } from '../web/rules.js';

const day = (date, activity = {}) => ({
  day: `2026-12-${date}`,
  total_secs: 3600,
  video_secs: 0, rot_secs: 0, games_secs: 0, social_secs: 0,
  work_secs: 0, learn_secs: 0, chat_secs: 0,
  pos_searches: 0, neg_searches: 0, bedtime_secs: 0, focus_median: 1200,
  ...activity,
});

test('uses the rot score to reward a five-point improvement and suggest a next target', () => {
  const result = rotAchievements([day(15), day(16, { games_secs: 3600 }), day(17, { games_secs: 2700 })], new Set());
  assert.deepEqual(result, {
    score: 15,
    earned: ['Five points better', 'Under 20 points'],
    goal: 'Aim to stay under 20 rot points today.',
  });
});

test('counts check-in credit once per completed day', () => {
  const snaps = [day(15), day(16), day(17, { work_secs: 900, games_secs: 3600 })];
  assert.equal(rotAchievements(snaps, new Set()).score, 20);
  assert.equal(rotAchievements(snaps, new Set(['2026-12-17'])).score, 15);
});

test('rewards three consecutive low-score days', () => {
  assert.deepEqual(rotAchievements([day(15), day(16), day(17)], new Set()).earned, [
    'Under 20 points', 'Three days under 20 points',
  ]);
});

test('partial and missing days earn no award and interrupt comparisons', () => {
  const partial = day(16, { total_secs: 1799 });
  assert.equal(rotAchievements([day(15), day(16), day(17, { total_secs: 0 })], new Set()), null);
  assert.deepEqual(rotAchievements([day(15), partial, day(17)], new Set()).earned, ['Under 20 points']);
  assert.deepEqual(rotAchievements([day(14), day(15), day(17)], new Set()).earned, ['Under 20 points']);
});

test('suggests a reachable improvement after a higher score', () => {
  assert.equal(rotAchievements([day(17, { games_secs: 3600 })], new Set()).goal, 'Aim for 15 rot points or less today.');
});

test('every earnable medal has an entry with instructions in the catalogue', () => {
  const improved = rotAchievements([day(16, { games_secs: 3600 }), day(17)], new Set());
  const streak = rotAchievements([day(15), day(16), day(17)], new Set());
  const describedMedals = Object.values(ROT_MEDALS).filter((medal) => medal.description.trim());
  assert.deepEqual(describedMedals.map((medal) => medal.label), [...new Set([...improved.earned, ...streak.earned])]);
});

test('medals retain their first unlock date after repeat awards and a higher score', () => {
  const snapshots = [
    day(13, { games_secs: 3600 }), day(14), day(15), day(16), day(17),
    day(18, { games_secs: 3600 }),
  ];
  assert.deepEqual(rotMedalUnlocks(snapshots, new Set()), {
    'Five points better': '2026-12-14',
    'Under 20 points': '2026-12-14',
    'Three days under 20 points': '2026-12-16',
  });
});
