// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { expect, it, vi } from 'vitest';
import { ThreadDetail, type ThreadDetailProps } from './ThreadDetail';
import type { MailMessage, MailThread } from '../types';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../../shared/platform/notificationOpening', () => ({ useNotificationOpening: () => null }));
vi.mock('./MessageBlockHeader', () => ({ MessageBlockHeader: ({ message, onToggleExpand, onToggleRead }: { message: MailMessage; onToggleExpand: () => void; onToggleRead: (msg: MailMessage) => void }) => <>
  <button data-message={message.item_id} onClick={onToggleExpand}>{message.item_id}</button>
  <button data-toggle-read={message.item_id} onClick={() => onToggleRead(message)}>Toggle read</button>
</> }));
vi.mock('./EmailHtmlBody', () => ({ EmailHtmlBody: () => null }));
vi.mock('./ICSInvitationCard', () => ({ ICSInvitationCard: () => null }));
vi.mock('./MailComposer', () => ({ MailComposer: () => null }));
vi.mock('./CollapsedMessagesBar', () => ({ CollapsedMessagesBar: ({ messages, onExpand }: { messages: MailMessage[]; onExpand: () => void }) =>
  <button data-history-count={messages.length} onClick={onExpand}>Previous messages</button>,
}));
vi.mock('./FolderPickerPopover', () => ({ FolderPickerPopover: () => null }));

it('reads only opened blocks and leaves incoming messages collapsed and unread', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} });
  const container = document.createElement('div');
  const root = createRoot(container);
  const client = new QueryClient();
  const onMarkRead = vi.fn();
  const props = { messagesLoading: false, replyingTo: null, contacts: [], moveFolders: [], supportsSnooze: false, onMarkRead, onToggleRead: vi.fn() } as unknown as ThreadDetailProps;
  const message = (id: string, read = false) => ({ item_id: id, is_read: read, subject: 'Mail', date_time_received: '', attachments: [] }) as unknown as MailMessage;
  const render = async (messages: MailMessage[], fetching = false, conversationId = 'thread') => {
    const thread = { conversation_id: conversationId, accountId: 'account', topic: 'Mail', unread_count: messages.filter(m => !m.is_read).length } as MailThread;
    await act(async () => root.render(<QueryClientProvider client={client}><ThreadDetail {...props} thread={thread} messages={messages} messagesFetching={fetching} /></QueryClientProvider>));
  };
  const open = async (id: string) => act(async () => { (container.querySelector(`[data-message="${id}"]`) as HTMLButtonElement).click(); });
  try {
    await render([message('older'), message('latest')], true);
    expect(onMarkRead).not.toHaveBeenCalled();
    await render([message('older'), message('latest')]);
    expect(onMarkRead.mock.calls.map(([msgs]) => msgs.map((m: MailMessage) => m.item_id))).toEqual([['latest']]);
    await render([message('older'), message('latest', true), message('new-1'), message('new-2')]);
    expect(container.querySelectorAll('[data-message]')).toHaveLength(4);
    expect(container.querySelectorAll('.mail-message-block__body')).toHaveLength(1);
    expect(onMarkRead).toHaveBeenCalledTimes(1);
    await open('new-1');
    expect(onMarkRead.mock.calls.at(-1)?.[0]).toEqual([message('new-1')]);
    await open('new-2');
    expect(onMarkRead.mock.calls.at(-1)?.[0]).toEqual([message('new-2')]);
    await render([message('older'), message('latest'), message('new-1'), message('new-2')]);
    expect(onMarkRead).toHaveBeenCalledTimes(3);
    await open('older');
    expect(onMarkRead.mock.calls.at(-1)?.[0]).toEqual([message('older')]);
    await render([message('other', true)], false, 'other');
    await render([message('latest')]);
    expect(onMarkRead).toHaveBeenCalledTimes(5);
    const history = Array.from({ length: 5 }, (_, i) => message(`history-${i}`, true));
    const recent = [message('first-unread'), message('already-read', true), message('last-unread')];
    await render([...history, ...recent], false, 'long-thread');
    const visible = () => Array.from(container.querySelectorAll('[data-message]'), node => node.getAttribute('data-message'));
    expect(visible()).toEqual(['first-unread', 'already-read', 'last-unread']);
    await render([...history, ...recent.map(m => ({ ...m, is_read: true }))], false, 'long-thread');
    expect(visible()).toEqual(['first-unread', 'already-read', 'last-unread']);
    await render([...history.slice(1), ...recent], false, 'short-history');
    expect(visible()).toHaveLength(7);
    const completeHistory = Array.from({ length: 45 }, (_, i) => message(`cached-${i}`, true));
    await render(completeHistory.slice(-1), false, 'late-history');
    expect(container.querySelector('[data-history-count]')).toBeNull();
    await render(completeHistory, false, 'late-history');
    expect(visible()).toEqual(['cached-44']);
    expect(container.querySelector('[data-history-count]')?.getAttribute('data-history-count')).toBe('44');
    await act(async () => container.querySelector<HTMLButtonElement>('[data-history-count]')!.click());
    expect(visible()).toHaveLength(45);
    const readThread = ['a', 'middle', 'z'].map(id => message(id, true));
    await render(readThread, false, 'manual');
    await open('middle');
    onMarkRead.mockClear();
    await act(async () => { container.querySelector<HTMLButtonElement>('[data-toggle-read="middle"]')!.click(); });
    expect(props.onToggleRead).toHaveBeenCalledWith(readThread[1]);
    await render([readThread[0], message('middle'), readThread[2]], false, 'manual');
    expect(onMarkRead).not.toHaveBeenCalled();
    await open('middle');
    await open('middle');
    expect(onMarkRead).toHaveBeenCalledWith([message('middle')]);
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});

it('reveals deleted history only on request and does not automatically mark its messages as read', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, requestAnimationFrame: () => 0, cancelAnimationFrame: () => {} });
  const host = document.createElement('div'), root = createRoot(host), client = new QueryClient();
  const makeMessage = (item_id: string) => ({
    item_id, subject: 'Subject', is_read: false, body_loaded: true, body_html: '<p>Body</p>',
    attachments: [], to_recipients: [], cc_recipients: [], date_time_received: '2026-12-01',
  }) as unknown as MailMessage;
  const onMarkRead = vi.fn();
  const getDeletedThreadCount = vi.fn().mockResolvedValue(44);
  const getDeletedThreadMessages = vi.fn().mockResolvedValue([makeMessage('deleted')]);
  const provider = { accountId: 'account', getDeletedThreadCount, getDeletedThreadMessages } as unknown as NonNullable<ThreadDetailProps['provider']>;
  const props = {
    thread: { conversation_id: 'history', accountId: 'account', topic: 'Subject', message_count: 45 },
    messages: [makeMessage('active')], provider, contacts: [], moveFolders: [], supportsSnooze: false,
    onMarkRead, onToggleRead: vi.fn(),
  } as unknown as ThreadDetailProps;
  try {
    await act(async () => root.render(<QueryClientProvider client={client}><ThreadDetail {...props} /></QueryClientProvider>));
    await act(async () => {
      await client.refetchQueries({ queryKey: ['mail', 'account', 'deleted-thread-count', 'history'] });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(host.querySelector('.mail-deleted-history__toggle')).not.toBeNull();
    expect(getDeletedThreadMessages).not.toHaveBeenCalled();
    expect(host.querySelector('[data-message="deleted"]')).toBeNull();
    onMarkRead.mockClear();
    await act(async () => host.querySelector<HTMLButtonElement>('.mail-deleted-history__toggle')!.click());
    await act(async () => {
      await client.refetchQueries({ queryKey: ['mail', 'account', 'deleted-thread-messages', 'history'] });
      await new Promise(resolve => setTimeout(resolve, 0));
    });
    expect(host.querySelector('[data-message="deleted"]')).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('[data-message="deleted"]')!.click());
    expect(onMarkRead).not.toHaveBeenCalled();
    expect(host.querySelector('.mail-deleted-history__toggle')?.getAttribute('aria-expanded')).toBe('true');
    await act(async () => host.querySelector<HTMLButtonElement>('.mail-deleted-history__toggle')!.click());
    expect(host.querySelector('[data-message="deleted"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    client.clear();
  }
});
