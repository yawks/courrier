import { beforeEach, expect, it, vi } from 'vitest';
import { createStatsFile, fetchStatsFile } from '../../../shared/api/configSyncApi';
import type { EncryptedVault } from '../../../shared/security/vaultCrypto';
import type { MailProvider, ProviderType } from '../providers/MailProvider';
import type { MailThread } from '../types';
import { loadAccountDays } from './mailStatsArchive';

vi.mock('../../../shared/api/configSyncApi', () => ({ createStatsFile: vi.fn(), fetchStatsFile: vi.fn() }));
const files = new Map<string, EncryptedVault>();
const location = { serverUrl: 'https://example.org', username: 'test', password: 'test', recoveryKey: btoa('0'.repeat(32)) };
const date = (d: string) => new Date(`${d}T12:00:00`);
const now = date('2026-11-23');
const range = [{ from: date('2026-10-31'), to: date('2026-11-02') }];
beforeEach(() => {
  files.clear();
  vi.clearAllMocks();
  vi.mocked(fetchStatsFile).mockImplementation(async (_, w) => files.get(w) ?? null);
  vi.mocked(createStatsFile).mockImplementation(async (_, w, _s, file) => { files.set(w, file); return true; });
});
function mockProvider(providerType: ProviderType) {
  const row = (day: string, id: number) => ({
    conversation_id: String(id), last_delivery_time: date(day).toISOString(),
    from_email: 'contact@example.org', to_recipients: [{ email: 'contact@example.org' }],
    cc_recipients: [{ email: 'contact@example.org' }],
  }) as MailThread;
  const rows = [row('2026-11-02', 0), ...Array.from({ length: 50 }, (_, i) => row('2026-10-31', i + 1))];
  return {
    accountId: 'account', providerType,
    listFolders: vi.fn(async () => [{ folder_id: 'inbox', display_name: 'Inbox' }, { folder_id: 'custom', display_name: 'Custom' }]),
    listThreads: vi.fn(async (_f: string, size: number, offset: number) => rows.slice(offset, offset + size)),
  } as unknown as MailProvider;
}
it.each(['gmail', 'ews', 'imap', 'jmap'] as const)('paginates and reuses completed weeks for %s', async type => {
  const p = mockProvider(type);
  const result = await loadAccountDays(p, range, location, now);
  expect(result.created).toBe(true);
  expect([...files.keys()]).toEqual(['2026-10-26', '2026-11-02']);
  expect(JSON.stringify([...files.values()])).not.toContain('contact@example.org');
  expect(result.days).toMatchObject([
    { day: '2026-10-31', received: 50, sent: 50, contacts: [{ received: 50, sent: 50 }] },
    { day: '2026-11-02', received: 1, sent: 1 },
  ]);
  vi.mocked(p.listThreads).mockClear();
  expect(await loadAccountDays(p, range, location, now)).toEqual({ days: result.days, created: false });
  expect(p.listThreads).not.toHaveBeenCalled();
  files.delete('2026-10-26');
  await loadAccountDays(p, range, location, now);
  expect(createStatsFile).toHaveBeenCalledTimes(3);
});
it('never freezes current weeks or a failed account scan', async () => {
  const p = mockProvider('ews');
  await loadAccountDays(p, [{ from: now, to: now }], location, now);
  expect(fetchStatsFile).not.toHaveBeenCalled();
  vi.mocked(p.listThreads).mockRejectedValueOnce(new Error('offline'));
  await expect(loadAccountDays(p, range, location, now)).rejects.toThrow('offline');
  expect(createStatsFile).not.toHaveBeenCalled();
});
it('reconciles an uncertain write without overwriting an existing archive', async () => {
  vi.mocked(createStatsFile).mockImplementationOnce(async (_, w, _s, file) => { files.set(w, file); throw new Error('timeout'); });
  const { days } = await loadAccountDays(mockProvider('imap'), range, location, now);
  expect(days).toHaveLength(2);
  expect(createStatsFile).toHaveBeenCalledTimes(2);
});
