import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { MailProvider } from '../providers/MailProvider';
import type { MailMessage } from '../types';
import { MAIL_KEYS } from './useMailQueries';

/** Separate read-only queries: deleted history never enters the active thread cache. */
export function useDeletedThreadHistory(provider: MailProvider | null | undefined, conversationId: string, enabled: boolean) {
  const client = useQueryClient();
  const restoring = useRef(new Set<string>());
  const [pending, setPending] = useState<Set<string>>(new Set());
  const [restoreErrors, setRestoreErrors] = useState<Record<string, 'failed' | 'uncertain'>>({});
  const [restored, setRestored] = useState(0);
  const key = JSON.stringify([provider?.accountId, conversationId]);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const expanded = expandedKey === key;
  const supported = !!provider?.getDeletedThreadCount && !!provider?.getDeletedThreadMessages;
  const count = useQuery({
    queryKey: ['mail', provider?.accountId, 'deleted-thread-count', conversationId],
    queryFn: () => provider!.getDeletedThreadCount!(conversationId),
    enabled: enabled && supported,
    staleTime: 30_000,
    retry: 1,
  });
  const messages = useQuery({
    queryKey: ['mail', provider?.accountId, 'deleted-thread-messages', conversationId],
    queryFn: async () => (await provider!.getDeletedThreadMessages!(conversationId))
      .map(message => ({ ...message, is_deleted: true })),
    enabled: enabled && supported && expanded,
    staleTime: 30_000,
    retry: 1,
  });
  const restore = async (message: MailMessage) => {
    if (!provider?.restoreMessage || restoring.current.has(message.item_id)) return;
    const id = message.item_id;
    const verifyOnly = restoreErrors[id] === 'uncertain';
    restoring.current.add(id);
    setPending(new Set(restoring.current));
    setRestoreErrors(previous => { const next = { ...previous }; delete next[id]; return next; });
    const activeKey = MAIL_KEYS.thread(provider.accountId, conversationId);
    await client.cancelQueries({ queryKey: activeKey });
    const optimistic = { ...message, is_deleted: false };
    const snapshots = client.getQueriesData<MailMessage[]>({ queryKey: activeKey })
      .filter(([, data]) => Array.isArray(data));
    for (const [cacheKey] of snapshots) client.setQueryData<MailMessage[]>(cacheKey, previous =>
      previous?.some(item => item.item_id === id) ? previous : [...(previous ?? []), optimistic]
        .sort((a, b) => a.date_time_received.localeCompare(b.date_time_received)));
    let confirmed = false;
    let active: MailMessage[] | undefined;
    try {
      try {
        if (verifyOnly) throw new Error('Verify uncertain restore before retrying');
        await provider.restoreMessage(id);
        confirmed = true;
      } catch {
        // A timeout may happen after a successful move. Read before deciding,
        // using the RFC Message-ID because EWS changes item IDs when moving.
        try {
          active = await provider.getThread(conversationId, false, false, true);
          confirmed = active.some(item => item.item_id === id
            || (!!message.message_id && item.message_id === message.message_id));
          if (!confirmed) {
            const deleted = await provider.getDeletedThreadMessages!(conversationId);
            const stillDeleted = deleted.some(item => item.item_id === id
              || (!!message.message_id && item.message_id === message.message_id));
            setRestoreErrors(previous => ({ ...previous, [id]: stillDeleted ? 'failed' : 'uncertain' }));
          }
        } catch {
          setRestoreErrors(previous => ({ ...previous, [id]: 'uncertain' }));
        }
      }
      if (confirmed) {
        // Only remove this item; concurrent restores must not overwrite each other.
        client.setQueryData<MailMessage[]>(['mail', provider.accountId, 'deleted-thread-messages', conversationId],
          previous => previous?.filter(item => item.item_id !== id));
        client.setQueryData<number>(['mail', provider.accountId, 'deleted-thread-count', conversationId],
          previous => previous === undefined ? previous : Math.max(0, previous - 1));
        setRestored(previous => previous + 1);
        // A refresh failure is not a failed restore. Keep the optimistic state
        // until a later refresh replaces the now-invalid EWS identifier.
        try { active ??= await provider.getThread(conversationId, false, false, true); } catch { /* saved */ }
        const saved = active?.find(item => item.item_id === id
          || (!!message.message_id && item.message_id === message.message_id));
        if (saved) for (const [cacheKey] of snapshots) client.setQueryData<MailMessage[]>(cacheKey,
          previous => previous?.map(item => item === optimistic ? saved : item));
        void client.invalidateQueries({ queryKey: activeKey });
        void client.invalidateQueries({ queryKey: ['mail', provider.accountId, 'threads'] });
        void client.invalidateQueries({ queryKey: MAIL_KEYS.folders(provider.accountId) });
        void client.invalidateQueries({ queryKey: MAIL_KEYS.unread(provider.accountId) });
      } else {
        for (const [cacheKey] of snapshots) client.setQueryData<MailMessage[]>(cacheKey,
          previous => previous?.filter(item => item !== optimistic));
      }
    } finally {
      restoring.current.delete(id);
      setPending(new Set(restoring.current));
    }
  };
  return {
    supported: enabled && supported, count, messages, expanded,
    restore: provider?.restoreMessage ? restore : undefined, pending, restoreErrors, restored,
    toggle: () => setExpandedKey(expanded ? null : key),
  };
}
