// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Sidebar from './Sidebar';
import type { CalendarSourceItem } from '../hooks/useCalendarSources';

vi.mock('../store/CalendarStore', () => ({
  useCalendars: () => ({ removeCalendar: vi.fn() }),
}));

describe('Sidebar mobile source picker', () => {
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

  it('renders mobile source picker and handles selection', async () => {
    const onSelect = vi.fn();

    await act(async () =>
      root.render(
        <MemoryRouter>
          <Sidebar
            calendars={[]}
            groups={[{ id: 'default', name: 'Default' }]}
            onToggle={vi.fn()}
            onUpdate={vi.fn()}
            onReorderCalendars={vi.fn()}
            onAddGroup={vi.fn()}
            onUpdateGroup={vi.fn()}
            onRemoveGroup={vi.fn()}
            loading={false}
            errors={{}}
            width={240}
            currentDate={new Date()}
            onNavigateToDate={vi.fn()}
            calendarSources={sources}
            selectedSourceId="all"
            onSelectSource={onSelect}
          />
        </MemoryRouter>,
      ),
    );

    const picker = host.querySelector('.mail-mobile-account-picker');
    expect(picker).not.toBeNull();

    const buttons = picker!.querySelectorAll<HTMLButtonElement>('.mail-mobile-account');
    expect(buttons.length).toBe(2); // All + google:1

    expect(buttons[0].classList.contains('active')).toBe(true);
    expect(buttons[1].classList.contains('active')).toBe(false);

    await act(async () => buttons[1].click());
    expect(onSelect).toHaveBeenCalledWith('google:1');
  });
});
