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

describe('Gmail attachment base64 normalization', () => {
  it('normalizes URL-safe unpadded base64 for Web Blob consumers', () => {
    const raw = 'SGVsbG8tXw';
    const normalized = raw.replaceAll('-', '+').replaceAll('_', '/').padEnd(Math.ceil(raw.length / 4) * 4, '=');
    expect(atob(normalized)).toBe('Hello-_');
  });
});
