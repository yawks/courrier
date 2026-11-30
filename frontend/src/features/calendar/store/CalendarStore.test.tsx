// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { beforeEach, expect, it, vi } from 'vitest';
import type { CalendarConfig } from '../../../shared/types';
import { CalendarProvider, useCalendars } from './CalendarStore';

const data = vi.hoisted(() => ({ calendars: [] as CalendarConfig[] }));
vi.mock('../../../shared/security/VaultProvider', () => ({ useVault: () => ({
  read: () => data.calendars,
  write: (_key: string, value: CalendarConfig[]) => { data.calendars = value; },
}) }));
let store: ReturnType<typeof useCalendars>;
function Probe() { store = useCalendars(); return null; }
const original: CalendarConfig = {
  id: 'original', type: 'exchange', exchangeAccountId: 'me@example.com',
  name: 'Zaion', url: '', color: '#123456', visible: false, groupId: 'work',
};
beforeEach(() => {
  data.calendars = [original];
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
});
async function withStore(run: () => Promise<void>) {
  const root = createRoot(document.createElement('div'));
  await act(async () => root.render(<CalendarProvider><Probe /></CalendarProvider>));
  try { await run(); } finally { await act(async () => root.unmount()); }
}

it('preserves the existing calendar and settings on EWS reconnection, including older entries without ownerEmail', async () => {
  await withStore(async () => {
    await act(async () => store.addCalendar({ ...original, name: 'Exchange Calendar', visible: true,
      color: '#abcdef', groupId: undefined, ownerEmail: 'ME@example.com' }));
    expect(store.calendars).toEqual([original]);
  });
});

it('deduplicates repeated EWS additions in the same batch', async () => {
  data.calendars = [];
  await withStore(async () => {
    await act(async () => { store.addCalendar(original); store.addCalendar(original); });
    expect(store.calendars).toHaveLength(1);
  });
});

it('keeps separate accounts, folders and shared mailboxes', async () => {
  await withStore(async () => {
    await act(async () => {
      store.addCalendar({ ...original, exchangeAccountId: 'other@example.com' });
      store.addCalendar({ ...original, exchangeFolderId: 'folder' });
      store.addCalendar({ ...original, shared: { ownerEmail: 'shared@example.com' } });
      store.addCalendar({ ...original, shared: { ownerEmail: 'SHARED@example.com' } });
    });
    expect(store.calendars).toHaveLength(4);
  });
});

it('removes only a local duplicate reference, retaining the original calendar', async () => {
  data.calendars = [original, { ...original, id: 'duplicate', name: 'Exchange Calendar' }];
  await withStore(async () => {
    await act(async () => store.removeCalendar('duplicate'));
    expect(store.calendars).toEqual([original]);
    expect(data.calendars).toEqual([original]);
  });
});
