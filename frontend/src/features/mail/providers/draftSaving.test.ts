import { afterEach, expect, it, vi } from 'vitest';
import type { ImapAccount, JmapAccount } from '../../../shared/types';
import { EwsMailProvider } from './EwsMailProvider';
import { GmailMailProvider } from './GmailMailProvider';
import { ImapMailProvider } from './ImapMailProvider';
import { JmapMailProvider } from './JmapMailProvider';
const f = vi.hoisted(() => ({ invoke: vi.fn(), request: vi.fn() }));
vi.mock('../../../shared/api/mailApi', () => ({ mailCommand: f.invoke }));
vi.mock('./gmailRequest', () => ({ gmailRequest: f.request }));
afterEach(() => { vi.clearAllMocks(); });
const draft = {
  to: [], cc: ['cc@example.test'], bcc: ['bcc@example.test'],
  subject: 'Ébauche', bodyHtml: '<p>Écrit</p>', fromIdentityId: 'alias@example.test',
  saveKey: 'save-123',
  attachments: [{ name: 'note.txt', contentType: 'text/plain', data: 'YQ==', size: 1 }],
};
for (const kind of ['ews', 'imap', 'jmap'] as const) {
  it(`${kind} saves recipients, body and attachments and propagates failures`, async () => {
    const provider = kind === 'ews'
      ? new EwsMailProvider('account', async () => 'token', 'sender@example.test')
      : kind === 'imap'
        ? new ImapMailProvider({ id: 'account', email: 'sender@example.test' } as ImapAccount)
        : new JmapMailProvider({ id: 'account', email: 'sender@example.test' } as JmapAccount);
    f.invoke.mockImplementation(async (command: string) => command === 'imap_list_folders'
      ? [{ folder_id: 'INBOX.Brouillons', display_name: 'Brouillons' }] : 'saved-item');
    expect(await provider.saveDraft(draft)).toBe('saved-item');
    const [command, args] = f.invoke.mock.calls.at(-1)!;
    expect(command).toBe(kind === 'ews' ? 'mail_save_draft' : `${kind}_save_draft`);
    expect(kind === 'ews' ? args : args.params).toMatchObject({
      to: [], cc: draft.cc, bcc: draft.bcc, subject: draft.subject,
      bodyHtml: draft.bodyHtml, attachments: draft.attachments, saveKey: draft.saveKey,
    });
    if (kind === 'imap') expect(args.folder).toBe('INBOX.Brouillons');
    f.invoke.mockRejectedValue(new Error('server unavailable'));
    await expect(provider.saveDraft(draft)).rejects.toThrow('server unavailable');
  });
}
it('Gmail saves MIME attachments and returns the message ID, never the draft ID', async () => {
  const provider = new GmailMailProvider('account', async () => 'token');
  f.request.mockResolvedValueOnce({ ok: true, json: async () => ({ messages: [] }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'gmail-draft-id', message: { id: 'message-id' } }) });
  expect(await provider.saveDraft(draft)).toBe('message-id');
  const options = f.request.mock.calls[1][2];
  const raw = JSON.parse(options.body).message.raw.replace(/-/g, '+').replace(/_/g, '/');
  const mime = Buffer.from(raw, 'base64').toString('utf8');
  expect(mime).toContain('Message-ID: <courrier-draft-save-123@local>');
  expect(mime).toContain('Bcc: bcc@example.test');
  expect(mime).toContain('filename="note.txt"');
  expect(mime).toContain('YQ==');
});
it('Gmail reconciles an uncertain save instead of creating another draft', async () => {
  const provider = new GmailMailProvider('account', async () => 'token');
  f.request.mockResolvedValue({ ok: true, json: async () => ({ messages: [{ id: 'already-saved' }] }) });
  expect(await provider.saveDraft(draft)).toBe('already-saved');
  expect(f.request).toHaveBeenCalledOnce();
  expect(f.request.mock.calls[0][1]).toContain('rfc822msgid');
});
it('Gmail rejects a success response without a saved message ID', async () => {
  const provider = new GmailMailProvider('account', async () => 'token');
  f.request.mockResolvedValueOnce({ ok: true, json: async () => ({ messages: [] }) })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ id: 'draft-only' }) });
  await expect(provider.saveDraft(draft)).rejects.toThrow('no message ID');
});
