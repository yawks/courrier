import type { CalendarConfig, CalendarEvent } from '../../../shared/types';
import { cacheGetStale } from './eventCache';

// Display snapshots (unlike incremental sync state) also cover read-only calendars.
export const googleDisplayKey = (id: string) => `google-events:g1:${id}`;
export const exchangeDisplayKey = (id: string) => `ews-events:ews1:${id}`;
export const nextcloudDisplayKey = (id: string) => `nextcloud-events:v4:${id}`;
export const icsDisplayKey = (id: string, owner?: string) => `ics-events:v3:${id}:${owner ?? ''}`;

export async function cachedCalendarEvents(cal: CalendarConfig): Promise<CalendarEvent[]> {
  if (cal.type === 'nextcloud') {
    return (await cacheGetStale<{ events: CalendarEvent[] }>(nextcloudDisplayKey(cal.id)))?.events ?? [];
  }
  const key = cal.type === 'exchange' ? exchangeDisplayKey(cal.id)
    : cal.type === 'google' ? googleDisplayKey(cal.id) : icsDisplayKey(cal.id, cal.ownerEmail);
  return await cacheGetStale<CalendarEvent[]>(key) ?? [];
}
