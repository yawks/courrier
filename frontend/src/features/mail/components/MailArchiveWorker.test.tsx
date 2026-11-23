// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MailArchiveWorker } from './MailArchiveWorker';
import { loadAccountDays, localDay } from '../utils/mailStatsArchive';

const state = vi.hoisted(() => ({
  enabled: false, location: { recoveryKey: 'secret' },
  providers: new Map([['account', { accountId: 'account' }]]),
}));
vi.mock('../hooks/useStatsArchiveLocation', () => ({ useStatsArchiveLocation: () => state.enabled ? state.location : null }));
vi.mock('../hooks/useMailProviders', () => ({ useMailProviders: () => ({ allProviders: state.providers }) }));
vi.mock('../utils/mailStatsArchive', async original => ({
  ...await original<typeof import('../utils/mailStatsArchive')>(), loadAccountDays: vi.fn(),
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

it('starts upon opt-in, checks the preceding calendar week on wake, and only announces a new file', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-11-23T09:00:00'));
  vi.mocked(loadAccountDays).mockResolvedValueOnce({ days: [], created: true })
    .mockResolvedValue({ days: [], created: false });
  const el = document.createElement('div');
  const root = createRoot(el);
  try {
    await act(async () => root.render(<MailArchiveWorker />));
    expect(loadAccountDays).not.toHaveBeenCalled();
    state.enabled = true;
    await act(async () => root.render(<MailArchiveWorker />));
    expect(localDay(vi.mocked(loadAccountDays).mock.calls[0][1][0].from)).toBe('2026-11-16');
    expect(el.querySelector('[role=status]')).not.toBeNull();
    await act(async () => vi.advanceTimersByTime(7000));
    vi.setSystemTime(new Date('2026-11-30T09:00:00'));
    await act(async () => {
      window.dispatchEvent(new Event('courrier:resume'));
      window.dispatchEvent(new Event('focus'));
    });
    expect(loadAccountDays).toHaveBeenCalledTimes(2);
    expect(localDay(vi.mocked(loadAccountDays).mock.calls[1][1][0].from)).toBe('2026-11-23');
    expect(el.querySelector('[role=status]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    vi.useRealTimers();
  }
});
