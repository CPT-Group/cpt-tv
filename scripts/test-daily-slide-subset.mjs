// Unit tests for src/utils/dailySlideSubset.ts.
// Run: node --experimental-strip-types --test scripts/test-daily-slide-subset.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';

import { DAILY_SLIDE_COUNT, localDayKey, pickDailySlides } from '../src/utils/dailySlideSubset.ts';

const slides = Array.from({ length: 95 }, (_, i) => `/backgrounds/x/${i}.jpg`);

test('same screen and day give the same list', () => {
  assert.deepEqual(pickDailySlides(slides, 'julie', '2026-12-08', 24), pickDailySlides(slides, 'julie', '2026-12-08', 24));
});

test('returns count distinct slides drawn from the input', () => {
  const picked = pickDailySlides(slides, 'conference-room', '2026-12-08', 24);
  assert.equal(picked.length, 24);
  assert.equal(new Set(picked).size, 24);
  for (const slide of picked) assert.ok(slides.includes(slide));
});

test('the next day gives a different list', () => {
  assert.notDeepEqual(pickDailySlides(slides, 'julie', '2026-12-08', 24), pickDailySlides(slides, 'julie', '2026-12-09', 24));
});

test('different screens on the same day get different lists', () => {
  assert.notDeepEqual(pickDailySlides(slides, 'julie', '2026-12-08', 24), pickDailySlides(slides, 'jackie', '2026-12-08', 24));
});

test('over 30 days every slide gets shown', () => {
  const seen = new Set();
  for (let d = 1; d <= 30; d += 1) {
    for (const slide of pickDailySlides(slides, 'conference-room', `2026-11-${String(d).padStart(2, '0')}`, 24)) seen.add(slide);
  }
  assert.equal(seen.size, slides.length);
});

test('fewer slides than count returns all of them, shuffled', () => {
  const few = slides.slice(0, 5);
  const picked = pickDailySlides(few, 'jackie', '2026-12-08', DAILY_SLIDE_COUNT);
  assert.equal(picked.length, 5);
  assert.deepEqual([...picked].sort(), [...few].sort());
});

test('empty input and non-positive count give an empty list', () => {
  assert.deepEqual(pickDailySlides([], 'julie', '2026-12-08', 24), []);
  assert.deepEqual(pickDailySlides(slides, 'julie', '2026-12-08', 0), []);
});

test('localDayKey uses the local calendar date', () => {
  assert.equal(localDayKey(new Date(2026, 0, 5, 23, 59)), '2026-01-05');
  assert.equal(localDayKey(new Date(2026, 11, 31, 0, 0)), '2026-12-31');
});
