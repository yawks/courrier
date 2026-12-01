// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { MessageBlockHeader } from './MessageBlockHeader';
import type { MailMessage } from '../types';
vi.mock('../../../shared/store/ThemeStore', () => ({ useTheme: () => ({ resolved: 'light' }) }));
vi.mock('./ContactAvatar', () => ({ ContactAvatar: () => null }));
vi.mock('./OriginalMessageModal', () => ({ OriginalMessageModal: () => null }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
it('offers the hidden content action only when needed and closes the menu on toggle', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host), toggle = vi.fn(), expand = vi.fn();
  const message = { item_id: '1', from_name: 'Sender', from_email: 'sender@example.com', to_recipients: [], cc_recipients: [], date_time_received: '2026-10-14', attachments: [], subject: 'Test' } as unknown as MailMessage;
  const render = async (hidden: boolean, showing = false) => act(async () => root.render(<MessageBlockHeader message={message} expanded onToggleExpand={expand} onReply={vi.fn()} onReplyAll={vi.fn()} onForward={vi.fn()} onTrash={vi.fn()} onToggleRead={vi.fn()} hasHiddenContent={hidden} showHiddenContent={showing} onToggleHiddenContent={toggle} />));
  const open = async () => act(async () => { Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes('mail.actions'))!.click(); });
  await render(false); await open();
  expect(host.textContent).not.toContain('settings.mailContentRules.showOriginal');
  await render(true);
  const action = Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes('settings.mailContentRules.showOriginal'))!;
  await act(async () => action.click());
  expect(toggle).toHaveBeenCalledOnce(); expect(expand).not.toHaveBeenCalled();
  expect(host.querySelector('.mail-actions-menu')).toBeNull();
  await render(true, true); await open();
  expect(host.textContent).toContain('settings.mailContentRules.hideOriginal');
  expect(host.querySelector('button[aria-pressed="true"]')).not.toBeNull();
  await act(async () => root.unmount()); host.remove();
});

it('renders a folded accordion row with a body preview and exposes its collapsed state', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.append(host);
  const root = createRoot(host), expand = vi.fn();
  const message = {
    item_id: 'folded', from_name: 'Sender', from_email: 'sender@example.com',
    to_recipients: [], cc_recipients: [], date_time_received: '2026-10-14',
    attachments: [], subject: 'Repeated conversation subject', body_text: 'A useful message preview',
  } as unknown as MailMessage;
  const render = async () => act(async () => root.render(<MessageBlockHeader
    message={message} expanded={false} onToggleExpand={expand}
    onReply={vi.fn()} onReplyAll={vi.fn()} onForward={vi.fn()}
    onTrash={vi.fn()} onToggleRead={vi.fn()}
  />));
  await render();
  const button = host.querySelector('button')!;
  expect(button.getAttribute('aria-expanded')).toBe('false');
  expect(host.querySelector('.mail-message-block__preview--collapsed')?.textContent).toBe('A useful message preview');
  expect(host.textContent).not.toContain(message.subject);
  await act(async () => button.click());
  expect(expand).toHaveBeenCalledOnce();
  message.body_text = '';
  await render();
  expect(host.querySelector('.mail-message-block__preview--collapsed')?.textContent).toBe('');
  await act(async () => root.unmount()); host.remove();
});

it('labels deleted messages and omits the delete action in their menu', async () => {
  (globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'), root = createRoot(host);
  const message = {
    item_id: 'deleted', is_deleted: true, is_read: true, from_name: 'Sender',
    from_email: 'sender@example.com', to_recipients: [], cc_recipients: [],
    date_time_received: '2026-12-01', attachments: [], subject: 'Subject',
  } as unknown as MailMessage;
  const onTrash = vi.fn();
  try {
    await act(async () => root.render(<MessageBlockHeader message={message} expanded
      onToggleExpand={vi.fn()} onReply={vi.fn()} onReplyAll={vi.fn()}
      onForward={vi.fn()} onTrash={onTrash} onToggleRead={vi.fn()} />));
    expect(host.querySelector('.mail-deleted-badge')?.textContent).toBe('mail.reader.deleted');
    await act(async () => Array.from(host.querySelectorAll('button')).find(button => button.textContent?.includes('mail.actions'))!.click());
    expect(host.querySelector('.mail-actions-menu')).not.toBeNull();
    expect(host.querySelector('.mail-actions-menu__item--danger')).toBeNull();
    expect(onTrash).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});

it('provides a separate restore button in folded rows without triggering expansion', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });
  const host = document.createElement('div'), root = createRoot(host);
  const restore = vi.fn(), expand = vi.fn();
  const message = { item_id: 'deleted', is_deleted: true, from_name: 'Sender', to_recipients: [], cc_recipients: [], date_time_received: '2026-12-01' } as unknown as MailMessage;
  try {
    await act(async () => root.render(<MessageBlockHeader message={message} expanded={false}
      onToggleExpand={expand} onRestore={restore} onReply={vi.fn()} onReplyAll={vi.fn()}
      onForward={vi.fn()} onTrash={vi.fn()} onToggleRead={vi.fn()} />));
    expect(host.querySelector('button button')).toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('.mail-deleted-badge--restore')!.click());
    expect(restore).toHaveBeenCalledWith(message);
    expect(expand).not.toHaveBeenCalled();
  } finally { await act(async () => root.unmount()); }
});
