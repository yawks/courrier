// @vitest-environment jsdom
import { act, forwardRef, useImperativeHandle } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import CreateEventModal from './CreateEventModal';
import { invokeNative } from '../../../shared/api/nativeTransport';
import type { CalendarConfig, CalendarEvent } from '../../../shared/types';
import i18n from '../../../i18n';

vi.mock('../../../shared/api/nativeTransport', () => ({ hasNativeTransport: () => true, invokeNative: vi.fn() }));
vi.mock('../store/TagStore', () => ({ useTags: () => ({ tags: [], eventTags: {} }) }));
vi.mock('../../mail/components/MailEditor', () => ({ MailEditor: forwardRef((_props, ref) => {
  useImperativeHandle(ref, () => ({ getHTML: () => '' }));
  return <div data-testid="mail-editor" />;
}) }));

const calendar: CalendarConfig = { id: 'ews', type: 'exchange', exchangeAccountId: 'account', name: 'Exchange', color: '#888', visible: true, url: '' };
beforeEach(() => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', {
    configurable: true, value: function (this: HTMLDialogElement) { this.open = true; },
  });
  vi.spyOn(console, 'info').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});
afterEach(() => { Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal'); vi.restoreAllMocks(); vi.clearAllMocks(); });

it.each(['this', 'future'] as const)('only marks the selected recurring save action as busy (%s)', async scope => {
  let rejectSave!: (reason: Error) => void;
  const onSubmit = vi.fn(() => new Promise<void>((_resolve, reject) => { rejectSave = reject; }));
  const onClose = vi.fn();
  const event: CalendarEvent = {
    id: 'recurring', calendarId: calendar.id, title: 'Meeting',
    start: '2026-10-27T10:00:00', end: '2026-10-27T11:00:00',
    isAllday: false, category: 'time', isRecurringInstance: true,
  };
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<CreateEventModal
      initialStart={event.start} initialEnd={event.end} editEvent={event}
      writableCalendars={[calendar]} allEvents={[]} onSubmit={onSubmit} onClose={onClose}
    />));
    const buttons = host.querySelectorAll<HTMLButtonElement>('.config-edit-actions .btn-primary');
    const index = scope === 'this' ? 0 : 1;
    const otherLabel = buttons[1 - index].textContent;
    await act(async () => { buttons[index].click(); buttons[index].click(); });
    expect(onSubmit).toHaveBeenCalledOnce();
    expect(onSubmit.mock.calls[0]).toEqual([expect.any(Object), scope]);
    expect(buttons[index].textContent).toBe(i18n.t('createEvent.savingEdit'));
    expect(buttons[1 - index].textContent).toBe(otherLabel);
    expect(host.querySelectorAll('[aria-busy="true"]')).toHaveLength(1);
    expect([...buttons].every(button => button.disabled)).toBe(true);
    await act(async () => rejectSave(new Error('Save failed')));
    expect(host.querySelectorAll('[aria-busy="true"]')).toHaveLength(0);
    expect([...buttons].every(button => !button.disabled)).toBe(true);
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Save failed');
    expect(onClose).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it.each(['google', 'exchange'] as const)('limits Me to the selected calendar and recalculates on calendar change (%s)', async type => {
  const calendars: CalendarConfig[] = [
    { ...calendar, id: 'first', type }, { ...calendar, id: 'second', type },
  ];
  const events: CalendarEvent[] = calendars.map((cal, index) => ({
    id: `event-${index}`, calendarId: cal.id, title: `Only ${cal.id}`,
    start: '2026-10-27T09:00:00', end: '2026-10-27T10:00:00',
    isAllday: false, category: 'time',
  }));
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<CreateEventModal
      initialStart="2026-10-27T10:00:00" initialEnd="2026-10-27T11:00:00"
      initialAttendees={[{ email: 'guest@example.test' }]}
      writableCalendars={calendars} allEvents={events} onSubmit={vi.fn()} onClose={vi.fn()}
    />));
    const selected = host.querySelector<HTMLSelectElement>('#ev-calendar')!;
    // The first free/busy row is Me; axis/title/legend are not rows.
    const selfLabels = () => [...host.querySelector('.freebusy-row')!.querySelectorAll('.freebusy-slot')]
      .map(slot => slot.getAttribute('aria-label')).join(' ');
    expect(selfLabels()).toContain(`Only ${selected.value}`);
    expect(host.querySelector<HTMLElement>('.freebusy-row')!.style.getPropertyValue('--freebusy-color')).toBe(calendar.color);
    const next = selected.value === 'first' ? 'second' : 'first';
    await act(async () => {
      selected.value = next;
      selected.dispatchEvent(new Event('change', { bubbles: true }));
    });
    expect(selfLabels()).toContain(`Only ${next}`);
    expect(selfLabels()).not.toContain(`Only ${next === 'first' ? 'second' : 'first'}`);
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it.each(['google', 'exchange'] as const)('uses the configured Other Calendar name for attendee rows (%s)', async type => {
  const own = { ...calendar, type };
  const shared = { ...own, id: 'colleague', name: 'Nom personnalisé', color: '#336699', shared: { ownerEmail: ' COLLEAGUE@example.test ' } };
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host);
  const render = (name: string) => <CreateEventModal
    initialStart="2026-10-27T10:00:00" initialEnd="2026-10-27T11:00:00"
    initialAttendees={[{ email: 'colleague@example.test', name: 'Nom du contact' }, { email: 'guest@example.test', name: 'Autre invité' }]}
    writableCalendars={[own]} calendars={[own, { ...shared, name }]} allEvents={[]}
    onSubmit={vi.fn()} onClose={vi.fn()}
  />;
  try {
    await act(async () => root.render(render(shared.name)));
    const labels = () => [...host.querySelectorAll('.freebusy-label')].map(label => label.textContent);
    expect(labels()).toContain('Nom personnalisé');
    expect(labels()).toContain('Autre invité');
    expect(labels()).not.toContain('Nom du contact');
    expect(host.querySelectorAll<HTMLElement>('.freebusy-row')[1].style.getPropertyValue('--freebusy-color')).toBe(shared.color);
    await act(async () => root.render(render('Nom renommé')));
    expect(labels()).toContain('Nom renommé');
    expect(labels()).not.toContain('Nom personnalisé');
  } finally { await act(async () => root.unmount()); host.remove(); }
});

it.each(['rooms', 'empty', 'failure', 'typing'])('triggers the EWS native command from the actual event form (%s)', async result => {
  const getExchangeToken = vi.fn().mockResolvedValue('test-token');
  if (result === 'failure') vi.mocked(invokeNative).mockRejectedValueOnce('ews_room_discovery_failed');
  else vi.mocked(invokeNative).mockResolvedValueOnce(['rooms', 'typing'].includes(result) ? [{ name: 'Conference room', email: 'room@example.test' }] : []);
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  try {
    await act(async () => root.render(<CreateEventModal
      initialStart="2026-10-27T10:00:00Z" initialEnd="2026-10-27T11:00:00Z"
      writableCalendars={[calendar]} allEvents={[]}
      onSubmit={vi.fn()} onClose={vi.fn()} getExchangeToken={getExchangeToken}
    />));
    expect(invokeNative).not.toHaveBeenCalled();
    expect(console.info).toHaveBeenCalledWith('[Room discovery] location autocomplete ready', expect.objectContaining({ provider: 'exchange' }));
    const input = host.querySelector<HTMLInputElement>('#ev-location')!;
    await act(async () => {
      if (result === 'typing') {
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'Conference');
        input.dispatchEvent(new Event('input', { bubbles: true }));
      } else input.focus();
    });
    expect(getExchangeToken).toHaveBeenCalledWith('account');
    expect(invokeNative).toHaveBeenCalledWith('exchange_calendar_rooms', { accessToken: 'test-token' });
    expect(input.getAttribute('aria-busy')).toBe(result === 'typing' ? 'true' : 'false');
    if (['rooms', 'typing'].includes(result)) {
      expect(host.querySelector('[role="option"]')?.textContent).toContain('Conference room');
      expect(console.warn).not.toHaveBeenCalled();
    } else {
      expect(host.querySelector('[role="listbox"]')).toBeNull();
      expect(console.warn).toHaveBeenCalledOnce();
      expect(host.querySelector('[role="alert"]')).toBeNull();
    }
    expect(JSON.stringify(vi.mocked(console.info).mock.calls)).not.toContain('test-token');
    expect(JSON.stringify(vi.mocked(console.warn).mock.calls)).not.toContain('test-token');
  } finally { await act(async () => root.unmount()); host.remove(); }
});
