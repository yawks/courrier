import { expect, it } from 'vitest';
import { periodChoices, shiftPeriod, statsPeriods } from './statsPeriods';
import { calculateTagInsights } from './tagInsights';
import type { CalendarEvent } from '../../../shared/types';

it('lists week 53 under its ISO year and navigates to week 1', () => {
  const { start } = statsPeriods(new Date(2027, 0, 1), 'week');
  const options = periodChoices(start, 'week');
  expect(options.year).toBe(2026);
  expect(options.starts[52]).toEqual(start);
  const next = shiftPeriod(start, 'week', 1);
  expect(periodChoices(next, 'week').starts[0]).toEqual(next);
});

it('aligns Q4 to October and moves directly into Q1 of the next year', () => {
  const { start, end, buckets } = statsPeriods(new Date(2026, 11, 31), 'quarter');
  expect(periodChoices(start, 'quarter').starts.map(d => d.getMonth())).toEqual([0, 3, 6, 9]);
  expect(buckets.map(b => b.start.getMonth())).toEqual([9, 10, 11]);
  expect(end).toEqual(new Date(2027, 0, 1));
  expect(shiftPeriod(start, 'quarter', 1)).toEqual(end);
});

it('clips partial weeks at month boundaries and splits overnight overlaps without duplicating time', () => {
  const range = statsPeriods(new Date(2026, 10, 18), 'month');
  expect(range.buckets.map(b => b.start.getDate())).toEqual([1, 2, 9, 16, 23, 30]);
  expect(range.end).toEqual(new Date(2026, 11, 1));
  const events = [22, 23].map(hour => ({
    start: new Date(2026, 10, 1, hour).toISOString(),
    end: new Date(2026, 10, 2, 2).toISOString(),
  } as CalendarEvent));
  const stats = calculateTagInsights(events, {}, [], range);
  expect(stats.eventCount).toBe(2);
  expect(range.buckets.map(b => calculateTagInsights(events, {}, [], b).totalMs / 3600000))
    .toEqual([2, 2, 0, 0, 0, 0]);
});

it('handles a week spanning two years and leap-year February', () => {
  const week = statsPeriods(new Date(2027, 0, 1), 'week');
  expect(week.start).toEqual(new Date(2026, 11, 28));
  expect(week.end).toEqual(new Date(2027, 0, 4));
  expect(week.buckets).toHaveLength(7);
  const year = statsPeriods(new Date(2024, 1, 29), 'year');
  expect(year.buckets).toHaveLength(12);
  expect(year.buckets[1].end).toEqual(new Date(2024, 2, 1));
});
