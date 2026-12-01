// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider, onlineManager } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { MAIL_KEYS, useMailThreads, useAllAccountThreads, useMailConversation } from './useMailQueries';
import { queryClient } from '../../../shared/queryClient';
import type { MailProvider } from '../providers/MailProvider';
import type { MailMessage } from '../types';

vi.mock('../../../shared/platform', () => ({ platform: { isNativeAndroid: true } }));

it.each(['ews', 'gmail', 'imap', 'jmap'])('reloads a fresh partial conversation instead of hiding the announced history (%s)', async providerType => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = [...MAIL_KEYS.thread('account', 'history'), 'inbox', false, false];
  const messages = Array.from({ length: 45 }, (_, i) => ({ item_id: `message-${i}` })) as MailMessage[];
  client.setQueryData(key, messages.slice(-1));
  const getThread = vi.fn().mockResolvedValue(messages);
  const provider = { providerType, getThread } as unknown as MailProvider;
  function Conversation() {
    const query = useMailConversation('account', 'history', provider, 'inbox', false, false, 45);
    return <span>{query.data.length}</span>;
  }
  const host = document.createElement('div'), root = createRoot(host);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Conversation /></QueryClientProvider>));
    expect(getThread).toHaveBeenCalledOnce();
    expect(getThread).toHaveBeenCalledWith('history', false, false, true, 45);
    expect(client.getQueryData(key)).toEqual(messages);
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it('does not reload a fresh complete conversation unnecessarily', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const key = [...MAIL_KEYS.thread('account', 'complete'), 'inbox', false, false];
  client.setQueryData(key, [{ item_id: 'only-message' }]);
  const getThread = vi.fn();
  const provider = { getThread } as unknown as MailProvider;
  function Conversation() {
    useMailConversation('account', 'complete', provider, 'inbox', false, false, 1);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Conversation /></QueryClientProvider>));
    expect(getThread).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it.each([false, true])('refreshes a fresh cached Android inbox on mount (unified: %s)', async unified => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const client = new QueryClient({ defaultOptions: { queries: { staleTime: 30_000, retry: false } } });
  const key = [...MAIL_KEYS.threads('account', 'inbox'), 50, 0];
  client.setQueryData(key, [{ conversation_id: 'deleted-from-notification' }]);
  const listThreads = vi.fn().mockResolvedValue([]);
  const provider = { listThreads } as unknown as MailProvider;
  function SingleInbox() { useMailThreads('account', 'inbox', provider); return null; }
  function UnifiedInbox() { useAllAccountThreads('inbox', [{ id: 'account', provider, label: 'Account' }]); return null; }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}>{unified ? <UnifiedInbox /> : <SingleInbox />}</QueryClientProvider>));
    expect(listThreads).toHaveBeenCalledWith('inbox', 50, 0);
    expect(client.getQueryData(key)).toEqual([]);
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it.each([false, true])('retrieves unread Inbox rows independently of a fresh read-only first page (unified: %s)', async unified => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const client = new QueryClient();
  const key = [...MAIL_KEYS.threads('account', 'inbox'), 50, 0];
  const read = [{ conversation_id: 'read', unread_count: 0 }];
  client.setQueryData(key, read);
  const unread = Array.from({ length: 7 }, (_, i) => ({ conversation_id: `unread-${i}`, unread_count: 1 }));
  const provider = { listUnreadInboxThreads: vi.fn().mockResolvedValue(unread), listThreads: vi.fn() } as unknown as MailProvider;
  function Single() { useMailThreads('account', 'inbox', provider, 50, 0, true); return null; }
  function Unified() { useAllAccountThreads('inbox', [{ id: 'account', provider, label: 'Account' }], 50, 0, true, true); return null; }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}>{unified ? <Unified /> : <Single />}</QueryClientProvider>));
    expect(provider.listUnreadInboxThreads).toHaveBeenCalledWith(50, 0);
    expect(provider.listThreads).not.toHaveBeenCalled();
    expect(client.getQueryData([...key, 'unread'])).toEqual(unread);
    expect(client.getQueryData(key)).toEqual(read);
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it.each(['ews', 'gmail', 'imap', 'jmap'])('loads the inbox and notification conversation despite a stale offline WebView (%s)', async providerType => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  client.setQueryDefaults(['mail'], queryClient.getQueryDefaults(['mail']));
  const listThreads = vi.fn().mockResolvedValue([{ conversation_id: 'notification' }]);
  const getThread = vi.fn().mockResolvedValue([{ item_id: 'message' }]);
  const provider = { providerType, listThreads, getThread } as unknown as MailProvider;
  function Mail() {
    useMailThreads('account', 'inbox', provider);
    useMailConversation('account', 'notification', provider, 'inbox', false, false, 3);
    return null;
  }
  const root = createRoot(document.createElement('div'));
  onlineManager.setOnline(false);
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Mail /></QueryClientProvider>));
    expect(listThreads).toHaveBeenCalledOnce();
    expect(getThread).toHaveBeenCalledWith('notification', false, false, true, 3);
    expect(client.getQueryState([...MAIL_KEYS.threads('account', 'inbox'), 50, 0])?.status).toBe('success');
    expect(client.getQueryState([...MAIL_KEYS.thread('account', 'notification'), 'inbox', false, false])?.status).toBe('success');
    expect(client.getDefaultOptions().mutations?.networkMode).toBeUndefined();
    expect(client.getQueryDefaults(['calendar']).networkMode).toBeUndefined();
  } finally {
    await act(async () => root.unmount());
    client.clear();
    onlineManager.setOnline(true);
  }
});
