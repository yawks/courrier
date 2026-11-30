// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ExchangeAccountManageModal } from './ExchangeAccountManageModal';
import i18n from '../../i18n';
import type { CalendarConfig, ExchangeAccount } from '../../shared/types';

const actions = vi.hoisted(() => ({ removeCalendar: vi.fn(), removeAccount: vi.fn() }));
vi.mock('../../features/calendar/store/CalendarStore', () => ({ useCalendars: () => actions }));
vi.mock('../../shared/store/ExchangeAuthStore', () => ({ useExchangeAuth: () => ({
  removeAccount: actions.removeAccount, updateAccountCapabilities: vi.fn(),
}) }));
vi.mock('./MailSourceIconPicker', () => ({ SourceIconPicker: () => null }));
const account: ExchangeAccount = {
  id: 'me@example.com', email: 'me@example.com', displayName: 'Me',
  accessToken: '', refreshToken: '', expiresAt: 0,
};
const original: CalendarConfig = {
  id: 'original', type: 'exchange', exchangeAccountId: account.id,
  name: 'Zaion', url: '', color: '#123456', visible: true,
};
const duplicate = { ...original, id: 'duplicate', name: 'Exchange Calendar', ownerEmail: account.email };
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.clearAllMocks();
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  host = document.createElement('div'); document.body.append(host); root = createRoot(host);
});
afterEach(async () => { await act(async () => root.unmount()); host.remove(); });
const render = async (calendars: CalendarConfig[]) => {
  await act(async () => root.render(<ExchangeAccountManageModal account={account} existingCalendars={calendars} onClose={vi.fn()} />));
};

it.each(['fr', 'en'])('removes only the selected local duplicate, without disconnecting EWS (%s)', async language => {
  await i18n.changeLanguage(language);
  await render([original, duplicate]);
  expect(host.textContent).toContain(i18n.t('config.exchangeDuplicateHelp'));
  const label = i18n.t('config.exchangeRemoveDuplicateNamed', { name: duplicate.name });
  const button = Array.from(host.querySelectorAll('button')).find(button => button.getAttribute('aria-label') === label)!;
  expect(button).toBeDefined();
  await act(async () => button.click());
  expect(actions.removeCalendar).toHaveBeenCalledTimes(1);
  expect(actions.removeCalendar).toHaveBeenCalledWith('duplicate');
  expect(actions.removeAccount).not.toHaveBeenCalled();
  await render([original]);
  expect(host.querySelector('.config-exchange-remove-duplicate')).toBeNull();
  expect(host.textContent).toContain('Zaion');
});

it('does not offer duplicate removal for distinct folders or shared mailboxes', async () => {
  await render([original, { ...duplicate, exchangeFolderId: 'folder' },
    { ...duplicate, id: 'shared', shared: { ownerEmail: 'other@example.com' } }]);
  expect(host.querySelector('.config-exchange-remove-duplicate')).toBeNull();
});
