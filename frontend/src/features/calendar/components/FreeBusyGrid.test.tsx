// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import FreeBusyGrid from './FreeBusyGrid';
import '../../../i18n';

it('shows every overlapping title on hover, click and keyboard focus without selecting another time', async () => {
  (globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;
  const host = document.createElement('div'); document.body.append(host); const root = createRoot(host);
  const start = new Date('2026-11-19T09:00:00');
  const end = new Date('2026-11-19T10:00:00');
  const onSelectTime = vi.fn();
  try {
    await act(async () => root.render(<FreeBusyGrid rows={[{
      email: 'self', label: 'Moi', busy: [{ start, end, title: 'Planning' }, { start, end, title: 'Projet' }],
      tentative: [], unavailable: false, isSelf: true,
    }]} windowStart={new Date('2026-11-19T07:00:00')} windowEnd={new Date('2026-11-19T21:00:00')}
      selectedStart={start} selectedEnd={end} loading={false} onSelectTime={onSelectTime} />));
    const slot = host.querySelector<HTMLButtonElement>('.freebusy-slot')!;
    expect(host.querySelectorAll('.freebusy-slot')).toHaveLength(1);
    await act(async () => slot.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })));
    expect(host.querySelector('[role="tooltip"]')?.textContent).toContain('Planning');
    expect(host.querySelector('[role="tooltip"]')?.textContent).toContain('Projet');
    expect(host.querySelector('[role="tooltip"]')?.textContent).toContain('09:00');
    await act(async () => slot.click());
    expect(onSelectTime).not.toHaveBeenCalled();
    await act(async () => slot.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(host.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => slot.focus());
    expect(host.querySelector('[role="tooltip"]')).not.toBeNull();
    await act(async () => host.querySelector<HTMLButtonElement>('.freebusy-free')!.focus());
    expect(host.querySelector('[role="tooltip"]')).toBeNull();
    await act(async () => host.querySelector('.freebusy-free')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })));
    expect(onSelectTime).toHaveBeenCalledWith(new Date(+start + 15 * 60_000));
  } finally { await act(async () => root.unmount()); host.remove(); }
});
