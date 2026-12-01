import { ALL_ACCOUNTS_ID, buildUnreadCounts } from './utils';
import { App as CapacitorApp } from '@capacitor/app';
import {
  ChartNoAxesCombined,
  CheckSquare,
  ChevronDown,
  ChevronLeft,
  ChevronUp,
  Download,
  Inbox,
  Layers,
  Mail,
  Menu,
  MoreVertical,
  Pencil,
  RefreshCw,
  Settings,
  X,
  TriangleAlert,
} from 'lucide-react';
import { ComposerRestoreData, MailMessage, MailThread } from './types';
import type { NativeNotificationThread } from '../../shared/platform/types';
import { NewMessageComposer, NewMessageComposerHandle } from "./components/NewMessageComposer";
import { type CSSProperties, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { archiveDestination } from './utils/threadPresentation';
import { MailSourceIcon, SOURCE_ICONS_KEY, type SourceIcons } from './components/MailSourceIcon';

import AppViewMenu from '../../shared/components/AppViewMenu';
import { AttachmentPreviewModal } from "./components/AttachmentPreviewModal";
import { ComposerAttachment } from './providers/MailProvider';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { MailComposerHandle } from './components/MailComposer';
import { MailSearchBar } from './components/MailSearchBar';
import { MailSidebar, type FolderManagementRequest } from './components/MailSidebar';
import { MailFolderManager } from './components/MailFolderManager';
import { MailStatsModal } from "./components/MailStatsModal";
import { MultiSelectionPanel } from "./components/MultiSelectionPanel";
import { DeleteMessageConfirmation } from "./components/DeleteMessageConfirmation";
import { ThreadDetail } from "./components/ThreadDetail";
import { ThreadList } from "./components/ThreadList";
import { createPortal } from 'react-dom';
import { useDockBadge } from './hooks/useDockBadge';
import { useMailPageLogic } from './hooks/useMailPageLogic';

import { useIncomingMailNotifications } from './hooks/useIncomingMailNotifications';
import { recordUserInitiatedUnread } from './utils/userInitiatedUnread';
import { mergeSelectedThread } from './utils/selectedThread';
import { platform } from '../../shared/platform';
import { androidShare } from '../../shared/platform/nativeAndroid';
import { sharedMailDraft } from './utils/sharedMailDraft';
import { useVault } from '../../shared/security/VaultProvider';
import { useConnectionIssues } from '../../shared/store/ConnectionIssueStore';
import { useQueryClient } from '@tanstack/react-query';
import { useMailDraftQueue } from './hooks/useMailDraftQueue';
export default function MailApp() {
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const vault = useVault();
  const sourceIcons = vault.read<SourceIcons>(SOURCE_ICONS_KEY, {});
  const sharedDraftKey = 'courrier:android-shared-mail-draft';
  const sharedDraftActiveRef = useRef(false);
  const checkedSharedDraftRef = useRef(false);
  const saveSharedDraftRef = useRef(() => {});
  const [threadFilter, setThreadFilter] = useState<'all' | 'unread'>('all');
  const {
    t, allMailAccounts, selectedAccountId, isAllMode, selectedFolder, selectedFolderAccountId,
    threads, threadsLoading, threadsRefreshing, threadsLoadingMore, threadTotalCount, selectedThread,
    messages, messagesLoading, messagesFetching, replyingTo, replyMode, composing, composingAccountId,
    contacts, contactBackfillStatus, error, deleteToast, downloadToast, actionToast,
    selectedThreadIds, composerRestoreData, composingDraftItemId, clearComposerRestore, sidebarCollapsed,
    sidebarWidth, threadListWidth, snoozedMap, isInSnoozedFolder, isInSpamFolder, allFolders,
    allAccountFolders, folderUnreadCounts, allAccountsUnreadCounts, sidebarDynamicFolders, attachmentPreview, loadingAttachmentId,
    selectAccount, selectFolder, adoptNotificationInboxContext, setComposing, setComposingAccountId,
    setError, setDownloadToast, cancelDeletion, reloadThreads,
    openThread, markRead, toggleRead, moveToTrash, handleToggleThreadRead,
    handleDeleteThread, handleDeleteMessage, handleSnooze, handleUnsnooze, handleMove, handleBulkDelete,
    handleBulkSnooze, handleBulkMove, handleBulkToggleRead, previewAttachment,
    downloadAttachment, getRawAttachmentData, scheduleSend, handleSaveDraft,
    startResizingSidebar, startResizingThreadList, setSidebarCollapsed,
    setSelectedThreadIds, setAttachmentPreview, setReplyingTo, setReplyMode, setActionToast,
    setSelectedThread, threadSupportsSnooze, mailCapabilitiesByAccount, provider, composerProvider, resolveProvider,
    searchQuery, searchResults, searchLoading, handleSearch,
    accountIdentities, loadMoreThreads, hasMoreThreads,
    draftConversationIds, dismissDraftForConversation,
    allProviders,
  } = useMailPageLogic(threadFilter);
  const [draftToast, setDraftToast] = useState<{ label: string } | null>(null);
  const [folderManagement, setFolderManagement] = useState<FolderManagementRequest | null>(null);
  const showDraftSaved = () => {
    const toast = { label: t('mail.draftSaved') };
    setDraftToast(toast);
    setTimeout(() => setDraftToast(current => current === toast ? null : current), 3000);
  };
  const draftQueue = useMailDraftQueue(
    draft => handleSaveDraft(draft.accountId, draft.to, draft.cc, draft.bcc,
      draft.subject, draft.bodyHtml, draft.conversationId, draft.attachments,
      draft.draftItemId, draft.fromIdentityId, draft.id),
    showDraftSaved,
  );
  const [composerSession, setComposerSession] = useState(0);

  useDockBadge(allAccountsUnreadCounts);

  useIncomingMailNotifications(allMailAccounts, allProviders);
  const threadListRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<MailComposerHandle>(null);
  const newMessageComposerRef = useRef<NewMessageComposerHandle>(null);
  const [canceledScheduledDraft, setCanceledScheduledDraft] = useState<MailMessage | null>(null);
  const [draftAttachmentState, setDraftAttachmentState] = useState<{
    key: string; attachments?: ComposerAttachment[]; failed?: boolean;
  } | null>(null);
  const [draftAttachmentRetry, setDraftAttachmentRetry] = useState(0);
  const sourceDraft = !composing && selectedFolder === 'drafts'
    ? messages.filter(message => message.is_draft).at(-1) ?? messages[messages.length - 1] : undefined;
  const sourceDraftAccountId = selectedThread?.accountId ?? selectedAccountId;
  const sourceDraftKey = sourceDraft ? `${sourceDraftAccountId}:${sourceDraft.item_id}` : '';
  useEffect(() => {
    if (!sourceDraft?.attachments.length) return;
    let active = true;
    const source = resolveProvider(sourceDraftAccountId);
    setDraftAttachmentState({ key: sourceDraftKey });
    void Promise.all(sourceDraft.attachments.map(async attachment => ({
      name: attachment.name, contentType: attachment.content_type, size: attachment.size,
      isInline: attachment.is_inline,
      data: attachment.local_data ?? await source!.getAttachmentData(attachment),
    }))).then(attachments => {
      if (active) setDraftAttachmentState({ key: sourceDraftKey, attachments });
    }).catch(() => {
      if (active) setDraftAttachmentState({ key: sourceDraftKey, failed: true });
    });
    return () => { active = false; };
  }, [sourceDraft, sourceDraftAccountId, sourceDraftKey, resolveProvider, draftAttachmentRetry]);
  const [messageToDelete, setMessageToDelete] = useState<MailMessage | null>(null);
  const finishNotificationOpening = useCallback(() => {
    void platform.diagnosticEvent?.('notification-body-ready');
    globalThis.dispatchEvent(new CustomEvent('courrier:notification-opened', {
      detail: { accountId: selectedThread?.accountId, conversationId: selectedThread?.conversation_id },
    }));
  }, [selectedThread?.accountId, selectedThread?.conversation_id]);
  const moveSources = useMemo(() => allMailAccounts.map(account => ({
    accountId: account.id,
    label: account.name || account.email,
    color: account.color,
    folders: allAccountFolders.get(account.id) ?? [],
    canImport: Boolean(allProviders.get(account.id)?.importRawMessage),
    canExport: Boolean(allProviders.get(account.id)?.getRawMessageSource),
  })), [allMailAccounts, allAccountFolders, allProviders]);

  const transferConversations = async (
    selected: MailThread[], destinationAccountId: string, folderId: string, operation: 'copy' | 'move',
  ) => {
    const destination = allProviders.get(destinationAccountId);
    if (!destination?.importRawMessage) throw new Error(t('mail.transfer.unsupported', 'Cette destination ne prend pas en charge l’import.'));
    for (const thread of selected) {
      const sourceAccountId = thread.accountId ?? selectedAccountId;
      const source = allProviders.get(sourceAccountId);
      if (!source?.getRawMessageSource) throw new Error(t('mail.transfer.exportUnsupported', 'Cette source ne permet pas d’exporter la conversation.'));
      const sourceMessages = await source.getThread(thread.conversation_id, true, false, true);
      for (const message of sourceMessages.filter(item => !item.is_draft)) {
        const raw = await source.getRawMessageSource(message.item_id);
        await destination.importRawMessage(raw, folderId);
      }
      if (operation === 'move') await source.bulkMoveToTrash([thread.conversation_id]);
    }
    if (operation === 'move') {
      const movedKeys = new Set(selected.map(thread => `${thread.accountId ?? selectedAccountId}:${thread.conversation_id}`));
      const selectedKey = selectedThread
        ? `${selectedThread.accountId ?? selectedAccountId}:${selectedThread.conversation_id}`
        : null;
      if (selectedKey && movedKeys.has(selectedKey)) {
        const currentIndex = threads.findIndex(thread => `${thread.accountId ?? selectedAccountId}:${thread.conversation_id}` === selectedKey);
        const remaining = threads.filter(thread => !movedKeys.has(`${thread.accountId ?? selectedAccountId}:${thread.conversation_id}`));
        const next = threads.slice(Math.max(0, currentIndex + 1)).find(thread => !movedKeys.has(`${thread.accountId ?? selectedAccountId}:${thread.conversation_id}`))
          ?? [...threads.slice(0, Math.max(0, currentIndex))].reverse().find(thread => !movedKeys.has(`${thread.accountId ?? selectedAccountId}:${thread.conversation_id}`))
          ?? remaining[0]
          ?? null;
        if (next) openThread(next);
        else setSelectedThread(null);
      }
      setError(null);
    }
    setSelectedThreadIds(new Set());
    setActionToast({ label: operation === 'copy' ? t('mail.transfer.copied', 'Conversation copiée') : t('mail.transfer.moved', 'Conversation déplacée') });
    setTimeout(() => setActionToast(null), 5000);
    await reloadThreads();
  };

  const handleTransfer = (destinationAccountId: string, folderId: string, operation: 'copy' | 'move') => {
    if (!selectedThread) return;
    const sourceAccountId = selectedThread.accountId ?? selectedAccountId;
    if (destinationAccountId === sourceAccountId) return void handleMove(folderId);
    void transferConversations([selectedThread], destinationAccountId, folderId, operation).catch(error => {
      console.error('[mail.transfer] Cross-source conversation transfer failed', error);
      setActionToast({ label: `${t('mail.transfer.failed', 'Transfert impossible')} — ${error instanceof Error ? error.message : String(error)}` });
      setTimeout(() => setActionToast(null), 8000);
    });
  };

  const handleBulkTransfer = (destinationAccountId: string, folderId: string, operation: 'copy' | 'move') => {
    const selected = threads.filter(thread => selectedThreadIds.has(thread.conversation_id));
    const sourceAccountId = selected[0]?.accountId ?? selectedAccountId;
    if (destinationAccountId === sourceAccountId) return void handleBulkMove(folderId);
    void transferConversations(selected, destinationAccountId, folderId, operation).catch(error => {
      console.error('[mail.transfer] Cross-source bulk transfer failed', error);
      setActionToast({ label: `${t('mail.transfer.failed', 'Transfert impossible')} — ${error instanceof Error ? error.message : String(error)}` });
      setTimeout(() => setActionToast(null), 8000);
    });
  };
  const connectionIssues = useConnectionIssues();
  const displayedConnectionIssue = connectionIssues.find(issue => issue.message === error) ?? connectionIssues[0];
  const mobileActionToastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const handledNotificationActionRef = useRef<string | null>(null);
  const deletedConversationIdsRef = useRef(new Set<string>());
  const undoableDeletedConversationIdRef = useRef<string | null>(null);
  const [notificationContext, setNotificationContext] = useState<{
    accountId: string;
    conversationId: string;
    messageId?: string;
    thread: NativeNotificationThread;
  } | null>(null);

  useLayoutEffect(() => {
    const receiveNotificationThread = (event: Event) => {
      const detail = (event as CustomEvent<{
        accountId: string;
        conversationId: string;
        notificationThread: NativeNotificationThread;
      }>).detail;
      if (!detail) return;
      const params = new URLSearchParams(globalThis.location.search);
      const isCurrentTarget = params.get('account') === detail.accountId
        && params.get('conversation') === detail.conversationId;
      const isSelectedTarget = selectedThread?.accountId === detail.accountId
        && selectedThread.conversation_id === detail.conversationId;
      if (isCurrentTarget || isSelectedTarget) {
        setNotificationContext(current => ({
          accountId: detail.accountId,
          conversationId: detail.conversationId,
          messageId: current?.accountId === detail.accountId && current.conversationId === detail.conversationId
            ? current.messageId
            : undefined,
          thread: detail.notificationThread,
        }));
      }
    };
    globalThis.addEventListener('courrier:notification-thread', receiveNotificationThread);
    return () => globalThis.removeEventListener('courrier:notification-thread', receiveNotificationThread);
  }, [selectedThread?.accountId, selectedThread?.conversation_id]);

  useEffect(() => {
    if (!notificationContext || !selectedThread
      || notificationContext.accountId !== selectedThread.accountId
      || notificationContext.conversationId !== selectedThread.conversation_id) return;
    const notificationThread = notificationContext.thread;
    setSelectedThread(current => {
      if (!current || current.conversation_id !== selectedThread.conversation_id) return current;
      if (current.topic && (current.from_name || current.from_email) && current.snippet) return current;
      return {
        ...current,
        topic: current.topic || notificationThread.subject || '',
        snippet: current.snippet || notificationThread.snippet || '',
        from_name: current.from_name || notificationThread.sender || null,
      };
    });
  }, [notificationContext, selectedThread, setSelectedThread]);

  // A notification can target a conversation which is not in the currently
  // loaded inbox page. In that case the deep link first opens a minimal thread
  // shell; enrich it as soon as the conversation query returns its messages so
  // the detail header does not stay without subject or sender.
  useEffect(() => {
    if (!selectedThread || messagesLoading || messages.length === 0) return;
    const lastMessage = messages.filter(message => !message.is_draft).slice(-1)[0] ?? messages[messages.length - 1];
    const unreadCount = messages.filter(message => !message.is_read).length;
    setSelectedThread(current => {
      if (!current || current.conversation_id !== selectedThread.conversation_id) return current;
      const needsIdentityEnrichment = !current.topic || (!current.from_name && !current.from_email);
      if (!needsIdentityEnrichment && current.unread_count === unreadCount) return current;
      return {
        ...current,
        topic: current.topic || lastMessage.subject,
        from_name: current.from_name || lastMessage.from_name,
        from_email: current.from_email || lastMessage.from_email,
        last_delivery_time: current.last_delivery_time || lastMessage.date_time_received,
        message_count: messages.length,
        unread_count: unreadCount,
        has_attachments: messages.some(message => message.has_attachments),
      };
    });
  }, [messages, messagesLoading, selectedThread, setSelectedThread]);

  useEffect(() => () => {
    if (mobileActionToastTimerRef.current) clearTimeout(mobileActionToastTimerRef.current);
  }, []);

  const selectedThreadsSnapshot = () => threads.filter(thread => selectedThreadIds.has(thread.conversation_id));

  const groupThreadsByProvider = (selected: MailThread[]) => {
    const groups = new Map<string, { provider: NonNullable<ReturnType<typeof resolveProvider>>; ids: string[] }>();
    for (const thread of selected) {
      const accountId = thread.accountId ?? selectedAccountId;
      const mailProvider = resolveProvider(thread.accountId);
      if (!mailProvider) continue;
      const group = groups.get(accountId) ?? { provider: mailProvider, ids: [] };
      group.ids.push(thread.conversation_id);
      groups.set(accountId, group);
    }
    return groups;
  };

  const showMobileUndo = (label: string, undo: () => Promise<void>) => {
    if (!globalThis.matchMedia('(max-width: 700px)').matches) return;
    if (mobileActionToastTimerRef.current) clearTimeout(mobileActionToastTimerRef.current);
    const onCancel = () => {
      if (mobileActionToastTimerRef.current) clearTimeout(mobileActionToastTimerRef.current);
      setActionToast(null);
      void undo().finally(() => reloadThreads());
    };
    setActionToast({ label, onCancel });
    mobileActionToastTimerRef.current = setTimeout(() => setActionToast(null), 5000);
  };

  const undoMoveFor = async (selected: MailThread[], targetFolderId: string) => {
    await Promise.all([...groupThreadsByProvider(selected).values()].map(group =>
      group.provider.bulkMoveToFolder(group.ids, targetFolderId),
    ));
  };

  const handleMobileBulkDelete = () => {
    const selected = selectedThreadsSnapshot();
    const sourceFolder = selectedFolder;
    handleBulkDelete();
    if (sourceFolder === 'deleteditems') return;
    showMobileUndo(
      t('mail.bulkMovedToTrash', '{{count}} conversation(s) déplacée(s) vers la corbeille', { count: selected.length }),
      () => undoMoveFor(selected, sourceFolder),
    );
  };

  const handleMobileBulkMove = (targetFolderId: string) => {
    const selected = selectedThreadsSnapshot();
    const sourceFolder = selectedFolder;
    handleBulkMove(targetFolderId);
    showMobileUndo(
      t('mail.bulkMoved', '{{count}} conversation(s) déplacée(s)', { count: selected.length }),
      () => undoMoveFor(selected, sourceFolder),
    );
  };

  const handleMobileBulkSnooze = (until: string) => {
    const selected = selectedThreadsSnapshot();
    const sourceFolder = selectedFolder;
    handleBulkSnooze(until);
    showMobileUndo(
      t('mail.bulkSnoozed', '{{count}} conversation(s) mise(s) en attente', { count: selected.length }),
      async () => {
        const snoozed = JSON.parse(localStorage.getItem('mail-snoozed') ?? '{}');
        for (const thread of selected) delete snoozed[thread.conversation_id];
        localStorage.setItem('mail-snoozed', JSON.stringify(snoozed));
        await undoMoveFor(selected, sourceFolder);
      },
    );
  };

  const handleMobileBulkToggleRead = (read: boolean) => {
    const selected = selectedThreadsSnapshot();
    handleBulkToggleRead(read);
    showMobileUndo(
      read
        ? t('mail.bulkMarkedRead', '{{count}} conversation(s) marquée(s) comme lue(s)', { count: selected.length })
        : t('mail.bulkMarkedUnread', '{{count}} conversation(s) marquée(s) comme non lue(s)', { count: selected.length }),
      async () => {
        await Promise.all(selected.map(async thread => {
          const accountId = thread.accountId ?? selectedAccountId;
          const mailProvider = resolveProvider(thread.accountId);
          if (!mailProvider) return;
          const items = (await mailProvider.getThread(thread.conversation_id, false)).map(message => ({
            item_id: message.item_id,
            change_key: message.change_key,
            conversation_id: thread.conversation_id,
          }));
          if (thread.unread_count === 0) await mailProvider.markRead(items);
          else {
            recordUserInitiatedUnread(accountId, thread.conversation_id);
            await mailProvider.markUnread(items);
          }
        }));
      },
    );
  };

  const pushMobileScreen = (screen: 'detail' | 'composer') => {
    if (!globalThis.matchMedia('(max-width: 700px)').matches) return;
    if (globalThis.history.state?.mailScreen === screen) return;
    globalThis.history.pushState({ ...globalThis.history.state, mailScreen: screen }, '');
  };

  const closeMobileDetail = useCallback(() => {
    saveSharedDraftRef.current();
    if (globalThis.history.state?.mailScreen) globalThis.history.back();
    else {
      setSelectedThread(null);
      setComposing(false);
      setSelectedThreadIds(new Set());
      setReplyingTo(null);
    }
  }, [setComposing, setReplyingTo, setSelectedThread, setSelectedThreadIds]);

  useEffect(() => {
    if (!platform.isNativeAndroid) return;
    const handleAndroidBack = (event: Event) => {
      event.preventDefault();
      if (selectedThread || composing || new URLSearchParams(location.search).has('conversation')) {
        if (composing) saveSharedDraftRef.current();
        setSelectedThread(null);
        setComposing(false);
        setSelectedThreadIds(new Set());
        setReplyingTo(null);
        // Remove the notification target so it cannot reopen the detail.
        navigate('/', { replace: true });
      } else {
        void CapacitorApp.exitApp();
      }
    };
    globalThis.addEventListener('courrier:android-back', handleAndroidBack);
    return () => globalThis.removeEventListener('courrier:android-back', handleAndroidBack);
  }, [selectedThread, composing, location.search, navigate, setSelectedThread, setComposing, setSelectedThreadIds, setReplyingTo]);

  useEffect(() => {
    const handleBrowserBack = () => {
      if (!globalThis.matchMedia('(max-width: 700px)').matches) return;
      if (composing) saveSharedDraftRef.current();
      const conversationId = new URL(globalThis.location.href).searchParams.get('conversation');
      if (conversationId && deletedConversationIdsRef.current.has(conversationId)) {
        // A notification URL can remain one entry behind the current detail.
        // Never let that stale entry reselect a conversation just deleted.
        navigate('/', { replace: true });
      }
      setSelectedThread(null);
      setComposing(false);
      setSelectedThreadIds(new Set());
      setReplyingTo(null);
    };
    globalThis.addEventListener('popstate', handleBrowserBack);
    return () => globalThis.removeEventListener('popstate', handleBrowserBack);
  }, [navigate, setComposing, setReplyingTo, setSelectedThread, setSelectedThreadIds]);

  const handleSelectThread = (thread: MailThread) => {
    if (!composing && selectedThread?.conversation_id === thread.conversation_id
      && selectedThread.accountId === thread.accountId) return;
    setComposing(false);
    setReplyingTo(null);
    pushMobileScreen('detail');
    openThread(thread);
  };

  const [statsOpen, setStatsOpen] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  // Identity selection state remains local to the component for UI control
  const [selectedIdentityId, setSelectedIdentityId] = useState('');

  // Sync selected identity when the identity list changes (account switch or initial load)
  useEffect(() => {
    const primary = accountIdentities.find(i => !i.mayDelete) ?? accountIdentities[0];
    setSelectedIdentityId(composerRestoreData?.fromIdentityId ?? primary?.id ?? '');
  }, [accountIdentities, composerRestoreData?.fromIdentityId]);

  // In all-mode, switching identity also switches the active composing account
  const handleIdentityChange = (id: string) => {
    setSelectedIdentityId(id);
    if (isAllMode) {
      const identity = accountIdentities.find(i => i.id === id);
      if (identity?.accountId) setComposingAccountId(identity.accountId);
    }
  };

  const [newRecipientsDraft, setNewRecipientsDraft] = useState<ComposerRestoreData | null>(null);

  useEffect(() => {
    if (!composing) setNewRecipientsDraft(null);
    else if (sharedDraftActiveRef.current) {
      setNewRecipientsDraft(vault.read<ComposerRestoreData | null>(sharedDraftKey, null));
    }
  }, [composing]);

  const handledEventDraftRef = useRef<ComposerRestoreData | null>(null);
  useEffect(() => {
    const draft = location.state?.eventDraft as ComposerRestoreData | undefined;
    if (!draft || handledEventDraftRef.current === draft || !allMailAccounts.length) return;
    handledEventDraftRef.current = draft;
    navigate(location.pathname + location.search, { replace: true, state: null });
    if (composing || replyingTo) {
      setError(t('eventModal.finishCurrentDraft'));
      return;
    }
    if (!allMailAccounts.some(account => account.id === draft.fromAccountId)) {
      setError(t('eventModal.mailAccountUnavailable'));
      return;
    }
    sharedDraftActiveRef.current = false;
    selectAccount(draft.fromAccountId!);
    setNewRecipientsDraft(draft);
    setComposingAccountId(draft.fromAccountId!);
    setSelectedIdentityId('');
    setSelectedThread(null);
    setSelectedThreadIds(new Set());
    pushMobileScreen('composer');
    setComposing(true);
  }, [location.state, allMailAccounts]);

  const startNewMessage = () => {
    setComposerSession(session => session + 1);
    clearComposerRestore();
    const savedShare = vault.read<ComposerRestoreData | null>(sharedDraftKey, null);
    sharedDraftActiveRef.current = Boolean(savedShare);
    setNewRecipientsDraft(savedShare);
    const sourceAccountId = selectedFolderAccountId
      ?? (!isAllMode ? selectedAccountId : undefined);
    const sourceIdentities = sourceAccountId
      ? accountIdentities.filter(identity => identity.accountId === sourceAccountId)
      : accountIdentities;
    const primaryIdentity = sourceIdentities.find(identity => !identity.mayDelete) ?? sourceIdentities[0];
    pushMobileScreen('composer');
    setComposing(true);
    setSelectedThread(null);
    setComposingAccountId(savedShare?.fromAccountId ?? sourceAccountId ?? allMailAccounts[0]?.id ?? '');
    setSelectedIdentityId(savedShare?.fromIdentityId ?? primaryIdentity?.id ?? '');
    if (globalThis.matchMedia('(max-width: 700px)').matches) setSidebarCollapsed(true);
  };

  saveSharedDraftRef.current = () => {
    if (!sharedDraftActiveRef.current || !composing) return;
    const data = newMessageComposerRef.current?.getDraftData();
    if (!data) return;
    vault.write(sharedDraftKey, {
      ...sharedMailDraft({ subject: data.subject, text: '', attachments: data.attachments }),
      body: data.bodyHtml,
      toRecipients: data.to.map(email => ({ email })),
      ccRecipients: data.cc.map(email => ({ email })),
      bccRecipients: data.bcc.map(email => ({ email })),
      showCc: data.cc.length > 0, showBcc: data.bcc.length > 0,
      fromAccountId: composingAccountId || selectedAccountId,
      fromIdentityId: selectedIdentityId,
    });
  };

  const startNewMessageRef = useRef(startNewMessage);
  startNewMessageRef.current = startNewMessage;
  useEffect(() => {
    if (!allMailAccounts.length || composing || replyingTo || attachmentPreview || statsOpen) return;
    const composeShortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || event.isComposing || event.key.toLowerCase() !== 'c'
        || event.metaKey || event.ctrlKey || event.altKey || event.shiftKey
        || document.querySelector('[role="dialog"],dialog[open]')
        || (event.target instanceof HTMLElement && (event.target.isContentEditable || event.target.closest('input,textarea,select,[role="textbox"]')))) return;
      event.preventDefault();
      startNewMessageRef.current();
    };
    window.addEventListener('keydown', composeShortcut);
    return () => window.removeEventListener('keydown', composeShortcut);
  }, [allMailAccounts.length, composing, replyingTo, attachmentPreview, statsOpen]);
  useEffect(() => {
    const save = () => saveSharedDraftRef.current();
    globalThis.addEventListener('courrier:share-save', save);
    return () => globalThis.removeEventListener('courrier:share-save', save);
  }, []);

  const receivingShareRef = useRef(false);
  useEffect(() => {
    if (!platform.isNativeAndroid || !allMailAccounts.length || composing || replyingTo) return;
    let active = true;
    const receive = async () => {
      if (newMessageComposerRef.current || composerRef.current) return;
      if (receivingShareRef.current) return;
      receivingShareRef.current = true;
      try {
        const savedShare = vault.read<ComposerRestoreData | null>(sharedDraftKey, null);
        if (savedShare) {
          if (!checkedSharedDraftRef.current) startNewMessageRef.current();
          checkedSharedDraftRef.current = true;
          return;
        }
        checkedSharedDraftRef.current = true;
        const share = await androidShare.consume();
        if (!share || !active) return;
        startNewMessageRef.current();
        const draft = sharedMailDraft(share);
        sharedDraftActiveRef.current = true;
        vault.write(sharedDraftKey, draft);
        void androidShare.acknowledge(share.id).catch(() => setError(t('mail.shareReceiveError')));
        setNewRecipientsDraft(draft);
      } catch {
        setError(t('mail.shareReceiveError'));
      } finally {
        receivingShareRef.current = false;
      }
    };
    void receive();
    globalThis.addEventListener('courrier:share-available', receive);
    return () => {
      active = false;
      globalThis.removeEventListener('courrier:share-available', receive);
    };
  }, [allMailAccounts.length, composing, replyingTo, selectedThread?.conversation_id]);

  const composerIdentityAccountId = newRecipientsDraft?.initialFocus ? composingAccountId : selectedFolderAccountId;
  const composerIdentities = composerIdentityAccountId
    ? accountIdentities.filter(identity => identity.accountId === composerIdentityAccountId)
    : accountIdentities;

  // Pre-select the identity matching the recipients of a message being replied to.
  // Called synchronously in the reply handlers (same batch as setReplyingTo) so that
  // MailComposer mounts with the correct identity and injects the right signature.
  const preselectIdentityForMsg = (msg: MailMessage) => {
    if (accountIdentities.length === 0) return;
    const recipientEmails = new Set([
      ...msg.to_recipients.map(r => r.email.toLowerCase()),
      ...(msg.cc_recipients ?? []).map(r => r.email.toLowerCase()),
    ]);
    const match = accountIdentities.find(i => recipientEmails.has(i.email.toLowerCase()));
    if (match) handleIdentityChange(match.id);
  };

  useLayoutEffect(() => {
    const params = new URLSearchParams(location.search);
    const accountId = params.get('account');
    const conversationId = params.get('conversation');
    const messageId = params.get('message') ?? undefined;
    const rawAction = params.get('action') ?? 'open';
    const action = ['open', 'reply', 'delete', 'archive'].includes(rawAction) ? rawAction : 'open';
    if (!accountId || !conversationId) {
      handledNotificationActionRef.current = null;
      return;
    }
    console.info('[notification-link] processing action', action);

    const actionKey = accountId + ':' + conversationId + ':' + action;
    if (handledNotificationActionRef.current === actionKey) return;
    const listedThread = threads.find(item =>
      item.conversation_id === conversationId && (item.accountId ?? accountId) === accountId
    );
    const notificationThreadFromUrl = {
      subject: params.get('subject') ?? undefined,
      sender: params.get('sender') ?? undefined,
      snippet: params.get('snippet') ?? undefined,
    };
    const hasNotificationThreadFromUrl = Object.values(notificationThreadFromUrl).some(Boolean);
    if (hasNotificationThreadFromUrl || messageId) {
      setNotificationContext({
        accountId,
        conversationId,
        messageId,
        thread: notificationThreadFromUrl,
      });
    }
    // Start downloading the exact notified message body immediately, in
    // parallel with the lightweight conversation-header request. Previously
    // MessageBlock only started this command after the headers had returned and
    // the target block had mounted, serializing two network round trips.
    const notificationProvider = resolveProvider(accountId);
    if (messageId && notificationProvider?.getMessageContent) {
      void queryClient.prefetchQuery({
        queryKey: ['mail', notificationProvider.accountId, 'message-content', conversationId, messageId],
        queryFn: () => notificationProvider.getMessageContent!(messageId, conversationId),
        staleTime: Infinity,
        gcTime: 24 * 60 * 60 * 1000,
      });
    }
    const notificationThread = hasNotificationThreadFromUrl
      ? notificationThreadFromUrl
      : notificationContext?.accountId === accountId
      && notificationContext.conversationId === conversationId
      ? notificationContext.thread
      : null;

    if (selectedThread?.conversation_id !== conversationId || (selectedThread.accountId ?? accountId) !== accountId) {
      console.info('[notification-link] selecting conversation', listedThread ? 'listed' : 'direct');
      // The notification may target a conversation outside the currently loaded
      // page (or one removed from the unread list meanwhile). Selecting a minimal
      // shell lets useMailConversation load it directly from the provider.
      const thread = listedThread ?? {
        conversation_id: conversationId,
        topic: notificationThread?.subject ?? '',
        snippet: notificationThread?.snippet ?? '',
        last_delivery_time: '',
        message_count: 1,
        unread_count: 1,
        from_name: notificationThread?.sender ?? null,
        from_email: null,
        has_attachments: false,
        accountId,
      };
      pushMobileScreen('detail');
      openThread(thread);
      adoptNotificationInboxContext(accountId);
      return;
    }

    if (action === 'reply') {
      if (messagesLoading) {
        console.info('[notification-link] waiting for messages');
        return;
      }
      const lastMessage = messages.filter(message => !message.is_draft).slice(-1)[0];
      if (!lastMessage) return;
      handledNotificationActionRef.current = actionKey;
      preselectIdentityForMsg(lastMessage);
      setReplyMode('reply');
      setReplyingTo(lastMessage);
      pushMobileScreen('detail');
      console.info('[notification-link] reply ready');
    } else {
      handledNotificationActionRef.current = actionKey;
      if (action === 'delete') {
        moveToTrash(conversationId);
      } else if (action === 'archive') {
        const archiveFolder = allFolders.find(folder => {
          const id = folder.folder_id.toLowerCase();
          const name = folder.display_name.toLowerCase();
          return id === 'archive' || name === 'archive' || name === 'archives';
        });
        void handleMove(archiveFolder?.folder_id ?? 'archive');
      }
    }

    void platform.cancelConversationNotifications(accountId, conversationId);
    console.info('[notification-link] completed');
    navigate('/', { replace: true });
  }, [
    allFolders,
    adoptNotificationInboxContext,
    handleMove,
    location.search,
    messages,
    messagesLoading,
    navigate,
    notificationContext,
    openThread,
    queryClient,
    resolveProvider,
    selectedThread?.conversation_id,
    setReplyMode,
    setReplyingTo,
    threads,
  ]);

  const providerListedThreads = searchQuery ? searchResults : threads;
  // Conversation aggregates returned by EWS can lag behind item-level IsRead
  // values. Once the detail is loaded, use those values for the selected row.
  const selectedUnreadCount = selectedThread && !messagesLoading && messages.length > 0
    ? messages.filter(message => !message.is_read).length
    : undefined;
  const listedThreads = selectedUnreadCount === undefined
    ? providerListedThreads
    : providerListedThreads.map(thread =>
        thread.conversation_id === selectedThread?.conversation_id
          && (thread.accountId ?? selectedThread.accountId) === selectedThread.accountId
          && thread.unread_count !== selectedUnreadCount
          ? { ...thread, unread_count: selectedUnreadCount }
          : thread
      );
  const selectedThreadInFolder = selectedThread
    ? listedThreads.find(thread => thread.conversation_id === selectedThread.conversation_id)
    : undefined;
  useEffect(() => {
    if (!selectedThreadInFolder || selectedThread === selectedThreadInFolder) return;
    setSelectedThread(current => mergeSelectedThread(current, selectedThreadInFolder));
  }, [selectedThread, selectedThreadInFolder, setSelectedThread]);
  const displayedThreads = selectedThread && !listedThreads.some(thread => thread.conversation_id === selectedThread.conversation_id)
    ? [selectedThread, ...listedThreads]
    : listedThreads;
  const selectedThreadIndex = selectedThread
    ? displayedThreads.findIndex(thread => thread.conversation_id === selectedThread.conversation_id)
    : -1;
  const selectedFolderLabel = (() => {
    const staticLabels: Record<string, string> = {
      inbox: t('mail.inbox', 'Inbox'),
      drafts: t('mail.drafts', 'Drafts'),
      scheduled: t('mail.scheduled', 'Scheduled'),
      sentitems: t('mail.sent', 'Sent'),
      deleteditems: t('mail.trash', 'Trash'),
      snoozed: t('mail.snoozed', 'Snoozed'),
      spam: t('mail.spam', 'Spam'),
    };
    return staticLabels[selectedFolder]
      ?? allFolders.find(folder => folder.folder_id === selectedFolder)?.display_name
      ?? selectedFolder;
  })();
  const selectedFolderTotal = searchQuery ? displayedThreads.length : Math.max(displayedThreads.length, threadTotalCount ?? 0);

  const [compactShell, setCompactShell] = useState(() => window.matchMedia('(max-width: 700px), (pointer: coarse) and (orientation: landscape) and (max-height: 600px)').matches);
  useEffect(() => {
    const query = window.matchMedia('(max-width: 700px), (pointer: coarse) and (orientation: landscape) and (max-height: 600px)');
    const update = () => setCompactShell(query.matches);
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);
  const inColumns = !compactShell && allMailAccounts.length > 0;
  const viewControls = <>
        <button
          className="btn-icon app-mobile-header__sidebar"
          onClick={() => setSidebarCollapsed(!sidebarCollapsed)}
          title={sidebarCollapsed ? t('mail.showSidebar', 'Show sidebar') : t('mail.hideSidebar', 'Hide sidebar')}
        >
          <Menu size={20} />
        </button>
        <AppViewMenu current="mail" />
        <button type="button" className="btn-icon app-view-stats" onClick={() => setStatsOpen(true)}
          title={t('mail.stats.title')} aria-label={t('mail.stats.title')}>
          <ChartNoAxesCombined size={18} />
        </button>
  </>;
  const search = <MailSearchBar activeQuery={searchQuery} onSearch={handleSearch} contacts={contacts} provider={provider} />;
  const composeShortcut = sidebarCollapsed && (
          <button
            className="btn-icon mail-header-desktop-action"
            onClick={startNewMessage}
            title={t('mail.newMessage', 'Nouveau message')}
            aria-label={t('mail.newMessage', 'Nouveau message')}
          >
            <Pencil size={20} />
          </button>
        );
  const accountUtilities = <>
        <button className="btn-icon app-mobile-header__sync" onClick={reloadThreads} disabled={threadsRefreshing}
          title={t('header.refresh', 'Refresh')}>
          <RefreshCw size={18} className={threadsRefreshing ? 'spin' : ''} />
        </button>
        <Link
          to="/config"
          className="btn-icon mail-header-desktop-action"
          title={t('header.configCalendars', 'Settings')}
          aria-label={t('header.configCalendars', 'Settings')}
        >
          <Settings size={17} />
        </Link>
  </>;
  const isSharedComposition = sharedDraftActiveRef.current;
  return (
    <div className={`mail-app${selectedThread ? ' mail-app--detail-open' : ''}`}>
      {!inColumns && <header className="header app-shell-header app-mobile-header">
        {viewControls}
        <div className="header-spacer mail-header-push app-mobile-header__spacer" />
        {search}
        <div className="header-spacer mail-header-gap" />
        {composeShortcut}
        {accountUtilities}
        <div className="mail-mobile-more-menu app-mobile-header__more">
          <button
            type="button"
            className="btn-icon"
            aria-label={t('mail.moreActions')}
            title={t('mail.moreActions')}
            aria-expanded={mobileMenuOpen}
            onClick={() => setMobileMenuOpen(open => !open)}
          >
            <MoreVertical size={21} />
          </button>
          {mobileMenuOpen && (
            <>
              <button type="button" aria-label={t('common.close')} className="mail-thread-toolbar__overlay" onClick={() => setMobileMenuOpen(false)} />
              <div className="mail-actions-menu mail-mobile-more-menu__content">
                <button type="button" className="mail-actions-menu__item" onClick={() => { setSelectedThreadIds(new Set(displayedThreads.map(thread => thread.conversation_id))); setMobileMenuOpen(false); }}>
                  <CheckSquare size={16} aria-hidden="true" />
                  {t('mail.selectAll')}
                </button>
                {!searchQuery && (
                  <button type="button" className="mail-actions-menu__item" onClick={() => { setThreadFilter(filter => filter === 'unread' ? 'all' : 'unread'); setMobileMenuOpen(false); }}>
                    <Inbox size={16} aria-hidden="true" />
                    {threadFilter === 'unread' ? t('mail.filterAll') : t('mail.filterUnread')}
                  </button>
                )}
              </div>
            </>
          )}
        </div>
      </header>}

      {draftQueue.remaining > 0 && (
        <div className={`mail-draft-status${draftQueue.busy ? '' : ' mail-draft-status--error'}`}
          role={draftQueue.busy ? 'status' : 'alert'} aria-busy={draftQueue.busy}>
          <span>{t(draftQueue.busy ? 'mail.draftSaving' : 'mail.draftRecoveryPending')}</span>
          {!draftQueue.busy && <button type="button" className="btn-ghost" onClick={draftQueue.retry}>
            {t('mail.retryDraftSave')}
          </button>}
        </div>
      )}
      {error && (
        <div className="mail-error-banner" role="alert">
          <TriangleAlert size={16} aria-hidden="true" />
          <span className="mail-error-banner__message">{error}</span>
          {displayedConnectionIssue && (
            <Link className="mail-error-banner__reconnect" to={`/config?reconnect=${encodeURIComponent(displayedConnectionIssue.accountId)}`}>
              {t('config.reconnect', 'Reconnect')}
            </Link>
          )}
          <button className="btn-icon" onClick={() => setError(null)} aria-label={t('common.close', 'Close')}><X size={14} /></button>
        </div>
      )}

      {allMailAccounts.length === 0 ? (
        <div className="mail-placeholder">
          <Mail size={64} strokeWidth={1} style={{ opacity: 0.2 }} />
          <p style={{ opacity: 0.5 }}>
            {t('mail.noAccount', 'No mail account configured. Add an Exchange or Google account in Settings.')}
          </p>
          <Link to="/config" className="btn-primary">{t('header.configureBtn')}</Link>
        </div>
      ) : (
        <div className="mail-body">
            <nav className="mail-account-tabs" aria-label={t('mail.accounts')}>
              <div className="mail-account-tabs__accounts">
              {allMailAccounts.length > 1 && <button
                type="button"
                className={`mail-account-tab${isAllMode ? ' mail-account-tab--active' : ''}`}
                onClick={() => selectAccount(ALL_ACCOUNTS_ID)}
                title={t('mail.allAccounts', 'All accounts')}
                aria-label={t('mail.allAccounts')}
                aria-pressed={isAllMode}
              >
                <Layers size={16} />
                {(allAccountsUnreadCounts['inbox'] ?? 0) > 0 && (
                  <span className="mail-account-tab__badge">
                    {allAccountsUnreadCounts.inbox > 99 ? '99+' : allAccountsUnreadCounts.inbox}
                  </span>
                )}
              </button>}
              {allMailAccounts.map(acc => {
                const label = (() => {
                  const atIdx = acc.email.indexOf('@');
                  const domain = atIdx >= 0 ? acc.email.slice(atIdx + 1) : acc.email;
                  return domain.charAt(0).toUpperCase() + domain.slice(1);
                })();
                const isSelected = acc.id === selectedAccountId;
                const accInboxUnread = buildUnreadCounts(allAccountFolders.get(acc.id) ?? [])['inbox'] ?? 0;
                return (
                    <button
                      key={acc.id}
                      type="button"
                      className={`mail-account-tab${isSelected ? ' mail-account-tab--active' : ''}`}
                      onClick={() => selectAccount(acc.id)}
                      title={acc.email}
                      aria-label={acc.email}
                      aria-pressed={isSelected}
                      style={{ '--mail-account-color': acc.color ?? 'var(--primary)' } as CSSProperties}
                    >
                      <MailSourceIcon value={sourceIcons[acc.id]} fallback={label.charAt(0)} />
                      {accInboxUnread > 0 && (
                        <span className="mail-account-tab__badge">
                          {accInboxUnread > 99 ? '99+' : accInboxUnread}
                        </span>
                      )}
                    </button>
                );
              })}
              </div>
              {inColumns && <div className="mail-account-tabs__utilities">{accountUtilities}</div>}
            </nav>
          {!sidebarCollapsed && (
            <>
              <div className="mail-navigation-column" style={{ width: sidebarWidth }}>
                {inColumns && <div className="mail-column-nav">{viewControls}</div>}
                {allMailAccounts.length > 1 && (
                  <div className="mail-mobile-account-picker">
                    <div className="mail-mobile-account-picker__title">{t('mail.accounts')}</div>
                    <button
                      type="button"
                      className={`mail-mobile-account${isAllMode ? ' active' : ''}`}
                      onClick={() => {
                        selectAccount(ALL_ACCOUNTS_ID);
                        setSidebarCollapsed(true);
                      }}
                    >
                      <Layers size={18} />
                      <span>{t('mail.allAccounts')}</span>
                      {(allAccountsUnreadCounts.inbox ?? 0) > 0 && (
                        <span className="mail-mobile-account__badge">{Math.min(allAccountsUnreadCounts.inbox!, 99)}</span>
                      )}
                    </button>
                    {allMailAccounts.map((account) => {
                      const unread = buildUnreadCounts(allAccountFolders.get(account.id) ?? []).inbox ?? 0;
                      return (
                        <button
                          key={account.id}
                          type="button"
                          className={`mail-mobile-account${selectedAccountId === account.id ? ' active' : ''}`}
                          onClick={() => {
                            selectAccount(account.id);
                            setSidebarCollapsed(true);
                          }}
                        >
                          {sourceIcons[account.id]
                            ? <span className="mail-mobile-account__icon" style={{ color: account.color }}><MailSourceIcon value={sourceIcons[account.id]} /></span>
                            : <span className="mail-mobile-account__dot" style={{ background: account.color ?? 'var(--primary)' }} />}
                          <span className="mail-mobile-account__email">{account.email}</span>
                          {unread > 0 && <span className="mail-mobile-account__badge">{Math.min(unread, 99)}</span>}
                        </button>
                      );
                    })}
                  </div>
                )}
                <MailSidebar
                  onManageFolders={setFolderManagement}
                  unified={isAllMode}
                  selectedAccountColor={allMailAccounts.find(account => account.id === selectedAccountId)?.color}
                  selectedFolderAccountId={selectedFolderAccountId}
                  selectedFolder={selectedFolder}
                  onSelectFolder={(folder, accountId) => {
                    if (searchQuery) handleSearch(null);
                    selectFolder(folder, accountId);
                    if (globalThis.matchMedia('(max-width: 700px)').matches) setSidebarCollapsed(true);
                  }}
                  onCompose={startNewMessage}
                  folderUnreadCounts={folderUnreadCounts}
                  dynamicFolders={sidebarDynamicFolders}
                  supportsScheduledSend={isAllMode
                    ? allMailAccounts.some(account => mailCapabilitiesByAccount.get(account.id)?.scheduledSend.supported)
                    : mailCapabilitiesByAccount.get(selectedAccountId)?.scheduledSend.supported === true}
                />
                {folderManagement && <MailFolderManager
                  accounts={allMailAccounts}
                  providers={allProviders}
                  initialAccountId={folderManagement.folder?.accountId ?? (isAllMode ? allMailAccounts[0]?.id ?? '' : selectedAccountId)}
                  initialAction={folderManagement.action}
                  initialFolder={folderManagement.folder}
                  onClose={() => setFolderManagement(null)}
                  onChanged={(accountId, folderId, remaining) => {
                    const selectedWasRemoved = remaining && sidebarDynamicFolders.some(folder => folder.folder_id === selectedFolder)
                      && !remaining.some(folder => folder.folder_id === selectedFolder);
                    if ((selectedFolder === folderId || selectedFolder.startsWith(`${folderId}/`) || selectedFolder.startsWith(`${folderId}.`) || selectedWasRemoved)
                      && (selectedFolderAccountId ?? selectedAccountId) === accountId) {
                      selectFolder('inbox');
                    }
                  }}
                />}
                {contactBackfillStatus.state !== 'idle' && (
                  <div style={{ padding: '6px 12px', fontSize: 11, opacity: 0.65 }} title={contactBackfillStatus.error}>
                    {contactBackfillStatus.state === 'running' && t('mail.contactSync.running', {
                      folder: contactBackfillStatus.folder === 'sentitems'
                        ? t('mail.contactSync.sentFolder')
                        : contactBackfillStatus.folder === 'inbox'
                          ? t('mail.contactSync.inboxFolder')
                          : contactBackfillStatus.folder,
                      scanned: contactBackfillStatus.scanned,
                      inserted: contactBackfillStatus.inserted,
                    })}
                    {contactBackfillStatus.state === 'complete' && t('mail.contactSync.complete')}
                    {contactBackfillStatus.state === 'error' && t('mail.contactSync.error')}
                  </div>
                )}
              </div>
              <div
                className="mail-resize-handle"
                onMouseDown={startResizingSidebar}
                style={{ cursor: 'col-resize' }}
              />
            </>
          )}

          <div className="mail-thread-list-panel" style={{ width: threadListWidth, height: '100%', position: 'relative', zIndex: 1 }}>
            {inColumns && <>
              {sidebarCollapsed && <div className="mail-column-nav">{viewControls}{composeShortcut}</div>}
              <div className="mail-column-search">{search}</div>
            </>}
            <ThreadList
              totalCount={threadTotalCount}
              ref={threadListRef}
              threads={searchQuery ? searchResults : threads}
              loading={searchQuery ? searchLoading : threadsLoading}
              loadingMore={searchQuery ? false : threadsLoadingMore}
              unreadCount={searchQuery ? undefined : folderUnreadCounts[selectedFolder]}
              scrollResetKey={`${selectedAccountId}:${selectedFolder}:${searchQuery ? 'search' : 'threads'}`}
              hasMore={!searchQuery && hasMoreThreads}
              onLoadMore={searchQuery ? undefined : loadMoreThreads}
              onRefresh={searchQuery ? undefined : reloadThreads}
              refreshing={!searchQuery && threadsRefreshing}
              isSearchMode={!!searchQuery}
              selectedId={selectedThread?.conversation_id ?? null}
              selectedAccountId={selectedThread?.accountId}
              snoozedMap={snoozedMap}
              isInSnoozedFolder={isInSnoozedFolder}
              isSentFolder={selectedFolder === 'sentitems'}
              isInScheduledFolder={selectedFolder === 'scheduled'}
              isInDraftsFolder={selectedFolder === 'drafts'}
              draftConversationIds={draftConversationIds}
              archiveAction={thread => {
                const folders = isAllMode ? allAccountFolders.get(thread.accountId ?? '') ?? [] : allFolders;
                const id = archiveDestination(folders, resolveProvider(thread.accountId)?.providerType);
                return id && id !== selectedFolder ? () => void handleMove(id, thread) : undefined;
              }}
              snoozeAction={thread => mailCapabilitiesByAccount.get(thread.accountId ?? selectedAccountId)?.snooze ? () => {
                const morning = new Date();
                morning.setDate(morning.getDate() + 1);
                morning.setHours(9, 0, 0, 0);
                void handleSnooze(morning.toISOString(), thread);
              } : undefined}
              onSelect={handleSelectThread}
              onToggleRead={handleToggleThreadRead}
              onDelete={handleDeleteThread}
              selectedThreadIds={selectedThreadIds}
              onToggleSelect={(thread: MailThread, range?: MailThread[]) => {
                setSelectedThreadIds(prev => {
                  if (range) {
                    const next = new Set(prev);
                    range.forEach(t => next.add(t.conversation_id));
                    return next;
                  }
                  const next = new Set(prev);
                  if (next.has(thread.conversation_id)) next.delete(thread.conversation_id);
                  else next.add(thread.conversation_id);
                  return next;
                });
              }}
              onSelectAll={() => setSelectedThreadIds(new Set(threads.map(t => t.conversation_id)))}
              onClearSelection={() => setSelectedThreadIds(new Set())}
              filter={threadFilter}
              onFilterChange={setThreadFilter}
              provider={provider}
              resolveProvider={(thread) => resolveProvider(thread.accountId)}
            />
            {selectedThreadIds.size === 0 && (
              <button
                type="button"
                className="mail-android-compose-fab"
                aria-label={t('mail.newMessage', 'Nouveau message')}
                title={t('mail.newMessage', 'Nouveau message')}
                onClick={startNewMessage}
              >
                <Pencil size={24} aria-hidden="true" />
              </button>
            )}
          </div>
          {selectedThreadIds.size > 0 && (
            <MultiSelectionPanel
              compact
              className="mail-mobile-selection-toolbar"
              threads={threads}
              selectedIds={selectedThreadIds}
              onClearSelection={() => setSelectedThreadIds(new Set())}
              onBulkDelete={handleMobileBulkDelete}
              onBulkArchive={() => {
                const selected = threads.find(thread => selectedThreadIds.has(thread.conversation_id));
                const folders = isAllMode ? (allAccountFolders.get(selected?.accountId ?? "") ?? []) : allFolders;
                const archiveFolderId = folders.find(folder => {
                  const name = folder.display_name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
                  return folder.folder_id.toLowerCase() === "archive" || name === "archive" || name === "archives";
                })?.folder_id;
                handleMobileBulkMove(archiveFolderId ?? "archive");
              }}
              onBulkSnooze={handleMobileBulkSnooze}
              onBulkMove={handleMobileBulkMove}
              onBulkToggleRead={handleMobileBulkToggleRead}
              moveFolders={isAllMode ? (allAccountFolders.get(threads.find(thread => selectedThreadIds.has(thread.conversation_id))?.accountId ?? "") ?? allFolders) : allFolders}
              moveSources={moveSources}
              moveSourceAccountId={threads.find(thread => selectedThreadIds.has(thread.conversation_id))?.accountId ?? selectedAccountId}
              onBulkTransfer={handleBulkTransfer}
              supportsSnooze={threads.filter(thread => selectedThreadIds.has(thread.conversation_id)).every(thread => mailCapabilitiesByAccount.get(thread.accountId ?? selectedAccountId)?.snooze === true)}
            />
          )}
          <div
            className="mail-resize-handle"
            onMouseDown={startResizingThreadList}
            style={{ cursor: 'col-resize' }}
          />

          <div className={`mail-detail-panel${selectedThread || composing ? ' mail-detail-panel--open' : ''}`}>
            <div className="mail-mobile-detail-nav">
              <button
                type="button"
                className="mail-mobile-detail-nav__back"
                aria-label={t('mail.backToList')}
                onClick={closeMobileDetail}
              >
                <ChevronLeft size={30} />
              </button>
              <div className="mail-mobile-detail-nav__position">
                <strong>{selectedFolderLabel}</strong>
                {selectedThreadInFolder && selectedThreadIndex >= 0 && (
                  <span> · {selectedThreadIndex + 1} / {selectedFolderTotal}</span>
                )}
              </div>
              <div className="mail-mobile-detail-nav__arrows">
                <button
                  type="button"
                  aria-label={t('mail.previousMessage')}
                  disabled={!selectedThreadInFolder || selectedThreadIndex <= 0}
                  onClick={() => selectedThreadIndex > 0 && handleSelectThread(displayedThreads[selectedThreadIndex - 1])}
                >
                  <ChevronUp size={27} />
                </button>
                <button
                  type="button"
                  aria-label={t('mail.nextMessage')}
                  disabled={!selectedThreadInFolder || selectedThreadIndex < 0 || selectedThreadIndex >= displayedThreads.length - 1}
                  onClick={() => selectedThreadIndex >= 0 && selectedThreadIndex < displayedThreads.length - 1 && handleSelectThread(displayedThreads[selectedThreadIndex + 1])}
                >
                  <ChevronDown size={27} />
                </button>
              </div>
            </div>
            {!composing && selectedThreadIds.size > 0 ? (
              <MultiSelectionPanel
                threads={threads}
                selectedIds={selectedThreadIds}
                onClearSelection={() => setSelectedThreadIds(new Set())}
                onBulkDelete={handleBulkDelete}
                onBulkSnooze={handleBulkSnooze}
                onBulkMove={handleBulkMove}
                onBulkToggleRead={handleBulkToggleRead}
                moveFolders={
                  isAllMode
                    ? (allAccountFolders.get(threads.find(t => selectedThreadIds.has(t.conversation_id))?.accountId ?? '') ?? allFolders)
                    : allFolders
                }
                moveSources={moveSources}
                moveSourceAccountId={threads.find(t => selectedThreadIds.has(t.conversation_id))?.accountId ?? selectedAccountId}
                onBulkTransfer={handleBulkTransfer}
                supportsSnooze={
                  selectedThreadIds.size > 0 && threads
                    .filter(thread => selectedThreadIds.has(thread.conversation_id))
                    .every(thread => mailCapabilitiesByAccount.get(thread.accountId ?? selectedAccountId)?.snooze === true)
                }
              />
            ) : composing ? (
              <NewMessageComposer
                key={`compose:${composerSession}`}
                ref={newMessageComposerRef}
                contacts={contacts}
                provider={composerProvider}
                restoreData={newRecipientsDraft ?? composerRestoreData}
                scheduledSend={mailCapabilitiesByAccount.get(composingAccountId || selectedAccountId)?.scheduledSend}
                onSend={async (to: string[], cc: string[], bcc: string[], subject: string, body: string, attachments: ComposerAttachment[], fromIdentityId, recipients, sendAt) => {
                  const isShared = sharedDraftActiveRef.current;
                  if (isShared) saveSharedDraftRef.current();
                  await scheduleSend(to, cc, bcc, subject, body, {
                    isNewMessage: true,
                    toRecipients: recipients.to,
                    ccRecipients: recipients.cc,
                    bccRecipients: recipients.bcc,
                    subject,
                    body,
                    attachments: attachments,
                    showCc: cc.length > 0,
                    showBcc: bcc.length > 0,
                    replyingToMsg: null,
                    fromAccountId: composingAccountId || undefined,
                    fromIdentityId,
                    draftItemId: composingDraftItemId ?? undefined,
                  }, attachments, sendAt, isShared ? () => {
                    vault.write(sharedDraftKey, null);
                    sharedDraftActiveRef.current = false;
                    globalThis.dispatchEvent(new Event('courrier:share-available'));
                  } : undefined);
                }}
                onCancel={() => { saveSharedDraftRef.current(); setComposing(false); }}
                onSaveDraft={(to, cc, bcc, subject, bodyHtml, attachments) => {
                  if (isSharedComposition) {
                    vault.write<ComposerRestoreData>(sharedDraftKey, {
                      isShared: true, isNewMessage: true, replyingToMsg: null,
                      toRecipients: to.map(email => ({ email })), ccRecipients: cc.map(email => ({ email })),
                      bccRecipients: bcc.map(email => ({ email })), subject, body: bodyHtml, attachments,
                      showCc: cc.length > 0, showBcc: bcc.length > 0,
                      fromAccountId: composingAccountId || selectedAccountId, fromIdentityId: selectedIdentityId,
                    });
                    showDraftSaved();
                    return;
                  }
                  draftQueue.enqueue({
                    accountId: composingAccountId || selectedAccountId, to, cc, bcc, subject, bodyHtml,
                    attachments, draftItemId: composingDraftItemId ?? undefined,
                    fromIdentityId: selectedIdentityId,
                  });
                }}
                onDeleteDraft={sharedDraftActiveRef.current || composingDraftItemId ? () => {
                  if (sharedDraftActiveRef.current) {
                    vault.write(sharedDraftKey, null);
                    sharedDraftActiveRef.current = false;
                  }
                  setComposing(false);
                } : undefined}
                fromAccounts={isAllMode ? allMailAccounts as any : []}
                fromAccountId={composingAccountId}
                onFromAccountChange={setComposingAccountId}
                identities={composerIdentities}
                selectedIdentityId={selectedIdentityId}
                onIdentityChange={handleIdentityChange}
              />
            ) : selectedThread === null ? (
              <div className="mail-detail-empty">
                <Inbox size={48} strokeWidth={1} style={{ opacity: 0.2 }} />
                <p style={{ opacity: 0.4 }}>{t('mail.selectThread', 'Select a conversation')}</p>
              </div>
            ) : selectedFolder === 'drafts'
              && !selectedThread.conversation_id.startsWith('__optimistic_thread__')
              && !messagesLoading
              && messages.length > 0 ? (() => {
              const listedDraft = sourceDraft!;
              const draft = canceledScheduledDraft?.item_id === listedDraft.item_id
                ? { ...listedDraft, ...canceledScheduledDraft }
                : listedDraft;
              const draftAccountId = selectedThread.accountId ?? (isAllMode ? composingAccountId : selectedAccountId);
              if (draft.attachments.length && (draftAttachmentState?.key !== sourceDraftKey || !draftAttachmentState.attachments)) {
                const failed = draftAttachmentState?.key === sourceDraftKey && draftAttachmentState.failed;
                return <div className="mail-detail-empty" role={failed ? 'alert' : 'status'}>
                  <p>{t(failed ? 'mail.draftAttachmentsFailed' : 'mail.draftAttachmentsLoading')}</p>
                  {failed && <button type="button" className="btn-ghost" onClick={() => setDraftAttachmentRetry(value => value + 1)}>
                    {t('mail.retryDraftLoad')}
                  </button>}
                </div>;
              }
              return (
                <NewMessageComposer
                  key={`${draftAccountId}:${selectedThread.conversation_id}`}
                  ref={newMessageComposerRef}
                  contacts={contacts}
                  provider={composerProvider}
                  restoreData={{
                    toRecipients: (draft.to_recipients ?? []).map(r => ({ email: r.email, name: r.name ?? undefined })),
                    ccRecipients: (draft.cc_recipients ?? []).map(r => ({ email: r.email, name: r.name ?? undefined })),
                    bccRecipients: (draft.bcc_recipients ?? []).map(r => ({ email: r.email, name: r.name ?? undefined })),
                    subject: draft.subject ?? '',
                    body: draft.body_html ?? '',
                    attachments: draft.attachments.length ? draftAttachmentState?.attachments ?? [] : [],
                    showCc: (draft.cc_recipients ?? []).length > 0,
                    showBcc: (draft.bcc_recipients ?? []).length > 0,
                    isNewMessage: true,
                    replyingToMsg: null,
                    fromAccountId: draftAccountId,
                    draftItemId: draft.item_id,
                  }}
                  scheduledSend={mailCapabilitiesByAccount.get(draftAccountId)?.scheduledSend}
                  onSend={(to, cc, bcc, subject, body, attachments, fromIdentityId, recipients, sendAt) =>
                    scheduleSend(to, cc, bcc, subject, body, {
                      isNewMessage: true,
                      toRecipients: recipients.to,
                      ccRecipients: recipients.cc,
                      bccRecipients: recipients.bcc,
                      subject,
                      body,
                      attachments,
                      showCc: cc.length > 0,
                      showBcc: bcc.length > 0,
                      replyingToMsg: null,
                      fromAccountId: draftAccountId,
                      fromIdentityId,
                      draftItemId: draft.item_id,
                    }, attachments, sendAt)
                  }
                  onCancel={() => { setCanceledScheduledDraft(null); setSelectedThread(null); }}
                  onSaveDraft={(to, cc, bcc, subject, bodyHtml, attachments) =>
                    draftQueue.enqueue({ accountId: draftAccountId, to, cc, bcc, subject, bodyHtml,
                      attachments, draftItemId: draft.item_id, fromIdentityId: selectedIdentityId })
                  }
                  onDeleteDraft={() => moveToTrash(selectedThread.conversation_id)}
                  fromAccounts={isAllMode ? allMailAccounts as any : []}
                  fromAccountId={draftAccountId}
                  onFromAccountChange={setComposingAccountId}
                  identities={accountIdentities}
                  selectedIdentityId={selectedIdentityId}
                  onIdentityChange={handleIdentityChange}
                />
              );
            })() : (
              <ThreadDetail
                key={`${selectedThread.accountId ?? selectedAccountId}:${selectedThread.conversation_id}`}
                thread={selectedThread}
                isInDeletedFolder={selectedFolder === 'deleteditems' || !!searchQuery}
                onBack={closeMobileDetail}
                initiallyExpandedMessageId={
                  notificationContext
                    && notificationContext.accountId === selectedThread.accountId
                    && notificationContext.conversationId === selectedThread.conversation_id
                    ? notificationContext.messageId
                    : undefined
                }
                onInitialMessageReady={notificationContext
                  && notificationContext.accountId === selectedThread.accountId
                  && notificationContext.conversationId === selectedThread.conversation_id
                  ? finishNotificationOpening
                  : undefined}
                sourceLabel={isAllMode ? (() => {
                  const email = allMailAccounts.find(account => account.id === selectedThread.accountId)?.email;
                  if (!email) return undefined;
                  const atIndex = email.lastIndexOf('@');
                  return atIndex >= 0 ? email.slice(atIndex + 1) : email;
                })() : undefined}
                sourceColor={isAllMode
                  ? allMailAccounts.find(account => account.id === selectedThread.accountId)?.color
                  : undefined}
                messages={messages.filter(m => !m.is_draft)}
                messagesLoading={messagesLoading}
                messagesFetching={messagesFetching}
                replyingTo={replyingTo}
                contacts={contacts}
                provider={resolveProvider(selectedThread.accountId)}
                currentUserEmail={
                  isAllMode
                    ? allMailAccounts.find(a => a.id === selectedThread.accountId)?.email
                    : allMailAccounts.find(a => a.id === selectedAccountId)?.email
                }
                mailProviderType={
                  (isAllMode
                    ? allMailAccounts.find(a => a.id === selectedThread.accountId)?.providerType
                    : allMailAccounts.find(a => a.id === selectedAccountId)?.providerType) as any
                }
                onMarkRead={markRead}
                onTrash={setMessageToDelete}
                onPreviewAttachment={previewAttachment}
                onDownloadAttachment={downloadAttachment}
                loadingAttachmentId={loadingAttachmentId}
                onGetAttachmentData={getRawAttachmentData}
                onReply={(msg: MailMessage) => { clearComposerRestore(); preselectIdentityForMsg(msg); setReplyMode('reply'); setReplyingTo(msg); }}
                onReplyAll={(msg: MailMessage) => { clearComposerRestore(); preselectIdentityForMsg(msg); setReplyMode('replyAll'); setReplyingTo(msg); }}
                onNewToRecipients={(msg: MailMessage) => {
                  const sourceAccountId = selectedThread.accountId ?? selectedFolderAccountId ?? selectedAccountId;
                  startNewMessage();
                  setComposingAccountId(sourceAccountId);
                  const identity = accountIdentities.find(i => i.accountId === sourceAccountId && !i.mayDelete)
                    ?? accountIdentities.find(i => i.accountId === sourceAccountId);
                  setSelectedIdentityId(identity?.id ?? '');
                  setNewRecipientsDraft({
                    toRecipients: msg.to_recipients.map(r => ({ email: r.email, name: r.name ?? undefined })),
                    ccRecipients: (msg.cc_recipients ?? []).map(r => ({ email: r.email, name: r.name ?? undefined })),
                    bccRecipients: (msg.bcc_recipients ?? []).map(r => ({ email: r.email, name: r.name ?? undefined })),
                    subject: '', body: '', attachments: [],
                    showCc: (msg.cc_recipients ?? []).length > 0,
                    showBcc: (msg.bcc_recipients ?? []).length > 0,
                    isNewMessage: true, replyingToMsg: null, fromAccountId: sourceAccountId,
                  });
                }}
                onForward={(msg: MailMessage) => { clearComposerRestore(); preselectIdentityForMsg(msg); setReplyMode('forward'); setReplyingTo(msg); }}
                onToggleRead={toggleRead}
                replyMode={replyMode}
                onCancelReply={() => {
                  setReplyingTo(null);
                  if (composerRestoreData?.isNewMessage === false) {
                    // Restored draft — dismiss so it doesn't reappear on this conversation.
                    dismissDraftForConversation(selectedThread.conversation_id);
                  }
                }}
                onSaveDraft={(to, cc, bcc, subject, bodyHtml, attachments) =>
                  draftQueue.enqueue({ accountId: selectedThread.accountId ?? selectedAccountId,
                    to, cc, bcc, subject, bodyHtml, attachments,
                    conversationId: selectedThread.conversation_id,
                    draftItemId: composerRestoreData?.draftItemId, fromIdentityId: selectedIdentityId })
                }
                onDeleteThread={() => {
                  deletedConversationIdsRef.current.add(selectedThread.conversation_id);
                  undoableDeletedConversationIdRef.current = selectedThread.conversation_id;
                  const params = new URLSearchParams(globalThis.location.search);
                  if (params.get('conversation') === selectedThread.conversation_id) {
                    navigate('/', { replace: true });
                  }
                  handleDeleteThread(selectedThread);
                }}
                onToggleThreadRead={() => handleToggleThreadRead(selectedThread)}
                identities={accountIdentities}
                selectedIdentityId={selectedIdentityId}
                onIdentityChange={handleIdentityChange}
                scheduledSend={mailCapabilitiesByAccount.get(selectedThread.accountId ?? selectedAccountId)?.scheduledSend}
                onSend={(to: string[], cc: string[], bcc: string[], subject: string, body: string, attachments: ComposerAttachment[], fromIdentityId?: string, sendAt?: string) =>
                  scheduleSend(to, cc, bcc, subject, body, {
                    isNewMessage: false,
                    isForward: replyMode === 'forward',
                    toRecipients: to.map(email => ({ email })),
                    ccRecipients: cc.map(email => ({ email })),
                    bccRecipients: bcc.map(email => ({ email })),
                    subject,
                    body,
                    attachments,
                    showCc: cc.length > 0,
                    showBcc: bcc.length > 0,
                    replyingToMsg: replyingTo,
                    fromIdentityId,
                    draftItemId: composerRestoreData?.draftItemId,
                  }, attachments, sendAt)
                }
                composerRestoreData={composerRestoreData}
                supportsSnooze={threadSupportsSnooze}
                onSnooze={handleSnooze}
                snoozeUntil={selectedThread.snoozed_until ?? snoozedMap[selectedThread.conversation_id]}
                isInSnoozedFolder={isInSnoozedFolder}
                isInScheduledFolder={selectedFolder === 'scheduled'}
                onScheduledSendCanceled={(message) => {
                  setCanceledScheduledDraft(message);
                  selectFolder('drafts', isAllMode ? selectedThread.accountId : undefined);
                }}
                onUnsnooze={handleUnsnooze}
                isInSpamFolder={isInSpamFolder}
                onMarkAsSpam={() => handleMove('spam')}
                moveFolders={
                  isAllMode
                    ? (allAccountFolders.get(selectedThread.accountId ?? '') ?? [])
                    : allFolders
                }
                onMove={handleMove}
                moveSources={moveSources}
                moveSourceAccountId={selectedThread.accountId ?? selectedAccountId}
                onTransfer={handleTransfer}
                composerRef={composerRef}
              />
            )}
            {messageToDelete && createPortal(
              <DeleteMessageConfirmation
                permanent={selectedFolder === 'deleteditems'}
                deleting={false}
                onCancel={() => setMessageToDelete(null)}
                onConfirm={() => {
                  const message = messageToDelete;
                  setMessageToDelete(null);
                  void handleDeleteMessage(message).catch(() => undefined);
                }}
              />,
              document.body,
            )}
          </div>
        </div>
      )}

      {deleteToast && createPortal(
        <div className="mail-delete-toast">
          <span>{deleteToast.label}</span>
          <button className="mail-delete-toast__undo" onClick={() => {
            const conversationId = undoableDeletedConversationIdRef.current;
            if (conversationId) deletedConversationIdsRef.current.delete(conversationId);
            undoableDeletedConversationIdRef.current = null;
            cancelDeletion();
          }}>
            {t('mail.undo', 'Annuler')}
          </button>
        </div>,
        document.body
      )}

      {actionToast && createPortal(
        <div className="mail-delete-toast" role="status">
          <span>{actionToast.label}</span>
          {actionToast.onCancel && (
            <button className="mail-delete-toast__undo" onClick={actionToast.onCancel}>
              {t('mail.cancel', 'Cancel')}
            </button>
          )}
        </div>,
        document.body
      )}

      {draftToast && createPortal(
        <div className={`mail-draft-toast${actionToast || deleteToast || downloadToast ? ' mail-draft-toast--stacked' : ''}`} role="status">
          {draftToast.label}
        </div>,
        document.body,
      )}

      {downloadToast && createPortal(
        <div className="mail-download-toast" role="status">
          <Download size={13} />
          <span className="mail-download-toast__name">{downloadToast.name}{downloadToast.error && <span className="mail-download-toast__error" role="alert">{downloadToast.error}</span>}</span>
          {downloadToast.open && <button type="button" className="mail-download-toast__open" onClick={async (event) => {
            const button = event.currentTarget;
            button.disabled = true;
            button.setAttribute('aria-busy', 'true');
            try { await downloadToast.open?.(); } catch { setDownloadToast(current => current === downloadToast ? { ...current, error: t('mail.attachment.openError') } : current); }
            finally { button.disabled = false; button.removeAttribute('aria-busy'); }
          }}>{t('mail.attachment.open')}</button>}
          <button type="button" aria-label={t('mail.close')} className="mail-download-toast__close" onClick={() => setDownloadToast(null)}>
            <X size={13} />
          </button>
        </div>,
        document.body
      )}

      {attachmentPreview && (
        <AttachmentPreviewModal
          key={attachmentPreview.attachment.attachment_id}
          loadOffice={attachmentPreview.loadOffice}
          onDownload={attachmentPreview.download}
          attachment={attachmentPreview.attachment}
          loading={attachmentPreview.loading}
          data={attachmentPreview.data}
          onClose={() => setAttachmentPreview(null)}
        />
      )}

      <MailStatsModal
        isOpen={statsOpen}
        onClose={() => setStatsOpen(false)}
        allMailAccounts={allMailAccounts}
        allProviders={allProviders}
        accountIdentities={accountIdentities}
      />
    </div>
  );
}
