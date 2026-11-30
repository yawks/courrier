// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { useMailPageLogic } from './useMailPageLogic';
import type { ComposerRestoreData } from '../types';
import { ALL_ACCOUNTS_ID } from '../utils';
import { GmailMailProvider } from '../providers/GmailMailProvider';
const f = vi.hoisted(() => ({ accounts: [{ id: 'account', email: 'sender@example.com', displayName: 'Sender' }], empty: [], conversation: vi.fn(), send: vi.fn(), trash: vi.fn(), remove: vi.fn(), move: vi.fn(), snooze: vi.fn(), folderQuery: { data: [] }, query: { data: [], errors: [], refetch: vi.fn() }, folders: { allAccountFolders: new Map(), allModeDynamicFolders: [], mergedCounts: {}, errors: [] }, t: (key: string) => key }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: f.t }) }));
vi.mock('../../../shared/store/ExchangeAuthStore', () => ({ useExchangeAuth: () => ({ accounts: f.accounts, getValidToken: f.t }) }));
const googleAccounts = vi.hoisted(() => [] as { id: string; email: string; scopes?: string[] }[]);
vi.mock('../../../shared/store/GoogleAuthStore', () => ({ useGoogleAuth: () => ({ accounts: googleAccounts, getValidToken: f.t }) }));
vi.mock('../../../shared/store/ImapAuthStore', () => ({ useImapAuth: () => ({ accounts: f.empty }) }));
vi.mock('../../../shared/store/JmapAuthStore', () => ({ useJmapAuth: () => ({ accounts: f.empty }) }));
vi.mock('../../../shared/store/ThemeStore', () => ({ useTheme: () => ({ preference: 'light', setPreference: vi.fn() }) }));
vi.mock('../../../shared/store/OfflineMailStore', () => ({ useOfflineMailSettings: () => ({ settings: { enabled: false } }) }));
vi.mock('./useOfflineMailSync', () => ({ useOfflineMailSync: () => ({ synchronize: vi.fn() }) }));
vi.mock('./useContactBackfill', () => ({ useContactBackfill: () => ({}) }));
vi.mock('./useContactSuggestions', () => ({ useContactSuggestions: () => f.empty }));
vi.mock('../utils/contactIndex', () => ({ cleanupContactIndex: async () => 0, recordContactObservations: async () => {}, searchContactIndex: async () => [] }));
const draftCalls = vi.hoisted(() => ({ save: vi.fn(), remove: vi.fn() }));
vi.mock('../providers/EwsMailProvider', () => ({ EwsMailProvider: class { providerType = 'ews'; capabilities = {}; moveToTrash = f.trash; saveDraft = draftCalls.save; permanentlyDelete = draftCalls.remove; } }));
vi.mock('./useMailMutations', () => ({ useMailMutations: () => ({ sendMail: f.send, moveToTrash: f.remove, moveThread: f.move, snoozeThread: f.snooze }) }));
vi.mock('./useMailQueries', async importOriginal => ({ ...await importOriginal<typeof import('./useMailQueries')>(), useMailFolders: () => f.folderQuery, useAllAccountFolders: () => f.folders, useMailThreads: () => f.query, useAllAccountThreads: () => f.query, useMailConversation: (...args: unknown[]) => { f.conversation(...args); return f.query; }, useMailSearch: () => f.query, useAllAccountSearch: () => f.query, useAllAccountIdentities: () => f.empty }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('confirms a replacement draft before deleting the previous copy, and preserves it on failure', async () => {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const root = createRoot(document.createElement('div'));
  let logic!: ReturnType<typeof useMailPageLogic>;
  function Harness() { logic = useMailPageLogic(); return null; }
  let complete!: (id: string) => void;
  draftCalls.save.mockReset().mockImplementation(() => new Promise<string>(resolve => { complete = resolve; }));
  draftCalls.remove.mockReset().mockResolvedValue(undefined);
  const attachments = [{ name: 'note.txt', contentType: 'text/plain', data: 'YQ==', size: 1 }];
  let pending!: Promise<string>;
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
    await act(async () => {
      pending = logic.handleSaveDraft('account', [], [], [], 'Draft', '<p>Body</p>',
        undefined, attachments, 'previous-draft', 'alias', 'save-key');
    });
    expect(draftCalls.save).toHaveBeenCalledWith(expect.objectContaining({ attachments, fromIdentityId: 'alias', saveKey: 'save-key' }));
    expect(draftCalls.remove).not.toHaveBeenCalled();
    await act(async () => { complete('saved-draft'); await pending; });
    expect(draftCalls.remove).toHaveBeenCalledWith('previous-draft');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['mail', 'account', 'threads', 'drafts'] });
    draftCalls.remove.mockClear();
    draftCalls.save.mockRejectedValue(new Error('offline'));
    await act(async () => {
      await expect(logic.handleSaveDraft('account', [], [], [], 'Draft', '<p>Body</p>',
        undefined, attachments, 'previous-draft')).rejects.toThrow('offline');
    });
    expect(draftCalls.remove).not.toHaveBeenCalled();
    draftCalls.save.mockResolvedValue('');
    await act(async () => {
      await expect(logic.handleSaveDraft('account', [], [], [], 'Draft', '<p>Body</p>')).rejects.toThrow('mail.draftSaveFailed');
    });
  } finally { await act(async () => root.unmount()); client.clear(); }
});

for (const mode of ['new', 'reply', 'replyAll', 'forward'] as const) {
  for (const navigateAway of [false, true]) {
    it(`restores the full ${mode} after undo-send${navigateAway ? ' after navigation' : ''}`, async () => {
      vi.useFakeTimers();
      f.send.mockReset().mockResolvedValue(undefined);
      const client = new QueryClient();
      const root = createRoot(document.createElement('div'));
      let logic!: ReturnType<typeof useMailPageLogic>;
      function Harness() { logic = useMailPageLogic(); return null; }
      const parent = { item_id: 'original-parent', message_id: '<parent@example.com>', attachments: [], to_recipients: [], cc_recipients: [] };
      const restored: ComposerRestoreData = {
        isNewMessage: mode === 'new', isForward: mode === 'forward',
        toRecipients: [{ email: 'to@example.com', name: 'To' }],
        ccRecipients: [{ email: 'cc@example.com' }],
        bccRecipients: [{ email: 'bcc@example.com' }],
        subject: 'Edited subject', body: '<p>My exact reply</p>',
        attachments: [{ name: 'note.txt', contentType: 'text/plain', size: 3, data: 'YWJj' }],
        showCc: true, showBcc: true,
        replyingToMsg: mode === 'new' ? null : parent as never,
        fromAccountId: 'account', fromIdentityId: 'chosen-identity',
        draftItemId: 'existing-draft',
      };
      const previousData = f.query.data;
      try {
        await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
        await act(async () => logic.selectAccount('account'));
        await act(async () => logic.setSelectedThread({ conversation_id: 'original', accountId: 'account' } as never));
        await act(async () => {
          if (mode !== 'new') logic.setReplyMode(mode);
          logic.setReplyingTo(restored.replyingToMsg);
        });
        await act(async () => logic.scheduleSend(
          ['to@example.com'], ['cc@example.com'], ['bcc@example.com'],
          restored.subject, restored.body, restored, restored.attachments,
        ));
        const undo = logic.actionToast!.onCancel!;
        expect(logic.replyingTo).toBeNull();
        if (navigateAway) {
          await act(async () => logic.selectFolder('sentitems'));
          await act(async () => logic.setSelectedThread({ conversation_id: 'other', accountId: 'account' } as never));
        }
        // Loaded messages must not replace the actual parent or reset forward/reply-all.
        f.query.data = [{ ...parent, item_id: 'newer-message' }] as never[];
        await act(async () => vi.advanceTimersByTimeAsync(9000));
        await act(async () => undo());
        expect(logic.composerRestoreData).toEqual(restored);
        expect(logic.composing).toBe(mode === 'new');
        expect(logic.composingAccountId).toBe('account');
        expect(logic.composingDraftItemId).toBe('existing-draft');
        expect(logic.selectedFolder).toBe('inbox');
        expect(logic.selectedThread?.conversation_id ?? null).toBe(mode === 'new' ? null : 'original');
        expect(logic.replyingTo).toEqual(restored.replyingToMsg);
        if (mode !== 'new') expect(logic.replyMode).toBe(mode);
        expect(logic.messages.some(message => message.item_id.startsWith('__optimistic__'))).toBe(false);
        expect(logic.actionToast).toBeNull();
        await act(async () => { undo(); await vi.advanceTimersByTimeAsync(20_000); });
        expect(f.send).not.toHaveBeenCalled();
        await act(async () => logic.clearComposerRestore());
        expect(logic.composerRestoreData).toBeNull();
        expect(logic.composingDraftItemId).toBeNull();
      } finally {
        f.query.data = previousData;
        await act(async () => root.unmount());
        client.clear();
        vi.clearAllTimers();
        vi.useRealTimers();
      }
    });
  }
}

for (const outcome of ['undo', 'failure', 'success'] as const) {
  it(`keeps a pending deletion hidden across account tabs until ${outcome}`, async () => {
    vi.useFakeTimers();
    f.remove.mockReset();
    const client = new QueryClient();
    const root = createRoot(document.createElement('div'));
    let logic!: ReturnType<typeof useMailPageLogic>;
    function Harness() { logic = useMailPageLogic(); return null; }
    const previousData = f.query.data;
    const deleted = { conversation_id: 'same-id', accountId: 'account', unread_count: 0, to_recipients: [], cc_recipients: [] };
    const otherAccount = { ...deleted, accountId: 'other-account' };
    try {
      f.query.data = [deleted, otherAccount] as never[];
      await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
      await act(async () => logic.selectAccount('account'));
      await act(async () => logic.moveToTrash(deleted.conversation_id));
      expect(logic.threads).toEqual([otherAccount]);
      await act(async () => logic.selectAccount(ALL_ACCOUNTS_ID));
      expect(logic.threads).toEqual([otherAccount]);
      expect(f.remove).not.toHaveBeenCalled();

      // A pending Inbox removal must not hide another folder's copy.
      await act(async () => logic.selectFolder('sentitems'));
      expect(logic.threads).toEqual([deleted, otherAccount]);
      await act(async () => logic.selectFolder('inbox'));
      expect(logic.threads).toEqual([otherAccount]);
      await act(async () => logic.selectAccount('account'));
      expect(logic.threads).toEqual([otherAccount]);

      if (outcome === 'undo') {
        await act(async () => logic.cancelDeletion());
        expect(logic.threads).toEqual([deleted, otherAccount]);
        await act(async () => vi.advanceTimersByTimeAsync(5000));
        expect(f.remove).not.toHaveBeenCalled();
      } else {
        await act(async () => vi.advanceTimersByTimeAsync(5000));
        expect(f.remove).toHaveBeenCalledOnce();
        await act(async () => logic.selectAccount(ALL_ACCOUNTS_ID));
        expect(logic.threads).toEqual([otherAccount]);
        const callbacks = f.remove.mock.calls[0][1];
        await act(async () => {
          if (outcome === 'failure') callbacks.onError(new Error('rejected'));
          else callbacks.onSuccess();
          callbacks.onSettled();
        });
        expect(logic.threads).toEqual(outcome === 'failure' ? [deleted, otherAccount] : [otherAccount]);
        if (outcome === 'failure') expect(logic.error).toBe('rejected');
      }
    } finally {
      f.query.data = previousData;
      await act(async () => root.unmount());
      client.clear();
      vi.clearAllTimers();
      vi.useRealTimers();
    }
  });
}

for (const folder of ['inbox', 'drafts', 'deleteditems'] as const) {
  it(`opens search conversations across folders while browsing ${folder}`, async () => {
    const client = new QueryClient();
    const root = createRoot(document.createElement('div'));
    let logic!: ReturnType<typeof useMailPageLogic>;
    function Harness() { logic = useMailPageLogic(); return null; }
    try {
      await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
      await act(async () => logic.selectFolder(folder));
      await act(async () => logic.handleSearch({ text: 'searched' }));
      await act(async () => logic.openThread({ conversation_id: 'found', accountId: 'account', message_count: 3 } as never));
      expect(f.conversation.mock.calls.at(-1)).toEqual([
        'account', 'found', expect.anything(), folder, false, true, 3,
      ]);
      await act(async () => logic.handleSearch(null));
      expect(f.conversation.mock.calls.at(-1)?.slice(4, 6)).toEqual([folder === 'drafts', folder === 'deleteditems']);
    } finally {
      await act(async () => root.unmount());
      client.clear();
    }
  });
}

it('retires the temporary preview after sending and deletes only the server item', async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const root = createRoot(document.createElement('div'));
  let logic!: ReturnType<typeof useMailPageLogic>;
  function Harness() { logic = useMailPageLogic(); return null; }
  const onSent = vi.fn();
  let completeSend!: () => void;
  f.send.mockImplementation(() => new Promise<void>(resolve => { completeSend = resolve; }));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
    await act(async () => logic.scheduleSend(['recipient@example.com'], [], [], 'Subject', '<p>Body</p>', { isNewMessage: true, toRecipients: [], ccRecipients: [], bccRecipients: [] } as unknown as ComposerRestoreData, undefined, undefined, onSent));
    const preview = logic.messages[0];
    expect(preview.item_id).toMatch(/^__optimistic__/);
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(f.send).toHaveBeenCalledOnce();
    expect(onSent).not.toHaveBeenCalled();
    expect(logic.actionToast?.onCancel).toBeUndefined();
    await act(async () => logic.handleDeleteMessage(preview));
    expect(f.trash).not.toHaveBeenCalled();
    await act(async () => completeSend());
    expect(onSent).toHaveBeenCalledOnce();
    expect(logic.selectedThread).toBeNull();
    expect(logic.messages).toEqual([]);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['mail', 'account', 'threads', 'sentitems'] });
    await act(async () => logic.setSelectedThread({ conversation_id: 'server-conversation', accountId: 'account' } as never));
    await act(async () => logic.handleDeleteMessage({ ...preview, item_id: 'server-item' }));
    expect(f.trash).toHaveBeenCalledOnce();
    expect(f.trash).toHaveBeenCalledWith('server-item');
  } finally {
    await act(async () => root.unmount());
    client.clear();
    vi.useRealTimers();
  }
});

it('keeps the exact reply identity when a conversation is moved during undo-send', async () => {
  vi.useFakeTimers();
  f.send.mockReset().mockResolvedValue(undefined);
  f.move.mockReset();
  const client = new QueryClient();
  const root = createRoot(document.createElement('div'));
  let logic!: ReturnType<typeof useMailPageLogic>;
  function Harness() { logic = useMailPageLogic(); return null; }
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
    await act(async () => logic.setSelectedThread({ conversation_id: 'conversation', accountId: 'account' } as never));
    await act(async () => logic.scheduleSend(['recipient@example.com'], [], [], 'Reply', '<p>Body</p>', {
      isNewMessage: false, isForward: true, toRecipients: [], ccRecipients: [], bccRecipients: [],
      replyingToMsg: { item_id: 'old-parent', change_key: 'old-key', message_id: '<parent@example.com>' },
    } as unknown as ComposerRestoreData));
    await act(async () => logic.handleMove('archive-folder'));
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(f.move).toHaveBeenCalledWith(expect.objectContaining({ conversationId: 'conversation', targetFolderId: 'archive-folder' }), expect.anything());
    expect(f.send).not.toHaveBeenCalled();
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(f.send).toHaveBeenCalledOnce();
    expect(f.send).toHaveBeenCalledWith(expect.objectContaining({
      conversationId: 'conversation', replyMessageId: '<parent@example.com>',
      replyToItemId: 'old-parent', isForward: true,
    }));
  } finally {
    await act(async () => root.unmount());
    client.clear();
    vi.clearAllTimers();
    vi.useRealTimers();
  }
});

it('clears the selected identifier before switching its folder context', async () => {
  const client = new QueryClient();
  const root = createRoot(document.createElement('div'));
  let logic!: ReturnType<typeof useMailPageLogic>;
  function Harness() { logic = useMailPageLogic(); return null; }
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
    for (const [source, destination] of [['inbox', 'drafts'], ['drafts', 'sentitems']] as const) {
      await act(async () => logic.selectFolder(source));
      await act(async () => logic.setSelectedThread({ conversation_id: 'old-identifier' } as never));
      await act(async () => logic.selectFolder(source));
      expect(logic.selectedThread?.conversation_id).toBe('old-identifier');
      f.conversation.mockClear();
      await act(async () => logic.selectFolder(destination));
      expect(logic.selectedFolder).toBe(destination);
      expect(logic.selectedThread).toBeNull();
      expect(f.conversation.mock.calls.length).toBeGreaterThan(0);
      for (const call of f.conversation.mock.calls) expect(call[1]).toBeNull();
    }
    await act(async () => logic.setSelectedThread({ conversation_id: 'another-account' } as never));
    await act(async () => logic.selectFolder('sentitems', 'other-account'));
    expect(logic.selectedThread).toBeNull();
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

for (const operation of ['trash', 'move', 'snooze'] as const) {
  it(`does not replay an expired ${operation} action when archiving the next email`, async () => {
    vi.useFakeTimers();
    f.remove.mockClear();
    f.move.mockClear();
    f.snooze.mockClear();
    const client = new QueryClient();
    const root = createRoot(document.createElement('div'));
    let logic!: ReturnType<typeof useMailPageLogic>;
    function Harness() { logic = useMailPageLogic(); return null; }
    try {
      await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
      await act(async () => logic.setSelectedThread({ conversation_id: 'first', accountId: 'account' } as never));
      await act(async () => {
        if (operation === 'trash') logic.moveToTrash('first');
        else if (operation === 'move') await logic.handleMove('archive');
        else await logic.handleSnooze('2099-01-01T10:00:00Z');
      });
      await act(async () => vi.advanceTimersByTimeAsync(5000));
      const perform = operation === 'trash' ? f.remove : operation === 'move' ? f.move : f.snooze;
      expect(perform).toHaveBeenCalledOnce();
      await act(async () => logic.setSelectedThread({ conversation_id: 'second', accountId: 'account' } as never));
      await act(async () => logic.handleMove('archive'));
      expect(perform).toHaveBeenCalledOnce();
      await act(async () => vi.advanceTimersByTimeAsync(5000));
      expect(f.move).toHaveBeenCalledTimes(operation === 'move' ? 2 : 1);
      expect(f.move.mock.calls.at(-1)?.[0]).toMatchObject({ conversationId: 'second', targetFolderId: 'archive' });
    } finally {
      await act(async () => root.unmount());
      client.clear();
      vi.useRealTimers();
    }
  });
}

it('reports a missing notification target only after the conversation request finishes', async () => {
  const client = new QueryClient();
  const root = createRoot(document.createElement('div'));
  let logic!: ReturnType<typeof useMailPageLogic>;
  function Harness() { logic = useMailPageLogic(); return null; }
  const unavailable = vi.fn((event: Event) => event.preventDefault());
  globalThis.addEventListener('courrier:notification-unavailable', unavailable);
  const original = { ...f.query };
  try {
    Object.assign(f.query, { isSuccess: true, isFetching: true, isPaused: false, isError: false });
    await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
    await act(async () => logic.setSelectedThread({ conversation_id: 'missing', accountId: 'account' } as never));
    expect(unavailable).not.toHaveBeenCalled();
    Object.assign(f.query, { isFetching: false, isPaused: true });
    await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
    expect(unavailable).not.toHaveBeenCalled();
    Object.assign(f.query, { isPaused: false });
    await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
    expect(unavailable).toHaveBeenCalledOnce();
    expect(unavailable.mock.calls[0][0]).toMatchObject({ detail: { accountId: 'account', conversationId: 'missing' } });
    expect(logic.error).toBe('mail.messageUnavailable');
  } finally {
    globalThis.removeEventListener('courrier:notification-unavailable', unavailable);
    await act(async () => root.unmount());
    for (const key of Object.keys(f.query)) if (!(key in original)) delete (f.query as Record<string, unknown>)[key];
    Object.assign(f.query, original);
    client.clear();
  }
});

it('preserves a notification selected when mail mounts after vault unlock', async () => {
  const client = new QueryClient();
  const root = createRoot(document.createElement('div'));
  let logic!: ReturnType<typeof useMailPageLogic>;
  function Harness() {
    logic = useMailPageLogic();
    useLayoutEffect(() => {
      logic.openThread({ conversation_id: 'notified', accountId: 'account' } as never);
      logic.adoptNotificationInboxContext('account');
    }, []);
    return null;
  }
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
    expect(logic.selectedThread?.conversation_id).toBe('notified');
    expect(logic.selectedAccountId).toBe('account');
    await act(async () => logic.selectAccount('other-account'));
    expect(logic.selectedThread).toBeNull();
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it('clears the detail selection immediately when discarding the last draft', async () => {
  vi.useFakeTimers();
  const client = new QueryClient();
  const root = createRoot(document.createElement('div'));
  let logic!: ReturnType<typeof useMailPageLogic>;
  function Harness() { logic = useMailPageLogic(); return null; }
  const previousData = f.query.data;
  const draft = { conversation_id: 'last-draft', accountId: 'account', unread_count: 0, display_name: 'Drafts', topic: 'Draft', to_recipients: [], cc_recipients: [] };
  try {
    f.query.data = [draft] as never[];
    await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
    await act(async () => logic.selectFolder('drafts'));
    await act(async () => logic.setSelectedThread(draft as never));
    await act(async () => logic.moveToTrash('last-draft'));
    expect(logic.threads).toEqual([]);
    expect(logic.selectedThread).toBeNull();
    expect(f.conversation.mock.calls.at(-1)?.[1]).toBeNull();
    await act(async () => vi.advanceTimersByTimeAsync(5000));
    expect(logic.selectedThread).toBeNull();
  } finally {
    f.query.data = previousData;
    await act(async () => root.unmount());
    client.clear();
    vi.useRealTimers();
  }
});


for (const outcome of ['failure', 'undo'] as const) {
  it(`retains the shared draft when send ends with ${outcome}`, async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const root = createRoot(document.createElement('div'));
    let logic!: ReturnType<typeof useMailPageLogic>;
    function Harness() { logic = useMailPageLogic(); return null; }
    const onSent = vi.fn();
    f.send.mockRejectedValue(new Error('offline'));
    try {
      await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
      await act(async () => logic.scheduleSend(['recipient@example.com'], [], [], 'Shared', '<p>Text</p>', {
        isNewMessage: true, toRecipients: [], ccRecipients: [], bccRecipients: [],
      } as unknown as ComposerRestoreData, undefined, undefined, onSent));
      if (outcome === 'undo') await act(async () => logic.actionToast?.onCancel?.());
      await act(async () => vi.advanceTimersByTimeAsync(10_000));
      expect(onSent).not.toHaveBeenCalled();
    } finally {
      await act(async () => root.unmount());
      client.clear();
      vi.useRealTimers();
    }
  });
}

it('continues a unified inbox at row 14 when the account reports 21 conversations', async () => {
  const client = new QueryClient();
  client.setQueryData(['mail', 'account', 'thread-count-v2', 'inbox'], 21);
  const root = createRoot(document.createElement('div'));
  let logic!: ReturnType<typeof useMailPageLogic>;
  function Harness() { logic = useMailPageLogic(); return null; }
  const original = f.query.data;
  const rows = Array.from({ length: 21 }, (_, i) => ({
    accountId: 'account', conversation_id: String(i), unread_count: Number(i >= 14),
    to_recipients: [], cc_recipients: [],
  }));
  try {
    f.query.data = rows.slice(0, 14) as never[];
    await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
    await act(async () => logic.selectAccount(ALL_ACCOUNTS_ID));
    expect(logic.hasMoreThreads).toBe(true);
    await act(async () => { expect(logic.loadMoreThreads()).toBe(true); });
    f.query.data = rows.slice(14) as never[];
    await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
    expect(logic.threads).toHaveLength(21);
    expect(logic.threads.filter(t => t.unread_count)).toHaveLength(7);
    expect(logic.hasMoreThreads).toBe(false);
  } finally {
    f.query.data = original;
    await act(async () => root.unmount());
    client.clear();
  }
});

it('rechecks a Gmail unread list once when the badge is already two and never changes', async () => {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const root = createRoot(document.createElement('div'));
  let logic!: ReturnType<typeof useMailPageLogic>;
  function Harness() { logic = useMailPageLogic('unread'); return null; }
  const count = vi.spyOn(GmailMailProvider.prototype, 'getThreadCount').mockResolvedValue(2);
  const original = f.folderQuery.data;
  googleAccounts.push({ id: 'gmail', email: 'gmail@example.test' });
  try {
    f.folderQuery.data = [{ folder_id: 'INBOX', display_name: 'Inbox', unread_count: 2 }] as never[];
    const render = () => act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
    await render();
    await act(async () => logic.selectAccount('gmail'));
    await render();
    const repairs = invalidate.mock.calls.filter(([args]) => args?.exact && args.queryKey?.at(-1) === 'unread');
    expect(repairs.map(([args]) => args?.queryKey)).toEqual([['mail', 'gmail', 'threads', 'inbox', 50, 0, 'unread']]);
  } finally {
    googleAccounts.pop();
    count.mockRestore();
    f.folderQuery.data = original;
    await act(async () => root.unmount());
    client.clear();
  }
});

it('refreshes an Exchange badge and its active inbox on entering unread without surfacing another account’s error', async () => {
  const client = new QueryClient();
  const invalidate = vi.spyOn(client, 'invalidateQueries');
  const root = createRoot(document.createElement('div'));
  let logic!: ReturnType<typeof useMailPageLogic>;
  function Harness({ unread }: { unread: boolean }) { logic = useMailPageLogic(unread ? 'unread' : 'all'); return null; }
  const oldErrors = f.folders.errors;
  const original = f.folderQuery.data;
  try {
    f.folders.errors = [{ accountId: 'other', error: new Error('page.nextPageToken') }] as never[];
    f.folderQuery.data = [{ folder_id: 'inbox', display_name: 'Inbox', unread_count: 1 }] as never[];
    const render = (unread: boolean) => act(async () => root.render(<QueryClientProvider client={client}><Harness unread={unread} /></QueryClientProvider>));
    await render(false);
    invalidate.mockClear();
    await render(true);
    await render(true);
    expect(invalidate.mock.calls.map(([args]) => args?.queryKey)).toEqual([
      ['mail', 'account', 'folders'], ['mail', 'account', 'threads', 'inbox'],
    ]);
    expect(logic.error).toBeNull();
  } finally {
    f.folders.errors = oldErrors;
    f.folderQuery.data = original;
    await act(async () => root.unmount());
    client.clear();
  }
});

for (const [before, after] of [[2, 1], [1, 2]]) {
  it(`refreshes displayed pages without replaying old pagination when unread changes from ${before} to ${after}`, async () => {
    const client = new QueryClient();
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const loadedPage = ['mail', 'account', 'threads', 'inbox', 50, 0];
    const restoredPage = ['mail', 'account', 'threads', 'inbox', 50, 50];
    const listThreads = vi.fn().mockResolvedValue([]);
    await client.fetchQuery({ queryKey: loadedPage, queryFn: listThreads });
    const obsoletePage = ['mail', 'account', 'threads', 'inbox', 50, 6550];
    await client.fetchQuery({ queryKey: obsoletePage, queryFn: listThreads });
    client.setQueryData(restoredPage, []);
    listThreads.mockClear();
    const root = createRoot(document.createElement('div'));
    function Harness() { useMailPageLogic(); return null; }
    const original = f.folderQuery.data;
    try {
      f.folderQuery.data = [{ folder_id: 'inbox', display_name: 'Inbox', unread_count: before }] as never[];
      await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
      invalidate.mockClear();
      f.folderQuery.data = [{ folder_id: 'inbox', display_name: 'Inbox', unread_count: after }] as never[];
      await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
      expect(invalidate).toHaveBeenCalledWith({ queryKey: ['mail', 'account', 'threads', 'inbox'], refetchType: 'none' });
      expect(listThreads).toHaveBeenCalledTimes(1);
      expect(client.getQueryState(obsoletePage)?.isInvalidated).toBe(true);
      expect(client.getQueryState(loadedPage)?.status).toBe('success');
      expect(client.getQueryState(restoredPage)?.status).toBe('success');
      expect(client.getQueryState(restoredPage)?.isInvalidated).toBe(true);
    } finally {
      f.folderQuery.data = original;
      await act(async () => root.unmount());
      client.clear();
    }
  });
}

for (const operation of ['trash', 'move'] as const) {
  it(`updates the total immediately for ${operation} and restores it on undo or failure`, async () => {
    vi.useFakeTimers();
    const client = new QueryClient();
    const key = ['mail', 'account', 'thread-count-v2', 'inbox'];
    client.setQueryData(key, 100);
    const root = createRoot(document.createElement('div'));
    let logic!: ReturnType<typeof useMailPageLogic>;
    function Harness() { logic = useMailPageLogic(); return null; }
    const perform = operation === 'trash' ? f.remove : f.move;
    perform.mockReset();
    const remove = async (id: string) => {
      await act(async () => logic.setSelectedThread({ conversation_id: id, accountId: 'account' } as never));
      await act(async () => {
        if (operation === 'trash') logic.moveToTrash(id);
        else await logic.handleMove('archive');
      });
    };
    try {
      await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
      await remove('first');
      expect(logic.threadTotalCount).toBe(99);
      await act(async () => logic.cancelDeletion());
      expect(logic.threadTotalCount).toBe(100);
      await remove('first');
      await act(async () => vi.advanceTimersByTimeAsync(5000));
      const callbacks = perform.mock.calls.at(-1)![1];
      await remove('second');
      expect(logic.threadTotalCount).toBe(98);
      await act(async () => callbacks.onError(new Error('failed')));
      expect(logic.threadTotalCount).toBe(99);
      await act(async () => logic.cancelDeletion());
      expect(logic.threadTotalCount).toBe(100);
    } finally {
      await act(async () => root.unmount());
      client.clear();
      perform.mockReset();
      vi.useRealTimers();
    }
  });
}
