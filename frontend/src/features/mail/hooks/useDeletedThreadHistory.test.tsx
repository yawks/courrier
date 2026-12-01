// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { useDeletedThreadHistory } from './useDeletedThreadHistory';
import { MAIL_KEYS } from './useMailQueries';
import type { MailProvider } from '../providers/MailProvider';

it('loads envelopes only on expansion, deduplicates clicks and isolates the active cache', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  const activeKey = MAIL_KEYS.thread('account', 'thread');
  client.setQueryData(activeKey, [{ item_id: 'active' }]);
  const getDeletedThreadCount = vi.fn().mockResolvedValue(44);
  const getDeletedThreadMessages = vi.fn().mockResolvedValue([{ item_id: 'deleted' }]);
  const provider = { accountId: 'account', getDeletedThreadCount, getDeletedThreadMessages } as unknown as MailProvider;
  const host = document.createElement('div'), root = createRoot(host);
  let history!: ReturnType<typeof useDeletedThreadHistory>;
  function Reader({ id }: { id: string }) {
    history = useDeletedThreadHistory(provider, id, true);
    return <button onClick={history.toggle}>{history.count.data}</button>;
  }
  const render = async (id = 'thread') => act(async () => root.render(<QueryClientProvider client={client}><Reader id={id} /></QueryClientProvider>));
  try {
    await render();
    expect(getDeletedThreadCount).toHaveBeenCalledWith('thread');
    expect(getDeletedThreadMessages).not.toHaveBeenCalled();
    await act(async () => { host.querySelector('button')!.click(); host.querySelector('button')!.click(); });
    expect(getDeletedThreadMessages).toHaveBeenCalledOnce();
    expect(client.getQueryData(['mail', 'account', 'deleted-thread-messages', 'thread'])).toEqual([{ item_id: 'deleted', is_deleted: true }]);
    expect(client.getQueryData(activeKey)).toEqual([{ item_id: 'active' }]);
    await render('other-thread');
    expect(history.expanded).toBe(false);
    expect(getDeletedThreadMessages).toHaveBeenCalledOnce();
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it('allows retrying a failed deleted-history request without changing active data', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const client = new QueryClient({ defaultOptions: { queries: { retryDelay: 0 } } });
  const getDeletedThreadMessages = vi.fn().mockRejectedValue(new Error('Unavailable'));
  const provider = { accountId: 'account', getDeletedThreadCount: async () => 1, getDeletedThreadMessages } as unknown as MailProvider;
  let history!: ReturnType<typeof useDeletedThreadHistory>;
  function Reader() { history = useDeletedThreadHistory(provider, 'thread', true); return null; }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Reader /></QueryClientProvider>));
    await act(async () => history.toggle());
    await act(async () => { await history.messages.refetch(); });
    expect(client.getQueryState(['mail', 'account', 'deleted-thread-messages', 'thread'])?.status).toBe('error');
    getDeletedThreadMessages.mockResolvedValueOnce([{ item_id: 'recovered' }]);
    await act(async () => { await history.messages.refetch(); });
    expect(client.getQueryState(['mail', 'account', 'deleted-thread-messages', 'thread'])?.status).toBe('success');
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it.each(['success', 'failure', 'uncertain-success'] as const)('restores a single message with optimistic cache reconciliation: %s', async outcome => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const message = { item_id: 'deleted', message_id: '<stable>', date_time_received: '2026-12-01', is_deleted: true };
  const saved = { ...message, item_id: 'moved', is_deleted: false };
  let finish!: () => void;
  const restoreMessage = vi.fn(() => new Promise<void>((resolve, reject) => {
    finish = () => outcome === 'success' ? resolve() : reject(new Error('network'));
  }));
  const provider = {
    accountId: 'account', restoreMessage,
    getDeletedThreadCount: async () => 1,
    getDeletedThreadMessages: async () => [message],
    getThread: vi.fn().mockResolvedValue(outcome === 'failure' ? [] : [saved]),
  } as unknown as MailProvider;
  const activeKey = [...MAIL_KEYS.thread('account', 'thread'), 'inbox', false, false];
  client.setQueryData(activeKey, []);
  let history!: ReturnType<typeof useDeletedThreadHistory>;
  function Reader() { history = useDeletedThreadHistory(provider, 'thread', true); return null; }
  const root = createRoot(document.createElement('div'));
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><Reader /></QueryClientProvider>));
    let task!: Promise<void>;
    await act(async () => {
      task = history.restore!(message as never);
      void history.restore!(message as never);
      await Promise.resolve();
    });
    expect(restoreMessage).toHaveBeenCalledOnce();
    expect(client.getQueryData(activeKey)).toEqual([{ ...message, is_deleted: false }]);
    await act(async () => { finish(); await task; });
    expect(client.getQueryData(activeKey)).toEqual(outcome === 'failure' ? [] : [saved]);
    if (outcome === 'failure') expect(history.restoreErrors.deleted).toBe('failed');
    else expect(client.getQueryData(['mail', 'account', 'deleted-thread-count', 'thread'])).toBe(0);
  } finally { await act(async () => root.unmount()); client.clear(); }
});
