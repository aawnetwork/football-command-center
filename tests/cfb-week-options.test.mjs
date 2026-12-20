import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { cfbRegularWeekOptions } from '../app/lib/cfb-week-options.ts';

const page = await readFile(new URL('../app/cfb/page.tsx', import.meta.url), 'utf8');
const regularWeeks = Array.from({ length: 15 }, (_, week) => week);

test('the Games and Performances selectors retain Weeks 0-14 when ESPN reports Week 1', () => {
  assert.deepEqual(cfbRegularWeekOptions(1, true), regularWeeks);
  assert.deepEqual(cfbRegularWeekOptions(null, true), regularWeeks);
});

test('weekly player Stats exposes Weeks 0-14 and team Stats exposes Weeks 1-14', () => {
  assert.deepEqual(cfbRegularWeekOptions(1, false), regularWeeks.slice(1));
  assert.deepEqual(cfbRegularWeekOptions(14, false), regularWeeks.slice(1));
});

test('the selector extends if a verified current regular week exceeds the known 2026 range', () => {
  assert.deepEqual(cfbRegularWeekOptions(16, true), Array.from({ length: 17 }, (_, week) => week));
});

test('all three CFB week selectors use the shared full-season options', () => {
  assert.equal(page.split('cfbRegularWeekOptions(').length - 1, 3);
  assert.ok(page.includes('cfbRegularWeekOptions(currentWeek, true)'));
  assert.ok(page.includes('cfbRegularWeekOptions(teamWeekly ? Math.max('));
});
