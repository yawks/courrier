import { useMemo } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { AttendeeStatus, CalendarConfig, CalendarEvent } from '../../../shared/types';
import { patchCachedEventRsvp } from '../utils/eventCache';
import { useCalendarEvents, CALENDAR_KEYS } from './useCalendarQueries';
import { calendarSyncCacheKey } from '../utils/calendarSync';

import { exchangeDisplayKey } from '../utils/calendarDisplayCache';

export function useEWSEvents(calendars: CalendarConfig[], onLoaded?: (id: string, events: CalendarEvent[]) => void) {
  const ewsCals = useMemo(() => calendars.filter(c => c.type === 'exchange'), [calendars]);
  const { events, isLoading, errors } = useCalendarEvents(ewsCals, onLoaded);
  const queryClient = useQueryClient();

  return useMemo(() => ({
    events,
    loading: isLoading,
    errors: errors.reduce((acc, err, idx) => {
      if (err) acc[ewsCals[idx]?.id || idx] = err instanceof Error ? err.message : String(err);
      return acc;
    }, {} as Record<string, string>),
    refresh: (calendarId?: string) => queryClient.refetchQueries({
      queryKey: calendarId ? CALENDAR_KEYS.events(calendarId) : CALENDAR_KEYS.all,
      type: 'active',
    }, { cancelRefetch: false }),
  }), [events, isLoading, errors, ewsCals, queryClient]);
}

/** Patch a single EWS event's RSVP status in the IndexedDB cache. */
export function patchEWSCachedRsvp(calId: string, eventId: string, status: AttendeeStatus): Promise<void> {
  return Promise.all([
    patchCachedEventRsvp(exchangeDisplayKey(calId), eventId, status),
    patchCachedEventRsvp(calendarSyncCacheKey('exchange', calId), eventId, status),
  ]).then(() => {});
}
