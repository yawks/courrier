import { beforeEach, expect, it, vi } from 'vitest';
import { GmailMailProvider } from './GmailMailProvider';
import { EwsMailProvider } from './EwsMailProvider';
import { ImapMailProvider } from './ImapMailProvider';
import { JmapMailProvider } from './JmapMailProvider';
import { mailCommand } from '../../../shared/api/mailApi';
import { gmailRequest } from './gmailRequest';
import type { ImapAccount, JmapAccount } from '../../../shared/types';

vi.mock('../../../shared/api/mailApi', () => ({ mailCommand: vi.fn() }));
vi.mock('./gmailRequest', () => ({ gmailRequest: vi.fn() }));
beforeEach(() => vi.clearAllMocks());

it.each(['create', 'rename', 'delete'] as const)('routes %s through the shared native/web command for all Rust mail providers', async action => {
  const providers = [
    new EwsMailProvider('ews', async () => 'token'),
    new ImapMailProvider({ id: 'imap', email: 'me@example.test' } as ImapAccount),
    new JmapMailProvider({ id: 'jmap', email: 'me@example.test' } as JmapAccount),
  ];
  for (const [index, provider] of providers.entries()) {
    await provider.manageFolder(action, 'folder-id', 'Clients');
    expect(mailCommand).toHaveBeenLastCalledWith(['mail_manage_folder', 'imap_manage_folder', 'jmap_manage_folder'][index],
      expect.objectContaining({ action, folderId: 'folder-id', name: 'Clients' }));
  }
});

it.each(['create', 'rename', 'delete'] as const)('uses the Gmail label API for %s without modifying messages', async action => {
  const request = vi.mocked(gmailRequest);
  if (action !== 'create') request.mockResolvedValueOnce(Response.json({ id: 'Label_1', type: 'user', name: 'Projects' }));
  request.mockResolvedValueOnce(action === 'delete' ? new Response(null, { status: 204 }) : Response.json({ id: 'Label_1' }));
  const provider = new GmailMailProvider('gmail', async () => 'token');
  await provider.manageFolder(action, 'Label_1', 'Clients');
  expect(request).toHaveBeenLastCalledWith('gmail', `https://www.googleapis.com/gmail/v1/users/me/labels${action === 'create' ? '' : '/Label_1'}`,
    expect.objectContaining({ method: { create: 'POST', rename: 'PATCH', delete: 'DELETE' }[action] }), false);
  expect(request.mock.calls.every(([, url]) => !url.includes('/messages/'))).toBe(true);
});

it('refuses to delete a Gmail system label', async () => {
  vi.mocked(gmailRequest).mockResolvedValueOnce(Response.json({ id: 'INBOX', type: 'system' }));
  await expect(new GmailMailProvider('gmail', async () => 'token').manageFolder('delete', 'INBOX', '')).rejects.toThrow('folder_protected');
  expect(gmailRequest).toHaveBeenCalledTimes(1);
});

it('preserves the parent path when renaming a Gmail label', async () => {
  vi.mocked(gmailRequest)
    .mockResolvedValueOnce(Response.json({ id: 'Label_1', type: 'user', name: 'Projects/Old' }))
    .mockResolvedValueOnce(Response.json({ id: 'Label_1' }));
  await new GmailMailProvider('gmail', async () => 'token').manageFolder('rename', 'Label_1', 'Clients');
  expect(gmailRequest).toHaveBeenLastCalledWith('gmail', expect.any(String),
    expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ name: 'Projects/Clients' }) }), false);
});

it('propagates provider failures rather than reporting success', async () => {
  vi.mocked(mailCommand).mockRejectedValueOnce(new Error('permission denied'));
  await expect(new EwsMailProvider('ews', async () => 'token').manageFolder('rename', 'personal', 'Clients')).rejects.toThrow('permission denied');
});
