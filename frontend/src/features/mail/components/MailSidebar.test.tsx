// @vitest-environment jsdom
import { act, type ComponentProps } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MailSidebar, type DynamicFolderEntry } from './MailSidebar';

vi.mock('react-i18next', () => ({ useTranslation: () => ({
  t: (key: string, values?: { name?: string }) => values?.name ? `${key}: ${values.name}` : key,
}) }));
let root: ReturnType<typeof createRoot>;
let host: HTMLDivElement;
const manage = vi.fn();
const select = vi.fn();
const folder: DynamicFolderEntry = { folder_id: 'projects', display_name: 'Projects', total_count: 0, unread_count: 0, accountId: 'one', accountLabel: 'one@example.test' };
const render = async (folders = [folder], props: Partial<ComponentProps<typeof MailSidebar>> = {}) => {
  await act(async () => root.render(<MemoryRouter><MailSidebar unified selectedFolder="inbox"
    onCompose={() => {}} onSelectFolder={select} onManageFolders={manage} dynamicFolders={folders} {...props} /></MemoryRouter>));
};
const click = async (selector: string) => {
  await act(async () => document.querySelector<HTMLButtonElement>(selector)!.click());
};
const key = async (value: string) => {
  await act(async () => document.activeElement?.dispatchEvent(new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })));
};
beforeEach(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host);
  manage.mockClear(); select.mockClear();
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });

it('puts the disclosure before the Folders label and creation beside it, including with no folders', async () => {
  await render([]);
  const header = document.querySelector('.mail-folders-header')!;
  const toggle = header.querySelector('h3 button')!;
  expect(toggle.firstElementChild?.tagName.toLowerCase()).toBe('svg');
  expect(toggle.getAttribute('aria-expanded')).toBe('false');
  const list = document.getElementById(toggle.getAttribute('aria-controls')!)!;
  expect(list.hidden).toBe(true);
  await click('.mail-folders-header__toggle');
  expect(list.hidden).toBe(false);
  await click('.mail-folders-header > .mail-folder-action');
  expect(manage).toHaveBeenCalledWith({ action: 'create' });
  expect(toggle.getAttribute('aria-expanded')).toBe('true');
  expect(document.querySelector('button[aria-label="folderManager.title"]')).toBeNull();
});

it.each(['rename', 'delete'] as const)('opens %s for the exact folder without selecting or navigating it', async action => {
  await render(); await click('.mail-folders-header__toggle');
  await click('.mail-folder-row .mail-folder-action');
  expect(document.querySelector('.mail-folder-menu')?.parentElement).toBe(document.body);
  await click(`.mail-folder-menu button${action === 'delete' ? ':last-child' : ':first-child'}`);
  expect(manage).toHaveBeenCalledWith({ action, folder });
  expect(select).not.toHaveBeenCalled();
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it('supports arrows, Home/End, Escape and focus return without closing the folder section', async () => {
  await render(); await click('.mail-folders-header__toggle');
  const trigger = document.querySelector<HTMLButtonElement>('.mail-folder-row .mail-folder-action')!;
  trigger.focus();
  await key('ArrowDown');
  const items = document.querySelectorAll('[role="menuitem"]');
  expect(document.activeElement).toBe(items[0]);
  await key('ArrowDown'); expect(document.activeElement).toBe(items[1]);
  await key('ArrowDown'); expect(document.activeElement).toBe(items[0]);
  await key('End'); expect(document.activeElement).toBe(items[1]);
  await key('Home'); expect(document.activeElement).toBe(items[0]);
  await key('Escape');
  expect(document.activeElement).toBe(trigger);
  expect(trigger.getAttribute('aria-expanded')).toBe('false');
  expect(document.querySelector('.mail-folders-header__toggle')?.getAttribute('aria-expanded')).toBe('true');
});

it('dismisses the menu on outside touch/pointer interaction', async () => {
  await render(); await click('.mail-folders-header__toggle'); await click('.mail-folder-row .mail-folder-action');
  await act(async () => document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })));
  expect(document.querySelector('[role="menu"]')).toBeNull();
});

it('fills the folder with its account colour while keeping the menu separate from the icon', async () => {
  await render([{ ...folder, accountColor: '#4387cf' }]);
  await click('.mail-folders-header__toggle');
  const row = document.querySelector<HTMLElement>('.mail-folder-row')!;
  expect(row.style.getPropertyValue('--mail-folder-account-color')).toBe('#4387cf');
  expect(row.querySelector('.mail-folder-account-icon')).not.toBeNull();
  expect(row.querySelector('.mail-folder-account-icon')?.getAttribute('fill')).toBe('currentColor');
  expect(row.querySelector('.mail-folder-action--overlay')).not.toBeNull();
  expect(row.querySelector('.mail-folder-source-dot')).toBeNull();
  await click('.mail-folder-main');
  expect(select).toHaveBeenCalledWith('projects', 'one');
  expect(manage).not.toHaveBeenCalled();
});

it('keeps account colours only on personal folders and implied parents across account switches', async () => {
  const nested = { ...folder, display_name: 'Parent/Projects', accountColor: undefined };
  await render([nested], { unified: false, selectedAccountColor: '#4387cf', selectedFolder: 'projects' });
  let sidebar = document.querySelector<HTMLElement>('.mail-sidebar')!;
  expect(sidebar.style.getPropertyValue('--mail-selected-account-color')).toBe('#4387cf');
  expect(sidebar.style.getPropertyValue('--mail-folder-account-color')).toBe('');
  expect([...sidebar.querySelectorAll('.mail-folder-btn > svg')].every(icon => !icon.classList.contains('mail-folder-account-icon'))).toBe(true);
  await click('.mail-folders-header__toggle');
  const parent = sidebar.querySelector<HTMLElement>('.mail-folder-row')!;
  expect(parent.style.getPropertyValue('--mail-folder-account-color')).toBe('var(--mail-selected-account-color, var(--text-muted))');
  await click('.mail-folder-main');
  expect(sidebar.querySelector<HTMLElement>('.mail-folder-row--actions')!.style.getPropertyValue('--mail-folder-account-color'))
    .toBe('var(--mail-selected-account-color, var(--primary))');

  await render([nested], { unified: false, selectedAccountColor: '#c76c29' });
  sidebar = document.querySelector<HTMLElement>('.mail-sidebar')!;
  expect(sidebar.style.getPropertyValue('--mail-selected-account-color')).toBe('#c76c29');
  await render([nested]);
  expect(sidebar.style.getPropertyValue('--mail-selected-account-color')).toBe('');
  expect(sidebar.style.getPropertyValue('--mail-folder-account-color')).toBe('');
});

it('colours an implied parent only when its descendants belong to the same account', async () => {
  const nested = { ...folder, display_name: 'Parent/Projects', accountColor: '#4387cf' };
  await render([nested]);
  await click('.mail-folders-header__toggle');
  expect(document.querySelector<HTMLElement>('.mail-folder-row')!.style.getPropertyValue('--mail-folder-account-color')).toBe('#4387cf');
  await render([nested, { ...nested, folder_id: 'other', display_name: 'Parent/Other', accountId: 'two', accountColor: '#c76c29' }]);
  expect(document.querySelector<HTMLElement>('.mail-folder-row')!.style.getPropertyValue('--mail-folder-account-color')).toBe('var(--mail-selected-account-color, var(--text-muted))');
});

it('keeps archive icons neutral even when their account has a colour', async () => {
  await render([{ ...folder, folder_id: 'archive', display_name: 'Archive', accountColor: '#4387cf' }],
    { unified: false, selectedAccountColor: '#4387cf' });
  const archive = document.querySelector<HTMLElement>('.mail-folder-row')!;
  expect(archive.style.getPropertyValue('--mail-folder-account-color')).toBe('');
  expect(archive.querySelector('.mail-folder-account-icon')).toBeNull();
});

it('does not offer actions on virtual parents or archives and disambiguates same-name folders by account', async () => {
  const second = { ...folder, accountId: 'two', accountLabel: 'two@example.test' };
  await render([folder, second, { ...folder, folder_id: 'archive', display_name: 'Archive' }]);
  await click('.mail-folders-header__toggle');
  expect(document.querySelectorAll('.mail-folder-row .mail-folder-action')).toHaveLength(0);
  await act(async () => {
    const buttons = [...document.querySelectorAll<HTMLButtonElement>('.mail-folder-main')];
    buttons.find(button => button.textContent === 'Projects')!.click();
  });
  const triggers = document.querySelectorAll<HTMLButtonElement>('.mail-folder-row .mail-folder-action');
  expect(triggers).toHaveLength(2);
  expect(triggers[1].getAttribute('aria-label')).toContain('two@example.test');
  await act(async () => triggers[1].click());
  await click('.mail-folder-menu button:first-child');
  expect(manage).toHaveBeenCalledWith({ action: 'rename', folder: second });
});
