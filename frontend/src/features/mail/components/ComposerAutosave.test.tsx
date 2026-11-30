// @vitest-environment jsdom
import { act, StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { describe, expect, it, vi } from 'vitest';
import type { ComposerRestoreData } from '../types';
import { MailComposer } from './MailComposer';
import { NewMessageComposer } from './NewMessageComposer';

const f = vi.hoisted(() => ({ change: (_html: string) => {}, send: () => {} }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../../shared/store/SignatureStore', () => ({
  useSignatures: () => ({ getSignature: () => '<p>Automatic signature</p>', signaturePosition: 'bottom' }),
  buildInitialHTMLWithSignature: (body: string, signature: string) => body + `<div data-courrier-sig="1">${signature}</div>`,
}));
vi.mock('./MailEditor', async () => {
  const { forwardRef, useImperativeHandle } = await import('react');
  return { MailEditor: forwardRef(({ initialHTML, onHTMLChange, onSend }: {
    initialHTML: string; onHTMLChange: (html: string) => void; onSend: () => void;
  }, ref) => {
    f.change = onHTMLChange;
    f.send = onSend;
    useImperativeHandle(ref, () => ({ getHTML: () => initialHTML, isModified: () => false,
      replaceSignatureBlock: () => {}, focus: () => {} }));
    return <div data-editor />;
  }) };
});
vi.mock('./RecipientInput', () => ({ RecipientInput: () => null }));
vi.mock('./IdentitySelector', () => ({ IdentitySelector: () => null }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

for (const kind of ['new', 'reply'] as const) {
  describe(`${kind} autosave`, () => {
    const restore: ComposerRestoreData = {
      toRecipients: [{ email: 'to@example.test' }], ccRecipients: [], bccRecipients: [],
      subject: 'Draft', body: '<p></p><div data-courrier-sig="1"><p>Signature</p></div>',
      attachments: [{ name: 'note.txt', contentType: 'text/plain', data: 'YQ==', size: 1 }],
      showCc: false, showBcc: false, isNewMessage: kind === 'new', replyingToMsg: null,
    };
    const cases = [
      ['authored text', '<p>My reply</p><div data-courrier-sig="1">Signature</div>', true],
      ['deleted text', '<p><br></p><div data-courrier-sig="1">Signature</div>', false],
      ['signature only', '<div data-courrier-sig="1">Signature</div>', false],
      ['quoted history only', '<p>&nbsp;\u200B</p><div class="mail-quoted">Original</div>', false],
    ] as const;
    for (const [label, html, saved] of cases) {
      it(`saves only remaining authored text on replacement: ${label}`, async () => {
        const root = createRoot(document.createElement('div'));
        const save = vi.fn();
        const component = kind === 'new'
          ? <NewMessageComposer contacts={[]} restoreData={restore} fromAccounts={[]} fromAccountId="account"
              onFromAccountChange={() => {}} onSend={async () => {}} onCancel={() => {}} onSaveDraft={save} />
          : <MailComposer contacts={[]} restoreData={restore} onSend={async () => {}} onCancel={() => {}} onSaveDraft={save} />;
        await act(async () => root.render(<StrictMode>{component}</StrictMode>));
        expect(save).not.toHaveBeenCalled();
        await act(async () => { f.change('<p>Written, then removed</p>'); f.change(html); });
        await act(async () => root.render(<div>Another mail view</div>));
        expect(save).toHaveBeenCalledTimes(saved ? 1 : 0);
        if (saved) expect(save).toHaveBeenCalledWith(['to@example.test'], [], [], 'Draft', html, restore.attachments);
        await act(async () => root.unmount());
      });
    }
    it('does not create a draft on send', async () => {
      const root = createRoot(document.createElement('div'));
      const save = vi.fn();
      const send = vi.fn(async () => { root.render(<div>Sending preview</div>); });
      await act(async () => root.render(kind === 'new'
        ? <NewMessageComposer contacts={[]} restoreData={restore} fromAccounts={[]} fromAccountId="account"
            onFromAccountChange={() => {}} onSend={send} onCancel={() => {}} onSaveDraft={save} />
        : <MailComposer contacts={[]} restoreData={restore} onSend={send} onCancel={() => {}} onSaveDraft={save} />));
      await act(async () => { f.change('<p>My reply</p>'); f.send(); });
      expect(send).toHaveBeenCalledOnce();
      expect(save).not.toHaveBeenCalled();
      await act(async () => root.unmount());
    });
    it('saves exactly once when explicitly saving and closing', async () => {
      const host = document.createElement('div');
      const root = createRoot(host);
      const save = vi.fn();
      const close = () => root.render(<div>Closed</div>);
      await act(async () => root.render(kind === 'new'
        ? <NewMessageComposer contacts={[]} restoreData={restore} fromAccounts={[]} fromAccountId="account"
            onFromAccountChange={() => {}} onSend={async () => {}} onCancel={close} onSaveDraft={save} />
        : <MailComposer contacts={[]} restoreData={restore} onSend={async () => {}} onCancel={close} onSaveDraft={save} />));
      await act(async () => f.change('<p>Save this</p>'));
      await act(async () => host.querySelector<HTMLButtonElement>('[title="mail.close"]')!.click());
      await act(async () => host.querySelector<HTMLButtonElement>('.close-composer-popover__option')!.click());
      expect(save).toHaveBeenCalledOnce();
      await act(async () => root.unmount());
    });
    it('does not save when the user explicitly discards the composition', async () => {
      const host = document.createElement('div');
      const root = createRoot(host);
      const save = vi.fn();
      const close = () => root.render(<div>Closed</div>);
      await act(async () => root.render(kind === 'new'
        ? <NewMessageComposer contacts={[]} restoreData={restore} fromAccounts={[]} fromAccountId="account"
            onFromAccountChange={() => {}} onSend={async () => {}} onCancel={close} onSaveDraft={save} />
        : <MailComposer contacts={[]} restoreData={restore} onSend={async () => {}} onCancel={close} onSaveDraft={save} />));
      await act(async () => f.change('<p>My reply</p>'));
      await act(async () => host.querySelector<HTMLButtonElement>('[title="mail.close"]')!.click());
      await act(async () => host.querySelector<HTMLButtonElement>('.close-composer-popover__option--danger')!.click());
      expect(save).not.toHaveBeenCalled();
      await act(async () => root.unmount());
    });
  });
}
