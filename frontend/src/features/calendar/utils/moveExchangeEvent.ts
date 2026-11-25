import type { CalendarEvent } from '../../../shared/types';
import i18n from '../../../i18n';

type Slot = Pick<CalendarEvent, 'start' | 'end' | 'isAllday'>;
const sameSlot = (a: Slot, b: Slot) => a.isAllday === b.isAllday &&
  Date.parse(a.start) === Date.parse(b.start) && Date.parse(a.end) === Date.parse(b.end);

export async function moveExchangeEvent(original: CalendarEvent, desired: Slot, series: boolean,
  read: () => Promise<CalendarEvent[]>, write: (key: string) => Promise<void>) {
  const current = async () => (await read()).find(event => event.id === original.id);
  const latest = await current();
  const key = latest?.sourceId?.split('|')[1];
  const conflict = () => new Error(i18n.t('calendarPage.moveConflict'));
  if (!latest || !key || latest.isCancelled) throw conflict();
  if (!series && sameSlot(latest, desired)) return;
  if (!sameSlot(latest, original) || (series && latest.sourceId !== original.sourceId)) throw conflict();
  try {
    await write(key);
  } catch (error) {
    const saved = await current().catch(() => undefined);
    if (!series && saved && !saved.isCancelled && sameSlot(saved, desired)) return;
    if (String(error).includes('ErrorIrresolvableConflict')) throw conflict();
    throw error;
  }
}
