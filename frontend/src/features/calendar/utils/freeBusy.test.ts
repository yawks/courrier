import { describe, expect, it, vi, afterEach } from 'vitest';
import { availabilitySegments, calendarFreeBusy } from './freeBusy';
import { queryAttendeeFreeBusy } from './googleCalendarApi';
import { queryEWSFreeBusy } from './ewsApi';
import { exchangeCalendarApi } from '../../../shared/api/exchangeCalendarApi';
import type { CalendarEvent } from '../../../shared/types';

vi.mock('../../../shared/api/exchangeCalendarApi', () => ({ exchangeCalendarApi: { freeBusy: vi.fn() } }));
const start = new Date('2026-11-19T07:00:00Z');
const end = new Date('2026-11-19T21:00:00Z');
const event = (extra: Partial<CalendarEvent> = {}): CalendarEvent => ({
  id: 'event', calendarId: 'calendar', title: 'Planning', category: 'time',
  start: '2026-11-19T09:00:00Z', end: '2026-11-19T10:00:00Z', isAllday: false, ...extra,
});
afterEach(() => { vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('calendarFreeBusy (all synchronized providers)', () => {
  it('ignores ordinary all-day events but retains Google and Exchange out-of-office', () => {
    expect(calendarFreeBusy([
      event({ isAllday: true }), event({ isAllday: true, eventType: 'outOfOffice' }),
      event({ isAllday: true, availability: 'OOF' }),
    ], start, end).busy).toHaveLength(2);
  });
  it.each<Partial<CalendarEvent>>([
    { isTask: true }, { isCancelled: true }, { isDeclined: true }, { availability: 'Free' },
    { availability: 'transparent' }, { availability: 'TRANSPARENT' },
    { eventType: 'workingLocation' }, { start: 'invalid' },
  ])('excludes non-blocking events %j', extra => {
    expect(calendarFreeBusy([event(extra)], start, end).busy).toEqual([]);
  });
  it('retains titles and distinguishes tentative and pending responses', () => {
    const result = calendarFreeBusy([event(), event({ isUnaccepted: true }), event({ selfRsvpStatus: 'TENTATIVE' })], start, end);
    expect(result.busy[0].title).toBe('Planning');
    expect(result.tentative).toHaveLength(2);
    expect(calendarFreeBusy([event()], start, end, 'event').busy).toEqual([]);
  });
  it('partitions overlapping events without stacked colors and keeps every title', () => {
    const busy = { start: new Date('2026-11-19T09:00:00Z'), end: new Date('2026-11-19T11:00:00Z'), title: 'Busy' };
    const maybe = { start: new Date('2026-11-19T10:00:00Z'), end: new Date('2026-11-19T12:00:00Z'), title: 'Maybe' };
    const segments = availabilitySegments([busy, busy], [maybe], start, end);
    expect(segments.map(s => s.state)).toEqual(['busy', 'busy', 'tentative']);
    expect(segments[1].slots).toEqual([busy, busy, maybe]);
  });
});

it('loads paginated Google details, filters all-day events and uses the attendee RSVP rather than viewer RSVP', async () => {
  const fetch = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ items: [
      { id: 'day', start: { date: '2026-11-19' }, end: { date: '2026-11-20' } },
      { id: 'oof', summary: 'Holiday', eventType: 'outOfOffice', start: { date: '2026-11-19' }, end: { date: '2026-11-20' } },
    ], nextPageToken: 'page2' })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ items: [
      { id: 'meeting', summary: 'Meeting', start: { dateTime: event().start }, end: { dateTime: event().end },
        attendees: [{ email: 'viewer', self: true, responseStatus: 'declined' }, { email: 'person', responseStatus: 'tentative' }] },
    ] })));
  vi.stubGlobal('fetch', fetch);
  const result = (await queryAttendeeFreeBusy('token', ['person'], start, end)).person;
  expect(result.busy).toHaveLength(1);
  expect(result.busy[0].title).toBe('Holiday');
  expect(result.tentative?.[0].title).toBe('Meeting');
  expect(fetch.mock.calls[1][0]).toContain('pageToken=page2');
});

it('falls back to opaque Google free/busy without inventing titles or marking denied calendars free', async () => {
  vi.stubGlobal('fetch', vi.fn()
    .mockResolvedValueOnce(new Response('', { status: 403 }))
    .mockResolvedValueOnce(new Response(JSON.stringify({ calendars: { person: { busy: [{ start: event().start, end: event().end }] } } })))
    .mockResolvedValueOnce(new Response('', { status: 403 }))
    .mockResolvedValueOnce(new Response('', { status: 403 })));
  const result = (await queryAttendeeFreeBusy('token', ['person'], start, end)).person;
  expect(result.busy[0].title).toBeUndefined();
  expect((await queryAttendeeFreeBusy('token', ['denied'], start, end)).denied.unavailable).toBe(true);
});

it('preserves EWS titles, OOF and tentative states and marks missing responses unavailable', async () => {
  vi.mocked(exchangeCalendarApi.freeBusy).mockResolvedValue({ person: [
    { start: event().start, end: event().end, busy_type: 'OOF', subject: 'Holiday' },
    { start: event().start, end: event().end, busy_type: 'Tentative', subject: 'Maybe' },
  ] });
  const result = await queryEWSFreeBusy('token', ['person', 'missing'], start, end);
  expect(result.person.busy[0].title).toBe('Holiday');
  expect(result.person.tentative?.[0].title).toBe('Maybe');
  expect(result.missing.unavailable).toBe(true);
});
