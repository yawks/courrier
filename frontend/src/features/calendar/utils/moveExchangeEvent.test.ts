// @vitest-environment jsdom
import { expect, it, vi } from 'vitest';
import type { CalendarEvent } from '../../../shared/types';
import { moveExchangeEvent } from './moveExchangeEvent';

const original: CalendarEvent = { id: 'cal::id', calendarId: 'cal', title: 'Planning', sourceId: 'id|old',
  start: '2026-11-24T09:00:00Z', end: '2026-11-24T10:00:00Z', category: 'time', isAllday: false };
const desired = { ...original, start: '2026-11-24T11:00:00Z', end: '2026-11-24T12:00:00Z' };
const latest = { ...original, sourceId: 'id|fresh', start: '2026-11-24T10:00:00+01:00' };

it('uses the current version when the original slot is still available on the item', async () => {
  const write = vi.fn();
  await moveExchangeEvent(original, desired, false, async () => [latest], write);
  expect(write.mock.calls).toEqual([['fresh']]);
});

it('never overwrites a competing move or applies a stale series edit', async () => {
  const write = vi.fn();
  await expect(moveExchangeEvent(original, desired, false, async () => [{ ...latest, end: desired.end }], write)).rejects.toThrow();
  await expect(moveExchangeEvent(original, desired, true, async () => [latest], write)).rejects.toThrow();
  expect(write).not.toHaveBeenCalled();
});

it('recognizes an already committed move after an uncertain response without sending it twice', async () => {
  const read = vi.fn().mockResolvedValueOnce([latest]).mockResolvedValueOnce([desired]);
  const write = vi.fn().mockRejectedValue(new Error('network'));
  await moveExchangeEvent(original, desired, false, read, write);
  expect(write).toHaveBeenCalledTimes(1);
  await moveExchangeEvent(original, desired, false, async () => [desired], write);
  expect(write).toHaveBeenCalledTimes(1);
});
