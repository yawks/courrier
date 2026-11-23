import { useMemo, useRef } from 'react';
import { useExchangeAuth } from '../../../shared/store/ExchangeAuthStore';
import { useGoogleAuth } from '../../../shared/store/GoogleAuthStore';
import { useImapAuth } from '../../../shared/store/ImapAuthStore';
import { useJmapAuth } from '../../../shared/store/JmapAuthStore';
import type { MailProvider } from '../providers/MailProvider';
import { EwsMailProvider } from '../providers/EwsMailProvider';
import { GmailMailProvider } from '../providers/GmailMailProvider';
import { ImapMailProvider } from '../providers/ImapMailProvider';
import { JmapMailProvider } from '../providers/JmapMailProvider';

export function useMailProviders() {
  const { accounts: ewsAccounts, getValidToken: getEwsToken } = useExchangeAuth();
  const { accounts: googleAccounts, getValidToken: getGoogleToken } = useGoogleAuth();
  const { accounts: imapAccounts } = useImapAuth();
  const { accounts: jmapAccounts } = useJmapAuth();
  const mailEwsAccounts = useMemo(
    () => ewsAccounts.filter(a => !a.enabledCapabilities || a.enabledCapabilities.includes('email')),
    [ewsAccounts]
  );
  const mailGoogleAccounts = useMemo(
    () => googleAccounts.filter(a => !a.enabledCapabilities || a.enabledCapabilities.includes('email')),
    [googleAccounts]
  );

  const allMailAccounts = useMemo(() => [
    ...mailEwsAccounts.map(a => ({ id: a.id, email: a.email, name: a.displayName, providerType: 'ews' as const, color: a.color })),
    ...mailGoogleAccounts.map(a => ({ id: a.id, email: a.email, name: a.name, providerType: 'gmail' as const, color: a.color })),
    ...imapAccounts.map(a => ({ id: a.id, email: a.email, name: a.displayName, providerType: 'imap' as const, color: a.color })),
    ...jmapAccounts.map(a => ({ id: a.id, email: a.email, name: a.displayName, providerType: 'jmap' as const, color: a.color })),
  ], [mailEwsAccounts, mailGoogleAccounts, imapAccounts, jmapAccounts]);

  const providersRef = useRef<Map<string, MailProvider>>(new Map());
  const allProviders = useMemo<Map<string, MailProvider>>(() => {
    const current = providersRef.current;
    const next = new Map<string, MailProvider>();

    for (const a of mailEwsAccounts) {
        if (!current.has(a.id) || !(current.get(a.id) instanceof EwsMailProvider)) {
            next.set(a.id, new EwsMailProvider(a.id, getEwsToken, a.email));
        } else {
            next.set(a.id, current.get(a.id)!);
        }
    }
    for (const a of mailGoogleAccounts) {
        if (!current.has(a.id) || !(current.get(a.id) instanceof GmailMailProvider)) {
            next.set(a.id, new GmailMailProvider(a.id, getGoogleToken, a.email));
        } else {
            next.set(a.id, current.get(a.id)!);
        }
    }
    for (const a of imapAccounts) {
        next.set(a.id, new ImapMailProvider(a)); // IMAP provider is usually cheap to recreate or we could stabilize too
    }
    for (const a of jmapAccounts) {
        next.set(a.id, new JmapMailProvider(a));
    }
    providersRef.current = next;
    return next;
  }, [mailEwsAccounts, mailGoogleAccounts, imapAccounts, jmapAccounts, getEwsToken, getGoogleToken]);
  return { allMailAccounts, allProviders };
}
