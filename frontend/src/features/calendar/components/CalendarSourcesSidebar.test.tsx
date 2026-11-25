// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CalendarSourcesSidebar } from './CalendarSourcesSidebar';
import type { CalendarSourceItem } from '../hooks/useCalendarSources';

describe('CalendarSourcesSidebar', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;

  const sources: CalendarSourceItem[] = [
    {
      id: 'google:1',
      name: 'alice@gmail.com',
      type: 'google',
      color: '#1a73e8',
      initial: 'A',
      matches: () => true,
    },
    {
      id: 'ics',
      name: 'ICS Subscriptions',
      type: 'ics',
      color: '#9c27b0',
      initial: 'I',
      matches: () => true,
    },
  ];

  beforeEach(() => {
    (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
    host = document.createElement('div');
    document.body.append(host);
    root = createRoot(host);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    host.remove();
  });

  it('renders All button and source items with active states', async () => {
    const onSelect = vi.fn();
    const onRefresh = vi.fn();

    await act(async () =>
      root.render(
        <MemoryRouter>
          <CalendarSourcesSidebar
            sources={sources}
            selectedSourceId="all"
            onSelectSource={onSelect}
            loading={false}
            onRefresh={onRefresh}
          />
        </MemoryRouter>,
      ),
    );

    const buttons = host.querySelectorAll<HTMLButtonElement>('.mail-account-tab');
    expect(buttons.length).toBe(3); // All + 2 sources

    // "All" is first and active
    expect(buttons[0].classList.contains('mail-account-tab--active')).toBe(true);
    expect(buttons[1].classList.contains('mail-account-tab--active')).toBe(false);

    // Click source 1
    await act(async () => buttons[1].click());
    expect(onSelect).toHaveBeenCalledWith('google:1');
  });

  it('triggers refresh and renders settings link', async () => {
    const onRefresh = vi.fn();

    await act(async () =>
      root.render(
        <MemoryRouter>
          <CalendarSourcesSidebar
            sources={sources}
            selectedSourceId="google:1"
            onSelectSource={vi.fn()}
            loading={false}
            onRefresh={onRefresh}
          />
        </MemoryRouter>,
      ),
    );

    const refreshBtn = host.querySelector<HTMLButtonElement>('.mail-account-tabs__utilities button')!;
    await act(async () => refreshBtn.click());
    expect(onRefresh).toHaveBeenCalledTimes(1);

    const settingsLink = host.querySelector<HTMLAnchorElement>('.mail-account-tabs__utilities a')!;
    expect(settingsLink.getAttribute('href')).toBe('/config');
  });
});
