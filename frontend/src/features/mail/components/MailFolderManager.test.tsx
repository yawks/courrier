// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MailFolderManager } from './MailFolderManager';
import { MAIL_KEYS } from '../hooks/useMailQueries';
import type { MailProvider } from '../providers/MailProvider';
import type { MailFolder } from '../types';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
let client: QueryClient;
let folders: MailFolder[];
let provider: MailProvider;
const manage = vi.fn();
const changed = vi.fn();
const close = vi.fn();
const selectors = () => document.querySelectorAll('select');
const choose = async (index: number, value: string) => {
  await act(async () => {
    const select = selectors()[index];
    select.value = value;
    select.dispatchEvent(new Event('change', { bubbles: true }));
  });
};
const input = async (value: string) => {
  await act(async () => {
    const el = document.querySelector('input')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
};
const submit = async () => {
  await act(async () => document.querySelector('form')!.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })));
};
const render = async (props: Partial<ComponentProps<typeof MailFolderManager>> = {}) => {
  await act(async () => root.render(<QueryClientProvider client={client}>
    <MailFolderManager accounts={[{ id: 'one', email: 'one@example.test' }, { id: 'two', email: 'two@example.test' }]}
      providers={new Map([['one', provider], ['two', { ...provider, accountId: 'two' }]])}
      initialAccountId="one" onClose={close} onChanged={changed} {...props} />
  </QueryClientProvider>));
};
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  Object.defineProperty(HTMLDialogElement.prototype, 'showModal', { configurable: true, value: function(this: HTMLDialogElement) { this.open = true; } });
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: Infinity } } });
  folders = [
    { folder_id: 'inbox', display_name: 'Inbox', total_count: 0, unread_count: 0 },
    { folder_id: 'personal', display_name: 'Projects', total_count: 0, unread_count: 0 },
  ];
  manage.mockReset(); changed.mockReset(); close.mockReset();
  provider = { accountId: 'one', providerType: 'ews', listFolders: vi.fn(async () => folders.map(f => ({ ...f }))), manageFolder: manage } as unknown as MailProvider;
  client.setQueryData(MAIL_KEYS.folders('one'), folders.map(f => ({ ...f })));
});
afterEach(async () => {
  await act(async () => root.unmount());
  client.clear(); host.remove(); vi.restoreAllMocks();
});

it('allows creation even with no personal folders and routes it to the chosen account', async () => {
  await render();
  await choose(0, 'two');
  await input('Clients');
  manage.mockResolvedValue(undefined);
  await submit();
  expect(manage).toHaveBeenCalledWith('create', '', 'Clients');
  expect(document.querySelector('[role="status"]')?.textContent).toBe('folderManager.success');
});

it('hides system folders and requires a separate deletion confirmation', async () => {
  await render(); await choose(1, 'delete');
  expect([...selectors()[2].options].map(option => option.value)).toEqual(['', 'personal']);
  await choose(2, 'personal');
  await submit();
  expect(manage).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('folderManager.confirm');
  manage.mockImplementation(async () => { folders = folders.filter(f => f.folder_id !== 'personal'); });
  await submit();
  expect(manage).toHaveBeenCalledTimes(1);
  expect(changed).toHaveBeenCalledWith('one', 'personal', expect.any(Array));
});

it('renames optimistically and prevents duplicate submissions and closing while saving', async () => {
  let finish!: () => void;
  manage.mockImplementation(() => new Promise<void>(resolve => { finish = resolve; }));
  await render(); await choose(1, 'rename'); await choose(2, 'personal'); await input('Clients');
  await submit(); await submit();
  expect(manage).toHaveBeenCalledTimes(1);
  expect(client.getQueryData<MailFolder[]>(MAIL_KEYS.folders('one'))?.[1].display_name).toBe('Clients');
  expect(document.querySelector<HTMLButtonElement>('[type="submit"]')?.disabled).toBe(true);
  await act(async () => document.querySelector('dialog')!.dispatchEvent(new Event('cancel', { cancelable: true })));
  expect(close).not.toHaveBeenCalled();
  folders[1].display_name = 'Clients';
  await act(async () => finish());
  expect(document.querySelector('[role="status"]')).not.toBeNull();
});

it('rolls back a rejected rename and shows the error by the actions', async () => {
  manage.mockRejectedValue(new Error('folder_protected'));
  await render(); await choose(1, 'rename'); await choose(2, 'personal'); await input('Clients');
  await submit();
  expect(client.getQueryData<MailFolder[]>(MAIL_KEYS.folders('one'))?.[1].display_name).toBe('Projects');
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('folderManager.folder_protected');
});

it('reconciles an uncertain success instead of repeating a committed creation', async () => {
  manage.mockImplementation(async () => {
    folders.push({ folder_id: 'new', display_name: 'Clients', total_count: 0, unread_count: 0 });
    throw new Error('timeout');
  });
  await render(); await input('Clients'); await submit();
  expect(manage).toHaveBeenCalledTimes(1);
  expect(document.querySelector('[role="status"]')?.textContent).toBe('folderManager.success');
  expect(document.querySelector('[role="alert"]')).toBeNull();
});

it('does not report a refresh failure as a failed confirmed write', async () => {
  await render(); await input('Clients');
  manage.mockResolvedValue(undefined);
  vi.mocked(provider.listFolders).mockRejectedValue(new Error('offline'));
  await submit();
  expect(document.querySelector('[role="status"]')?.textContent).toBe('folderManager.success');
});

it('rejects invalid names before sending and preserves an existing folder on duplicate creation', async () => {
  await render(); await input('Parent/Child'); await submit();
  expect(manage).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('folderManager.invalidName');
  await input('Projects'); manage.mockRejectedValue(new Error('already exists')); await submit();
  expect(document.querySelector('[role="status"]')).toBeNull();
});

it('opens a contextual rename with the folder prefilled and its account locked', async () => {
  await render({ initialAction: 'rename', initialFolder: folders[1], initialAccountId: 'two' });
  expect(document.querySelectorAll('select')).toHaveLength(0);
  expect(document.querySelector('input')?.value).toBe('Projects');
  expect(document.querySelector('.mail-folder-manager__context')?.textContent).toContain('two@example.test');
  await input('Clients'); manage.mockResolvedValue(undefined); await submit();
  expect(manage).toHaveBeenCalledWith('rename', 'personal', 'Clients');
  expect(changed).toHaveBeenCalledWith('two', 'personal', expect.any(Array));
});

it('opens a contextual deletion without losing its explicit confirmation step', async () => {
  await render({ initialAction: 'delete', initialFolder: folders[1] });
  expect(document.querySelectorAll('select,input')).toHaveLength(0);
  await submit(); expect(manage).not.toHaveBeenCalled();
  expect(document.querySelector('[role="alert"]')?.textContent).toBe('folderManager.confirm');
});
