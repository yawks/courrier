import { useEffect, useMemo, useSyncExternalStore, type Dispatch, type SetStateAction, type MutableRefObject } from 'react';
import type { AttendeeStatus, CalendarConfig, CalendarEvent } from '../../../shared/types';

type Reply = { event: CalendarEvent; status: AttendeeStatus; operation: string };
let pending: readonly Reply[] = [];
const listeners = new Set<() => void>();
const committed = new Set<(reply: Reply) => void>();
const subscribe = (notify: () => void) => {
  listeners.add(notify);
  return () => { listeners.delete(notify); };
};
const snapshot = () => pending;
const same = (a: CalendarEvent, b: CalendarEvent) => a.calendarId === b.calendarId && a.id === b.id;

export function applyInvitationReply(event: CalendarEvent, reply: Pick<Reply, 'event' | 'status'>): CalendarEvent {
  return same(event, reply.event) ? {
    ...event, selfRsvpStatus: reply.status, isDeclined: reply.status === 'DECLINED',
    isUnaccepted: reply.status !== 'ACCEPTED',
  } : event;
}

function start(reply: Reply) {
  pending = [...pending.filter(previous => !same(previous.event, reply.event)), reply];
  listeners.forEach(notify => notify());
}

function finish(reply: Reply, success: boolean) {
  if (success) committed.forEach(update => update(reply));
  pending = pending.filter(item => item.operation !== reply.operation);
  listeners.forEach(notify => notify());
}

// The detached calendar has its own React tree and query client.
type Message = { kind: 'hello' } | { kind: 'start' | 'commit' | 'rollback'; reply: Reply };
const channel = typeof window !== 'undefined' && window.BroadcastChannel
  ? new window.BroadcastChannel('courrier:calendar-rsvp') : null;
const owned = new Set<Reply>();
if (channel) {
  channel.onmessage = ({ data }: MessageEvent<Message>) => {
    if (data.kind === 'hello') {
      for (const reply of owned) if (pending.includes(reply)) channel.postMessage({ kind: 'start', reply });
    } else if (data.kind === 'start') {
      start(data.reply);
    } else {
      const active = pending.find(item => same(item.event, data.reply.event));
      if (!active || active.operation === data.reply.operation) finish(data.reply, data.kind === 'commit');
    }
  };
  channel.postMessage({ kind: 'hello' });
}

export function beginInvitationReply(event: CalendarEvent, status: AttendeeStatus) {
  const reply = { event, status, operation: crypto.randomUUID?.() ?? `${Date.now()}:${Math.random()}` };
  owned.add(reply);
  start(reply);
  channel?.postMessage({ kind: 'start', reply });
  return {
    current: () => pending.includes(reply),
    finish(success: boolean) {
      owned.delete(reply);
      if (!pending.includes(reply)) return;
      finish(reply, success);
      channel?.postMessage({ kind: success ? 'commit' : 'rollback', reply });
    },
  };
}

export function subscribeCommittedInvitationReplies(update: (reply: Reply) => void) {
  committed.add(update);
  return () => { committed.delete(update); };
}

export function usePendingInvitationReplies(events: CalendarEvent[]) {
  const replies = useSyncExternalStore(subscribe, snapshot);
  return useMemo(() => replies.length ? events.map(event => {
    const reply = replies.find(item => same(event, item.event));
    return reply ? applyInvitationReply(event, reply) : event;
  }) : events, [events, replies]);
}

// Google and CalDAV keep a separate event list in each mounted provider hook.
export function useCommittedInvitationReplies(
  calendars: MutableRefObject<CalendarConfig[]>,
  provider: 'google' | 'nextcloud',
  setEvents: Dispatch<SetStateAction<CalendarEvent[]>>,
  versions: MutableRefObject<Map<string, number>>,
) {
  useEffect(() => {
    const update = (reply: Reply) => {
      const id = reply.event.calendarId;
      if (!calendars.current.some(cal => cal.id === id && cal.type === provider)) return;
      versions.current.set(id, (versions.current.get(id) ?? 0) + 1);
      setEvents(events => events.some(event => same(event, reply.event))
        ? events.map(event => applyInvitationReply(event, reply))
        : [...events, applyInvitationReply(reply.event, reply)]);
    };
    return subscribeCommittedInvitationReplies(update);
  }, [calendars, provider, setEvents, versions]);
}
