// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useCalendarSources, type CalendarSourceItem } from './useCalendarSources';
import type { CalendarConfig } from '../../../shared/types';

const mockGoogleAuth = { accounts: [] as any[] };
const mockExchangeAuth = { accounts: [] as any[] };
const mockVault = { read: vi.fn().mockReturnValue({}) };

vi.mock('../../../shared/store/GoogleAuthStore', () => ({
  useGoogleAuth: () => mockGoogleAuth,
}));

vi.mock('../../../shared/store/ExchangeAuthStore', () => ({
  useExchangeAuth: () => mockExchangeAuth,
}));

vi.mock('../../../shared/security/VaultProvider', () => ({
  useVault: () => mockVault,
}));

describe('useCalendarSources', () => {
  let host: HTMLDivElement;
  let root: ReturnType<typeof createRoot>;
  let currentSources: CalendarSourceItem[] = [];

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

  function Probe({ calendars }: { calendars: CalendarConfig[] }) {
    currentSources = useCalendarSources(calendars);
    return null;
  }

  it('returns empty list when no calendars or accounts exist', async () => {
    mockGoogleAuth.accounts = [];
    mockExchangeAuth.accounts = [];
    await act(async () => root.render(<Probe calendars={[]} />));
    expect(currentSources).toEqual([]);
  });

  it('detects Google accounts and matches calendars', async () => {
    mockGoogleAuth.accounts = [
      { id: 'g1', email: 'alice@gmail.com', color: '#4285f4', enabledCapabilities: ['calendar'] },
    ];
    mockExchangeAuth.accounts = [];
    const calendars: CalendarConfig[] = [
      { id: 'cal1', name: 'Work', url: '', color: '#1a73e8', visible: true, type: 'google', googleAccountId: 'g1' },
      { id: 'cal2', name: 'Personal', url: '', color: '#34a853', visible: true, type: 'ics' },
    ];

    await act(async () => root.render(<Probe calendars={calendars} />));
    expect(currentSources).toHaveLength(2); // Google + ICS

    const googleSource = currentSources.find((s) => s.type === 'google')!;
    expect(googleSource.name).toBe('alice@gmail.com');
    expect(googleSource.matches(calendars[0])).toBe(true);
    expect(googleSource.matches(calendars[1])).toBe(false);

    const icsSource = currentSources.find((s) => s.type === 'ics')!;
    expect(icsSource.matches(calendars[1])).toBe(true);
    expect(icsSource.matches(calendars[0])).toBe(false);
  });

  it('detects Nextcloud and Exchange sources', async () => {
    mockGoogleAuth.accounts = [];
    mockExchangeAuth.accounts = [
      { id: 'e1', email: 'bob@example.com', color: '#0078d4' },
    ];
    const calendars: CalendarConfig[] = [
      { id: 'cal-ex', name: 'Ex', url: '', color: '#0078d4', visible: true, type: 'exchange', exchangeAccountId: 'e1' },
      { id: 'cal-nc', name: 'NC', url: 'https://cloud.example/dav', nextcloudServerUrl: 'https://cloud.example', nextcloudUsername: 'carol', color: '#0082c9', visible: true, type: 'nextcloud' },
    ];

    await act(async () => root.render(<Probe calendars={calendars} />));
    expect(currentSources).toHaveLength(2);

    const exSource = currentSources.find((s) => s.type === 'exchange')!;
    expect(exSource.name).toBe('bob@example.com');
    expect(exSource.matches(calendars[0])).toBe(true);

    const ncSource = currentSources.find((s) => s.type === 'nextcloud')!;
    expect(ncSource.name).toContain('carol');
    expect(ncSource.matches(calendars[1])).toBe(true);
  });

  it('populates custom sourceIcon from vault for Google, Exchange, Nextcloud, and ICS', async () => {
    mockVault.read.mockReturnValue({
      g1: 'work',
      e1: 'star',
      'nextcloud:carol@https://cloud.example': 'home',
      ics: 'school',
    });
    mockGoogleAuth.accounts = [
      { id: 'g1', email: 'alice@gmail.com', color: '#4285f4' },
    ];
    mockExchangeAuth.accounts = [
      { id: 'e1', email: 'bob@example.com', color: '#0078d4' },
    ];
    const calendars: CalendarConfig[] = [
      { id: 'cal-g', name: 'G', url: '', color: '#1a73e8', visible: true, type: 'google', googleAccountId: 'g1' },
      { id: 'cal-ex', name: 'Ex', url: '', color: '#0078d4', visible: true, type: 'exchange', exchangeAccountId: 'e1' },
      { id: 'cal-nc', name: 'NC', url: 'https://cloud.example/dav', nextcloudServerUrl: 'https://cloud.example', nextcloudUsername: 'carol', color: '#0082c9', visible: true, type: 'nextcloud' },
      { id: 'cal-ics', name: 'ICS', url: 'https://example.com/cal.ics', color: '#9c27b0', visible: true, type: 'ics' },
    ];

    await act(async () => root.render(<Probe calendars={calendars} />));
    expect(currentSources).toHaveLength(4);

    const googleSource = currentSources.find((s) => s.type === 'google')!;
    expect(googleSource.sourceIcon).toBe('work');

    const exSource = currentSources.find((s) => s.type === 'exchange')!;
    expect(exSource.sourceIcon).toBe('star');

    const ncSource = currentSources.find((s) => s.type === 'nextcloud')!;
    expect(ncSource.sourceIcon).toBe('home');

    const icsSource = currentSources.find((s) => s.type === 'ics')!;
    expect(icsSource.sourceIcon).toBe('school');
  });
});
