import { createContext, ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { App } from '@capacitor/app';
import { platform } from '../../../shared/platform';
import type { CalendarConfig, CalendarEvent } from '../../../shared/types';
import type { NativeCalendarSnapshot } from '../../../shared/platform';
import { useCalendars } from './CalendarStore';
import { androidCalendarDescription } from '../utils/androidCalendarDescription';
import { useGoogleEvents } from '../hooks/useGoogleEvents';
import { useEWSEvents } from '../hooks/useEWSEvents';
import { useICSEvents } from '../hooks/useICSEvents';
import { useNextcloudEvents } from '../hooks/useNextcloudEvents';

const KEY = 'courrier-android-calendars-v1';
function loadSelection(): string[] {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(KEY) ?? '[]');
    return Array.isArray(value) ? value.filter((id): id is string => typeof id === 'string') : [];
  } catch { return []; }
}

function androidEventLocation(event: CalendarEvent, plainDescription?: string): string | undefined {
  const meetingLink = /https:\/\/teams\.(?:microsoft\.com|live\.com|cloud\.microsoft)\/(?:l\/meetup-join\/|meet\/)[^\s<>"']+/i;
  const location = event.location ?? '';
  if (meetingLink.test(location)) return location;
  // The plain-text projection already contains link destinations and decoded entities.
  const candidates = [event.meetUrl ?? '', plainDescription ?? '', event.description ?? ''];
  const link = candidates.map(value => value.match(meetingLink)?.[0].replace(/[),.;!]+$/, '')).find(Boolean);
  return link ? [location.trim(), link].filter(Boolean).join(' — ') : event.location;
}

type MirrorEvent = NonNullable<NativeCalendarSnapshot['events']>[number];
type MirrorSource = Omit<NativeCalendarSnapshot, 'events'> & { rows?: CalendarEvent[] };

function mirrorSources(calendars: CalendarConfig[], selected: string[], snapshots: Record<string, CalendarEvent[]>, failed: Set<string>): MirrorSource[] {
  return calendars.filter(cal => selected.includes(cal.id)).map(({ id, name, color, ownerEmail }) =>
    ({ id, name, color, ownerEmail, rows: failed.has(id) ? undefined : snapshots[id] }));
}

function projectEvent(event: CalendarEvent, ownerEmail?: string): MirrorEvent {
  const { id, title, start, end, isAllday, attendees, selfRsvpStatus } = event;
  const description = androidCalendarDescription(event.description);
  return { id, title, start, end, isAllday, attendees, description, location: androidEventLocation(event, description),
    selfRsvpStatus: selfRsvpStatus ?? attendees?.find(attendee => ownerEmail && attendee.email.toLowerCase() === ownerEmail.toLowerCase())?.status };
}

type EventCache = WeakMap<CalendarEvent, { owner?: string; projected: MirrorEvent }>;
function* projectSnapshots(sources: MirrorSource[], previous: MirrorSource[], cache: EventCache) {
  const result: NativeCalendarSnapshot[] = [];
  for (const { rows, ...meta } of sources) {
    const old = previous.find(source => source.id === meta.id);
    // The native mirror needs every selected calendar ID, but omitted events
    // preserve existing rows. [] explicitly clears a successfully loaded calendar.
    const events = rows && (old?.rows !== rows || old.ownerEmail !== meta.ownerEmail) ? [] as MirrorEvent[] : undefined;
    if (events && rows) {
      for (const event of rows) {
        if (!event.isCancelled) {
          let hit = cache.get(event);
          if (!hit || hit.owner !== meta.ownerEmail) {
            hit = { owner: meta.ownerEmail, projected: projectEvent(event, meta.ownerEmail) };
            cache.set(event, hit);
          }
          events.push(hit.projected);
        }
        yield;
      }
    }
    result.push({ ...meta, events });
  }
  return result;
}

export function calendarSnapshots(calendars: CalendarConfig[], selected: string[], snapshots: Record<string, CalendarEvent[]>, errors: Record<string, string>) {
  const work = projectSnapshots(mirrorSources(calendars, selected, snapshots, new Set(Object.keys(errors).filter(id => errors[id]))), [], new WeakMap());
  let step = work.next();
  while (!step.done) step = work.next();
  return step.value;
}

async function prepareSnapshots(sources: MirrorSource[], previous: MirrorSource[], obsolete: () => boolean, cache: EventCache) {
  const work = projectSnapshots(sources, previous, cache);
  let sliceStart = performance.now();
  for (;;) {
    const step = work.next();
    if (step.done) return step.value;
    if (performance.now() - sliceStart >= 8) {
      await new Promise(resolve => setTimeout(resolve, 0));
      if (obsolete()) return null;
      sliceStart = performance.now();
    }
  }
}

function useAndroidCalendarData() {
  const { calendars } = useCalendars();
  const [selected, setSelected] = useState(loadSelection);
  const [snapshots, setSnapshots] = useState<Record<string, CalendarEvent[]>>({});
  const [state, setState] = useState<'idle' | 'syncing' | 'success' | 'error'>('idle');
  const [retry, setRetry] = useState(0);
  const onLoaded = useCallback((id: string, events: CalendarEvent[]) => {
    setSnapshots(previous => previous[id] === events ? previous : { ...previous, [id]: events });
  }, []);
  const google = useGoogleEvents(calendars, onLoaded);
  const ews = useEWSEvents(calendars, onLoaded);
  const ics = useICSEvents(calendars, onLoaded);
  const nextcloud = useNextcloudEvents(calendars, onLoaded);
  const errors = useMemo(() => ({ ...google.errors, ...ews.errors, ...ics.errors, ...nextcloud.errors }), [google.errors, ews.errors, ics.errors, nextcloud.errors]);
  const refresh = useCallback(async () => {
    await Promise.all([google.refresh(), ews.refresh(), ics.refresh(), nextcloud.refresh()]);
    setRetry(value => value + 1);
  }, [google.refresh, ews.refresh, ics.refresh, nextcloud.refresh]);
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const hasSelection = selected.some(id => calendars.some(cal => cal.id === id));
  useEffect(() => {
    if (!hasSelection) return;
    const timer = window.setInterval(() => void refreshRef.current().catch(() => setState('error')), 30 * 60 * 1000);
    const listener = App.addListener('appStateChange', ({ isActive }) => {
      if (isActive) void refreshRef.current().catch(() => setState('error'));
    });
    return () => { window.clearInterval(timer); void listener.then(handle => handle.remove()); };
  }, [hasSelection]);

  const failed = JSON.stringify(selected.filter(id => errors[id]));
  const sources = useMemo(() => mirrorSources(calendars, selected, snapshots, new Set(JSON.parse(failed))), [calendars, selected, snapshots, failed]);
  const published = useRef<{ sources: MirrorSource[]; retry: number }>();
  const cache = useRef<EventCache>(new WeakMap());
  const queue = useRef(Promise.resolve());
  useEffect(() => {
    let active = true;
    queue.current = queue.current.then(async () => {
      if (!active) return;
      const last = published.current;
      if (last?.retry === retry && sources.length === last.sources.length && sources.every((s, i) => {
        const p = last.sources[i];
        return s.id === p.id && s.name === p.name && s.color === p.color && s.ownerEmail === p.ownerEmail && s.rows === p.rows;
      })) { setState('success'); return; }
      setState('syncing');
      const payload = await prepareSnapshots(sources, last?.sources ?? [], () => !active, cache.current);
      if (!active || !payload) return;
      await platform.publishCalendars!(payload);
      published.current = { sources, retry };
      if (active) setState('success');
    }).catch(() => { published.current = undefined; if (active) setState('error'); });
    return () => { active = false; };
  }, [sources, retry]);

  const saveSelection = async (ids: string[]) => {
    if (!await platform.requestCalendarPermission!()) throw new Error('calendar_permission_denied');
    localStorage.setItem(KEY, JSON.stringify(ids));
    setSelected(ids);
    await refresh();
  };
  return { selected, saveSelection, state, refresh, google, ews, ics, nextcloud, errors };
}
const AndroidCalendarContext = createContext<ReturnType<typeof useAndroidCalendarData> | null>(null);
function NativeProvider({ children }: { children: ReactNode }) {
  const value = useAndroidCalendarData();
  return <AndroidCalendarContext.Provider value={value}>{children}</AndroidCalendarContext.Provider>;
}
export function AndroidCalendarProvider({ children }: { children: ReactNode }) {
  return platform.isNativeAndroid && import.meta.env.VITE_DEMO_MODE !== 'true' ? <NativeProvider>{children}</NativeProvider> : <>{children}</>;
}
export const useAndroidCalendars = () => useContext(AndroidCalendarContext);
