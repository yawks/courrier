import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useState } from 'react';

import { RecipientEntry } from '../components/RecipientInput';
import type { MailProvider } from '../providers/MailProvider';
import { isValidEmail } from '../utils';
import { useCalendars } from '../../calendar/store/CalendarStore';
import { cachedCalendarEvents } from '../../calendar/utils/calendarDisplayCache';
import { waitForContactWork } from '../utils/contactWork';
import { recordContactObservations, searchContactIndex, usableContactName, type ContactObservation } from '../utils/contactIndex';

/**
 * Returns a deduplicated, frequency-sorted list of contacts from:
 * 1. Calendar event attendees (all providers)
 * 2. Mail contacts accumulated while browsing threads (passed as `mailContacts`)
 */
export function useContactSuggestions(
  mailContacts: RecipientEntry[]
): RecipientEntry[] {
  const { calendars } = useCalendars();

  const queryClient = useQueryClient();
  type Frequency = { name?: string; count: number; source: RecipientEntry['source'] };
  const [calendarContacts, setCalendarContacts] = useState<Map<string, Frequency>>(() => new Map());
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const run = async () => {
      const freq = new Map<string, Frequency>();
      let inserted = 0;
      const cutoff = Math.floor(Date.now() / 1000) - 365 * 86_400;
      // Mail consumes the last calendar display snapshot. Opening Mail must
      // not start a nine-year provider sync just to suggest recipients.
      for (const cal of calendars) {
        await waitForContactWork(signal);
        const events = await cachedCalendarEvents(cal);
        const account = cal.exchangeAccountId ?? cal.googleAccountId;
        const owner = cal.ownerEmail?.toLowerCase();
        for (let start = 0; start < events.length; start += 64) {
          await waitForContactWork(signal);
          const observations: ContactObservation[] = [];
          for (const event of events.slice(start, start + 64)) {
            const occurredAt = Math.floor(Date.parse(event.start) / 1000);
            for (const attendee of event.attendees ?? []) {
              if (!attendee.email || !isValidEmail(attendee.email)) continue;
              const email = attendee.email.toLowerCase();
              const entry = freq.get(email) ?? { count: 0, source: 'calendar' };
              entry.count++;
              entry.name ??= usableContactName(attendee.name, email);
              freq.set(email, entry);
              if (account && email !== owner && occurredAt >= cutoff) observations.push({
                email, displayName: attendee.name, kind: 'event', occurredAt,
                eventId: `event:${event.calendarId}:${event.sourceId ?? event.id}:${occurredAt}`,
              });
            }
          }
          if (account && observations.length) inserted += await recordContactObservations(account, observations, signal);
          await new Promise(resolve => setTimeout(resolve, 0));
        }
      }
      if (signal.aborted) return;
      setCalendarContacts(freq);
      if (inserted) {
        void queryClient.invalidateQueries({ queryKey: ['contact-index'] });
        void queryClient.invalidateQueries({ queryKey: ['contact-index-search'] });
      }
    };
    void run().catch(error => { if (!signal.aborted) console.error('[contact-index] unable to record event attendees', error); });
    return () => controller.abort();
  }, [calendars, queryClient]);

  return useMemo(() => {
    const freq = new Map(calendarContacts);

    // 2. Mail contacts — add those not already present, with count 0
    for (const c of mailContacts) {
      if (!isValidEmail(c.email)) continue;
      const key = c.email.toLowerCase();
      const existing = freq.get(key);
      if (existing) {
        // A direct mail relationship is more useful provenance than merely
        // co-attending a calendar event.
        freq.set(key, { ...existing, count: existing.count + 1, name: existing.name ?? c.name, source: 'mail' });
      } else {
        freq.set(key, { name: c.name, count: 1, source: 'mail' });
      }
    }

    return Array.from(freq.entries())
      .sort((a, b) => b[1].count - a[1].count)
      .map(([email, { name, source }]) => ({ email, name, source }));
  }, [calendarContacts, mailContacts]);
}

/**
 * Searches contacts from the given provider for the given query string.
 * Results are cached by React Query; returns [] while loading or if unsupported.
 */
export function useProviderContactSearch(
  query: string,
  provider: MailProvider | null | undefined
): RecipientEntry[] {
  const trimmed = query.trim();
  const { data: providerData } = useQuery({
    queryKey: ['contact-search', provider?.accountId, trimmed],
    queryFn: () => provider!.searchContacts!(trimmed, 10),
    enabled: trimmed.length >= 1 && !!provider?.searchContacts,
    staleTime: 60 * 1000,
    placeholderData: [],
  });
  const { data: indexedData } = useQuery({
    queryKey: ['contact-index-search', provider?.accountId, trimmed],
    queryFn: () => searchContactIndex([provider!.accountId], trimmed, 20),
    enabled: trimmed.length >= 1 && !!provider?.accountId,
    staleTime: 30 * 1000,
    placeholderData: [],
  });
  return useMemo(() => {
    const merged = new Map<string, RecipientEntry>();
    // The local relevance index covers regular correspondents who are absent from
    // the provider's explicit address book or corporate directory.
    for (const contact of indexedData ?? []) {
      merged.set(contact.email.toLowerCase(), { email: contact.email, name: contact.name, source: 'mail' });
    }
    for (const contact of providerData ?? []) {
      const key = contact.email.toLowerCase();
      const local = merged.get(key);
      merged.set(key, {
        email: contact.email,
        name: usableContactName(contact.name, contact.email) ?? local?.name,
        source: contact.source,
      });
    }
    return [...merged.values()];
  }, [indexedData, providerData]);
}
