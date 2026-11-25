import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { Cloud, Rss, Smartphone } from 'lucide-react';
import type { CalendarConfig } from '../../../shared/types';
import { useGoogleAuth } from '../../../shared/store/GoogleAuthStore';
import { useExchangeAuth } from '../../../shared/store/ExchangeAuthStore';
import { useVault } from '../../../shared/security/VaultProvider';
import { SOURCE_ICONS_KEY, type SourceIcons, type SourceIconValue } from '../../mail/components/MailSourceIcon';

export interface CalendarSourceItem {
  id: string;
  name: string;
  type: 'google' | 'exchange' | 'nextcloud' | 'ics' | 'android';
  color: string;
  sourceIcon?: SourceIconValue;
  initial: string;
  icon?: React.ReactNode;
  matches: (calendar: CalendarConfig) => boolean;
}

export function useCalendarSources(calendars: CalendarConfig[]): CalendarSourceItem[] {
  const { t } = useTranslation();
  const googleAuth = useGoogleAuth();
  const exchangeAuth = useExchangeAuth();
  const vault = useVault();
  const sourceIcons = vault.read<SourceIcons>(SOURCE_ICONS_KEY, {});

  return useMemo(() => {
    const sources: CalendarSourceItem[] = [];

    // 1. Google accounts
    const googleAccounts = googleAuth.accounts.filter(
      (account) =>
        !account.enabledCapabilities ||
        account.enabledCapabilities.includes('calendar') ||
        calendars.some((c) => c.type === 'google' && c.googleAccountId === account.id),
    );

    googleAccounts.forEach((account) => {
      const atIdx = account.email.indexOf('@');
      const domain = atIdx >= 0 ? account.email.slice(atIdx + 1) : account.email;
      const initial = domain.charAt(0).toUpperCase() || 'G';
      const calColor = calendars.find((c) => c.googleAccountId === account.id)?.color;
      sources.push({
        id: `google:${account.id}`,
        name: account.email,
        type: 'google',
        color: account.color || calColor || '#1a73e8',
        sourceIcon: sourceIcons[account.id] ?? sourceIcons[`google:${account.id}`],
        initial,
        matches: (c: CalendarConfig) => c.type === 'google' && c.googleAccountId === account.id,
      });
    });

    // Orphan Google calendars (not matched by an active GoogleAccount entry)
    const knownGoogleIds = new Set(googleAccounts.map((a) => a.id));
    const orphanGoogleCals = calendars.filter(
      (c) => c.type === 'google' && c.googleAccountId && !knownGoogleIds.has(c.googleAccountId),
    );
    const orphanGoogleIds = Array.from(new Set(orphanGoogleCals.map((c) => c.googleAccountId!)));
    orphanGoogleIds.forEach((id) => {
      const cal = orphanGoogleCals.find((c) => c.googleAccountId === id)!;
      const email = cal.ownerEmail || 'Google';
      const atIdx = email.indexOf('@');
      const domain = atIdx >= 0 ? email.slice(atIdx + 1) : email;
      sources.push({
        id: `google:${id}`,
        name: email,
        type: 'google',
        color: cal.color || '#1a73e8',
        sourceIcon: sourceIcons[id] ?? sourceIcons[`google:${id}`],
        initial: domain.charAt(0).toUpperCase() || 'G',
        matches: (c: CalendarConfig) => c.type === 'google' && c.googleAccountId === id,
      });
    });

    // 2. Exchange accounts
    const exchangeAccounts = exchangeAuth.accounts.filter(
      (account) =>
        !account.enabledCapabilities ||
        account.enabledCapabilities.includes('calendar') ||
        calendars.some((c) => c.type === 'exchange' && c.exchangeAccountId === account.id),
    );

    exchangeAccounts.forEach((account) => {
      const atIdx = account.email.indexOf('@');
      const domain = atIdx >= 0 ? account.email.slice(atIdx + 1) : account.email;
      const initial = domain.charAt(0).toUpperCase() || 'E';
      const calColor = calendars.find((c) => c.exchangeAccountId === account.id)?.color;
      sources.push({
        id: `exchange:${account.id}`,
        name: account.email,
        type: 'exchange',
        color: account.color || calColor || '#0078d4',
        sourceIcon: sourceIcons[account.id] ?? sourceIcons[`exchange:${account.id}`],
        initial,
        matches: (c: CalendarConfig) => c.type === 'exchange' && c.exchangeAccountId === account.id,
      });
    });

    // Orphan Exchange calendars
    const knownExchangeIds = new Set(exchangeAccounts.map((a) => a.id));
    const orphanExchangeCals = calendars.filter(
      (c) => c.type === 'exchange' && c.exchangeAccountId && !knownExchangeIds.has(c.exchangeAccountId),
    );
    const orphanExchangeIds = Array.from(new Set(orphanExchangeCals.map((c) => c.exchangeAccountId!)));
    orphanExchangeIds.forEach((id) => {
      const cal = orphanExchangeCals.find((c) => c.exchangeAccountId === id)!;
      const email = cal.ownerEmail || 'Exchange';
      const atIdx = email.indexOf('@');
      const domain = atIdx >= 0 ? email.slice(atIdx + 1) : email;
      sources.push({
        id: `exchange:${id}`,
        name: email,
        type: 'exchange',
        color: cal.color || '#0078d4',
        sourceIcon: sourceIcons[id] ?? sourceIcons[`exchange:${id}`],
        initial: domain.charAt(0).toUpperCase() || 'E',
        matches: (c: CalendarConfig) => c.type === 'exchange' && c.exchangeAccountId === id,
      });
    });

    // 3. Nextcloud / CalDAV accounts
    const nextcloudCals = calendars.filter((c) => c.type === 'nextcloud');
    const nextcloudGroups = new Map<string, CalendarConfig[]>();
    nextcloudCals.forEach((cal) => {
      const key = `${cal.nextcloudUsername || ''}@${cal.nextcloudServerUrl || cal.url}`;
      const list = nextcloudGroups.get(key) ?? [];
      list.push(cal);
      nextcloudGroups.set(key, list);
    });

    Array.from(nextcloudGroups.entries()).forEach(([key, groupCals]) => {
      const cal = groupCals[0];
      const name = cal.nextcloudUsername
        ? `${cal.nextcloudUsername}`
        : (cal.nextcloudServerUrl || 'Nextcloud');
      sources.push({
        id: `nextcloud:${key}`,
        name,
        type: 'nextcloud',
        color: cal.color || '#0082c9',
        sourceIcon: sourceIcons[`nextcloud:${key}`] ?? sourceIcons['nextcloud'] ?? (cal.id ? sourceIcons[cal.id] : undefined),
        initial: 'N',
        icon: <Cloud size={18} aria-hidden="true" />,
        matches: (c: CalendarConfig) =>
          c.type === 'nextcloud' && `${c.nextcloudUsername || ''}@${c.nextcloudServerUrl || c.url}` === key,
      });
    });

    // 4. ICS / Webcal subscriptions
    const icsCals = calendars.filter((c) => !c.type || c.type === 'ics');
    if (icsCals.length > 0) {
      sources.push({
        id: 'ics',
        name: t('config.sourceTypes.ics', 'ICS'),
        type: 'ics',
        color: '#9c27b0',
        sourceIcon: sourceIcons['ics'],
        initial: 'I',
        icon: <Rss size={16} aria-hidden="true" />,
        matches: (c: CalendarConfig) => !c.type || c.type === 'ics',
      });
    }

    // 5. Android native calendars
    const androidCals = calendars.filter((c) => c.id.startsWith('android-'));
    if (androidCals.length > 0) {
      sources.push({
        id: 'android',
        name: 'Android',
        type: 'android',
        color: '#34a853',
        sourceIcon: sourceIcons['android'],
        initial: 'A',
        icon: <Smartphone size={18} aria-hidden="true" />,
        matches: (c: CalendarConfig) => c.id.startsWith('android-'),
      });
    }

    return sources;
  }, [calendars, googleAuth.accounts, exchangeAuth.accounts, sourceIcons, t]);
}
