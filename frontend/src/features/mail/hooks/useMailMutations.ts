import { type QueryClient, useMutation, useQueryClient } from '@tanstack/react-query';
import { MailProvider, ComposerAttachment } from '../providers/MailProvider';
import { MAIL_KEYS } from './useMailQueries';
import { MailThread, MailMessage, MailFolder } from '../types';
import { DISPLAY_TO_STATIC, getErrorMessage } from '../utils';
import { useMemo } from 'react';
import { recordUserInitiatedUnread } from '../utils/userInitiatedUnread';
import {
  clearOfflineInboxRemovals,
  removeOfflineInboxConversations,
  updateOfflineInboxReadState,
} from '../utils/offlineMailCache';
import { useOfflineMailSettings } from '../../../shared/store/OfflineMailStore';
import { synchronizeOfflineInboxAccount } from './useOfflineMailSync';

export interface MutationParams {
  accountId: string;
  provider: MailProvider;
}

const conversationOperations = new WeakMap<QueryClient, Map<string, Promise<void>>>();

// A folder move can replace the message ID while a reply is resolving it.
// Queue only overlapping conversations; keep the UI and undo timers independent.
function runConversationOperation(
  client: QueryClient, accountId: string, conversationIds: string[], operation: () => Promise<void>,
): Promise<void> {
  let pending = conversationOperations.get(client);
  if (!pending) {
    pending = new Map();
    conversationOperations.set(client, pending);
  }
  const queue = pending;
  const keys = [...new Set(conversationIds)].map(id => JSON.stringify([accountId, id]));
  const previous = keys.flatMap(key => {
    const tail = queue.get(key);
    return tail ? [tail] : [];
  });
  const result = Promise.all(previous).then(operation);
  // A failed move or send must not block the next operation or trigger a retry.
  const tail = result.then(() => {}, () => {});
  for (const key of keys) queue.set(key, tail);
  void tail.then(() => {
    for (const key of keys) if (queue.get(key) === tail) queue.delete(key);
  });
  return result;
}

function makeThreadFilter(conversationId: string) {
  return (old: any) => {
    if (!Array.isArray(old)) return old;
    if (old.length > 0 && !('conversation_id' in old[0])) return old;
    if (!old.some((t: MailThread) => t.conversation_id === conversationId)) return old;
    return old.filter((t: MailThread) => t.conversation_id !== conversationId);
  };
}

export function useMailMutations() {
  const queryClient = useQueryClient();
  const { settings: offlineMail } = useOfflineMailSettings();
  const clearConversationQueries = async (accountId: string, conversationIds: string[]) => {
    for (const conversationId of conversationIds) {
      // Exchange changes item IDs on move: neither headers nor bodies can be reused.
      for (const queryKey of [MAIL_KEYS.thread(accountId, conversationId), ['mail', accountId, 'message-content', conversationId]]) {
        await queryClient.cancelQueries({ queryKey });
        queryClient.removeQueries({ queryKey });
      }
    }
  };
  const removeCachedConversations = async (accountId: string, conversationIds: string[]) => {
    await clearConversationQueries(accountId, conversationIds);
    const removed = new Set(conversationIds);
    // A refresh during the undo delay can restore rows before the move finishes.
    for (const queryKey of [['mail', accountId, 'threads'], ['mail', 'all', 'threads']]) {
      await queryClient.cancelQueries({ queryKey });
      queryClient.setQueriesData<MailThread[]>({ queryKey }, old =>
        old?.filter(thread => !removed.has(thread.conversation_id)),
      );
    }
    queryClient.setQueriesData<MailThread[]>({ queryKey: ['mail', accountId, 'search'] }, old =>
      old?.filter(thread => !removed.has(thread.conversation_id)),
    );
    if (offlineMail.enabled) await removeOfflineInboxConversations(accountId, conversationIds);
  };
  const syncMovedToInbox = async (accountId: string, provider: MailProvider, conversationIds: string[]) => {
    await clearConversationQueries(accountId, conversationIds);
    if (!offlineMail.enabled) return;
    await clearOfflineInboxRemovals(accountId, conversationIds);
    await synchronizeOfflineInboxAccount(accountId, provider, offlineMail, queryClient);
  };

  const markReadMutation = useMutation({
    mutationFn: async ({ provider, conversationId, read, specificMessages }: MutationParams & { conversationId: string; read: boolean; folderId?: string; specificMessages?: MailMessage[]; threadUnreadCount?: number }) => {
      let items: { item_id: string; change_key: string; conversation_id: string }[];
      if (specificMessages && specificMessages.length > 0) {
        items = specificMessages.map(m => ({ item_id: m.item_id, change_key: m.change_key, conversation_id: conversationId }));
      } else {
        const msgs = await provider.getThread(conversationId, false);
        items = msgs.map(m => ({ item_id: m.item_id, change_key: m.change_key, conversation_id: conversationId }));
      }
      if (read) await provider.markRead(items);
      else await provider.markUnread(items);
    },
    onMutate: async ({ accountId, conversationId, read, folderId, specificMessages, threadUnreadCount }) => {
      if (!read) recordUserInitiatedUnread(accountId, conversationId);

      const threadsKey = ['mail', accountId, 'threads'];
      const allThreadsKey = ['mail', 'all', 'threads'];
      const searchKey = ['mail', accountId, 'search'];
      const messagesKey = MAIL_KEYS.thread(accountId, conversationId);
      const foldersKey = MAIL_KEYS.folders(accountId);

      await queryClient.cancelQueries({ queryKey: threadsKey });
      await queryClient.cancelQueries({ queryKey: allThreadsKey });

      await queryClient.cancelQueries({ queryKey: searchKey });
      await queryClient.cancelQueries({ queryKey: messagesKey });
      const previousThreads = queryClient.getQueriesData<MailThread[]>({ queryKey: threadsKey });
      const previousAllThreads = queryClient.getQueriesData<MailThread[]>({ queryKey: allThreadsKey });
      const previousSearch = queryClient.getQueriesData<MailThread[]>({ queryKey: searchKey });
      const previousMessages = queryClient.getQueriesData<MailMessage[]>({ queryKey: messagesKey });
      const previousFolders = queryClient.getQueryData(foldersKey);

      // Number of unread messages transitioning to read
      const unreadDelta: number = (() => {
        if (!read) return 0;
        if (specificMessages) return specificMessages.filter(m => !m.is_read).length;
        return threadUnreadCount ?? 0;
      })();

      const updateThreads = (old: any) => {
        if (!Array.isArray(old)) return old;
        if (old.length > 0 && !('conversation_id' in old[0])) return old;
        let changed = false;
        const next = old.map((t: MailThread) => {
          if (t.conversation_id === conversationId && (!t.accountId || t.accountId === accountId)) {
            const targetUnread = read ? Math.max(0, t.unread_count - unreadDelta)
              : specificMessages ? Math.min(t.message_count, t.unread_count + specificMessages.filter(m => m.is_read).length)
              : t.message_count;
            if (t.unread_count !== targetUnread) {
              changed = true;
              return { ...t, unread_count: targetUnread };
            }
          }
          return t;
        });
        return changed ? next : old;
      };

      queryClient.setQueriesData<MailThread[]>({ queryKey: threadsKey }, updateThreads);
      queryClient.setQueriesData<MailThread[]>({ queryKey: allThreadsKey }, updateThreads);
      queryClient.setQueriesData<MailThread[]>({ queryKey: searchKey }, updateThreads);

      queryClient.setQueriesData<MailMessage[]>({ queryKey: messagesKey }, (old) => {
        if (!Array.isArray(old)) return old;
        if (specificMessages) {
          const ids = new Set(specificMessages.map(m => m.item_id));
          const needsUpdate = old.some(m => ids.has(m.item_id) && m.is_read !== read);
          if (!needsUpdate) return old;
          return old.map(m => ids.has(m.item_id) ? { ...m, is_read: read } : m);
        }
        const needsUpdate = old.some(m => m.is_read !== read);
        if (!needsUpdate) return old;
        return old.map(m => m.is_read === read ? m : { ...m, is_read: read });
      });

      // Optimistically update folder unread count (marking as read only)
      if (read && unreadDelta > 0 && folderId) {
        queryClient.setQueriesData<MailFolder[]>({ queryKey: foldersKey }, (old) => {
          if (!Array.isArray(old)) return old;
          return old.map(f => {
            const staticKey = DISPLAY_TO_STATIC[f.display_name.toLowerCase()] ?? f.folder_id;
            if (f.folder_id === folderId || staticKey === folderId) {
              return { ...f, unread_count: Math.max(0, f.unread_count - unreadDelta) };
            }
            return f;
          });
        });
      }

      return { previousThreads, previousAllThreads, previousSearch, previousMessages, previousFolders };
    },
    onError: (_err, variables, context) => {
      const { accountId } = variables;
      if (context) {
        for (const [key, data] of [...context.previousThreads, ...context.previousAllThreads, ...context.previousSearch, ...context.previousMessages]) {
          queryClient.setQueryData(key, data);
        }
        if (context.previousFolders !== undefined) {
          queryClient.setQueryData(MAIL_KEYS.folders(accountId), context.previousFolders);
        }
      }
    },
    onSuccess: (_data, variables) => offlineMail.enabled
      ? updateOfflineInboxReadState(
          variables.accountId,
          variables.conversationId,
          variables.read,
          variables.specificMessages?.map(message => message.item_id),
        )
      : undefined,
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.unread(variables.accountId) });
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.folders(variables.accountId) });
      queryClient.invalidateQueries({ queryKey: ['mail', variables.accountId, 'threads'] });
    },
  });

  const moveToTrashMutation = useMutation({
    mutationFn: async ({ provider, conversationId, isDraft }: MutationParams & { conversationId: string; folderId?: string; threadUnreadCount?: number; isDraft?: boolean }) => {
      if (isDraft && provider.providerType !== 'jmap' && provider.providerType !== 'gmail') {
        // Exchange and IMAP draft rows already carry an item identifier.
        await provider.moveToTrash(conversationId);
        return;
      }
      const msgs = await provider.getThread(conversationId, false);
      for (const msg of msgs.filter(message => !isDraft || message.is_draft)) {
        await provider.moveToTrash(msg.item_id);
      }
    },
    onMutate: async ({ accountId, conversationId, folderId, threadUnreadCount }) => {
      const threadsKey = ['mail', accountId, 'threads'];
      const allThreadsKey = ['mail', 'all', 'threads'];
      const foldersKey = MAIL_KEYS.folders(accountId);

      await queryClient.cancelQueries({ queryKey: threadsKey });
      await queryClient.cancelQueries({ queryKey: allThreadsKey });

      const previousThreads = queryClient.getQueryData(threadsKey);
      const previousAllThreads = queryClient.getQueryData(allThreadsKey);
      const previousFolders = queryClient.getQueryData(foldersKey);

      const unreadDelta = threadUnreadCount ?? 0;

      const filter = makeThreadFilter(conversationId);
      queryClient.setQueriesData<MailThread[]>({ queryKey: threadsKey }, filter);
      queryClient.setQueriesData<MailThread[]>({ queryKey: allThreadsKey }, filter);

      if (unreadDelta > 0 && folderId) {
        queryClient.setQueriesData<MailFolder[]>({ queryKey: foldersKey }, (old) => {
          if (!Array.isArray(old)) return old;
          return old.map(f => {
            const staticKey = DISPLAY_TO_STATIC[f.display_name.toLowerCase()] ?? f.folder_id;
            if (f.folder_id === folderId || staticKey === folderId) {
              return { ...f, unread_count: Math.max(0, f.unread_count - unreadDelta) };
            }
            return f;
          });
        });
      }

      return { previousThreads, previousAllThreads, previousFolders };
    },
    onError: (_err, variables, context: any) => {
      const { accountId } = variables;
      if (context) {
        queryClient.setQueryData(['mail', accountId, 'threads'], context.previousThreads);
        queryClient.setQueryData(['mail', 'all', 'threads'], context.previousAllThreads);
        if (context.previousFolders !== undefined) {
          queryClient.setQueryData(MAIL_KEYS.folders(accountId), context.previousFolders);
        }
      }
    },
    onSuccess: (_data, variables) => removeCachedConversations(
      variables.accountId,
      [variables.conversationId],
    ),
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.unread(variables.accountId) });
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.folders(variables.accountId) });
      queryClient.invalidateQueries({ queryKey: ['mail', variables.accountId, 'thread-count-v2'] });
    },
  });

  const deletePermanentlyMutation = useMutation({
    mutationFn: async ({ provider, conversationId, isDraft }: MutationParams & { conversationId: string; isDraft?: boolean }) => {
      if (isDraft && provider.providerType !== 'jmap' && provider.providerType !== 'gmail') {
        await provider.permanentlyDelete(conversationId);
        return;
      }
      const msgs = await provider.getThread(conversationId, true);
      for (const msg of msgs.filter(message => !isDraft || message.is_draft)) {
        await provider.permanentlyDelete(msg.item_id);
      }
    },
    onMutate: async ({ accountId, conversationId }) => {
      const threadsKey = ['mail', accountId, 'threads'];
      const allThreadsKey = ['mail', 'all', 'threads'];

      await queryClient.cancelQueries({ queryKey: threadsKey });
      await queryClient.cancelQueries({ queryKey: allThreadsKey });

      const previousThreads = queryClient.getQueryData(threadsKey);
      const previousAllThreads = queryClient.getQueryData(allThreadsKey);

      const filter = makeThreadFilter(conversationId);
      queryClient.setQueriesData<MailThread[]>({ queryKey: threadsKey }, filter);
      queryClient.setQueriesData<MailThread[]>({ queryKey: allThreadsKey }, filter);

      return { previousThreads, previousAllThreads };
    },
    onError: (_err, variables, context: any) => {
      const { accountId } = variables;
      if (context) {
        queryClient.setQueryData(['mail', accountId, 'threads'], context.previousThreads);
        queryClient.setQueryData(['mail', 'all', 'threads'], context.previousAllThreads);
      }
    },
    onSuccess: (_data, variables) => removeCachedConversations(
      variables.accountId,
      [variables.conversationId],
    ),
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.unread(variables.accountId) });
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.folders(variables.accountId) });
      queryClient.invalidateQueries({ queryKey: ['mail', variables.accountId, 'thread-count-v2'] });
    },
  });

  const bulkOnMutate = async (accountId: string, conversationIds: string[]) => {
    const threadsKey = ['mail', accountId, 'threads'];
    const allThreadsKey = ['mail', 'all', 'threads'];
    await queryClient.cancelQueries({ queryKey: threadsKey });
    await queryClient.cancelQueries({ queryKey: allThreadsKey });
    const previousThreads = queryClient.getQueriesData({ queryKey: threadsKey });
    const previousAllThreads = queryClient.getQueriesData({ queryKey: allThreadsKey });
    const idSet = new Set(conversationIds);
    const filter = (old: any) => {
      if (!Array.isArray(old)) return old;
      if (old.length > 0 && !('conversation_id' in old[0])) return old;
      return old.filter((t: MailThread) => !idSet.has(t.conversation_id));
    };
    queryClient.setQueriesData<MailThread[]>({ queryKey: threadsKey }, filter);
    queryClient.setQueriesData<MailThread[]>({ queryKey: allThreadsKey }, filter);
    return { previousThreads, previousAllThreads };
  };

  const bulkDeleteMutation = useMutation({
    mutationFn: async ({ provider, conversationIds, permanent }: MutationParams & { conversationIds: string[]; permanent: boolean }) => {
      if (permanent) {
        await provider.bulkPermanentlyDelete(conversationIds);
      } else {
        await provider.bulkMoveToTrash(conversationIds);
      }
    },
    onMutate: ({ accountId, conversationIds }) => bulkOnMutate(accountId, conversationIds),
    onError: (_err, _variables, context: any) => {
      if (context) {
        for (const [key, data] of [...context.previousThreads, ...context.previousAllThreads]) {
          queryClient.setQueryData(key, data);
        }
      }
    },
    onSuccess: (_data, variables) => removeCachedConversations(
      variables.accountId,
      variables.conversationIds,
    ),
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.unread(variables.accountId) });
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.folders(variables.accountId) });
      queryClient.invalidateQueries({ queryKey: ['mail', variables.accountId, 'thread-count-v2'] });
    },
  });

  const bulkMoveMutation = useMutation({
    mutationFn: ({ accountId, provider, conversationIds, targetFolderId }: MutationParams & { conversationIds: string[]; targetFolderId: string }) =>
      runConversationOperation(queryClient, accountId, conversationIds, () => provider.bulkMoveToFolder(conversationIds, targetFolderId)),
    onMutate: ({ accountId, conversationIds }) => bulkOnMutate(accountId, conversationIds),
    onError: (_err, _variables, context: any) => {
      if (context) {
        for (const [key, data] of [...context.previousThreads, ...context.previousAllThreads]) {
          queryClient.setQueryData(key, data);
        }
      }
    },
    onSuccess: (_data, variables) => variables.targetFolderId === 'inbox'
      ? syncMovedToInbox(variables.accountId, variables.provider, variables.conversationIds)
      : removeCachedConversations(variables.accountId, variables.conversationIds),
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.unread(variables.accountId) });
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.folders(variables.accountId) });
      queryClient.invalidateQueries({ queryKey: ['mail', variables.accountId, 'thread-count-v2'] });
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.threads(variables.accountId, variables.targetFolderId) });
    },
  });

  const moveThreadMutation = useMutation({
    mutationFn: ({ accountId, provider, conversationId, targetFolderId }: MutationParams & { conversationId: string; targetFolderId: string }) => {
      // Let each provider move the whole conversation. Gmail and JMAP can keep
      // the Sent label/mailbox alongside the destination; EWS deliberately
      // leaves sent items in Sent because an Exchange item has one parent folder.
      return runConversationOperation(queryClient, accountId, [conversationId], () => provider.bulkMoveToFolder([conversationId], targetFolderId));
    },
    onMutate: async ({ accountId, conversationId }) => {
      const threadsKey = ['mail', accountId, 'threads'];
      const allThreadsKey = ['mail', 'all', 'threads'];

      await queryClient.cancelQueries({ queryKey: threadsKey });
      await queryClient.cancelQueries({ queryKey: allThreadsKey });

      const previousThreads = queryClient.getQueryData(threadsKey);
      const previousAllThreads = queryClient.getQueryData(allThreadsKey);

      const filter = makeThreadFilter(conversationId);
      queryClient.setQueriesData<MailThread[]>({ queryKey: threadsKey }, filter);
      queryClient.setQueriesData<MailThread[]>({ queryKey: allThreadsKey }, filter);

      return { previousThreads, previousAllThreads };
    },
    onError: (_err, variables, context: any) => {
      const { accountId } = variables;
      if (context) {
        queryClient.setQueryData(['mail', accountId, 'threads'], context.previousThreads);
        queryClient.setQueryData(['mail', 'all', 'threads'], context.previousAllThreads);
      }
    },
    onSuccess: (_data, variables) => variables.targetFolderId === 'inbox'
      ? syncMovedToInbox(variables.accountId, variables.provider, [variables.conversationId])
      : removeCachedConversations(variables.accountId, [variables.conversationId]),
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.unread(variables.accountId) });
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.folders(variables.accountId) });
      queryClient.invalidateQueries({ queryKey: ['mail', variables.accountId, 'thread-count-v2'] });
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.threads(variables.accountId, variables.targetFolderId) });
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.threads(variables.accountId, 'snoozed') });
    },
  });

  const snoozeThreadMutation = useMutation({
    mutationFn: async ({ provider, conversationId, until }: MutationParams & { conversationId: string; until: string }) => {
      if (!provider.snooze) return;
      const msgs = await provider.getThread(conversationId, false);
      // Move every message in the thread to Snoozed so the thread disappears
      // from all regular folders, not just the one containing the last message.
      for (const msg of msgs) {
        await provider.snooze(msg.item_id, until);
      }
    },
    onMutate: async ({ accountId, conversationId }) => {
      const threadsKey = ['mail', accountId, 'threads'];
      const allThreadsKey = ['mail', 'all', 'threads'];

      await queryClient.cancelQueries({ queryKey: threadsKey });
      await queryClient.cancelQueries({ queryKey: allThreadsKey });

      const previousThreads = queryClient.getQueryData(threadsKey);
      const previousAllThreads = queryClient.getQueryData(allThreadsKey);

      const filter = makeThreadFilter(conversationId);
      queryClient.setQueriesData<MailThread[]>({ queryKey: threadsKey }, filter);
      queryClient.setQueriesData<MailThread[]>({ queryKey: allThreadsKey }, filter);

      return { previousThreads, previousAllThreads };
    },
    onError: (err, variables, context: any) => {
      const detail = getErrorMessage(err);
      console.error(`[mail:snooze] ${detail}`);
      console.error('[mail:snooze] provider rejected snooze', {
        provider: variables.provider.providerType,
        accountId: variables.accountId,
        conversationId: variables.conversationId,
        until: variables.until,
        error: err,
        detail,
      });
      const { accountId } = variables;
      if (context) {
        queryClient.setQueryData(['mail', accountId, 'threads'], context.previousThreads);
        queryClient.setQueryData(['mail', 'all', 'threads'], context.previousAllThreads);
      }
    },
    onSuccess: (_data, variables) => removeCachedConversations(
      variables.accountId,
      [variables.conversationId],
    ),
    onSettled: (_data, _error, variables) => {
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.unread(variables.accountId) });
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.folders(variables.accountId) });
      queryClient.invalidateQueries({ queryKey: ['mail', variables.accountId, 'thread-count-v2'] });
      queryClient.invalidateQueries({ queryKey: MAIL_KEYS.threads(variables.accountId, 'snoozed') });
    },
  });

  const sendMailMutation = useMutation({
    mutationFn: ({ accountId, provider, to, cc, bcc, subject, bodyHtml, attachments, fromIdentityId, inReplyTo, references, replyToItemId, replyToChangeKey, conversationId, replyMessageId, isForward, sendAt }: MutationParams & { to: string[], cc: string[], bcc: string[], subject: string, bodyHtml: string, attachments?: ComposerAttachment[], fromIdentityId?: string; conversationId?: string; replyMessageId?: string; inReplyTo?: string; references?: string; replyToItemId?: string; replyToChangeKey?: string; isForward?: boolean; sendAt?: string }) => {
      const send = () => provider.sendMail({ to, cc, bcc, subject, bodyHtml, attachments, fromIdentityId, inReplyTo, references, replyToItemId, replyToChangeKey, conversationId, replyMessageId, isForward, sendAt });
      return conversationId ? runConversationOperation(queryClient, accountId, [conversationId], send) : send();
    },
    // No onMutate/onSettled: scheduleSend owns the optimistic update and post-send polling.
  });

  // Les fonctions `mutate`/`mutateAsync` sont stables par garantie de React Query —
  // on peut les utiliser directement sans les envelopper dans un useCallback.
  const markRead = markReadMutation.mutate;
  const moveToTrash = moveToTrashMutation.mutate;
  const deletePermanently = deletePermanentlyMutation.mutate;
  const bulkDelete = bulkDeleteMutation.mutate;
  const bulkMove = bulkMoveMutation.mutate;
  const moveThread = moveThreadMutation.mutate;
  const snoozeThread = snoozeThreadMutation.mutate;
  const sendMail = sendMailMutation.mutateAsync;
  const isSending = sendMailMutation.isPending;

  return useMemo(() => ({
    markRead,
    moveToTrash,
    deletePermanently,
    bulkDelete,
    bulkMove,
    moveThread,
    snoozeThread,
    sendMail,
    isSending,
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [isSending]);
}
