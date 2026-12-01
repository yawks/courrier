import { afterEach, expect, it, vi } from 'vitest';
const { mailCommand, gmailRequest } = vi.hoisted(() => ({ mailCommand: vi.fn(), gmailRequest: vi.fn() }));
vi.mock('../../../shared/api/mailApi', () => ({ mailCommand }));
vi.mock('./gmailRequest', () => ({ gmailRequest }));
import { EwsMailProvider } from './EwsMailProvider';
import { GmailMailProvider } from './GmailMailProvider';
import { JmapMailProvider } from './JmapMailProvider';

afterEach(() => vi.resetAllMocks());

it('EWS counts deleted items separately and reads only their envelopes', async () => {
  const provider = new EwsMailProvider('account', async () => 'token');
  mailCommand.mockResolvedValueOnce(44).mockResolvedValueOnce([{ item_id: 'deleted' }]);
  expect(await provider.getDeletedThreadCount('thread')).toBe(44);
  expect(await provider.getDeletedThreadMessages('thread')).toEqual([{ item_id: 'deleted', is_deleted: true, body_loaded: false }]);
  expect(mailCommand.mock.calls.map(([command]) => command)).toEqual(['mail_get_deleted_thread_count', 'mail_get_deleted_thread_headers']);
});

it('Gmail keeps TRASH envelopes separate without fetching bodies or writing anything', async () => {
  const provider = new GmailMailProvider('account', async () => 'token');
  gmailRequest.mockResolvedValue(new Response(JSON.stringify({
    messages: [
      { id: 'active', labelIds: ['INBOX'], payload: { headers: [] } },
      { id: 'deleted', labelIds: ['TRASH'], payload: { headers: [] } },
    ],
  })));
  const messages = await provider.getDeletedThreadMessages('thread');
  expect(messages).toHaveLength(1);
  expect(messages[0]).toMatchObject({ item_id: 'deleted', is_deleted: true, body_loaded: false });
  expect(gmailRequest.mock.calls[0][1]).toContain('format=metadata');
  expect(mailCommand).not.toHaveBeenCalled();
});

it('JMAP requests only the trash scope, with bodies disabled', async () => {
  const provider = new JmapMailProvider({
    id: 'account', email: 'sender@example.com', displayName: 'Sender',
    sessionUrl: 'https://example.com/jmap/session', token: 'token',
  });
  mailCommand.mockResolvedValueOnce([{ item_id: 'deleted' }]);
  expect(await provider.getDeletedThreadMessages('thread')).toEqual([{ item_id: 'deleted', is_deleted: true, body_loaded: false }]);
  expect(mailCommand).toHaveBeenCalledWith('jmap_get_thread', {
    config: expect.objectContaining({ message_scope: 'trash', load_message_bodies: false }), conversationId: 'thread',
  });
});

it.each(['ews', 'jmap', 'gmail'])('restores only the clicked message to Inbox: %s', async kind => {
  const provider = kind === 'ews' ? new EwsMailProvider('account', async () => 'token')
    : kind === 'gmail' ? new GmailMailProvider('account', async () => 'token')
      : new JmapMailProvider({ id: 'account', email: 'sender@example.com', displayName: 'Sender', sessionUrl: 'https://example.com/jmap/session', token: 'token' });
  mailCommand.mockResolvedValue(undefined);
  gmailRequest.mockResolvedValue(new Response('{}'));
  await provider.restoreMessage('deleted-item');
  if (kind === 'gmail') {
    const [, url, options] = gmailRequest.mock.calls[0];
    expect(url).toContain('/messages/deleted-item/modify');
    expect(JSON.parse(options.body)).toEqual({ addLabelIds: ['INBOX'], removeLabelIds: ['TRASH'] });
  } else {
    expect(mailCommand).toHaveBeenCalledOnce();
    expect(mailCommand).toHaveBeenCalledWith(kind === 'ews' ? 'mail_move_to_folder' : 'jmap_move_to_folder',
      expect.objectContaining(kind === 'ews' ? { itemId: 'deleted-item', folderId: 'inbox' } : { id: 'deleted-item', folderId: 'inbox' }));
  }
});
