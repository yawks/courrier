// @vitest-environment jsdom
import { act, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { useMailMutations } from './useMailMutations';
import { useMailThreadReadSync } from './useMailThreadReadSync';
import { MAIL_KEYS } from './useMailQueries';
import type { MailProvider } from '../providers/MailProvider';
import type { MailMessage, MailThread } from '../types';

vi.mock('../../../shared/store/OfflineMailStore', () => ({
  useOfflineMailSettings: () => ({ settings: { enabled: false } }),
}));
vi.mock('./useOfflineMailSync', () => ({ synchronizeOfflineInboxAccount: vi.fn() }));

(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it.each(['gmail', 'ews', 'imap', 'jmap'] as const)('%s: forwards stable reply identity to the send provider', async providerType => {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const root = createRoot(document.createElement('div'));
  let mutations!: ReturnType<typeof useMailMutations>;
  function Harness() { mutations = useMailMutations(); return null; }
  const provider = { providerType, sendMail: vi.fn().mockResolvedValue(undefined) } as unknown as MailProvider;
  const params = {
    to: ['recipient@example.com'], cc: [], bcc: [], subject: 'Reply', bodyHtml: '<p>Body</p>',
    conversationId: 'conversation', replyMessageId: '<parent@example.com>',
    replyToItemId: 'old-parent', replyToChangeKey: 'old-key',
  };
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
    await act(async () => { await mutations.sendMail({ accountId: 'account', provider, ...params }); });
    expect(provider.sendMail).toHaveBeenCalledOnce();
    expect(provider.sendMail).toHaveBeenCalledWith(expect.objectContaining(params));
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it.each([
  ['ews', 'moveThread', false],
  ['ews', 'bulkMove', false],
  ['ews', 'moveThread', true],
  ['gmail', 'moveThread', false],
  ['imap', 'moveThread', false],
  ['jmap', 'moveThread', false],
] as const)('%s: a reply waits for %s (move fails: %s) without blocking other conversations', async (providerType, move, fails) => {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const root = createRoot(document.createElement('div'));
  let mutations!: ReturnType<typeof useMailMutations>;
  function Harness() { mutations = useMailMutations(); return null; }
  let finishMove!: () => void;
  const moving = new Promise<void>((resolve, reject) => {
    finishMove = () => fails ? reject(new Error('Move failed')) : resolve();
  });
  const provider = {
    providerType,
    bulkMoveToFolder: vi.fn(() => moving),
    sendMail: vi.fn().mockResolvedValue(undefined),
  } as unknown as MailProvider;
  const params = { accountId: 'account', provider, conversationId: 'thread' };
  const reply = { ...params, to: ['recipient@example.com'], cc: [], bcc: [], subject: 'Reply', bodyHtml: '', replyToItemId: 'parent' };
  const onMoveError = vi.fn();
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
    await act(async () => {
      mutations[move]({ ...params, conversationIds: ['another-selected-thread', 'thread'], targetFolderId: 'archive' }, { onError: onMoveError });
    });
    expect(provider.bulkMoveToFolder).toHaveBeenCalledOnce();
    let sendReply!: Promise<void>;
    await act(async () => {
      sendReply = mutations.sendMail(reply);
      await mutations.sendMail({ ...reply, conversationId: 'unrelated-thread' });
    });
    expect(provider.sendMail).toHaveBeenCalledOnce();
    expect(provider.sendMail).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: 'unrelated-thread' }));
    await act(async () => {
      finishMove();
      await sendReply;
    });
    expect(onMoveError).toHaveBeenCalledTimes(fails ? 1 : 0);
    expect(provider.sendMail).toHaveBeenCalledTimes(2);
    expect(provider.sendMail).toHaveBeenLastCalledWith(expect.objectContaining({ conversationId: 'thread' }));
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it.each(['gmail', 'ews', 'imap', 'jmap'] as const)('%s: reads each opened message independently, preserving unread siblings and other accounts', async providerType => {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const root = createRoot(document.createElement('div'));
  let mutations!: ReturnType<typeof useMailMutations>;
  function Harness() { mutations = useMailMutations(); return null; }
  const messages = ['first', 'second'].map(item_id => ({ item_id, change_key: 'key', is_read: false })) as MailMessage[];
  const key = [...MAIL_KEYS.threads('account', 'inbox'), 50, 0];
  const unifiedKey = ['mail', 'all', 'threads', 'inbox'];
  const messageKey = [...MAIL_KEYS.thread('account', 'thread'), 'inbox', false, false];
  const row = { conversation_id: 'thread', accountId: 'account', message_count: 2, unread_count: 2 } as MailThread;
  const other = { ...row, accountId: 'other' };
  client.setQueryData(key, [row]);
  client.setQueryData(unifiedKey, [row, other]);
  client.setQueryData(messageKey, messages);
  const provider = { providerType, markRead: vi.fn().mockResolvedValue(undefined), markUnread: vi.fn().mockResolvedValue(undefined), getThread: vi.fn() } as unknown as MailProvider;
  await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
  const mark = async (message: MailMessage, read = true) => act(async () => {
    await new Promise<void>(resolve => mutations.markRead({ accountId: 'account', provider, conversationId: 'thread', read, specificMessages: [message] }, { onSettled: () => resolve() }));
  });
  try {
    await mark(messages[0]);
    expect(client.getQueryData(key)).toEqual([{ ...row, unread_count: 1 }]);
    expect(client.getQueryData(unifiedKey)).toEqual([{ ...row, unread_count: 1 }, other]);
    expect(client.getQueryData(messageKey)).toEqual([{ ...messages[0], is_read: true }, messages[1]]);
    await mark(messages[1]);
    expect(client.getQueryData(key)).toEqual([{ ...row, unread_count: 0 }]);
    expect(provider.markRead).toHaveBeenNthCalledWith(1, [{ item_id: 'first', change_key: 'key', conversation_id: 'thread' }]);
    expect(provider.markRead).toHaveBeenNthCalledWith(2, [{ item_id: 'second', change_key: 'key', conversation_id: 'thread' }]);
    await mark({ ...messages[0], is_read: true }, false);
    expect(provider.markUnread).toHaveBeenCalledWith([{ item_id: 'first', change_key: 'key', conversation_id: 'thread' }]);
    expect(client.getQueryData(unifiedKey)).toEqual([{ ...row, unread_count: 1 }, other]);
    expect(client.getQueryData(messageKey)).toEqual([messages[0], { ...messages[1], is_read: true }]);
    expect(provider.getThread).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it('restores each folder and page after a read failure, then can mark another email read', async () => {
  const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
  const root = createRoot(document.createElement('div'));
  let mutations!: ReturnType<typeof useMailMutations>;
  let displayedThreads!: MailThread[];
  function Harness() {
    mutations = useMailMutations();
    const [threads, setThreads] = useState([...page, ...otherPage]);
    displayedThreads = threads;
    useMailThreadReadSync(setThreads, 'account', 'inbox', false);
    return null;
  }
  const first = { item_id: 'first', change_key: 'key', is_read: false } as MailMessage;
  const second = { item_id: 'second', change_key: 'key', is_read: false } as MailMessage;
  const pageKey = [...MAIL_KEYS.threads('account', 'inbox'), 50, 0];
  const otherPageKey = [...MAIL_KEYS.threads('account', 'inbox'), 50, 50];
  const messageKey = [...MAIL_KEYS.thread('account', 'first'), 'inbox', false, false];
  const archiveKey = [...MAIL_KEYS.thread('account', 'first'), 'archive', false, false];
  const secondMessageKey = [...MAIL_KEYS.thread('account', 'second'), 'inbox', false, false];
  const page = [{ conversation_id: 'first', unread_count: 1, message_count: 1 }] as MailThread[];
  const otherPage = [{ conversation_id: 'second', unread_count: 1, message_count: 1 }] as MailThread[];
  const archiveMessages = [{ ...first, body_html: 'archive body' }];
  const searchKey = MAIL_KEYS.search('account', 'query');
  client.setQueryData(searchKey, [...page, ...otherPage]);
  client.setQueryData(pageKey, page);
  client.setQueryData(otherPageKey, otherPage);
  client.setQueryData(messageKey, [first]);
  client.setQueryData(archiveKey, archiveMessages);
  client.setQueryData(secondMessageKey, [second]);
  const provider = { markRead: vi.fn()
    .mockRejectedValueOnce(new Error('ErrorItemNotFound: Item not found.'))
    .mockResolvedValueOnce(undefined) } as unknown as MailProvider;
  await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
  const markRead = async (conversationId: string, message: MailMessage) => {
    await act(async () => {
      await new Promise<void>(resolve => mutations.markRead({
        accountId: 'account', provider, conversationId, read: true, specificMessages: [message],
      }, { onSettled: () => resolve() }));
    });
  };
  try {
    await markRead('first', first);
    expect(client.getQueryData(pageKey)).toEqual(page);
    expect(client.getQueryData(otherPageKey)).toEqual(otherPage);
    expect(client.getQueryData(messageKey)).toEqual([first]);
    expect(client.getQueryData(archiveKey)).toEqual(archiveMessages);
    expect(client.getQueryData(searchKey)).toEqual([...page, ...otherPage]);
    expect(displayedThreads).toEqual([...page, ...otherPage]);
    await markRead('second', second);
    expect(client.getQueryData(searchKey)).toEqual([page[0], { ...otherPage[0], unread_count: 0 }]);
    expect(displayedThreads).toEqual([page[0], { ...otherPage[0], unread_count: 0 }]);
    expect(client.getQueryData(secondMessageKey)).toEqual([{ ...second, is_read: true }]);
    expect(client.getQueryData(otherPageKey)).toEqual([{ ...otherPage[0], unread_count: 0 }]);
    expect(client.getQueryData(messageKey)).toEqual([first]);
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

for (const operation of ['moveThread', 'moveToTrash', 'deletePermanently', 'bulkMove', 'bulkDelete', 'snoozeThread'] as const) {
  for (const fails of [false, true]) {
    it(`${operation}: ${fails ? 'keeps cached messages on failure' : 'discards obsolete headers and bodies after success'}`, async () => {
      const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
      const root = createRoot(document.createElement('div'));
      let mutations!: ReturnType<typeof useMailMutations>;
      function Harness() {
        mutations = useMailMutations();
        return null;
      }
      const headersKey = [...MAIL_KEYS.thread('account', 'conversation'), 'inbox', false, false];
      const bodyKey = ['mail', 'account', 'message-content', 'conversation', 'old-item'];
      const otherKey = [...MAIL_KEYS.thread('other-account', 'conversation'), 'inbox'];
      const headers = [{ item_id: 'old-item' }];
      client.setQueryData(headersKey, headers);
      client.setQueryData(bodyKey, { body_html: 'cached' });
      client.setQueryData(otherKey, headers);
      const pageKey = [...MAIL_KEYS.threads('account', 'inbox'), 50, 0];
      const otherPageKey = [...MAIL_KEYS.threads('other-account', 'inbox'), 50, 0];
      const rows = [{ conversation_id: 'conversation' }, { conversation_id: 'neighbour' }];
      client.setQueryData(pageKey, rows);
      client.setQueryData(otherPageKey, rows);
      const perform = vi.fn(async () => {
        if (fails) throw new Error('Exchange unavailable');
        // Simulate a refresh restoring the row after optimistic removal.
        client.setQueryData(pageKey, rows);
      });
      const provider = {
        getThread: async () => headers,
        snooze: perform,
        bulkMoveToFolder: perform,
        moveToTrash: perform,
        permanentlyDelete: perform,
        bulkMoveToTrash: perform,
      } as unknown as MailProvider;
      await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
      try {
        await act(async () => {
          await new Promise<void>(resolve => {
            const callbacks = { onSettled: () => resolve() };
            const params = { accountId: 'account', provider, conversationId: 'conversation', conversationIds: ['conversation'], targetFolderId: 'archive', permanent: false, until: '2099-01-01T10:00:00Z' };
            mutations[operation](params, callbacks);
          });
        });
        expect(perform).toHaveBeenCalledOnce();
        expect(client.getQueryData(headersKey)).toEqual(fails ? headers : undefined);
        expect(client.getQueryData(bodyKey)).toEqual(fails ? { body_html: 'cached' } : undefined);
        expect(client.getQueryData(otherKey)).toEqual(headers);
        if (!fails) expect(client.getQueryData(pageKey)).toEqual([rows[1]]);
        expect(client.getQueryData(otherPageKey)).toEqual(rows);
      } finally {
        await act(async () => root.unmount());
        client.clear();
      }
    });
  }
}

for (const providerType of ['jmap', 'gmail'] as const) {
  for (const operation of ['moveToTrash', 'deletePermanently'] as const) {
    it(`${providerType} ${operation} resolves consecutive draft message IDs and preserves sent messages`, async () => {
      const client = new QueryClient({ defaultOptions: { mutations: { retry: false } } });
      const root = createRoot(document.createElement('div'));
      let mutations!: ReturnType<typeof useMailMutations>;
      function Harness() { mutations = useMailMutations(); return null; }
      const perform = vi.fn(async () => {});
      const provider = {
        providerType,
        getThread: vi.fn(async (id: string) => [
          { item_id: `${id}-sent`, is_draft: false },
          { item_id: `${id}-draft`, is_draft: true },
        ]),
        moveToTrash: perform,
        permanentlyDelete: perform,
      } as unknown as MailProvider;
      const pageKey = [...MAIL_KEYS.threads('account', 'drafts'), 50, 0];
      client.setQueryData(pageKey, [{ conversation_id: 'first' }, { conversation_id: 'second' }]);
      try {
        await act(async () => root.render(<QueryClientProvider client={client}><Harness /></QueryClientProvider>));
        for (const conversationId of ['first', 'second']) {
          await act(async () => {
            await new Promise<void>((resolve, reject) => mutations[operation]({
              accountId: 'account', provider, conversationId, isDraft: true,
            }, { onSuccess: () => resolve(), onError: reject }));
          });
        }
        expect(perform.mock.calls).toEqual([['first-draft'], ['second-draft']]);
        expect(client.getQueryData(pageKey)).toEqual([]);
      } finally {
        await act(async () => root.unmount());
        client.clear();
      }
    });
  }
}
