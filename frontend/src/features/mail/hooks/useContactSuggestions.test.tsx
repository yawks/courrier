// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { cachedCalendarEvents } from '../../calendar/utils/calendarDisplayCache';
import { recordContactObservations } from '../utils/contactIndex';
import { useContactSuggestions } from './useContactSuggestions';

const { calendars } = vi.hoisted(() => ({ calendars: [
  { id: 'work', type: 'exchange', exchangeAccountId: 'account', ownerEmail: 'me@example.org' },
  { id: 'feed', type: 'ics' },
] }));
vi.mock('../../calendar/store/CalendarStore', () => ({ useCalendars: () => ({ calendars }) }));
vi.mock('../../calendar/utils/calendarDisplayCache', () => ({ cachedCalendarEvents: vi.fn() }));
vi.mock('../utils/contactIndex', async original => ({
  ...await original<typeof import('../utils/contactIndex')>(), recordContactObservations: vi.fn(async () => 1),
}));

it('waits for visibility, consumes cached attendees and preserves suggestions without indexing expired events', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const visible = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
  vi.mocked(cachedCalendarEvents).mockImplementation(async cal => (
    cal.id === 'work' ? [
      { id: '1', calendarId: 'work', start: new Date().toISOString(), attendees: [{ email: 'me@example.org' }, { email: 'peer@example.org' }] },
      { id: '2', calendarId: 'work', start: '2010-01-01', attendees: [{ email: 'old@example.org' }] },
    ] : [{ id: '3', calendarId: 'feed', attendees: [{ email: 'feed@example.org' }] }]
  ) as Awaited<ReturnType<typeof cachedCalendarEvents>>);
  const host = document.createElement('div');
  const root = createRoot(host);
  function Fixture() { return <>{useContactSuggestions([]).map(c => c.email).join(',')}</>; }
  try {
    await act(async () => root.render(<QueryClientProvider client={new QueryClient()}><Fixture /></QueryClientProvider>));
    expect(cachedCalendarEvents).not.toHaveBeenCalled();
    visible.mockReturnValue('visible');
    await act(async () => {
      document.dispatchEvent(new Event('visibilitychange'));
      await vi.waitFor(() => expect(cachedCalendarEvents).toHaveBeenCalledTimes(2));
    });
    expect(recordContactObservations).toHaveBeenCalledTimes(1);
    expect(recordContactObservations).toHaveBeenCalledWith('account', [expect.objectContaining({ email: 'peer@example.org' })], expect.any(AbortSignal));
    expect(host.textContent).toContain('old@example.org');
    expect(host.textContent).toContain('feed@example.org');
  } finally {
    await act(async () => root.unmount());
    visible.mockRestore();
  }
});
