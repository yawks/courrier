import { supportsInlinePreview } from '../utils/textAttachment';
import { getOfficeFormat, officeAttachmentBytes, OFFICE_PREVIEW_MAX_BYTES } from '../utils/officeAttachment';
import { useCallback, useEffect, useMemo, useRef, useState, MouseEvent as ReactMouseEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { fileService } from '../../../shared/services/fileService';
import { useMailProviders } from './useMailProviders';
import { useTheme } from '../../../shared/store/ThemeStore';
import { useContactSuggestions } from './useContactSuggestions';
import { MailProvider, ComposerAttachment } from '../providers/MailProvider';
import { Folder, MailMessage, MailThread, MailAttachment, ComposerRestoreData, MailSearchQuery, MailFolder } from '../types';
import { ALL_ACCOUNTS_ID, DISPLAY_TO_STATIC, THEME_CYCLE, buildUnreadCounts, getErrorMessage } from '../utils';
import { RecipientEntry } from '../components/RecipientInput';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import { MAIL_KEYS, useMailFolders, useAllAccountFolders, useMailThreads, useAllAccountThreads, useMailConversation, useMailSearch, useAllAccountSearch, useAllAccountIdentities } from './useMailQueries';
import { useMailMutations } from './useMailMutations';
import { useMailConversationRefresh, useMailConversationReadSync, useMailThreadReadSync } from './useMailThreadReadSync';
import { cleanupContactIndex, recordContactObservations, searchContactIndex, type ContactObservation } from '../utils/contactIndex';
import { useContactBackfill } from './useContactBackfill';
import { useOfflineMailSync } from './useOfflineMailSync';
import { isOfflineLikeError, isTemporaryMailServiceError } from '../../../shared/utils/networkError';
import { useOfflineMailSettings } from '../../../shared/store/OfflineMailStore';
import { removeOfflineInboxMessages } from '../utils/offlineMailCache';
import { clearConnectionIssue, isConnectionFailure, reportConnectionIssue } from '../../../shared/store/ConnectionIssueStore';

const threadIdentity = (thread: MailThread) => `${thread.accountId ?? ''}:${thread.conversation_id}`;
const removalIdentity = (accountId: string, folder: Folder, conversationId: string) =>
  JSON.stringify([accountId, folder, conversationId]);

function deduplicateThreads(threads: MailThread[]): MailThread[] {
  const seen = new Set<string>();
  return threads.filter(thread => {
    const identity = threadIdentity(thread);
    if (seen.has(identity)) return false;
    seen.add(identity);
    return true;
  });
}

export function useMailPageLogic(threadFilter: 'all' | 'unread' = 'all') {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const { allMailAccounts, allProviders } = useMailProviders();
  const { preference, setPreference } = useTheme();
  const { settings: offlineMail } = useOfflineMailSettings();

  const backfillAccounts = useMemo(() => allMailAccounts.map(account => ({
    ...account,
    provider: allProviders.get(account.id) ?? null,
  })), [allMailAccounts, allProviders]);
  const { synchronize: synchronizeOfflineMail, isSynchronizing: offlineMailSynchronizing } = useOfflineMailSync(backfillAccounts);
  const contactBackfillStatus = useContactBackfill(backfillAccounts);

  const [selectedAccountId, setSelectedAccountId] = useState<string>(
    () => allMailAccounts.length > 1 ? ALL_ACCOUNTS_ID : (allMailAccounts[0]?.id ?? ALL_ACCOUNTS_ID)
  );

  const isAllMode = selectedAccountId === ALL_ACCOUNTS_ID;
  const provider = isAllMode ? null : (allProviders.get(selectedAccountId) ?? null);
  const [selectedFolder, setSelectedFolder] = useState<Folder>('inbox');
  const [selectedFolderAccountId, setSelectedFolderAccountId] = useState<string | undefined>();
  const [selectedThread, setSelectedThread] = useState<MailThread | null>(null);
  const preserveThreadOnAccountChangeRef = useRef(false);
  const previousSelectedAccountIdRef = useRef(selectedAccountId);
  // Needed before queries so we can load identities for the composing account in all-mode
  const [composingAccountId, setComposingAccountId] = useState<string>(() => allMailAccounts[0]?.id ?? '');

  // --- STATE ---
  const [threadOffset, setThreadOffset] = useState(0);
  // Render a screenful before hydrating the rest of a large trash folder.
  const THREAD_PAGE_SIZE = selectedFolder === 'deleteditems' && threadOffset === 0 ? 12 : 50;
  const [stableThreads, setStableThreads] = useState<MailThread[]>([]);
  const [searchQuery, setSearchQuery] = useState<MailSearchQuery | null>(null);

  // --- QUERIES ---
  const allAccountInfo = useMemo(() => allMailAccounts.map(a => {
    const atIdx = a.email.indexOf('@');
    const domain = atIdx >= 0 ? a.email.slice(atIdx + 1) : a.email;
    const label = domain.charAt(0).toUpperCase() + domain.slice(1);

    return {
      id: a.id,
      email: a.email,
      name: a.name,
      provider: allProviders.get(a.id) ?? null,
      label,
      color: a.color,
    };
  }), [allMailAccounts, allProviders]);

  const folderQuery = useMailFolders(selectedAccountId, provider);
  const allFoldersQuery = useAllAccountFolders(allAccountInfo);

  const unifiedFolderAccounts = useMemo(() => {
    const staticFolders = new Set(['inbox', 'sentitems', 'deleteditems', 'drafts', 'snoozed', 'spam']);
    if (staticFolders.has(selectedFolder)) return allAccountInfo;
    const ownerIds = selectedFolderAccountId
      ? new Set([selectedFolderAccountId])
      : new Set([...allFoldersQuery.allAccountFolders.entries()]
          .filter(([, folders]) => folders.some(folder => folder.folder_id === selectedFolder))
          .map(([accountId]) => accountId));
    return ownerIds.size > 0
      ? allAccountInfo.filter(account => ownerIds.has(account.id))
      : allAccountInfo;
  }, [allAccountInfo, allFoldersQuery.allAccountFolders, selectedFolder, selectedFolderAccountId]);

  const unreadInbox = threadFilter === 'unread' && selectedFolder === 'inbox' && !searchQuery;
  const threadsQuery = useMailThreads(selectedAccountId, selectedFolder, provider, THREAD_PAGE_SIZE, threadOffset, unreadInbox);
  const allThreadsQuery = useAllAccountThreads(selectedFolder, unifiedFolderAccounts, THREAD_PAGE_SIZE, threadOffset, isAllMode, unreadInbox);
  const allThreadCountQueries = useQueries({
    queries: unifiedFolderAccounts.map(account => ({
      queryKey: ['mail', account.id, 'thread-count-v2', selectedFolder],
      queryFn: () => account.provider!.getThreadCount!(selectedFolder),
      enabled: isAllMode && !!account.provider?.getThreadCount,
      staleTime: 60 * 1000,
      retry: false,
    })),
  });
  const threadCountQuery = useQuery({
    queryKey: ['mail', selectedAccountId, 'thread-count-v2', selectedFolder],
    queryFn: () => provider!.getThreadCount!(selectedFolder),
    enabled: !isAllMode && !!provider?.getThreadCount,
    staleTime: 60 * 1000,
    retry: false,
  });
  // Refs pour que loadThreads puisse appeler refetch sans avoir les queries dans ses deps.
  const threadsRefetchRef = useRef(threadsQuery.refetch);
  threadsRefetchRef.current = threadsQuery.refetch;
  const allThreadsRefetchRef = useRef(allThreadsQuery.refetch);
  allThreadsRefetchRef.current = allThreadsQuery.refetch;

  const rawThreads = isAllMode ? allThreadsQuery.data : threadsQuery.data;
  const threadsLoading = isAllMode ? allThreadsQuery.isLoading : threadsQuery.isLoading;
  const threadsFetching = isAllMode ? allThreadsQuery.isFetching : threadsQuery.isFetching;

  // IDs masqués de façon optimiste — filtrés du display indépendamment du cache React Query,
  // ce qui empêche tout refetch (focus fenêtre, interval 60s) de les faire réapparaître.
  const [pendingRemovalIds, setPendingRemovalIds] = useState<Set<string>>(new Set());
  const threads = useMemo(
    () => deduplicateThreads(stableThreads).filter(t =>
      !pendingRemovalIds.has(removalIdentity(t.accountId ?? selectedAccountId, selectedFolder, t.conversation_id))),
    [stableThreads, pendingRemovalIds, selectedAccountId, selectedFolder],
  );

  const allThreadTotalCount = useMemo(() => {
    if (!isAllMode || unifiedFolderAccounts.length === 0) return undefined;
    let total = 0;
    for (let index = 0; index < unifiedFolderAccounts.length; index += 1) {
      const account = unifiedFolderAccounts[index];
      if (!account.provider?.getThreadCount) return undefined;
      const count = allThreadCountQueries[index]?.data;
      if (typeof count !== 'number') return undefined;
      total += count;
    }
    return total;
  }, [allThreadCountQueries, isAllMode, unifiedFolderAccounts]);
  const threadTotalCount = isAllMode ? allThreadTotalCount : threadCountQuery.data;

  // A provider page can contain fewer than THREAD_PAGE_SIZE conversations
  // without being the last page. JMAP, for example, fetches messages and then
  // collapses messages belonging to the same thread (50 requested rows may
  // become 39 conversations). Prefer the authoritative folder total whenever
  // the provider exposes it; keep the page-size heuristic only as a fallback.
  const pageAdvance = (size: number, total: number | undefined, kind?: string) => {
    const consumed = kind === 'jmap' ? THREAD_PAGE_SIZE : size;
    return size > 0 && (total === undefined ? size >= THREAD_PAGE_SIZE : threadOffset + consumed < total)
      ? consumed : 0;
  };
  const advances = isAllMode
    ? unifiedFolderAccounts.map((account, index) => {
      const size = rawThreads.filter(thread => thread.accountId === account.id).length;
      return pageAdvance(size, unreadInbox && account.provider?.listUnreadInboxThreads ? undefined : allThreadCountQueries[index]?.data, account.provider?.providerType);
    })
    : [pageAdvance(rawThreads.length, unreadInbox && provider?.listUnreadInboxThreads ? undefined : threadTotalCount, provider?.providerType)];
  // Unified queries share an offset. Overlap (deduplicated below) is safe;
  // advancing beyond the shortest unfinished account page would skip mail.
  const nextAdvance = Math.min(...advances.filter(value => value > 0));
  const hasMoreThreads = Number.isFinite(nextAdvance);
  const threadsLoadingMore = threadsFetching && threadOffset > 0;
  // A persisted empty array counts as "data" for React Query, so isLoading is
  // false even while the first real network request is running. Treat that
  // state as an initial load instead of rendering the empty-folder view.
  const threadsInitialLoading = stableThreads.length === 0
    && (threadsLoading || threadsFetching || rawThreads.length > 0);

  // Always keep a ref to the latest rawThreads so the reset effect can read it
  // synchronously without adding it to the dependency array.
  const rawThreadsRef = useRef(rawThreads);
  rawThreadsRef.current = rawThreads;

  useMailThreadReadSync(setStableThreads, selectedAccountId, selectedFolder, isAllMode);

  // Accumulate threads without ever clearing during a load-more fetch.
  // Only reset when the user navigates to a different folder/account/search.
  useEffect(() => {
    if (threadOffset === 0) {
      setStableThreads(deduplicateThreads(rawThreads));
      return;
    }
    if (rawThreads.length === 0) return;
    setStableThreads(previous => {
      const uniquePrevious = deduplicateThreads(previous);
      const known = new Set(uniquePrevious.map(threadIdentity));
      const next = rawThreads.filter(thread => {
        const identity = threadIdentity(thread);
        if (known.has(identity)) return false;
        known.add(identity);
        return true;
      });
      if (next.length) return [...uniquePrevious, ...next];
      return uniquePrevious.length === previous.length ? previous : uniquePrevious;
    });
  }, [rawThreads, threadOffset]);

  useEffect(() => {
    // Initialise immediately with whatever the cache already has (may be [] if uncached).
    // Using the ref avoids a stale closure while keeping rawThreads out of the dep array.
    setStableThreads(deduplicateThreads(rawThreadsRef.current));
    setThreadOffset(0);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAccountId, selectedFolder, searchQuery, unreadInbox]);

  useEffect(() => {
    // Mounting after vault unlock can already have selected the notification in a layout effect.
    if (previousSelectedAccountIdRef.current === selectedAccountId) return;
    previousSelectedAccountIdRef.current = selectedAccountId;
    if (preserveThreadOnAccountChangeRef.current) {
      preserveThreadOnAccountChangeRef.current = false;
      return;
    }
    setSelectedThread(null);
    setReplyingTo(null);
    setComposerRestoreData(null);
    setComposingDraftItemId(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedAccountId]);

  const isOptimisticThread = selectedThread?.conversation_id.startsWith('__optimistic_thread__') ?? false;
  const conversationQuery = useMailConversation(
    selectedThread?.accountId ?? selectedAccountId,
    isOptimisticThread ? null : (selectedThread?.conversation_id ?? null),
    allProviders.get(selectedThread?.accountId ?? selectedAccountId) ?? provider,
    selectedFolder,
    selectedFolder === 'drafts' && !searchQuery,
    selectedFolder === 'deleteditems' || !!searchQuery,
    selectedThread?.message_count,
  );

  // Pending optimistic messages stored in React state (not in RQ cache) so they
  // survive any cache refetch triggered by polling, window focus, or manual refresh.
  const [pendingOptimisticMsgs, setPendingOptimisticMsgs] = useState<Map<string, MailMessage[]>>(new Map());

  const messages = useMemo(() => {
    const base = conversationQuery.data ?? [];
    const convId = selectedThread?.conversation_id;
    if (!convId) return base;
    const pending = pendingOptimisticMsgs.get(convId);
    if (!pending?.length) return base;
    return [...base, ...pending];
  }, [conversationQuery.data, selectedThread?.conversation_id, pendingOptimisticMsgs]);

  const messagesLoading = conversationQuery.isLoading;
  const messagesFetching = conversationQuery.isFetching;

  useMailConversationRefresh(
    selectedThread?.accountId ?? selectedAccountId,
    isOptimisticThread ? undefined : selectedThread?.conversation_id,
    rawThreads,
    messages,
  );

  useMailConversationReadSync(
    selectedThread?.accountId ?? selectedAccountId,
    selectedFolder,
    // Gmail's detail includes messages outside the selected label. It can
    // also predate a remote label-only change (same date and message count).
    isOptimisticThread || (allProviders.get(selectedThread?.accountId ?? selectedAccountId) ?? provider)?.providerType === 'gmail'
      ? undefined : selectedThread?.conversation_id,
    messages,
    messagesLoading || messagesFetching || !conversationQuery.isSuccess,
    rawThreads,
  );

  useEffect(() => {
    if (!selectedThread || conversationQuery.isFetching || conversationQuery.isPaused) return;
    const empty = conversationQuery.isSuccess && messages.length === 0;
    if (!empty && !conversationQuery.isError) return;
    const event = new CustomEvent('courrier:notification-unavailable', {
      cancelable: true,
      detail: { accountId: selectedThread.accountId ?? selectedAccountId, conversationId: selectedThread.conversation_id },
    });
    if (!globalThis.dispatchEvent(event) && empty) setError(t('mail.messageUnavailable'));
  }, [selectedThread, selectedAccountId, conversationQuery.isFetching, conversationQuery.isPaused,
    conversationQuery.isSuccess, conversationQuery.isError, messages.length, t]);


  useEffect(() => {
    if (!conversationQuery.error) return;
    if (isOfflineLikeError(conversationQuery.error)) return;
    const message = conversationQuery.error instanceof Error
      ? conversationQuery.error.message
      : String(conversationQuery.error);
    setError(message);
    const accountId = selectedThread?.accountId ?? selectedAccountId;
    const account = allMailAccounts.find(item => item.id === accountId);
    if (account && isConnectionFailure(conversationQuery.error)) {
      reportConnectionIssue({ accountId, provider: account.providerType === 'ews' ? 'exchange' : account.providerType === 'gmail' ? 'google' : account.providerType, message });
    }
  }, [conversationQuery.error, selectedThread?.accountId, selectedAccountId, allMailAccounts]);

  const searchSingleQuery = useMailSearch(selectedAccountId, searchQuery!, isAllMode ? null : provider);
  const searchAllQuery = useAllAccountSearch(searchQuery!, allAccountInfo);

  const rawSearchResults = isAllMode ? searchAllQuery.data : searchSingleQuery.data;
  const searchResults = useMemo(
    () => rawSearchResults.filter(thread => !pendingRemovalIds.has(thread.conversation_id)),
    [rawSearchResults, pendingRemovalIds],
  );
  const actionThreads = searchQuery ? searchResults : threads;
  const searchLoading = isAllMode ? searchAllQuery.isLoading : searchSingleQuery.isLoading;

  // Use the same identities as signature settings, including EWS/IMAP email identities.
  const allAccountIdentities = useAllAccountIdentities(allAccountInfo);

  const composerProvider = allProviders.get(
    selectedThread?.accountId ?? composingAccountId ?? selectedAccountId
  ) ?? provider;

  const accountIdentities = useMemo(() => isAllMode
    ? allAccountIdentities
    : allAccountIdentities.filter(identity => identity.accountId === selectedAccountId),
  [isAllMode, allAccountIdentities, selectedAccountId]);

  const EMPTY_FOLDERS = useMemo(() => [] as import('../types').MailFolder[], []);
  const allFolders = isAllMode ? EMPTY_FOLDERS : (folderQuery.data ?? EMPTY_FOLDERS);
  const allAccountFolders = allFoldersQuery.allAccountFolders;
  const allModeDynamicFolders = allFoldersQuery.allModeDynamicFolders;

  const folderUnreadCounts = useMemo(() => {
    if (isAllMode) return allFoldersQuery.mergedCounts;
    if (folderQuery.data) return buildUnreadCounts(folderQuery.data);
    return {};
  }, [isAllMode, allFoldersQuery.mergedCounts, folderQuery.data]);

  const previousFolderUnreadCountsRef = useRef(new Map<string, number>());
  useEffect(() => {
    if (!unreadInbox) return;
    const accounts = isAllMode ? unifiedFolderAccounts : [{ id: selectedAccountId, provider }];
    for (const account of accounts) {
      if (!account.provider || account.provider.listUnreadInboxThreads) continue;
      // Local unread filters (notably Exchange) reuse the ordinary page:
      // switching filter does not itself start either query.
      void queryClient.invalidateQueries({ queryKey: MAIL_KEYS.folders(account.id), exact: true }, { cancelRefetch: false });
      void queryClient.invalidateQueries({ queryKey: MAIL_KEYS.threads(account.id, 'inbox'), type: 'active' }, { cancelRefetch: false });
    }
  }, [unreadInbox, isAllMode, selectedAccountId, provider, unifiedFolderAccounts, queryClient]);
  const repairedInboxRef = useRef<string>();
  useEffect(() => {
    const expected = folderUnreadCounts.inbox;
    // On later pages older unread mail may legitimately be outside the
    // viewport. Only compare a complete, settled Inbox (or unread result).
    if (selectedFolder !== 'inbox' || searchQuery || threadOffset !== 0 || !expected) {
      repairedInboxRef.current = undefined;
      return;
    }
    if (threadsFetching || threadsLoading || hasMoreThreads || pendingRemovalIds.size) return;
    if (!unreadInbox && (threadTotalCount === undefined || rawThreads.length < threadTotalCount)) return;
    const actual = rawThreads.reduce((sum, row) => sum + row.unread_count, 0);
    if (actual >= expected) {
      repairedInboxRef.current = undefined;
      return;
    }
    const key = JSON.stringify([selectedAccountId, unreadInbox, expected]);
    if (repairedInboxRef.current === key) return;
    repairedInboxRef.current = key;
    // A restored badge can already say "2": no badge-change event will fire.
    // Revalidate both sides once, without reloading or looping on disagreement.
    const accounts = isAllMode ? unifiedFolderAccounts : [{ id: selectedAccountId, provider }];
    for (const account of accounts) {
      if (account.provider?.providerType !== 'gmail') continue;
      void queryClient.invalidateQueries({ queryKey: MAIL_KEYS.folders(account.id), exact: true });
      void queryClient.invalidateQueries({
        queryKey: [...MAIL_KEYS.threads(account.id, 'inbox'), THREAD_PAGE_SIZE, 0, ...(unreadInbox ? ['unread'] : [])],
        exact: true,
      });
    }
  }, [folderUnreadCounts.inbox, selectedFolder, searchQuery, threadOffset, threadsFetching, threadsLoading,
    hasMoreThreads, pendingRemovalIds, unreadInbox, threadTotalCount, rawThreads, selectedAccountId,
    isAllMode, unifiedFolderAccounts, provider, queryClient, THREAD_PAGE_SIZE]);
  useEffect(() => {
    const countKey = `${selectedAccountId}:${selectedFolder}`;
    const currentUnreadCount = folderUnreadCounts[selectedFolder];
    if (currentUnreadCount === undefined) return;

    const previousUnreadCount = previousFolderUnreadCountsRef.current.get(countKey);
    previousFolderUnreadCountsRef.current.set(countKey, currentUnreadCount);
    if (previousUnreadCount === undefined || currentUnreadCount === previousUnreadCount) return;

    // Folder metadata can finish polling before the paginated thread query.
    // Reopen page zero for incoming mail. On a decrease, also refresh the
    // preceding displayed pages, but not unrelated old pagination sessions.
    if (currentUnreadCount > previousUnreadCount) setThreadOffset(0);
    const accountIds = isAllMode
      ? unifiedFolderAccounts.map(account => account.id)
      : [selectedAccountId];
    for (const accountId of accountIds) {
      void queryClient.invalidateQueries({
        queryKey: MAIL_KEYS.threads(accountId, selectedFolder),
        refetchType: 'none',
      });
      // Restored pages have no queryFn until mounted; keep them stale for reopening.
      void queryClient.refetchQueries({
        queryKey: MAIL_KEYS.threads(accountId, selectedFolder),
        predicate: query => typeof query.options.queryFn === 'function'
          && Number(query.queryKey[5]) <= (currentUnreadCount > previousUnreadCount ? 0 : threadOffset),
      });
    }
  }, [folderUnreadCounts, isAllMode, queryClient, selectedAccountId, selectedFolder, unifiedFolderAccounts, threadOffset]);

  const sidebarDynamicFolders = useMemo(() => {
    // Gmail archives by removing INBOX; there is no Archive label to list.
    const gmailArchives = allAccountInfo.filter(a => a.provider?.providerType === 'gmail' && (isAllMode || a.id === selectedAccountId))
      .map(a => ({ folder_id: 'archive', display_name: 'Archive', unread_count: 0, total_count: 0, accountId: a.id, accountLabel: a.email, accountColor: a.color }));
    if (isAllMode) return [...allModeDynamicFolders, ...gmailArchives];
    const info = allAccountInfo.find(a => a.id === selectedAccountId);
    return [...gmailArchives, ...(folderQuery.data ?? [])
      .filter(f => {
        const normalized = DISPLAY_TO_STATIC[f.display_name.toLowerCase()] ?? f.folder_id;
        return !['inbox', 'sentitems', 'deleteditems', 'drafts', 'scheduled', 'snoozed', 'spam'].includes(normalized);
      })
      .map(f => ({ ...f, accountId: selectedAccountId, accountColor: info?.color, accountLabel: info?.label }))];
  }, [isAllMode, allModeDynamicFolders, folderQuery.data, selectedAccountId, allAccountInfo]);

  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const threadErrors = isAllMode ? allThreadsQuery.errors : (threadsQuery.error ? [{ accountId: selectedAccountId, error: threadsQuery.error }] : []);
    const allErrors = [...threadErrors, ...allFoldersQuery.errors]
      .filter(candidate => isAllMode || candidate.accountId === selectedAccountId)
      .filter(candidate => !isOfflineLikeError(candidate.error));
    const temporaryMessage = t('mail.temporaryServiceUnavailable');
    if (allErrors.length > 0) {
      const firstError = allErrors[0];
      const msg = isTemporaryMailServiceError(firstError.error) ? temporaryMessage : getErrorMessage(firstError.error);
      const account = allMailAccounts.find(item => item.id === firstError.accountId);
      if (account && isConnectionFailure(firstError.error)) {
        reportConnectionIssue({ accountId: account.id, provider: account.providerType === 'ews' ? 'exchange' : account.providerType === 'gmail' ? 'google' : account.providerType, message: msg });
      }
      setError(prev => prev === msg ? prev : msg);
    } else {
      for (const account of allMailAccounts) {
        if (isAllMode || account.id === selectedAccountId) clearConnectionIssue(account.id);
      }
      setError(prev => prev === temporaryMessage ? null : prev);
    }
  }, [isAllMode, allThreadsQuery.errors, threadsQuery.error, allFoldersQuery.errors, t, selectedAccountId, allMailAccounts]);

  // --- MUTATIONS ---
  const mutations = useMailMutations();

  const [replyingTo, setReplyingTo] = useState<MailMessage | null>(null);
  const [replyMode, setReplyMode] = useState<'reply' | 'replyAll' | 'forward'>('reply');
  const [composing, setComposing] = useState(false);
  const observedMailContacts = useMemo<RecipientEntry[]>(() => {
    const byEmail = new Map<string, RecipientEntry>();
    const add = (email?: string | null, name?: string | null) => {
      if (!email) return;
      const key = email.trim().toLowerCase();
      if (!key.includes('@')) return;
      const existing = byEmail.get(key);
      if (!existing || (!existing.name && name)) {
        byEmail.set(key, { email: key, name: name || undefined, source: 'mail' });
      }
    };
    for (const thread of stableThreads) {
      add(thread.from_email, thread.from_name);
      for (const recipient of thread.to_recipients ?? []) add(recipient.email, recipient.name);
      for (const recipient of thread.cc_recipients ?? []) add(recipient.email, recipient.name);
      for (const sender of thread.unique_senders ?? []) add(sender.email, sender.name);
    }
    for (const message of messages) {
      add(message.from_email, message.from_name);
      for (const recipient of message.to_recipients) add(recipient.email, recipient.name);
      for (const recipient of message.cc_recipients) add(recipient.email, recipient.name);
    }
    return [...byEmail.values()];
  }, [stableThreads, messages]);
  const accountIds = useMemo(() => allMailAccounts.map(account => account.id), [allMailAccounts]);
  const indexedContactsQuery = useQuery({
    queryKey: ['contact-index', accountIds],
    queryFn: () => searchContactIndex(accountIds),
    enabled: accountIds.length > 0,
    staleTime: 60_000,
  });
  const observationsByAccount = useMemo(() => {
    const grouped = new Map<string, ContactObservation[]>();
    const accountEmails = new Map(allMailAccounts.map(account => [account.id, account.email.toLowerCase()]));
    const add = (accountId: string, email: string | null | undefined, name: string | null | undefined,
      kind: ContactObservation['kind'], occurredAt: number, eventId: string) => {
      const normalized = email?.trim().toLowerCase();
      if (!normalized || normalized === accountEmails.get(accountId) || !normalized.includes('@')) return;
      const localPart = normalized.split('@', 1)[0].replaceAll(/[._-]/g, '');
      if (localPart.includes('noreply') || localPart === 'mailerdaemon') return;
      const list = grouped.get(accountId) ?? [];
      list.push({ email: normalized, displayName: name || undefined, kind, occurredAt, eventId });
      grouped.set(accountId, list);
    };
    for (const thread of stableThreads) {
      const accountId = thread.accountId ?? selectedAccountId;
      if (!accountId || accountId === ALL_ACCOUNTS_ID) continue;
      const parsed = Date.parse(thread.last_delivery_time);
      const occurredAt = Number.isFinite(parsed) ? Math.floor(parsed / 1000) : Math.floor(Date.now() / 1000);
      if (selectedFolder === 'sentitems') {
        for (const recipient of [...(thread.to_recipients ?? []), ...(thread.cc_recipients ?? [])]) {
          add(accountId, recipient.email, recipient.name, 'sent', occurredAt, `thread:${thread.conversation_id}:${occurredAt}`);
        }
      } else {
        add(accountId, thread.from_email, thread.from_name, 'received', occurredAt, `thread:${thread.conversation_id}:${occurredAt}`);
      }
    }
    return grouped;
  }, [allMailAccounts, selectedAccountId, selectedFolder, stableThreads]);
  useEffect(() => {
    const controller = new AbortController();
    Promise.all([...observationsByAccount].map(([accountId, observations]) =>
      recordContactObservations(accountId, observations, controller.signal)
    )).then(results => {
      if (!controller.signal.aborted && results.some(count => count > 0)) {
        void queryClient.invalidateQueries({ queryKey: ['contact-index'] });
        void queryClient.invalidateQueries({ queryKey: ['contact-index-search'] });
      }
    }).catch(error => { if (!controller.signal.aborted) console.error('[contact-index] unable to record observations', error); });
    return () => controller.abort();
  }, [observationsByAccount, queryClient]);
  useEffect(() => {
    const controller = new AbortController();
    cleanupContactIndex(365, controller.signal)
      .then(deleted => {
        if (deleted > 0) void queryClient.invalidateQueries({ queryKey: ['contact-index'] });
        if (deleted > 0) void queryClient.invalidateQueries({ queryKey: ['contact-index-search'] });
      })
      .catch(error => { if (!controller.signal.aborted) console.error('[contact-index] cleanup failed', error); });
    return () => controller.abort();
  }, [queryClient]);
  const mailContacts = useMemo<RecipientEntry[]>(() => {
    const merged = new Map<string, RecipientEntry>();
    for (const contact of indexedContactsQuery.data ?? []) {
      merged.set(contact.email.toLowerCase(), { email: contact.email, name: contact.name, source: 'mail' });
    }
    for (const contact of observedMailContacts) {
      const key = contact.email.toLowerCase();
      const existing = merged.get(key);
      merged.set(key, { ...existing, ...contact, name: contact.name ?? existing?.name });
    }
    return [...merged.values()];
  }, [indexedContactsQuery.data, observedMailContacts]);
  const contacts = useContactSuggestions(mailContacts);
  const [deleteToast, setDeleteToast] = useState<{ label: string } | null>(null);
  const [actionToast, setActionToast] = useState<{ label: string; onCancel?: () => void } | null>(null);
  const [downloadToast, setDownloadToast] = useState<{ name: string; open?: () => Promise<void>; error?: string } | null>(null);
  const downloadToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [selectedThreadIds, setSelectedThreadIds] = useState<Set<string>>(new Set());
  const [sidebarCollapsed, setSidebarCollapsed] = useState(
    () => globalThis.matchMedia?.('(max-width: 700px)').matches
      || localStorage.getItem('mail-sidebar-collapsed') === 'true'
  );
  const getScreenKey = () => `${window.screen.width}x${window.screen.height}`;
  const screenKeyRef = useRef(getScreenKey());
  const [sidebarWidth, setSidebarWidth] = useState(() => Number(localStorage.getItem(`mail-sidebar-width-${getScreenKey()}`) || 240));
  const [threadListWidth, setThreadListWidth] = useState(() => Number(localStorage.getItem(`mail-threadlist-width-${getScreenKey()}`) || 390));
  const [snoozedMap, setSnoozedMap] = useState<Record<string, string>>(() => {
    try { return JSON.parse(localStorage.getItem('mail-snoozed') ?? '{}'); } catch { return {}; }
  });
  const [attachmentPreview, setAttachmentPreview] = useState<{
    attachment: MailAttachment; loading: boolean; data: string | null;
    loadOffice?: () => Promise<ArrayBuffer>; download?: () => Promise<void>;
  } | null>(null);
  const [loadingAttachmentId, setLoadingAttachmentId] = useState<string | null>(null);
  const [composerRestoreData, setComposerRestoreData] = useState<ComposerRestoreData | null>(null);
  const [composingDraftItemId, setComposingDraftItemId] = useState<string | null>(null);
  const cancelledSendRestoreRef = useRef<{
    conversationId: string | null;
    folder: Folder;
    data: ComposerRestoreData;
  } | null>(null);

  // ── Draft-reply map: conversationId → saved draft data ──────────────────────
  // Stored in localStorage so drafts survive page reloads.
  interface DraftReplyEntry {
    draftItemId: string;
    accountId: string;
    to: string[];
    cc: string[];
    bcc: string[];
    subject: string;
    body: string;
    attachments?: ComposerAttachment[];
    fromIdentityId?: string;
  }
  const DRAFT_MAP_KEY = 'mail-draft-reply-map';
  const loadDraftReplyMap = (): Map<string, DraftReplyEntry> => {
    try {
      const raw = localStorage.getItem(DRAFT_MAP_KEY);
      if (!raw) return new Map();
      const obj = JSON.parse(raw) as Record<string, DraftReplyEntry>;
      return new Map(Object.entries(obj));
    } catch { return new Map(); }
  };
  const persistDraftReplyMap = (map: Map<string, DraftReplyEntry>) => {
    const toObj = (m: Map<string, DraftReplyEntry>) => {
      const obj: Record<string, DraftReplyEntry> = {};
      m.forEach((v, k) => { obj[k] = v; });
      return JSON.stringify(obj);
    };
    // If the write exceeds the quota, evict entries (oldest-first by insertion order)
    // one at a time until it fits or the map is empty.
    let current = new Map(map);
    while (current.size >= 0) {
      try {
        localStorage.setItem(DRAFT_MAP_KEY, toObj(current));
        return;
      } catch (e) {
        if (!(e instanceof DOMException) || current.size === 0) return;
        // Remove the first (oldest) entry and retry
        const firstKey = current.keys().next().value as string | undefined;
        if (firstKey === undefined) return;
        current.delete(firstKey);
      }
    }
  };

  const [draftReplyMap, setDraftReplyMap] = useState<Map<string, DraftReplyEntry>>(loadDraftReplyMap);

  // Expose as a stable Set for thread-list chips
  const draftConversationIds = useMemo(() => new Set(draftReplyMap.keys()), [draftReplyMap]);

  // Stable ref so Effect 1 can read the latest map without re-running every time it updates.
  const draftReplyMapRef = useRef(draftReplyMap);
  draftReplyMapRef.current = draftReplyMap;

  // Effect 1: restore composerRestoreData from local map when navigating to a conversation.
  // Deps: only thread/folder — NOT the map itself, so saving a draft while viewing the same
  // conversation doesn't immediately re-open the composer.
  useEffect(() => {
    const convId = selectedThread?.conversation_id ?? null;
    const cancelledSend = cancelledSendRestoreRef.current;
    cancelledSendRestoreRef.current = null;
    if (cancelledSend?.conversationId === convId && cancelledSend.folder === selectedFolder) {
      setComposerRestoreData(cancelledSend.data);
      setComposingDraftItemId(cancelledSend.data.draftItemId ?? null);
      return;
    }
    if (selectedFolder === 'drafts' || !convId) {
      setComposerRestoreData(null);
      setComposingDraftItemId(null);
      return;
    }
    const mapped = draftReplyMapRef.current.get(convId);
    if (!mapped) {
      setComposerRestoreData(null);
      setComposingDraftItemId(null);
      return;
    }
    setComposingDraftItemId(mapped.draftItemId || null);
    setComposerRestoreData({
      toRecipients: mapped.to.map(email => ({ email })),
      ccRecipients: mapped.cc.map(email => ({ email })),
      bccRecipients: mapped.bcc.map(email => ({ email })),
      subject: mapped.subject,
      body: mapped.body,
      attachments: mapped.attachments ?? [],
      showCc: mapped.cc.length > 0,
      showBcc: mapped.bcc.length > 0,
      isNewMessage: false,
      replyingToMsg: null,
      draftItemId: mapped.draftItemId || undefined,
      fromAccountId: mapped.accountId,
      fromIdentityId: mapped.fromIdentityId,
    });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedThread?.conversation_id, selectedFolder]);

  // Effect 2: once conversation messages load, set replyingTo so ThreadDetail renders the
  // composer, and update replyingToMsg for the quoted block.
  // Gate: composerRestoreData is non-null and is a reply (not a new message).
  const hasRestoreDraft = !!composerRestoreData && composerRestoreData.isNewMessage === false;
  useEffect(() => {
    if (!hasRestoreDraft) return;
    // Undo-send already has the exact parent and reply/forward mode.
    if (composerRestoreData?.replyingToMsg) return;
    const msgs = conversationQuery.data ?? [];
    const lastMsg = msgs.filter((m: MailMessage) => !m.is_draft).slice(-1)[0] ?? null;
    if (!lastMsg) return;
    setReplyingTo(prev => (prev?.item_id === lastMsg.item_id ? prev : lastMsg));
    setReplyMode('reply');
    setComposerRestoreData(prev =>
      prev && prev.replyingToMsg?.item_id !== lastMsg.item_id
        ? { ...prev, replyingToMsg: lastMsg }
        : prev,
    );
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationQuery.data, hasRestoreDraft]);

  const pendingActionRef = useRef<{
    id: string;
    timerId: ReturnType<typeof setTimeout>;
    execute: () => void;
    rollback: () => void;
  } | null>(null);

  const isInSnoozedFolder = selectedFolder === 'snoozed';
  const isInSpamFolder = selectedFolder === 'spam';

  const resolveProvider = useCallback((accountId: string | undefined): MailProvider | null => {
    if (accountId) return allProviders.get(accountId) ?? null;
    if (!isAllMode) return allProviders.get(selectedAccountId) ?? null;
    return null;
  }, [allProviders, isAllMode, selectedAccountId]);

  const threadSupportsSnooze = useMemo(() => {
    const p = resolveProvider(selectedThread?.accountId);
    return p?.capabilities.snooze ?? false;
  }, [resolveProvider, selectedThread?.accountId]);

  const [mailCapabilitiesByAccount, setMailCapabilitiesByAccount] = useState(
    () => new Map([...allProviders].map(([accountId, mailProvider]) => [accountId, mailProvider.capabilities] as const)),
  );
  useEffect(() => {
    let cancelled = false;
    const baseline = new Map([...allProviders].map(([accountId, mailProvider]) => [accountId, mailProvider.capabilities] as const));
    setMailCapabilitiesByAccount(baseline);
    void Promise.all([...allProviders].map(async ([accountId, mailProvider]) => {
      if (!mailProvider.getCapabilities) return [accountId, mailProvider.capabilities] as const;
      try {
        return [accountId, await mailProvider.getCapabilities()] as const;
      } catch (error) {
        console.warn(`[mail:capabilities] ${accountId}`, error);
        return [accountId, mailProvider.capabilities] as const;
      }
    })).then(entries => {
      if (!cancelled) setMailCapabilitiesByAccount(new Map(entries));
    });
    return () => { cancelled = true; };
  }, [allProviders]);

  const selectAccount = useCallback((accountId: string) => {
    if (accountId === selectedAccountId) return;
    // Provider requests already in flight cannot always be killed at the transport
    // level, but cancelling their queries prevents their results from being
    // applied after the source switch.
    void queryClient.cancelQueries({ queryKey: MAIL_KEYS.all });
    setSelectedThread(null);
    setReplyingTo(null);
    setComposerRestoreData(null);
    setComposingDraftItemId(null);
    setSelectedThreadIds(new Set());
    setStableThreads([]);
    setThreadOffset(0);
    setSelectedFolderAccountId(undefined);
    setSelectedFolder('inbox');
    setSearchQuery(null);
    setComposing(false);
    setSelectedAccountId(accountId);
  }, [queryClient, selectedAccountId]);

  const selectFolder = useCallback((folder: Folder, accountId?: string) => {
    if (folder === selectedFolder && accountId === selectedFolderAccountId) return;
    // Clear the old identifier before its draft/conversation context changes.
    setSelectedThread(null);
    setReplyingTo(null);
    setComposing(false);
    setComposerRestoreData(null);
    setComposingDraftItemId(null);
    setSelectedFolderAccountId(accountId);
    setSelectedFolder(folder);
  }, [selectedFolder, selectedFolderAccountId]);

  // A notification already provides enough metadata to display a thread
  // immediately. Adopt its Inbox context without clearing that thread; the
  // regular Inbox query then fills its real index and neighbours in background.
  const adoptNotificationInboxContext = useCallback((accountId: string) => {
    if (selectedAccountId !== accountId) preserveThreadOnAccountChangeRef.current = true;
    setSelectedFolderAccountId(undefined);
    setSelectedFolder('inbox');
    setSearchQuery(null);
    setSelectedAccountId(accountId);
  }, [selectedAccountId]);

  const openThread = useCallback((thread: MailThread) => {
    setReplyingTo(null);
    setComposerRestoreData(null);
    setComposingDraftItemId(null);
    setSelectedThread(thread);
  }, []);

  const cancelDeletion = useCallback(() => {
    if (!pendingActionRef.current) return;
    clearTimeout(pendingActionRef.current.timerId);
    pendingActionRef.current.rollback();
    pendingActionRef.current = null;
    setDeleteToast(null);
  }, []);

  // Quand une nouvelle action arrive alors qu'une autre est déjà en attente,
  // on exécute immédiatement l'action précédente plutôt que de la rollbacker.
  const flushPendingAction = useCallback(() => {
    if (!pendingActionRef.current) return;
    clearTimeout(pendingActionRef.current.timerId);
    pendingActionRef.current.execute();
    pendingActionRef.current = null;
  }, []);

  const optimisticallyReduceCount = useCallback((accountId: string, amount: number) => {
    const queryKey = ['mail', accountId, 'thread-count-v2', selectedFolder];
    void queryClient.cancelQueries({ queryKey, exact: true });
    const previous = queryClient.getQueryData<number>(queryKey);
    const delta = previous === undefined ? 0 : Math.min(previous, amount);
    if (delta > 0) queryClient.setQueryData<number>(queryKey, previous! - delta);
    let rolledBack = false;
    return () => {
      if (rolledBack || delta === 0) return;
      rolledBack = true;
      queryClient.setQueryData<number>(queryKey, current => current === undefined ? current : current + delta);
    };
  }, [queryClient, selectedFolder]);

  /**
   * Masque immédiatement un thread via un Set React (indépendant du cache React Query).
   * Retourne un rollback pour le remettre en display si l'utilisateur annule.
   */
  const optimisticallyRemoveThread = useCallback((conversationId: string, accountId: string) => {
    const rollbackCount = optimisticallyReduceCount(accountId, 1);
    const key = removalIdentity(accountId, selectedFolder, conversationId);
    setPendingRemovalIds(prev => new Set([...prev, key]));
    return () => {
      rollbackCount();
      setPendingRemovalIds(prev => {
        const next = new Set(prev);
        next.delete(key);
        return next;
      });
    };
  }, [optimisticallyReduceCount, selectedFolder]);

  const cycleTheme = useCallback(() => {
    const currentIndex = THEME_CYCLE.indexOf(preference);
    const nextIndex = (currentIndex + 1) % THEME_CYCLE.length;
    setPreference(THEME_CYCLE[nextIndex]);
  }, [preference, setPreference]);

  const isAllModeRef = useRef(isAllMode);
  isAllModeRef.current = isAllMode;

  const loadThreads = useCallback(async () => {
    if (isAllModeRef.current) {
      allThreadsRefetchRef.current();
    } else {
      threadsRefetchRef.current();
    }
  }, []);

  const reloadThreads = useCallback(async () => {
    setThreadOffset(0);
    if (selectedFolder === 'inbox' && offlineMail.enabled) {
      await synchronizeOfflineMail();
    }
    if (isAllModeRef.current) {
      await queryClient.invalidateQueries({ queryKey: MAIL_KEYS.all });
    } else {
      await queryClient.invalidateQueries({ queryKey: ['mail', selectedAccountId] });
    }
  }, [offlineMail.enabled, queryClient, selectedAccountId, selectedFolder, synchronizeOfflineMail]);

  const loadMoreThreads = useCallback(() => {
    if (threadsFetching || !hasMoreThreads) return false;
    setThreadOffset(prev => prev + nextAdvance);
    return true;
  }, [threadsFetching, hasMoreThreads, nextAdvance]);

  const markRead = useCallback((msgs: MailMessage[]) => {
    if (!selectedThread) return;
    const p = resolveProvider(selectedThread.accountId);
    if (p) mutations.markRead({ accountId: selectedThread.accountId ?? selectedAccountId, provider: p, conversationId: selectedThread.conversation_id, read: true, specificMessages: msgs, folderId: selectedFolder }, {
      onError: error => setError(getErrorMessage(error)),
    });
  }, [mutations, selectedThread, resolveProvider, selectedAccountId, selectedFolder]);

  const toggleRead = useCallback((msg: MailMessage) => {
    if (!selectedThread) return;
    const p = resolveProvider(selectedThread.accountId);
    if (p) mutations.markRead({ accountId: selectedThread.accountId ?? selectedAccountId, provider: p, conversationId: selectedThread.conversation_id, read: !msg.is_read, specificMessages: [msg], folderId: selectedFolder }, {
      onError: error => setError(getErrorMessage(error)),
    });
  }, [mutations, selectedThread, resolveProvider, selectedAccountId, selectedFolder]);

  const selectNextThread = useCallback((threadId: string) => {
    const currentIndex = actionThreads.findIndex(t => t.conversation_id === threadId);
    if (selectedThread?.conversation_id === threadId) {
        const nextThread = currentIndex === -1
          ? actionThreads[0] ?? null
          : actionThreads[currentIndex + 1] ?? actionThreads[currentIndex - 1] ?? null;
        if (nextThread) {
            openThread(nextThread);
        } else {
            setSelectedThread(null);
        }
    }
  }, [actionThreads, selectedThread, openThread]);

  const moveToTrash = useCallback((id: string, row?: MailThread) => {
    const thread = row ?? actionThreads.find(t => t.conversation_id === id) ?? (selectedThread?.conversation_id === id ? selectedThread : null);
    if (!thread) return;
    if (thread.conversation_id.startsWith('__optimistic_thread__')) {
      actionToast?.onCancel?.();
      return;
    }
    const p = resolveProvider(thread.accountId);
    if (p) {
      flushPendingAction();
      const accountId = thread.accountId ?? selectedAccountId;
      const isInTrash = selectedFolder === 'deleteditems';
      if (selectedThread?.accountId === thread.accountId) selectNextThread(thread.conversation_id);
      const threadRollback = optimisticallyRemoveThread(thread.conversation_id, accountId);

      let folderRollback: (() => void) | null = null;
      if (!isInTrash && thread.unread_count > 0) {
        const foldersKey = MAIL_KEYS.folders(accountId);
        const previousFolders = queryClient.getQueryData<MailFolder[]>(foldersKey);
        queryClient.setQueriesData<MailFolder[]>({ queryKey: foldersKey }, (old) => {
          if (!Array.isArray(old)) return old;
          return old.map(f => {
            const staticKey = DISPLAY_TO_STATIC[f.display_name.toLowerCase()] ?? f.folder_id;
            if (f.folder_id === selectedFolder || staticKey === selectedFolder) {
              return { ...f, unread_count: Math.max(0, f.unread_count - thread.unread_count) };
            }
            return f;
          });
        });
        folderRollback = () => {
          if (previousFolders !== undefined) queryClient.setQueryData(foldersKey, previousFolders);
        };
      }

      const rollback = () => {
        threadRollback();
        folderRollback?.();
      };

      const execute = () => {
        pendingActionRef.current = null;
        const isDraft = selectedFolder === 'drafts';
        const clearPendingRemoval = () => setPendingRemovalIds(prev => {
          const next = new Set(prev);
          next.delete(removalIdentity(accountId, selectedFolder, thread.conversation_id));
          return next;
        });
        const callbacks = {
          onSuccess: () => {
            // Paginated rows remain in stableThreads even after removal from the query cache.
            setStableThreads(prev => prev.filter(item =>
              item.conversation_id !== thread.conversation_id
              || (item.accountId ?? accountId) !== accountId,
            ));
          },
          onError: (error: Error) => {
            rollback();
            setError(getErrorMessage(error));
          },
          onSettled: clearPendingRemoval,
        };
        if (isInTrash) {
          mutations.deletePermanently(
            { accountId, provider: p, conversationId: thread.conversation_id },
            callbacks,
          );
        } else {
          mutations.moveToTrash(
            { accountId, provider: p, conversationId: thread.conversation_id, folderId: selectedFolder, threadUnreadCount: 0, isDraft },
            callbacks,
          );
        }
        setDeleteToast(null);
      };

      const toastLabel = isInTrash
        ? t('mail.deletedPermanently', 'Conversation supprimée définitivement')
        : t('mail.movedToTrash', 'Conversation déplacée vers la corbeille');
      setDeleteToast({ label: toastLabel });
      pendingActionRef.current = { id: thread.conversation_id, timerId: setTimeout(execute, 5000), execute, rollback };
    }
  }, [mutations, selectedThread, actionThreads, resolveProvider, selectedAccountId, selectedFolder, selectNextThread, t, flushPendingAction, optimisticallyRemoveThread, queryClient, actionToast]);

  const handleToggleThreadRead = useCallback((thread: MailThread) => {
    const p = resolveProvider(thread.accountId);
    if (p) mutations.markRead({ accountId: thread.accountId ?? selectedAccountId, provider: p, conversationId: thread.conversation_id, read: thread.unread_count > 0, folderId: selectedFolder, threadUnreadCount: thread.unread_count });
  }, [mutations, resolveProvider, selectedAccountId, selectedFolder]);

  const handleDeleteThread = useCallback((thread: MailThread) => {
    moveToTrash(thread.conversation_id, thread);
  }, [moveToTrash]);

  const handleDeleteMessage = useCallback(async (message: MailMessage) => {
    if (!selectedThread) return;
    if (message.item_id.startsWith('__optimistic__')) {
      actionToast?.onCancel?.();
      return;
    }
    const p = resolveProvider(selectedThread.accountId);
    if (!p) return;

    const removesConversation = messages.length === 1;
    const rollback = removesConversation ? optimisticallyRemoveThread(selectedThread.conversation_id, selectedThread.accountId ?? selectedAccountId) : () => {};
    if (removesConversation) selectNextThread(selectedThread.conversation_id);
    const accountId = selectedThread.accountId ?? selectedAccountId;
    const permanently = selectedFolder === 'deleteditems';
    const messagesKey = MAIL_KEYS.thread(accountId, selectedThread.conversation_id);
    void queryClient.cancelQueries({ queryKey: messagesKey });
    const previousMessages = queryClient.getQueriesData<MailMessage[]>({ queryKey: messagesKey });
    queryClient.setQueriesData<MailMessage[]>({ queryKey: messagesKey }, old =>
      old?.filter(item => item.item_id !== message.item_id),
    );
    try {
      if (permanently) await p.permanentlyDelete(message.item_id);
      else await p.moveToTrash(message.item_id);

      const contentKey = ['mail', accountId, 'message-content', selectedThread.conversation_id, message.item_id];
      await queryClient.cancelQueries({ queryKey: contentKey, exact: true });
      queryClient.removeQueries({ queryKey: contentKey, exact: true });

      if (offlineMail.enabled && selectedFolder === 'inbox') {
        await removeOfflineInboxMessages(accountId, selectedThread.conversation_id, [message.item_id]);
        void synchronizeOfflineMail();
      }

      queryClient.setQueriesData<MailMessage[]>(
        { queryKey: MAIL_KEYS.thread(accountId, selectedThread.conversation_id) },
        old => Array.isArray(old) ? old.filter(item => item.item_id !== message.item_id) : old,
      );
      if (removesConversation) {
        setStableThreads(previous => previous.filter(thread =>
          thread.conversation_id !== selectedThread.conversation_id
          || (thread.accountId ?? accountId) !== accountId,
        ));
      }
      await queryClient.invalidateQueries({ queryKey: ['mail', accountId] });
      await queryClient.invalidateQueries({ queryKey: ['mail', 'all'] });
      setActionToast({
        label: permanently
          ? t('mail.messageDeletedPermanently', 'Message supprimé définitivement')
          : t('mail.messageMovedToTrash', 'Message déplacé vers la corbeille'),
      });
      setTimeout(() => setActionToast(null), 3000);
    } catch (err) {
      rollback();
      for (const [key, data] of previousMessages) queryClient.setQueryData(key, data);
      setError(getErrorMessage(err));
      throw err;
    } finally {
      setPendingRemovalIds(previous => {
        const next = new Set(previous);
        next.delete(removalIdentity(accountId, selectedFolder, selectedThread.conversation_id));
        return next;
      });
    }
  }, [selectedThread, resolveProvider, selectedAccountId, selectedFolder, offlineMail.enabled, queryClient, messages, selectNextThread, optimisticallyRemoveThread, t, setActionToast, actionToast]);

  const persistSnooze = useCallback((conversationId: string, until: string) => {
    setSnoozedMap(prev => {
      const next = { ...prev, [conversationId]: until };
      localStorage.setItem('mail-snoozed', JSON.stringify(next));
      return next;
    });
  }, [setSnoozedMap]);

  const clearSnooze = useCallback((conversationId: string) => {
    setSnoozedMap(prev => {
      const next = { ...prev };
      delete next[conversationId];
      localStorage.setItem('mail-snoozed', JSON.stringify(next));
      return next;
    });
  }, [setSnoozedMap]);

  const beginBulkRemoval = useCallback((accountId: string, conversationIds: string[], alreadyHidden = false) => {
    const ids = new Set(conversationIds);
    const rollbackCount = optimisticallyReduceCount(accountId, alreadyHidden ? 0 : ids.size);
    const keys = conversationIds.map(id => removalIdentity(accountId, selectedFolder, id));
    setPendingRemovalIds(previous => new Set([...previous, ...keys]));
    if (selectedThread && ids.has(selectedThread.conversation_id)
      && (selectedThread.accountId ?? selectedAccountId) === accountId) {
      setSelectedThread(actionThreads.find(thread => !ids.has(thread.conversation_id)) ?? null);
    }
    return {
      onSuccess: () => setStableThreads(previous => previous.filter(thread =>
        !ids.has(thread.conversation_id) || (thread.accountId ?? accountId) !== accountId,
      )),
      onError: (error: Error) => {
        rollbackCount();
        setError(getErrorMessage(error));
      },
      onSettled: () => setPendingRemovalIds(previous => {
        const next = new Set(previous);
        for (const key of keys) next.delete(key);
        return next;
      }),
    };
  }, [selectedThread, selectedAccountId, selectedFolder, actionThreads, optimisticallyReduceCount]);

  const handleSnooze = useCallback(async (snoozeUntil: string, thread = selectedThread) => {
    if (!thread) return;
    const p = resolveProvider(thread.accountId);
    if (p) {
      flushPendingAction();
      const accountId = thread.accountId ?? selectedAccountId;
      const conversationId = thread.conversation_id;
      persistSnooze(conversationId, snoozeUntil);
      if (selectedThread?.accountId === thread.accountId) selectNextThread(conversationId);
      const removeOptimistic = optimisticallyRemoveThread(conversationId, accountId);
      const rollback = () => {
        removeOptimistic();
        clearSnooze(conversationId);
      };

      const execute = () => {
        pendingActionRef.current = null;
        mutations.snoozeThread(
          { accountId, provider: p, conversationId, until: snoozeUntil },
          { ...beginBulkRemoval(accountId, [conversationId], true), onError: (error) => {
            rollback();
            const detail = getErrorMessage(error);
            setActionToast({ label: `${t('mail.snoozeFailed', 'Impossible de mettre ce message en attente')} — ${detail}` });
            setTimeout(() => setActionToast(null), 8000);
          } },
        );
        setDeleteToast(null);
      };

      setDeleteToast({ label: t('mail.snoozed_toast', 'Conversation mise en attente') });
      pendingActionRef.current = { id: conversationId, timerId: setTimeout(execute, 5000), execute, rollback };
    }
  }, [mutations, selectedThread, resolveProvider, selectedAccountId, selectNextThread, t, flushPendingAction, optimisticallyRemoveThread, persistSnooze, clearSnooze, beginBulkRemoval]);

  const handleUnsnooze = useCallback(async () => {
    if (!selectedThread) return;
    const p = resolveProvider(selectedThread.accountId);
    if (p) {
      clearSnooze(selectedThread.conversation_id);
      mutations.moveThread({
        accountId: selectedThread.accountId ?? selectedAccountId,
        provider: p,
        conversationId: selectedThread.conversation_id,
        targetFolderId: 'inbox',
      });
    }
  }, [selectedThread, resolveProvider, selectedAccountId, mutations, clearSnooze]);

  const handleMove = useCallback(async (targetFolderId: string, thread = selectedThread) => {
    if (!thread) return;
    const p = resolveProvider(thread.accountId);
    if (p) {
      flushPendingAction();
      const accountId = thread.accountId ?? selectedAccountId;
      const conversationId = thread.conversation_id;
      if (selectedThread?.accountId === thread.accountId) selectNextThread(conversationId);
      const rollback = optimisticallyRemoveThread(conversationId, accountId);

      const execute = () => {
        pendingActionRef.current = null;
        mutations.moveThread({ accountId, provider: p, conversationId, targetFolderId }, {
          onSuccess: () => {
            setStableThreads(prev => prev.filter(item =>
              item.conversation_id !== conversationId
              || (item.accountId ?? accountId) !== accountId,
            ));
          },
          onError: (error) => {
            rollback();
            setError(getErrorMessage(error));
          },
          onSettled: () => {
            setPendingRemovalIds(prev => { const next = new Set(prev); next.delete(removalIdentity(accountId, selectedFolder, conversationId)); return next; });
          },
        });
        setDeleteToast(null);
      };

      setDeleteToast({ label: t('mail.moved', 'Conversation déplacée') });
      pendingActionRef.current = { id: conversationId, timerId: setTimeout(execute, 5000), execute, rollback };
    }
  }, [selectedThread, mutations, resolveProvider, selectedAccountId, selectedFolder, selectNextThread, t, flushPendingAction, optimisticallyRemoveThread]);

  const handleBulkDelete = useCallback(async () => {
    const permanent = selectedFolder === 'deleteditems';
    const byAccount = new Map<string, { accountId: string; provider: MailProvider; conversationIds: string[] }>();
    for (const id of selectedThreadIds) {
      const thread = actionThreads.find(t => t.conversation_id === id);
      if (!thread) continue;
      const p = resolveProvider(thread.accountId);
      if (!p) continue;
      const accountId = thread.accountId ?? selectedAccountId;
      if (!byAccount.has(accountId)) byAccount.set(accountId, { accountId, provider: p, conversationIds: [] });
      byAccount.get(accountId)!.conversationIds.push(id);
    }
    for (const { accountId, provider, conversationIds } of byAccount.values()) {
      mutations.bulkDelete({ accountId, provider, conversationIds, permanent }, beginBulkRemoval(accountId, conversationIds));
    }
    setSelectedThreadIds(new Set());
  }, [selectedThreadIds, actionThreads, resolveProvider, selectedAccountId, mutations, selectedFolder, beginBulkRemoval]);

  const handleBulkSnooze = useCallback(async (until: string) => {
    for (const id of selectedThreadIds) {
      const thread = actionThreads.find(t => t.conversation_id === id);
      if (thread) {
        const p = resolveProvider(thread.accountId);
        if (p) {
          persistSnooze(id, until);
          mutations.snoozeThread(
            { accountId: thread.accountId ?? selectedAccountId, provider: p, conversationId: id, until },
            { onError: (error) => {
              clearSnooze(id);
              const detail = getErrorMessage(error);
              setActionToast({ label: `${t('mail.snoozeFailed', 'Impossible de mettre ce message en attente')} — ${detail}` });
              setTimeout(() => setActionToast(null), 8000);
            } },
          );
        }
      }
    }
    setSelectedThreadIds(new Set());
  }, [selectedThreadIds, actionThreads, resolveProvider, selectedAccountId, mutations, persistSnooze, clearSnooze, t]);
  const handleBulkMove = useCallback(async (targetFolderId: string) => {
    const byAccount = new Map<string, { accountId: string; provider: MailProvider; conversationIds: string[] }>();
    for (const id of selectedThreadIds) {
      const thread = actionThreads.find(t => t.conversation_id === id);
      if (!thread) continue;
      const p = resolveProvider(thread.accountId);
      if (!p) continue;
      const accountId = thread.accountId ?? selectedAccountId;
      if (!byAccount.has(accountId)) byAccount.set(accountId, { accountId, provider: p, conversationIds: [] });
      byAccount.get(accountId)!.conversationIds.push(id);
    }
    for (const { accountId, provider, conversationIds } of byAccount.values()) {
      mutations.bulkMove({ accountId, provider, conversationIds, targetFolderId }, beginBulkRemoval(accountId, conversationIds));
    }
    setSelectedThreadIds(new Set());
  }, [selectedThreadIds, actionThreads, resolveProvider, selectedAccountId, mutations, beginBulkRemoval]);

  const handleBulkToggleRead = useCallback(async (read: boolean) => {
    for (const id of selectedThreadIds) {
      const thread = threads.find(t => t.conversation_id === id);
      if (thread) {
        const p = resolveProvider(thread.accountId);
        if (p) mutations.markRead({
          accountId: thread.accountId ?? selectedAccountId,
          provider: p,
          conversationId: id,
          read,
          folderId: selectedFolder,
          threadUnreadCount: thread.unread_count,
        });
      }
    }
    setSelectedThreadIds(new Set());
  }, [selectedThreadIds, threads, resolveProvider, selectedAccountId, selectedFolder, mutations]);

  const previewAttachment = useCallback(async (att: MailAttachment) => {
    const p = resolveProvider(selectedThread?.accountId);
    if (!p) return;
    if (getOfficeFormat(att.name, att.content_type)) {
      setAttachmentPreview({ attachment: att, loading: false, data: null,
        loadOffice: async () => {
          if (att.size > OFFICE_PREVIEW_MAX_BYTES) throw new Error('office-size-limit');
          // Provider APIs expose no cancellation; the viewer ignores obsolete results.
          return officeAttachmentBytes(att.local_data ?? await p.getAttachmentData(att));
        },
        download: async () => {
          const data = att.local_data ?? await p.getAttachmentData(att);
          fileService.downloadBase64(att.name, data, att.content_type);
        },
      });
      return;
    }
    const canPreviewInApp = supportsInlinePreview(att.name, att.content_type);
    if (att.local_data != null && canPreviewInApp) {
      setAttachmentPreview({ attachment: att, loading: false, data: att.local_data });
      return;
    }
    if (!canPreviewInApp) {
      setLoadingAttachmentId(`preview:${att.attachment_id}`);
      try { await p.openAttachment(att); } catch (e) { setError(String(e)); }
      setLoadingAttachmentId(null);
      return;
    }
    setAttachmentPreview({ attachment: att, loading: true, data: null });
    try {
      const data = await p.getAttachmentData(att);
      setAttachmentPreview(current => current?.attachment === att ? { attachment: att, loading: false, data } : current);
    } catch (e) {
      setError(String(e));
      setAttachmentPreview(current => current?.attachment === att ? null : current);
    }
  }, [resolveProvider, selectedThread]);

  const downloadAttachment = useCallback(async (att: MailAttachment) => {
    const p = resolveProvider(selectedThread?.accountId);
    if (!p) return;
    setLoadingAttachmentId(`download:${att.attachment_id}`);
    try {
      const data = att.local_data ?? await p.getAttachmentData(att);
      const open = await fileService.downloadOpenable(att.name, data, att.content_type);
      if (downloadToastTimerRef.current) clearTimeout(downloadToastTimerRef.current);
      setDownloadToast({ name: att.name, open });
      downloadToastTimerRef.current = setTimeout(() => setDownloadToast(null), 15000);
    } catch (e) { setError(String(e)); }
    setLoadingAttachmentId(null);
  }, [resolveProvider, selectedThread]);

  const getRawAttachmentData = useCallback(async (att: MailAttachment): Promise<string> => {
    if (att.local_data) return att.local_data;
    const p = resolveProvider(selectedThread?.accountId);
    if (!p) throw new Error('Provider introuvable');
    return p.getAttachmentData(att);
  }, [resolveProvider, selectedThread]);

  const scheduleSend = useCallback(async (
    to: string[], cc: string[], bcc: string[], subject: string, body: string,
    restoreData: ComposerRestoreData, attachments?: ComposerAttachment[], sendAt?: string, onSent?: () => void,
  ) => {
    const { fromAccountId, fromIdentityId, draftItemId } = restoreData;
    const p = fromAccountId ? (allProviders.get(fromAccountId) ?? null) : resolveProvider(selectedThread?.accountId);
    if (!p) return;

    const accountId = fromAccountId ?? selectedThread?.accountId ?? selectedAccountId;
    const selectedConversationId = selectedThread?.conversation_id;
    const conversationId = restoreData.isNewMessage || selectedConversationId?.startsWith('__optimistic_thread__')
      ? undefined
      : selectedConversationId;
    const draftConversationId = draftItemId && selectedFolder === 'drafts'
      ? (selectedThread?.conversation_id ?? null) : null;

    const account = allMailAccounts.find(a => a.id === accountId);
    const optimisticId = '__optimistic__' + Date.now();
    const optimisticAttachments: MailAttachment[] = (attachments ?? []).map((attachment, index) => ({
      attachment_id: `${optimisticId}:attachment:${index}`,
      name: attachment.name,
      content_type: attachment.contentType,
      size: attachment.size,
      is_inline: attachment.isInline ?? false,
      local_data: attachment.data,
    }));
    const optimisticMsg: MailMessage = {
      item_id: optimisticId,
      change_key: '',
      subject,
      from_name: account?.name ?? null,
      from_email: account?.email ?? null,
      to_recipients: to.map(email => ({ email, name: null })),
      cc_recipients: cc.map(email => ({ email, name: null })),
      body_html: body,
      date_time_received: new Date().toISOString(),
      is_read: true,
      has_attachments: optimisticAttachments.length > 0,
      attachments: optimisticAttachments,
    };

    const optimisticConversationId = sendAt ? undefined : restoreData.isNewMessage
      ? `__optimistic_thread__${optimisticId}`
      : conversationId;

    if (optimisticConversationId) {
      setPendingOptimisticMsgs(prev => {
        const next = new Map(prev);
        next.set(optimisticConversationId, [...(prev.get(optimisticConversationId) ?? []), optimisticMsg]);
        return next;
      });
    }

    if (restoreData.isNewMessage && optimisticConversationId) {
      setSelectedThread({
        conversation_id: optimisticConversationId,
        topic: subject,
        snippet: body.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(),
        last_delivery_time: optimisticMsg.date_time_received,
        message_count: 1,
        unread_count: 0,
        from_name: optimisticMsg.from_name,
        from_email: optimisticMsg.from_email,
        has_attachments: optimisticMsg.has_attachments,
        to_recipients: optimisticMsg.to_recipients,
        cc_recipients: optimisticMsg.cc_recipients,
        accountId,
      });
    }

    const isDraftFolder = selectedFolder === 'drafts';
    const isTrashFolder = selectedFolder === 'deleteditems';
    const messagesKey = conversationId
      ? ([...MAIL_KEYS.thread(accountId, conversationId), selectedFolder, isDraftFolder, isTrashFolder] as const)
      : null;
    const realCountBefore = messagesKey
      ? (queryClient.getQueryData<MailMessage[]>(messagesKey)?.length ?? 0)
      : 0;

    const removeOptimistic = () => {
      if (!optimisticConversationId) return;
      if (restoreData.isNewMessage) {
        setSelectedThread(current => current?.conversation_id === optimisticConversationId ? null : current);
      }
      setPendingOptimisticMsgs(prev => {
        const next = new Map(prev);
        const remaining = (prev.get(optimisticConversationId) ?? []).filter(m => m.item_id !== optimisticId);
        if (remaining.length === 0) next.delete(optimisticConversationId);
        else next.set(optimisticConversationId, remaining);
        return next;
      });
    };

    // Extracted to keep nesting ≤ 4 levels inside the setTimeout
    const doPoll = async (attempt: number): Promise<void> => {
      if (!conversationId || !messagesKey) return;
      try {
        const fresh = await p.getThread(conversationId, isTrashFolder, isDraftFolder, !isDraftFolder);
        if (fresh.length > realCountBefore) {
          queryClient.setQueryData<MailMessage[]>(messagesKey, fresh);
          const bump = (old: MailThread[] | undefined) =>
            old?.map(t => t.conversation_id === conversationId
              ? { ...t, message_count: t.message_count + 1 }
              : t);
          queryClient.setQueriesData<MailThread[]>({ queryKey: ['mail', accountId, 'threads'] }, bump);
          queryClient.setQueriesData<MailThread[]>({ queryKey: ['mail', 'all', 'threads'] }, bump);
          if (selectedFolder === 'inbox' && offlineMail.enabled) {
            void synchronizeOfflineMail();
          }
          removeOptimistic();
          return;
        }
      } catch { /* network error — keep optimistic */ }
      if (attempt < 5) setTimeout(() => doPoll(attempt + 1), 4000);
    };

    // Build RFC 5322 threading headers before the undo-send timer.
    let inReplyTo: string | undefined;
    let references: string | undefined;
    const replyingToMsg = restoreData.replyingToMsg;
    if (!restoreData.isNewMessage && !restoreData.isForward && replyingToMsg?.message_id) {
      inReplyTo = replyingToMsg.message_id;
      references = replyingToMsg.references
        ? `${replyingToMsg.references} ${replyingToMsg.message_id}`
        : replyingToMsg.message_id;
    }

    const draftRollback = draftConversationId ? optimisticallyRemoveThread(draftConversationId, accountId) : null;

    let cancelled = false;
    let sending = false;
    const timerId = setTimeout(async () => {
      if (cancelled) return;
      sending = true;
      setActionToast({ label: t('mail.sending', 'En cours d’envoi…') });
      try {
        await mutations.sendMail({
          accountId, provider: p, conversationId,
          to, cc, bcc, subject, bodyHtml: body, attachments, fromIdentityId,
          inReplyTo, references,
          replyToItemId: replyingToMsg?.item_id,
          replyToChangeKey: replyingToMsg?.change_key,
          replyMessageId: replyingToMsg?.message_id ?? undefined,
          isForward: restoreData.isForward,
          sendAt,
        });
        onSent?.();
        if (restoreData.isNewMessage) removeOptimistic();
        void queryClient.invalidateQueries({ queryKey: MAIL_KEYS.threads(accountId, 'sentitems') });
        void queryClient.invalidateQueries({ queryKey: ['mail', 'all', 'threads', 'sentitems'] });
        const sentAt = Math.floor(Date.now() / 1000);
        const recipientNames = new Map(
          [...restoreData.toRecipients, ...restoreData.ccRecipients, ...restoreData.bccRecipients]
            .map(recipient => [recipient.email.toLowerCase(), recipient.name] as const)
        );
        const sentObservations = [...to, ...cc, ...bcc].map(email => ({
          email,
          displayName: recipientNames.get(email.toLowerCase()),
          kind: 'sent' as const,
          occurredAt: sentAt,
          eventId: `send:${optimisticId}`,
        }));
        await recordContactObservations(accountId, sentObservations);
        if (sendAt) {
          void queryClient.invalidateQueries({ queryKey: MAIL_KEYS.threads(accountId, 'scheduled') });
          void queryClient.invalidateQueries({ queryKey: ['mail', 'all', 'threads', 'scheduled'] });
        }
        void queryClient.invalidateQueries({ queryKey: ['contact-index'] });
        void queryClient.invalidateQueries({ queryKey: ['contact-index-search'] });
        if (conversationId && !sendAt) setTimeout(() => doPoll(1), 3000);
        if (draftItemId) {
          try { await p.permanentlyDelete(draftItemId); } catch { /* ignore */ }
          queryClient.invalidateQueries({ queryKey: MAIL_KEYS.threads(accountId, 'drafts') });
          queryClient.invalidateQueries({ queryKey: ['mail', accountId, 'threads'] });
          queryClient.invalidateQueries({ queryKey: ['mail', 'all', 'threads'] });
          const savedConversationId = draftConversationId ?? conversationId;
          if (savedConversationId) {
            setDraftReplyMap(prev => {
              const next = new Map(prev);
              if (next.get(savedConversationId)?.draftItemId === draftItemId) next.delete(savedConversationId);
              persistDraftReplyMap(next);
              return next;
            });
          }
          if (!optimisticConversationId) setSelectedThread(null);
        }
      } catch (e) {
        setError(String(e));
        removeOptimistic();
        draftRollback?.();
      }
      setActionToast(null);
    }, 10_000);

    const cancel = () => {
      if (sending || cancelled) return;
      cancelled = true;
      clearTimeout(timerId);
      removeOptimistic();
      draftRollback?.();
      setActionToast(null);
      const restored = { ...restoreData, fromAccountId: accountId };
      cancelledSendRestoreRef.current = {
        conversationId: restoreData.isNewMessage ? null : selectedThread?.conversation_id ?? null,
        folder: selectedFolder,
        data: restored,
      };
      setSelectedAccountId(selectedAccountId);
      setSelectedFolder(selectedFolder);
      setSelectedFolderAccountId(selectedFolderAccountId);
      setSelectedThread(restoreData.isNewMessage ? null : selectedThread);
      setComposerRestoreData(restored);
      setComposingDraftItemId(draftItemId ?? null);
      setComposingAccountId(accountId);
      setReplyingTo(restoreData.replyingToMsg);
      setReplyMode(replyMode);
      setComposing(restoreData.isNewMessage);
    };

    setActionToast({ label: t('mail.sending', 'En cours d\'envoi…'), onCancel: cancel });
    cancelledSendRestoreRef.current = null;
    setComposerRestoreData(null);
    setComposingDraftItemId(null);
    setReplyingTo(null);
    setComposing(false);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allProviders, resolveProvider, selectedThread, selectedAccountId, allMailAccounts, mutations, t, queryClient, selectedFolder, selectedFolderAccountId, replyMode]);

  const cancelSend = useCallback(() => {
    if (actionToast?.onCancel) actionToast.onCancel();
  }, [actionToast]);

  const clearComposerRestore = useCallback(() => {
    cancelledSendRestoreRef.current = null;
    setComposerRestoreData(null);
    setComposingDraftItemId(null);
  }, []);

  const savedDraftIdsRef = useRef(new Map<string, string>());
  const handleSaveDraft = useCallback(async (
    accountId: string | undefined,
    to: string[], cc: string[], bcc: string[], subject: string, bodyHtml: string,
    replyToConversationId?: string,
    attachments?: ComposerAttachment[],
    draftItemId?: string,
    fromIdentityId?: string,
    saveKey?: string,
  ) => {
    const p = resolveProvider(accountId);
    if (!p) throw new Error(t('mail.draftAccountUnavailable'));
    const effectiveAccountId = accountId ?? selectedAccountId;
    const draftKey = replyToConversationId || draftItemId;
    const savedKey = draftKey ? JSON.stringify([effectiveAccountId, draftKey]) : undefined;
    const previousDraftId = (savedKey ? savedDraftIdsRef.current.get(savedKey) : undefined) || (replyToConversationId
      ? draftReplyMapRef.current.get(replyToConversationId)?.draftItemId : undefined) || draftItemId;
    // Optimistically store draft data immediately (draftItemId will be filled when save resolves)
    if (replyToConversationId) {
      setDraftReplyMap(prev => {
        const next = new Map(prev);
        const existing = prev.get(replyToConversationId);
        next.set(replyToConversationId, {
          draftItemId: existing?.draftItemId ?? '',
          accountId: effectiveAccountId,
          to, cc, bcc: bcc ?? [], subject, body: bodyHtml,
          attachments, fromIdentityId,
        });
        persistDraftReplyMap(next);
        return next;
      });
    }
    const itemId = await p.saveDraft({ to, cc, bcc, subject, bodyHtml, attachments, fromIdentityId, saveKey });
    if (!itemId) throw new Error(t('mail.draftSaveFailed'));
    if (savedKey) savedDraftIdsRef.current.set(savedKey, itemId);
    setDraftReplyMap(prev => {
      const next = new Map(prev);
      for (const [conversation, entry] of prev) {
        const sameReply = conversation === replyToConversationId && entry.body === bodyHtml && entry.subject === subject;
        if (sameReply || (previousDraftId && entry.draftItemId === previousDraftId && !replyToConversationId)) {
          next.set(conversation, { ...entry, draftItemId: itemId, to, cc, bcc, subject, body: bodyHtml,
            attachments, fromIdentityId });
        }
      }
      persistDraftReplyMap(next);
      return next;
    });
    // Never remove the previous copy before the new draft is confirmed.
    if (previousDraftId && previousDraftId !== itemId) {
      try { await p.permanentlyDelete(previousDraftId); }
      catch { setError(t('mail.draftCleanupFailed')); }
    }
    void queryClient.invalidateQueries({ queryKey: MAIL_KEYS.folders(effectiveAccountId) });
    void queryClient.invalidateQueries({ queryKey: MAIL_KEYS.threads(effectiveAccountId, 'drafts') });
    void queryClient.invalidateQueries({ queryKey: ['mail', 'all', 'threads', 'drafts'] });
    return itemId;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [resolveProvider, selectedAccountId, queryClient, t]);

  const dismissDraftForConversation = useCallback((conversationId: string) => {
    setDraftReplyMap(prev => {
      const next = new Map(prev);
      next.delete(conversationId);
      persistDraftReplyMap(next);
      return next;
    });
    setComposerRestoreData(null);
    setComposingDraftItemId(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleSearch = useCallback(async (query: MailSearchQuery | null) => {
    if (!query || Object.values(query).every(v => !v)) {
      setSearchQuery(null);
      return;
    }
    setSearchQuery(query);
  }, []);

  const handleFoldersLoaded = useCallback(() => {}, []);

  useEffect(() => {
    const handleScreenChange = () => {
      const newKey = `${window.screen.width}x${window.screen.height}`;
      if (newKey !== screenKeyRef.current) {
        screenKeyRef.current = newKey;
        setSidebarWidth(Number(localStorage.getItem(`mail-sidebar-width-${newKey}`) || 220));
        setThreadListWidth(Number(localStorage.getItem(`mail-threadlist-width-${newKey}`) || 350));
      }
    };
    window.addEventListener('resize', handleScreenChange);
    return () => window.removeEventListener('resize', handleScreenChange);
  }, []);

  const startResizingSidebar = useCallback((e: ReactMouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = sidebarWidth;
    let currentWidth = startWidth;
    const handleMouseMove = (moveEvent: globalThis.MouseEvent) => {
      const delta = moveEvent.clientX - startX;
      currentWidth = Math.max(150, Math.min(300, startWidth + delta));
      setSidebarWidth(currentWidth);
    };
    const handleMouseUp = () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      localStorage.setItem(`mail-sidebar-width-${screenKeyRef.current}`, String(currentWidth));
    };
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
  }, [sidebarWidth]);

  const startResizingThreadList = useCallback((e: ReactMouseEvent) => {
    e.preventDefault();
    const startX = e.clientX;
    const startWidth = threadListWidth;
    let currentWidth = startWidth;
    const handleMouseMove = (moveEvent: globalThis.MouseEvent) => {
      const delta = moveEvent.clientX - startX;
      currentWidth = Math.max(200, Math.min(500, startWidth + delta));
      setThreadListWidth(currentWidth);
    };
    const handleMouseUp = () => {
      document.removeEventListener('mousemove', handleMouseMove);
      document.removeEventListener('mouseup', handleMouseUp);
      localStorage.setItem(`mail-threadlist-width-${screenKeyRef.current}`, String(currentWidth));
    };
    document.addEventListener('mousemove', handleMouseMove);
    document.addEventListener('mouseup', handleMouseUp);
  }, [threadListWidth]);

  return {
    t, preference, allMailAccounts, selectedAccountId, isAllMode, selectedFolder, selectedFolderAccountId,
    threads,
    threadsLoading: threadsInitialLoading && threadOffset === 0,
    threadsRefreshing: threadOffset === 0 && (threadsFetching || offlineMailSynchronizing),
    threadsLoadingMore, hasMoreThreads, threadTotalCount, selectedThread,
    messages, messagesLoading, messagesFetching, replyingTo, replyMode, composing, composingAccountId,
    contacts, contactBackfillStatus, error, deleteToast, downloadToast, actionToast,
    selectedThreadIds, composerRestoreData, composingDraftItemId, clearComposerRestore, sidebarCollapsed,
    sidebarWidth, threadListWidth, snoozedMap, isInSnoozedFolder, isInSpamFolder, allFolders,
    allAccountFolders, folderUnreadCounts, allAccountsUnreadCounts: allFoldersQuery.mergedCounts, sidebarDynamicFolders, attachmentPreview, loadingAttachmentId,
    selectAccount, selectFolder, adoptNotificationInboxContext, setComposing, setComposingAccountId,
    setError, setDownloadToast, cancelDeletion, cycleTheme, loadThreads, reloadThreads, loadMoreThreads,
    openThread, markRead, toggleRead, moveToTrash, handleToggleThreadRead,
    handleDeleteThread, handleDeleteMessage, handleSnooze, handleUnsnooze, handleMove, handleBulkDelete,
    handleBulkSnooze, handleBulkMove, handleBulkToggleRead, previewAttachment,
    downloadAttachment, getRawAttachmentData, scheduleSend, cancelSend, handleSaveDraft,
    startResizingSidebar, startResizingThreadList, setSidebarCollapsed,
    setSelectedThreadIds, setAttachmentPreview, provider, composerProvider, resolveProvider, setReplyingTo, setReplyMode, setActionToast,
    handleFoldersLoaded, setSelectedThread, threadSupportsSnooze, mailCapabilitiesByAccount,
    searchQuery, searchResults, searchLoading, handleSearch,
    isSending: mutations.isSending,
    accountIdentities,
    draftConversationIds,
    dismissDraftForConversation,
    allProviders,
  };
}
