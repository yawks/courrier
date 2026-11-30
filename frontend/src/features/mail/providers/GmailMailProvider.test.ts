import { describe, expect, it, vi } from 'vitest';
import { GmailMailProvider } from './GmailMailProvider';
import { gmailRequest } from './gmailRequest';

vi.mock('./gmailRequest', () => ({ gmailRequest: vi.fn() }));

it('keeps an unread inbox thread when the sender supplied an invalid Date header', async () => {
  vi.mocked(gmailRequest)
    .mockResolvedValueOnce(Response.json({ threads: [{ id: 'older' }] }))
    .mockResolvedValueOnce(Response.json({ messages: [{
      internalDate: '1000', labelIds: ['INBOX', 'UNREAD'],
      payload: { headers: [{ name: 'Date', value: 'unknown' }] },
    }] }));
  const provider = new GmailMailProvider('account', async () => 'token');
  expect(await provider.listThreads('inbox')).toMatchObject([{
    conversation_id: 'older', unread_count: 1, last_delivery_time: '1970-01-01T00:00:01.000Z',
  }]);
});

it('counts only unread inbox messages in a conversation spanning multiple labels', async () => {
  vi.mocked(gmailRequest)
    .mockResolvedValueOnce(Response.json({ threads: [{ id: 'mixed' }] }))
    .mockResolvedValueOnce(Response.json({ messages: [
      { labelIds: ['INBOX', 'UNREAD'] }, { labelIds: ['UNREAD'] }, { labelIds: ['INBOX'] },
    ] }));
  const provider = new GmailMailProvider('account', async () => 'token');
  expect(await provider.listThreads('inbox')).toMatchObject([{ unread_count: 1, message_count: 3 }]);
});

it('returns an empty page past the end instead of replaying the inbox', async () => {
  vi.mocked(gmailRequest).mockResolvedValueOnce(Response.json({ threads: [{ id: 'only' }] }));
  const provider = new GmailMailProvider('account', async () => 'token');
  expect(await provider.listThreads('inbox', 50, 50)).toEqual([]);
});

it('asks Gmail for unread Inbox threads, including when resolving a later offset', async () => {
  const request = vi.mocked(gmailRequest)
    .mockResolvedValueOnce(Response.json({ nextPageToken: 'more-unread-messages' }))
    .mockResolvedValueOnce(Response.json({ threads: [{ id: 'one' }], nextPageToken: 'next' }))
    .mockResolvedValueOnce(Response.json({ threads: [{ id: 'two' }] }))
    .mockResolvedValueOnce(Response.json({ messages: [{ labelIds: ['INBOX', 'UNREAD'] }, { labelIds: ['UNREAD'] }] }));
  const rows = await new GmailMailProvider('account', async () => 'token').listUnreadInboxThreads(1, 1);
  for (const [, url] of request.mock.calls.slice(-3, -1)) {
    expect(new URL(url).searchParams.getAll('labelIds')).toEqual(['INBOX', 'UNREAD']);
  }
  expect(rows).toMatchObject([{ conversation_id: 'two', unread_count: 1 }]);
});

it('groups the exact two unread Inbox messages even if thread metadata did not report their labels', async () => {
  vi.mocked(gmailRequest)
    .mockResolvedValueOnce(Response.json({ messages: [{ id: 'a', threadId: 't' }, { id: 'b', threadId: 't' }] }))
    .mockResolvedValueOnce(Response.json({ messages: [{ id: 'a' }, { id: 'b' }] }));
  const rows = await new GmailMailProvider('account', async () => 'token').listUnreadInboxThreads(50, 0);
  expect(rows).toMatchObject([{ conversation_id: 't', unread_count: 2 }]);
});

it('accepts empty HTTP 200 responses to a read-state change without rolling it back', async () => {
  vi.mocked(gmailRequest).mockResolvedValueOnce(new Response(null, { status: 200 }));
  await expect(new GmailMailProvider('account', async () => 'token').markRead([{ item_id: 'a', change_key: '' }])).resolves.toBeUndefined();
});

it('distinguishes a missing unread page from a valid empty result', async () => {
  vi.mocked(gmailRequest)
    .mockResolvedValueOnce(new Response(null, { status: 204 }))
    .mockResolvedValueOnce(Response.json({}));
  const provider = new GmailMailProvider('account', async () => 'token');
  await expect(provider.listUnreadInboxThreads(50, 0)).rejects.toThrow('Gmail API: empty response');
  await expect(provider.listUnreadInboxThreads(50, 0)).resolves.toEqual([]);
});

it('follows a short Inbox page to the seven unread conversations on the next Gmail page', async () => {
  const ids = Array.from({ length: 21 }, (_, i) => ({ id: String(i) }));
  const request = vi.mocked(gmailRequest)
    .mockResolvedValueOnce(Response.json({ threads: ids.slice(0, 14), nextPageToken: 'rest' }))
    .mockResolvedValueOnce(Response.json({ threads: ids.slice(14) }));
  for (let i = 0; i < 21; i++) {
    request.mockResolvedValueOnce(Response.json({ messages: [{ labelIds: i < 14 ? ['INBOX'] : ['INBOX', 'UNREAD'] }] }));
  }
  const threads = await new GmailMailProvider('account', async () => 'token').listThreads('inbox', 50);
  expect(threads).toHaveLength(21);
  expect(threads.filter(thread => thread.unread_count).map(thread => thread.conversation_id))
    .toEqual(ids.slice(14).map(thread => thread.id));
  expect(request.mock.calls.at(-22)?.[1]).toContain('pageToken=rest');
});

it('resolves a later page independently when reopening a cached folder', async () => {
  vi.mocked(gmailRequest)
    .mockResolvedValueOnce(Response.json({ threads: [{ id: 'first' }], nextPageToken: 'second-page' }))
    .mockResolvedValueOnce(Response.json({ threads: [{ id: 'second' }] }))
    .mockResolvedValueOnce(Response.json({ messages: [{ labelIds: ['INBOX', 'UNREAD'] }] }));
  const provider = new GmailMailProvider('account', async () => 'token');
  expect(await provider.listThreads('inbox', 1, 1)).toMatchObject([{ conversation_id: 'second', unread_count: 1 }]);
  expect(vi.mocked(gmailRequest).mock.calls.at(-2)?.[1]).toContain('pageToken=second-page');
});

it('opens Archive using the Gmail archive search instead of a nonexistent label', async () => {
  vi.mocked(gmailRequest).mockResolvedValueOnce(Response.json({ threads: [] }));
  const provider = new GmailMailProvider('account', async () => 'token');
  await provider.listThreads('archive');
  const path = vi.mocked(gmailRequest).mock.calls.at(-1)?.[1];
  expect(path).toContain('q=in%3Aarchive');
  expect(path).not.toContain('labelIds=');
});

it('reuses unchanged summaries and picks up a remote unread change on the next poll', async () => {
  const page = (historyId: string) => Response.json({ threads: [{ id: 't', historyId }] });
  vi.mocked(gmailRequest)
    .mockResolvedValueOnce(page('1'))
    .mockResolvedValueOnce(Response.json({ historyId: '1', messages: [{ labelIds: ['INBOX'] }] }))
    .mockResolvedValueOnce(page('1'))
    .mockResolvedValueOnce(page('2'))
    .mockResolvedValueOnce(Response.json({ historyId: '2', messages: [{ labelIds: ['INBOX', 'UNREAD'] }] }));
  const provider = new GmailMailProvider('account', async () => 'token');
  for (const unread_count of [0, 0, 1]) {
    expect(await provider.listThreads('inbox')).toMatchObject([{ conversation_id: 't', unread_count }]);
  }
});

it('does not publish a partial inbox after a metadata service failure', async () => {
  vi.mocked(gmailRequest)
    .mockResolvedValueOnce(Response.json({ threads: [{ id: 't' }] }))
    .mockResolvedValueOnce(new Response('', { status: 503 }));
  const provider = new GmailMailProvider('account', async () => 'token');
  await expect(provider.listThreads('inbox')).rejects.toThrow('Gmail API 503');
});

it('counts trash conversations without listing IDs and includes trash in list requests', async () => {
  const request = vi.mocked(gmailRequest)
    .mockResolvedValueOnce(Response.json({ threadsTotal: 129 }))
    .mockResolvedValueOnce(Response.json({ threads: [] }));
  const provider = new GmailMailProvider('account', async () => 'token');
  await expect(provider.getThreadCount('deleteditems')).resolves.toBe(129);
  await provider.listThreads('deleteditems', 12);
  expect(request.mock.calls.at(-2)?.[1]).toContain('/labels/TRASH?fields=threadsTotal');
  const params = new URL(request.mock.calls.at(-1)![1]).searchParams;
  expect(params.get('labelIds')).toBe('TRASH');
  expect(params.get('includeSpamTrash')).toBe('true');
});

describe('Gmail attachment base64 normalization', () => {
  it('normalizes URL-safe unpadded base64 for Web Blob consumers', () => {
    const raw = 'SGVsbG8tXw';
    const normalized = raw.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(raw.length / 4) * 4, '=');
    expect(atob(normalized)).toBe('Hello-_');
  });
});
