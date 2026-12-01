import { ewsRetryAt, temporaryServiceRetryDelay } from '../../../shared/utils/ewsError';
import { useQuery, useQueries } from '@tanstack/react-query';
import { MailProvider } from '../providers/MailProvider';
import { Folder, MailSearchQuery, MailThread, MailMessage, MailFolder, MailIdentity } from '../types';
import { buildUnreadCounts, DISPLAY_TO_STATIC } from '../utils';
import { useMemo, useCallback } from 'react';
import { getOfflineConversation, getOfflineInboxThreads } from '../utils/offlineMailCache';
import { platform } from '../../../shared/platform';
import { isTemporaryMailServiceError } from '../../../shared/utils/networkError';

export const MAIL_KEYS = {
  all: ['mail'] as const,
  folders: (accountId: string) => [...MAIL_KEYS.all, accountId, 'folders'] as const,
  threads: (accountId: string, folder: Folder) => [...MAIL_KEYS.all, accountId, 'threads', folder] as const,
  thread: (accountId: string, conversationId: string) => [...MAIL_KEYS.all, accountId, 'thread', conversationId] as const,
  unread: (accountId: string) => [...MAIL_KEYS.all, accountId, 'unread'] as const,
  identities: (accountId: string) => [...MAIL_KEYS.all, accountId, 'identities'] as const,
  search: (accountId: string, query: string) => [...MAIL_KEYS.all, accountId, 'search', query] as const,
};

const EMPTY_ARRAY: any[] = [];
const retryTemporaryMailFailure = (failureCount: number, error: unknown) => failureCount < 3 && isTemporaryMailServiceError(error);
const temporaryMailRetryDelay = temporaryServiceRetryDelay;

export function useMailFolders(accountId: string, provider: MailProvider | null) {
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    queryKey: MAIL_KEYS.folders(accountId),
    queryFn: async () => {
      if (!provider) throw new Error('No provider');
      return await provider.listFolders();
    },
    enabled: !!provider,
    staleTime: 30 * 1000,
    // Notification actions update the server outside React's persisted cache.
    refetchOnMount: platform.isNativeAndroid ? 'always' : true,
    refetchInterval: 60 * 1000,
    retry: retryTemporaryMailFailure,
    retryDelay: temporaryMailRetryDelay,
  });
  return useMemo(
    () => ({ data: data ?? (EMPTY_ARRAY as MailFolder[]), isLoading, isFetching, error, refetch }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, isLoading, isFetching, error],
  );
}

export function useAllAccountFolders(accounts: { id: string; provider: MailProvider | null; color?: string; email: string }[]) {
  // Stable string key derived from account IDs — avoids object reference churn in dep arrays.
  const accountIds = accounts.map(a => a.id).join(',');

  const results = useQueries({
    queries: accounts.map((acc) => ({
      queryKey: MAIL_KEYS.folders(acc.id),
      queryFn: async () => {
        if (!acc.provider) throw new Error('No provider');
        return await acc.provider.listFolders();
      },
      enabled: !!acc.provider,
      staleTime: 30 * 1000,
      // Notification actions update the server outside React's persisted cache.
      refetchOnMount: platform.isNativeAndroid ? 'always' : true,
      refetchInterval: 60 * 1000,
      retry: retryTemporaryMailFailure,
      retryDelay: temporaryMailRetryDelay,
    })),
  });

  const dataTimestamps = results.map(r => r.dataUpdatedAt).join(',');
  const errorTimestamps = results.map(r => r.errorUpdatedAt).join(',');
  const isLoading = results.some(r => r.isLoading);

  const allAccountFolders = useMemo(() => {
    const map = new Map<string, MailFolder[]>();
    results.forEach((res, idx) => {
      const id = accounts[idx]?.id;
      if (id && res.data) map.set(id, res.data);
    });
    return map;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataTimestamps, accountIds]);

  const mergedCounts = useMemo(() => {
    const counts: Record<string, number> = {};
    results.forEach((res) => {
      if (Array.isArray(res.data)) {
        const c = buildUnreadCounts(res.data);
        for (const [k, v] of Object.entries(c)) {
          counts[k] = (counts[k] ?? 0) + (v as number);
        }
      }
    });
    return counts;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataTimestamps]);

  const errors = useMemo(() =>
    results.flatMap((r, index) => r.error ? [{ accountId: accounts[index].id, error: r.error as Error }] : []),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [errorTimestamps]);

  const allModeDynamicFolders = useMemo(() => {
    return accounts.flatMap(acc => {
      const folders = allAccountFolders.get(acc.id) ?? [];
      return folders
        .filter(f => {
          const normalized = DISPLAY_TO_STATIC[f.display_name.toLowerCase()] ?? f.folder_id;
          return !['inbox', 'sentitems', 'deleteditems', 'drafts', 'scheduled', 'snoozed', 'spam'].includes(normalized);
        })
        .map(f => ({ ...f, accountId: acc.id, accountColor: acc.color, accountLabel: acc.email }));
    });
  }, [allAccountFolders, accounts]);

  return useMemo(() => ({
    allAccountFolders,
    mergedCounts,
    errors,
    allModeDynamicFolders,
    isLoading,
  }), [allAccountFolders, mergedCounts, errors, allModeDynamicFolders, isLoading]);
}

function threadPage(accountId: string, folder: Folder, provider: MailProvider | null, limit: number, offset: number, unreadInbox: boolean) {
  const filtered = unreadInbox && folder === 'inbox' && !!provider?.listUnreadInboxThreads;
  return {
    queryKey: [...MAIL_KEYS.threads(accountId, folder), limit, offset, ...(filtered ? ['unread'] : [])],
    queryFn: async () => {
      if (!provider) throw new Error('No provider');
      let threads: MailThread[];
      try {
        threads = filtered ? await provider.listUnreadInboxThreads!(limit, offset) : await provider.listThreads(folder, limit, offset);
      } catch (error) {
        if (filtered && navigator.onLine !== false) throw error;
        const fallback = folder === 'inbox' ? await getOfflineInboxThreads(accountId) : null;
        if (!fallback) throw error;
        threads = (filtered ? fallback.filter(t => t.unread_count > 0) : fallback).slice(offset, offset + limit);
      }
      return threads;
    },
  };
}

export function useMailThreads(accountId: string, folder: Folder, provider: MailProvider | null, limit = 50, offset = 0, unreadInbox = false) {
  const { data, isLoading, isFetching, error, refetch } = useQuery({
    ...threadPage(accountId, folder, provider, limit, offset, unreadInbox),
    ...(unreadInbox && provider?.listUnreadInboxThreads ? { staleTime: 0 } : {}),
    select: folder === 'sentitems' ? hideSentUnread : undefined,
    enabled: !!provider,
    refetchOnMount: platform.isNativeAndroid ? 'always' : true,
    refetchInterval: 60 * 1000,
    retry: retryTemporaryMailFailure,
    retryDelay: temporaryMailRetryDelay,
  });
  return useMemo(
    () => ({ data: data ?? (EMPTY_ARRAY as MailThread[]), isLoading, isFetching, error, refetch }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, isLoading, isFetching, error],
  );
}

function hideSentUnread(threads: MailThread[]) {
  return threads.map(thread => ({ ...thread, unread_count: 0 }));
}

export function useAllAccountThreads(folder: Folder, accounts: { id: string; provider: MailProvider | null; label: string; color?: string }[], limit = 50, offset = 0, enabled = true, unreadInbox = false) {
  const results = useQueries({
    queries: accounts.map((acc) => ({
      ...threadPage(acc.id, folder, acc.provider, limit, offset, unreadInbox),
      ...(unreadInbox && acc.provider?.listUnreadInboxThreads ? { staleTime: 0 } : {}),
      enabled: enabled && !!acc.provider,
      refetchOnMount: platform.isNativeAndroid ? 'always' : true,
      refetchInterval: 60 * 1000,
      retry: retryTemporaryMailFailure,
      retryDelay: temporaryMailRetryDelay,
    })),
  });

  const dataTimestamps = results.map(r => r.dataUpdatedAt).join(',');
  const errorTimestamps = results.map(r => r.errorUpdatedAt).join(',');
  const isLoading = results.some(r => r.isLoading);
  const isFetching = results.some(r => r.isFetching);
  const hasMore = results.some(r => (r.data?.length ?? 0) >= limit);

  const data = useMemo(() => {
    return results
      .flatMap((result, index) => {
        const account = accounts[index];
        return (result.data ?? []).map(thread => ({
          ...thread,
          unread_count: folder === 'sentitems' ? 0 : thread.unread_count,
          accountId: account.id,
          accountLabel: account.label,
          accountColor: account.color,
        }));
      })
      .sort((a, b) => new Date(b.last_delivery_time).getTime() - new Date(a.last_delivery_time).getTime());
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataTimestamps, accounts, folder, unreadInbox, offset]);

  const errors = useMemo(() =>
    results.flatMap((r, index) => r.error ? [{ accountId: accounts[index].id, error: r.error as Error }] : []),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  [errorTimestamps]);

  const refetch = useCallback(() => {
    results.forEach(r => r.refetch());
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [results.length]);

  return useMemo(() => ({
    data,
    isLoading,
    isFetching,
    hasMore,
    errors,
    refetch,
  }), [data, isLoading, isFetching, hasMore, errors, refetch]);
}

export function useMailIdentities(accountId: string, provider: MailProvider | null) {
  const { data, isLoading, error, refetch } = useQuery({
    queryKey: MAIL_KEYS.identities(accountId),
    queryFn: async () => {
      if (!provider) throw new Error('No provider');
      return (await provider.listIdentities?.()) ?? [];
    },
    enabled: !!provider && !!provider.listIdentities,
    staleTime: 5 * 60 * 1000,
    retry: retryTemporaryMailFailure,
    retryDelay: temporaryMailRetryDelay,
  });
  return useMemo(
    () => ({ data: data ?? (EMPTY_ARRAY as MailIdentity[]), isLoading, error, refetch }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, isLoading, error],
  );
}

/**
 * Loads identities for all accounts in parallel.
 * For accounts without identity support (EWS, IMAP), returns a synthetic single-identity
 * using the account email, so the unified "From" picker always has all accounts.
 */
export function useAllAccountIdentities(
  accounts: { id: string; email: string; name?: string; label: string; provider: MailProvider | null; color?: string }[]
): MailIdentity[] {
  const accountIds = accounts.map(a => a.id).join(',');

  const results = useQueries({
    queries: accounts.map(acc => ({
      queryKey: MAIL_KEYS.identities(acc.id),
      queryFn: async () => {
        if (!acc.provider?.listIdentities) throw new Error('No identity support');
        return await acc.provider.listIdentities!();
      },
      enabled: !!acc.provider?.listIdentities,
      staleTime: 5 * 60 * 1000,
      retry: retryTemporaryMailFailure,
      retryDelay: temporaryMailRetryDelay,
    })),
  });

  const dataTimestamps = results.map(r => r.dataUpdatedAt).join(',');

  return useMemo((): MailIdentity[] => {
    return accounts.flatMap((acc, idx) => {
      const result = results[idx];
      const supportsIdentities = !!acc.provider?.listIdentities;

      if (supportsIdentities && result?.data && result.data.length > 0) {
        return result.data.map(i => ({
          ...i,
          accountId: acc.id,
          accountColor: acc.color,
          accountLabel: acc.label,
        }));
      }
      if (!supportsIdentities) {
        return [{
          id: acc.email,
          name: acc.name || acc.email,
          email: acc.email,
          mayDelete: false,
          accountId: acc.id,
          accountColor: acc.color,
          accountLabel: acc.label,
        }];
      }
      // Provider supports identities but query still loading or returned empty
      return [];
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataTimestamps, accountIds]);
}

export function useMailConversation(
  accountId: string,
  conversationId: string | null,
  provider: MailProvider | null,
  folder: Folder,
  isDraft = false,
  includeTrash = false,
  expectedCount?: number,
) {
  const { data, isLoading, isFetching, isSuccess, isError, isPaused, error, refetch } = useQuery({
    // EWS item and attachment IDs change when an item is moved. Keeping the
    // source and destination folders in one cache entry can therefore replay
    // an invalid ID after an archive/move operation.
    queryKey: [...MAIL_KEYS.thread(accountId, conversationId ?? 'null'), folder, isDraft, includeTrash],
    queryFn: async () => {
      if (!provider || !conversationId) throw new Error('Invalid params');
      if (import.meta.env.DEV) console.info('[MailHistory]', JSON.stringify({
        stage: 'fetch', provider: provider.providerType, expected: expectedCount ?? null, isDraft,
      }));
      try {
        const messages = await provider.getThread(conversationId, includeTrash, isDraft, /* includeDrafts */ !isDraft, expectedCount);
        if (import.meta.env.DEV) console.info('[MailHistory]', JSON.stringify({
          stage: 'received', provider: provider.providerType, source: 'server',
          expected: expectedCount ?? null, received: messages.length,
          drafts: messages.filter(message => message.is_draft).length,
          unread: messages.filter(message => !message.is_read).length,
        }));
        return messages;
      } catch (error) {
        // The offline synchronizer currently stores Inbox conversations only.
        // Never substitute one of those records while browsing Archive or a
        // custom folder: its EWS IDs may have changed after the move.
        const cached = folder === 'inbox' && !includeTrash && !isDraft
          ? await getOfflineConversation(accountId, conversationId)
          : null;
        if (import.meta.env.DEV) console.info('[MailHistory]', JSON.stringify({
          stage: 'fetch-failed', provider: provider.providerType,
          source: cached ? 'offline-cache' : 'none',
          expected: expectedCount ?? null, received: cached?.length ?? 0,
        }));
        if (!cached) throw error;
        return cached;
      }
    },
    enabled: !!provider && !!conversationId,
    staleTime: 30 * 1000,
    // A notification or offline fallback can leave a fresh but partial detail
    // in the cache. Its age must not prevent loading the announced history.
    // Complete conversations still use the normal freshness policy.
    refetchOnMount: query => {
      const partial = !isDraft && expectedCount !== undefined
        && (query.state.data?.length ?? 0) < expectedCount;
      if (import.meta.env.DEV) console.info('[MailHistory]', JSON.stringify({
        stage: 'cache-check', provider: provider?.providerType,
        expected: expectedCount ?? null, cached: query.state.data?.length ?? 0, partial,
      }));
      return partial ? 'always' : true;
    },
    retry: 2,
    retryDelay: (attempt, error) => ewsRetryAt(error) === undefined
      ? Math.min(500 * 2 ** attempt, 2_000)
      : temporaryServiceRetryDelay(attempt, error),
  });
  return useMemo(
    () => ({ data: data ?? (EMPTY_ARRAY as MailMessage[]), isLoading, isFetching, isSuccess, isError, isPaused, error, refetch }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, isLoading, isFetching, isSuccess, isError, isPaused, error],
  );
}

export function useMailSearch(accountId: string, query: MailSearchQuery, provider: MailProvider | null) {
  const queryStr = JSON.stringify(query);
  const hasQuery = !!query && Object.values(query).some(Boolean);

  const { data, isLoading, error, refetch } = useQuery({
    queryKey: MAIL_KEYS.search(accountId, queryStr),
    queryFn: async () => {
      if (!provider) throw new Error('No provider');
      return await provider.searchThreads(query);
    },
    enabled: !!provider && hasQuery,
    staleTime: 2 * 60 * 1000,
    retry: retryTemporaryMailFailure,
    retryDelay: temporaryMailRetryDelay,
  });
  return useMemo(
    () => ({ data: data ?? (EMPTY_ARRAY as MailThread[]), isLoading, error, refetch }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [data, isLoading, error],
  );
}

export function useAllAccountSearch(query: MailSearchQuery, accounts: { id: string; provider: MailProvider | null; label: string; color?: string }[]) {
  const queryStr = JSON.stringify(query);
  const hasQuery = !!query && Object.values(query).some(Boolean);

  const results = useQueries({
    queries: accounts.map((acc) => ({
      queryKey: MAIL_KEYS.search(acc.id, queryStr),
      queryFn: async () => {
        if (!acc.provider) throw new Error('No provider');
        const threads = await acc.provider.searchThreads(query);
        return threads.map(t => ({
          ...t,
          accountId: acc.id,
          accountLabel: acc.label,
          accountColor: acc.color
        }));
      },
      enabled: !!acc.provider && hasQuery,
      staleTime: 2 * 60 * 1000,
      retry: retryTemporaryMailFailure,
      retryDelay: temporaryMailRetryDelay,
    })),
  });

  const dataTimestamps = results.map(r => r.dataUpdatedAt).join(',');
  const isLoading = results.some(r => r.isLoading);

  const data = useMemo(() => {
    if (!hasQuery) return (EMPTY_ARRAY as (MailThread & { accountId: string; accountLabel: string; accountColor?: string })[]);
    return results
      .flatMap((r) => (r.data ? r.data : []))
      .sort((a, b) => new Date(b.last_delivery_time).getTime() - new Date(a.last_delivery_time).getTime());
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dataTimestamps, hasQuery]);

  return useMemo(() => ({
    data,
    isLoading,
  }), [data, isLoading]);
}
