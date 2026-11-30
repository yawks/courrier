// @vitest-environment jsdom
import { act, createRef } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useAllAccountIdentities } from '../hooks/useMailQueries';
import { EwsMailProvider } from '../providers/EwsMailProvider';
import { beforeAll, expect, it, vi } from 'vitest';
import type { ComposerRestoreData, MailIdentity, MailMessage } from '../types';
import type { Editor } from '@tiptap/core';

vi.mock('./RecipientInput', () => ({
  RecipientInput: ({ autoFocus, fieldId }: { autoFocus?: boolean; fieldId?: string }) => <input autoFocus={autoFocus} data-recipient-field={fieldId} />,
}));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (_key: string, fallback: string) => fallback }) }));
vi.mock('../../../shared/store/SignatureStore', async importOriginal => ({
  ...await importOriginal<typeof import('../../../shared/store/SignatureStore')>(),
  useSignatures: () => ({ getSignature: (id: string) => (id === 'alias' || id === 'alias@example.test') ? '<p>My signature</p>' : '', signaturePosition: 'above-quoted' }),
}));
import { MailComposer } from './MailComposer';
import { NewMessageComposer, type NewMessageComposerHandle } from './NewMessageComposer';

beforeAll(() => {
  globalThis.requestAnimationFrame = callback => setTimeout(() => callback(0), 0) as unknown as number;
  globalThis.cancelAnimationFrame = id => clearTimeout(id);
  Range.prototype.getClientRects = () => [] as unknown as DOMRectList;
  Range.prototype.getBoundingClientRect = () => new DOMRect();
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
});
const identity: MailIdentity = { id: 'alias', email: 'alias@example.test', name: 'Alias', mayDelete: false };
const replyTo = { item_id: 'message-2', from_email: 'sender@example.test', to_recipients: [{ email: identity.email }], subject: 'Conversation', date_time_received: '2026-10-12T10:00:00Z', body_html: '<p>Latest</p><blockquote><p>Earlier</p></blockquote>', body_text: '', attachments: [] } as unknown as MailMessage;
const noop = () => {};

for (const kind of ['new', 'reply'] as const) {
  it.each([false, true])(`${kind}: autosaves actual editor content, unless the authored text was erased (%s)`, async erased => {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    const save = vi.fn();
    try {
      await act(async () => root.render(kind === 'new'
        ? <NewMessageComposer contacts={[]} identities={[identity]} selectedIdentityId="alias"
            fromAccounts={[]} fromAccountId="account" onFromAccountChange={noop}
            restoreData={null} onSend={async () => {}} onCancel={noop} onSaveDraft={save} />
        : <MailComposer contacts={[]} replyTo={replyTo} mode="reply" identities={[identity]}
            selectedIdentityId="alias" onSend={async () => {}} onCancel={noop} onSaveDraft={save} />));
      const editor = (host.querySelector('.tiptap') as HTMLElement & { editor: Editor }).editor;
      await act(async () => {
        editor.commands.insertContentAt(0, '<p>Text to keep</p>');
        if (erased) editor.commands.setContent('<p></p><div data-courrier-sig="1"><p>My signature</p></div>');
      });
      await act(async () => root.render(<div>Another detail view</div>));
      expect(save).toHaveBeenCalledTimes(erased ? 0 : 1);
      if (!erased) expect(save.mock.calls[0][4]).toContain('Text to keep');
    } finally { await act(async () => root.unmount()); host.remove(); }
  });
}

for (const kind of ['new', 'reply', 'replyAll'] as const) {
  for (const scenario of ['ready', 'delayed', 'draft'] as const) {
    const delayed = scenario === 'delayed';
    const restoreData: ComposerRestoreData | null = scenario === 'draft' ? { isNewMessage: kind === 'new', replyingToMsg: null, body: '<p>Draft</p><div data-courrier-sig="1"><p>Saved signature</p></div>', toRecipients: [], ccRecipients: [], bccRecipients: [], subject: '', attachments: [], showCc: false, showBcc: false } : null;
    it(`${kind}: inserts the default signature with an empty selected ID (${scenario})`, async () => {
      const host = document.createElement('div');
      document.body.appendChild(host);
      const root = createRoot(host);
      const render = (identities: MailIdentity[]) => kind === 'new'
        ? <NewMessageComposer contacts={[]} identities={identities} selectedIdentityId="" fromAccounts={[]} fromAccountId="account" onFromAccountChange={noop} restoreData={restoreData} onSend={async () => {}} onCancel={noop} onSaveDraft={noop} />
        : <MailComposer replyTo={replyTo} mode={kind} contacts={[]} identities={identities} selectedIdentityId="" restoreData={restoreData} onSend={async () => {}} onCancel={noop} />;
      await act(async () => root.render(render(delayed ? [] : [identity])));
      if (delayed) await act(async () => root.render(render([identity])));
      if (kind === 'new' && !restoreData) {
        await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
        expect(document.activeElement).toBe(host.querySelector('[data-recipient-field="to"]'));
      }
      const subjectInput = host.querySelector<HTMLInputElement>('input[placeholder="Objet"]')!;
      subjectInput.focus();
      const backwardsTab = new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true });
      await act(async () => subjectInput.dispatchEvent(backwardsTab));
      expect(backwardsTab.defaultPrevented).toBe(false);
      const tab = new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true });
      await act(async () => {
        subjectInput.dispatchEvent(tab);
        await new Promise(resolve => setTimeout(resolve, 20));
      });
      expect(tab.defaultPrevented).toBe(true);
      expect(document.activeElement).toBe(host.querySelector('.tiptap'));
      expect(host.querySelectorAll('[data-courrier-sig]')).toHaveLength(1);
      expect(host.querySelector('.mail-quoted [data-courrier-sig]')).toBeNull();
      expect(host.querySelector('[data-courrier-sig]')?.textContent).toBe(scenario === 'draft' ? 'Saved signature' : 'My signature');
      await act(async () => root.render(render([identity])));
      expect(host.querySelectorAll('[data-courrier-sig]')).toHaveLength(1);
      expect(host.querySelector('.mail-quoted [data-courrier-sig]')).toBeNull();
      await act(async () => root.unmount());
      host.remove();
    });
  }
}

// EWS has no listIdentities API: the signature key is its email, not its account ID.

for (const mode of ['reply', 'replyAll'] as const) {
  it(`EWS ${mode}: keeps the signature visible outside folded conversation history`, async () => {
    const account = { id: 'ews-account', email: 'alias@example.test', label: 'Exchange', provider: new EwsMailProvider('ews-account', async () => null, 'alias@example.test') };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    function Reply() {
      const identities = useAllAccountIdentities([account]).filter(i => i.accountId === account.id);
      return <MailComposer replyTo={replyTo} mode={mode} contacts={[]} identities={identities} selectedIdentityId="" onSend={async () => {}} onCancel={noop} />;
    }
    await act(async () => root.render(<QueryClientProvider client={client}><Reply /></QueryClientProvider>));
    const signature = host.querySelector('[data-courrier-sig]');
    expect(signature?.textContent).toBe('My signature');
    expect(signature?.closest('.mail-quoted')).toBeNull();
    expect(host.querySelector('.mail-quoted__editable-content')?.getAttribute('style')).toContain('display: none');
    await act(async () => root.unmount());
    client.clear();
    host.remove();
  });
}

it('opens a new message with To, Cc and Bcc and the sender signature', async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const ref = createRef<NewMessageComposerHandle>();
  const restoreData: ComposerRestoreData = {
    toRecipients: [{ email: 'to@example.test', name: 'To' }],
    ccRecipients: [{ email: 'cc@example.test' }],
    bccRecipients: [{ email: 'bcc@example.test' }],
    subject: '', body: '', attachments: [],
    showCc: true, showBcc: true, isNewMessage: true, replyingToMsg: null,
  };
  await act(async () => root.render(
    <NewMessageComposer ref={ref} contacts={[]} identities={[identity]} selectedIdentityId="alias"
      fromAccounts={[]} fromAccountId="account" onFromAccountChange={noop}
      restoreData={restoreData} onSend={async () => {}} onCancel={noop} onSaveDraft={noop} />
  ));
  expect(ref.current?.getDraftData()).toEqual({
    to: ['to@example.test'], cc: ['cc@example.test'], bcc: ['bcc@example.test'],
    subject: '', bodyHtml: expect.stringContaining('My signature'), attachments: [],
  });
  expect(host.querySelectorAll('[data-courrier-sig]')).toHaveLength(1);
  expect(host.querySelector('[data-courrier-sig]')?.textContent).toBe('My signature');
  expect(host.querySelector('.mail-quoted')).toBeNull();
  await act(async () => root.unmount());
  host.remove();
});


it('keeps shared attachments and text available when saving the local draft', async () => {
  const host = document.createElement('div');
  document.body.appendChild(host);
  const root = createRoot(host);
  const ref = createRef<NewMessageComposerHandle>();
  const attachments = [{ name: 'photo.jpg', contentType: 'image/jpeg', data: 'YQ==', size: 1 }];
  const restoreData: ComposerRestoreData = {
    toRecipients: [], ccRecipients: [], bccRecipients: [], subject: 'Photo',
    body: '<p>Shared text</p>', attachments, isShared: true,
    isNewMessage: true, showCc: false, showBcc: false, replyingToMsg: null,
  };
  await act(async () => root.render(
    <NewMessageComposer ref={ref} contacts={[]} identities={[identity]} selectedIdentityId="alias"
      fromAccounts={[]} fromAccountId="account" onFromAccountChange={noop}
      restoreData={restoreData} onSend={async () => {}} onCancel={noop} onSaveDraft={noop} />,
  ));
  expect(ref.current?.hasChanges()).toBe(true);
  expect(ref.current?.getDraftData()).toMatchObject({ subject: 'Photo', attachments });
  expect(ref.current?.getDraftData().bodyHtml).toContain('Shared text');
  expect(host.textContent).toContain('photo.jpg');
  await act(async () => root.unmount());
  host.remove();
});

it.each(['to', 'subject'] as const)('focuses the requested %s field for an event draft', async initialFocus => {
  const host = document.createElement('div');
  document.body.append(host);
  const root = createRoot(host);
  const restoreData: ComposerRestoreData = { toRecipients: initialFocus === 'to' ? [] : [{ email: 'host@example.test' }], ccRecipients: [{ email: 'guest@example.test' }], bccRecipients: [], subject: 'Planning', body: '', attachments: [], showCc: true, showBcc: false, isNewMessage: true, replyingToMsg: null, initialFocus };
  try {
    await act(async () => root.render(<NewMessageComposer contacts={[]} restoreData={restoreData} fromAccounts={[]} fromAccountId="account" onFromAccountChange={noop} onSend={async () => {}} onCancel={noop} onSaveDraft={noop} />));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 20)); });
    expect(document.activeElement).toBe(host.querySelector(initialFocus === 'to' ? '[data-recipient-field="to"]' : 'input[placeholder="Objet"]'));
  } finally {
    await act(async () => root.unmount());
    host.remove();
  }
});
