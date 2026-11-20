import { beforeEach, expect, it, vi } from 'vitest';
import { ImapMailProvider } from './ImapMailProvider';
import { buildGmailQuery } from './GmailMailProvider';
import { JmapMailProvider } from './JmapMailProvider';

const { mailCommand } = vi.hoisted(() => ({ mailCommand: vi.fn() }));
vi.mock('../../../shared/api/mailApi', () => ({ mailCommand }));
beforeEach(() => mailCommand.mockReset());

it.each(['Trash', 'trash', 'TRASH'])('keeps Gmail trash searches scoped: %s', folder => {
  expect(buildGmailQuery({ folder, text: 'Luiz' })).toBe('Luiz in:trash');
});

it('resolves the IMAP trash alias to the discovered trash folder', async () => {
  const provider = new ImapMailProvider({
    id: 'account', email: 'user@example.com', displayName: 'User',
    imapServer: 'imap.example.com', imapPort: 993, imapUseSsl: true,
    imapUseStarttls: false, imapUsername: 'user', imapPassword: '',
    smtpServer: 'smtp.example.com', smtpPort: 465, smtpUseSsl: true,
    smtpUseStarttls: false, smtpUsername: 'user', smtpPassword: '',
  });
  mailCommand.mockResolvedValueOnce([
    { folder_id: 'Deleted Messages', display_name: 'Trash' },
  ]);
  await provider.listFolders();
  mailCommand.mockResolvedValueOnce([]);
  await provider.searchThreads({ folder: 'Trash', text: 'Luiz', hasAttachment: true, date: '2026-11-19' });
  expect(mailCommand).toHaveBeenLastCalledWith('imap_list_threads', expect.objectContaining({ folder: 'Deleted Messages', hasAttachment: true, date: '2026-11-19' }));
});

it.each(['2026-11-19', '2026-03-29', '2026-10-25'])('uses local midnight to local midnight for %s', async date => {
  const [year, month, day] = date.split('-').map(Number);
  const start = new Date(year, month - 1, day).getTime() / 1000;
  const end = new Date(year, month - 1, day + 1).getTime() / 1000;
  const query = { date, from: 'alice' };
  const provider = new JmapMailProvider({ id: 'jmap', email: 'a@example.com', displayName: 'A', sessionUrl: '', token: '' });
  await provider.searchThreads(query);
  expect(mailCommand).toHaveBeenCalledWith('jmap_search_threads', expect.objectContaining({
    query: { ...query, dateRange: [start, end] },
  }));
  expect(buildGmailQuery(query)).toBe(`from:alice after:${start} before:${end}`);
});

it('translates the attachment filter to Gmail syntax', () => {
  expect(buildGmailQuery({ hasAttachment: true, from: 'alice' })).toBe('from:alice has:attachment');
});
