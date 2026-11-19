import type { CalendarEvent } from '../../../shared/types';
import type { FreeBusyResult, FreeBusySlot } from './googleCalendarApi';
import { isFreeEvent } from './eventOptions';

export function calendarFreeBusy(events: CalendarEvent[], start: Date, end: Date, excludeId?: string): FreeBusyResult {
  const result: FreeBusyResult = { busy: [], tentative: [], unavailable: false };
  for (const event of events) {
    const outOfOffice = event.availability === 'OOF' || event.eventType === 'outOfOffice';
    if (event.id === excludeId || event.isTask || event.isCancelled || event.isDeclined ||
      event.selfRsvpStatus === 'DECLINED' || isFreeEvent(event) || (event.isAllday && !outOfOffice)) continue;
    const slot = { start: new Date(event.start), end: new Date(event.end), title: event.title };
    if (!Number.isFinite(slot.start.getTime()) || !Number.isFinite(slot.end.getTime()) ||
      slot.end <= slot.start || slot.start >= end || slot.end <= start) continue;
    const tentative = !outOfOffice && (event.isUnaccepted || event.availability === 'Tentative' ||
      event.selfRsvpStatus === 'TENTATIVE' || event.selfRsvpStatus === 'NEEDS-ACTION');
    (tentative ? result.tentative! : result.busy).push(slot);
  }
  return result;
}

export interface AvailabilitySegment {
  start: Date;
  end: Date;
  state: 'busy' | 'tentative';
  slots: FreeBusySlot[];
}

/** Partition overlaps so busy always wins and colors never stack. */
export function availabilitySegments(busy: FreeBusySlot[], tentative: FreeBusySlot[], start: Date, end: Date): AvailabilitySegment[] {
  const slots = [...busy, ...tentative].filter(slot =>
    Number.isFinite(slot.start.getTime()) && Number.isFinite(slot.end.getTime()) &&
    slot.start < slot.end && slot.start < end && slot.end > start);
  const boundaries = [...new Set([start.getTime(), end.getTime(), ...slots.flatMap(slot =>
    [Math.max(+start, +slot.start), Math.min(+end, +slot.end)])])].sort((a, b) => a - b);
  return boundaries.slice(0, -1).flatMap((time, i) => {
    const active = slots.filter(slot => +slot.start < boundaries[i + 1] && +slot.end > time);
    return active.length ? [{
      start: new Date(time), end: new Date(boundaries[i + 1]),
      state: active.some(slot => busy.includes(slot)) ? 'busy' as const : 'tentative' as const,
      slots: active,
    }] : [];
  });
}
