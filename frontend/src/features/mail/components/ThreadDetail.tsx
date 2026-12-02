import {
  AlarmClock,
  Archive,
  Clock,
  FolderInput,
  Forward,
  Mail,
  MailOpen,
  MoreHorizontal,
  RefreshCw,
  ShieldAlert,
  Trash2,
  ChevronLeft,
  ChevronDown,
  ChevronUp,
} from 'lucide-react';
import { ComposerRestoreData, MailAttachment, MailIdentity, MailMessage, MailThread } from '../types';
import { MailComposer, MailComposerHandle } from './MailComposer';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';

import { CollapsedMessagesBar } from './CollapsedMessagesBar';
import { FolderPickerPopover } from './FolderPickerPopover';
import { MessageBlock } from './MessageBlock';
import { avatarColor, decodeHtmlEntities, formatSnoozeDate, initials } from '../utils';
import { archiveDestination, listSubject, readerName, readerPeople } from '../utils/threadPresentation';
import { useTranslation } from 'react-i18next';
import { useDeletedThreadHistory } from '../hooks/useDeletedThreadHistory';

export interface ThreadDetailProps {
  readonly thread: MailThread;
  readonly messages: MailMessage[];
  readonly messagesLoading?: boolean;
  readonly messagesFetching?: boolean;
  readonly replyingTo: MailMessage | null;
  readonly contacts: { email: string; name?: string }[];
  readonly provider?: import('../providers/MailProvider').MailProvider | null;
  readonly currentUserEmail?: string;
  readonly mailProviderType?: 'gmail' | 'ews';
  readonly onMarkRead: (msgs: MailMessage[]) => void;
  readonly onTrash: (message: MailMessage) => void;
  readonly onPreviewAttachment: (att: MailAttachment) => void;
  readonly onDownloadAttachment: (att: MailAttachment) => void;
  readonly loadingAttachmentId?: string | null;
  readonly onGetAttachmentData: (att: MailAttachment) => Promise<string>;
  readonly onReply: (msg: MailMessage) => void;
  readonly onReplyAll: (msg: MailMessage) => void;
  readonly onNewToRecipients?: (msg: MailMessage) => void;
  readonly onForward: (msg: MailMessage) => void;
  readonly onToggleRead: (msg: MailMessage) => void;
  readonly replyMode: 'reply' | 'replyAll' | 'forward';
  readonly onCancelReply: () => void;
  readonly onSaveDraft?: (to: string[], cc: string[], bcc: string[], subject: string, bodyHtml: string, attachments: import('../providers/MailProvider').ComposerAttachment[]) => void;
  readonly identities?: MailIdentity[];
  readonly selectedIdentityId?: string;
  readonly onIdentityChange?: (id: string) => void;
  readonly onSend: React.ComponentProps<typeof MailComposer>['onSend'];
  readonly scheduledSend?: React.ComponentProps<typeof MailComposer>['scheduledSend'];
  readonly composerRestoreData?: ComposerRestoreData | null;
  readonly onDeleteThread: () => void;
  readonly onToggleThreadRead: () => void;
  readonly supportsSnooze: boolean;
  readonly onSnooze: (snoozeUntil: string) => void;
  readonly snoozeUntil?: string;
  readonly isInSnoozedFolder?: boolean;
  readonly isInScheduledFolder?: boolean;
  readonly onScheduledSendCanceled?: (message: MailMessage) => void;
  readonly onUnsnooze: () => void;
  readonly moveFolders: import('../types').MailFolder[];
  readonly onMove: (folderId: string) => void;
  readonly moveSources?: React.ComponentProps<typeof FolderPickerPopover>['sources'];
  readonly moveSourceAccountId?: string;
  readonly onTransfer?: (accountId: string, folderId: string, operation: 'copy' | 'move') => void;
  readonly isInSpamFolder?: boolean;
  readonly onMarkAsSpam?: () => void;
  readonly composerRef?: React.RefObject<MailComposerHandle>;
  readonly sourceLabel?: string;
  readonly sourceColor?: string;
  readonly initiallyExpandedMessageId?: string;
  readonly onInitialMessageReady?: () => void;
  readonly onBack?: () => void;
  readonly isInDeletedFolder?: boolean;
}

const FR_DAYS = ['Dim', 'Lun', 'Mar', 'Mer', 'Jeu', 'Ven', 'Sam'];

function computeSnoozeOptions() {
  const now = new Date();

  const laterToday = new Date(now.getTime() + 3 * 60 * 60 * 1000);
  if (laterToday.getMinutes() >= 30) laterToday.setHours(laterToday.getHours() + 1);
  laterToday.setMinutes(0, 0, 0);

  const tomorrowMorning = new Date(now);
  tomorrowMorning.setDate(tomorrowMorning.getDate() + 1);
  tomorrowMorning.setHours(9, 0, 0, 0);

  const tomorrowAfternoon = new Date(now);
  tomorrowAfternoon.setDate(tomorrowAfternoon.getDate() + 1);
  tomorrowAfternoon.setHours(14, 0, 0, 0);

  const nextWeek = new Date(now);
  nextWeek.setDate(nextWeek.getDate() + 7);
  nextWeek.setHours(9, 0, 0, 0);

  return { laterToday, tomorrowMorning, tomorrowAfternoon, nextWeek };
}

export function ThreadDetail({
  thread, messages, messagesLoading, messagesFetching, replyingTo, contacts, provider, currentUserEmail, mailProviderType,
  identities, selectedIdentityId, onIdentityChange,
  onMarkRead, onTrash,
  onPreviewAttachment, onDownloadAttachment, onGetAttachmentData, loadingAttachmentId,
  onReply, onReplyAll, onForward, onNewToRecipients, onToggleRead,
  replyMode, onCancelReply, onSaveDraft, onSend, composerRestoreData, scheduledSend,
  onDeleteThread, onToggleThreadRead,
  supportsSnooze, onSnooze, snoozeUntil, isInSnoozedFolder, isInScheduledFolder, onScheduledSendCanceled, onUnsnooze,
  moveFolders, onMove, moveSources, moveSourceAccountId, onTransfer, isInSpamFolder, onMarkAsSpam, composerRef,
  sourceLabel, sourceColor, initiallyExpandedMessageId, onInitialMessageReady, onBack, isInDeletedFolder,
}: ThreadDetailProps) {
  const { t } = useTranslation();
  const [snoozeOpen, setSnoozeOpen] = useState(false);
  const [snoozeMode, setSnoozeMode] = useState<'menu' | 'custom'>('menu');
  const [customSnoozeValue, setCustomSnoozeValue] = useState('');
  const [moveOpen, setMoveOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [snoozeBannerDismissed, setSnoozeBannerDismissed] = useState(false);

  useEffect(() => { setSnoozeBannerDismissed(false); }, [thread.conversation_id]);
  const composerAnchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!replyingTo) return;
    // Defer until the browser has painted the newly mounted composer
    const raf = requestAnimationFrame(() => {
      composerAnchorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
    return () => cancelAnimationFrame(raf);
  }, [replyingTo]);

  const [middleExpandedConversationId, setMiddleExpandedConversationId] = useState<string | null>(null);
  const middleExpanded = middleExpandedConversationId === thread.conversation_id;
  const initialMessageRef = useRef<{
    conversationId: string;
    targetMessageId?: string;
    messageId?: string;
    unreadMessageId?: string;
    firstVisibleId?: string;
    ready: boolean;
  }>({ conversationId: thread.conversation_id, targetMessageId: initiallyExpandedMessageId, ready: false });

  if (initialMessageRef.current.conversationId !== thread.conversation_id
    || initialMessageRef.current.targetMessageId !== initiallyExpandedMessageId) {
    initialMessageRef.current = {
      conversationId: thread.conversation_id,
      targetMessageId: initiallyExpandedMessageId,
      ready: false,
    };
  }
  if (!messagesLoading && messages.length > 0 && !initialMessageRef.current.ready) {
    const targetedMessage = initiallyExpandedMessageId
      ? messages.find(message => message.item_id === initiallyExpandedMessageId)
      : undefined;
    // Notification aggregate providers cannot expose a stable item id without
    // another network call. Their notification always represents the newest
    // unread item in the conversation, so use the last unread envelope.
    const latestUnreadMessage = messages.slice().reverse().find(message => !message.is_read);
    initialMessageRef.current = {
      conversationId: thread.conversation_id,
      targetMessageId: initiallyExpandedMessageId,
      messageId: targetedMessage?.item_id ?? latestUnreadMessage?.item_id ?? messages.at(-1)?.item_id,
      unreadMessageId: targetedMessage?.item_id ?? latestUnreadMessage?.item_id,
      firstVisibleId: messages.find(message => !message.is_read)?.item_id ?? messages.at(-1)?.item_id,
      ready: true,
    };
  }

  const { laterToday, tomorrowMorning, tomorrowAfternoon, nextWeek } = computeSnoozeOptions();
  const laterTodayLabel = laterToday.toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  const nextWeekDayName = FR_DAYS[nextWeek.getDay()];

  const isUnread = thread.unread_count > 0;
  const archiveFolderId = archiveDestination(moveFolders, mailProviderType);
  const handleArchive = () => {
    // Gmail represents Archive by removing the Inbox label. Other providers
    // expose a real Archive mailbox, whose provider-specific ID must be used.
    if (archiveFolderId) onMove(archiveFolderId);
    else if (mailProviderType === 'gmail') onMove('archive');
  };
  const isSnoozed = !snoozeBannerDismissed && (isInSnoozedFolder || (!!snoozeUntil && new Date(snoozeUntil) > new Date()));
  const lastMsg = messages.length > 0 ? messages[messages.length - 1] : null;
  const subject = listSubject(decodeHtmlEntities(thread.topic), thread.from_name, thread.from_email);
  const { people, names } = useMemo(() => readerPeople(messages, contacts, thread.unique_senders), [messages, contacts, thread.unique_senders]);
  const quickReply = !replyingTo && !composerRestoreData && !isInScheduledFolder;
  const initiallyExpandedId = initialMessageRef.current.messageId;
  const initialUnreadId = initialMessageRef.current.unreadMessageId;
  // Keep the reading position stable when an opened message becomes read.
  // A newly unread message or a notification target can expose more history.
  const firstVisibleIndex = messages.findIndex(message => !message.is_read
    || message.item_id === initialMessageRef.current.firstVisibleId || message.item_id === initiallyExpandedId);
  const groupedCount = !middleExpanded && firstVisibleIndex >= 5 ? firstVisibleIndex : 0;
  const deletedHistory = useDeletedThreadHistory(provider, thread.conversation_id, !isInDeletedFolder && !messagesLoading);
  const deletedCount = deletedHistory.supported ? deletedHistory.count.data ?? 0 : 0;
  const deletedHistoryId = useId();
  useEffect(() => {
    if (import.meta.env.DEV) console.info('[MailHistory]', JSON.stringify({
      stage: 'display', expected: thread.message_count, loaded: messages.length,
      loading: !!messagesLoading, fetching: !!messagesFetching,
      firstVisibleIndex, groupedCount, historyExpanded: middleExpanded,
    }));
  }, [thread.message_count, messages.length, messagesLoading, messagesFetching, firstVisibleIndex, groupedCount, middleExpanded]);

  const renderMessage = (msg: MailMessage, deleted = false) => (
    <MessageBlock
      key={`${thread.accountId}:${thread.conversation_id}:${deleted ? 'deleted:' : ''}${msg.item_id}`}
      message={msg}
      onRestore={deleted ? message => void deletedHistory.restore?.(message) : undefined}
      restoring={deletedHistory.pending.has(msg.item_id)}
      restoreError={deletedHistory.restoreErrors[msg.item_id]
        ? t(deletedHistory.restoreErrors[msg.item_id] === 'uncertain' ? 'mail.reader.restoreUncertain' : 'mail.reader.restoreFailed') : undefined}
      names={names} quickReply={!deleted && quickReply && msg.item_id === lastMsg?.item_id}
      conversationId={thread.conversation_id}
      defaultExpanded={!deleted && msg.item_id === initiallyExpandedId}
      scrollIntoViewOnMount={!deleted && msg.item_id === initialUnreadId}
      currentUserEmail={currentUserEmail}
      mailProviderType={mailProviderType}
      provider={provider}
      onReply={onReply}
      onReplyAll={onReplyAll} onNewToRecipients={onNewToRecipients}
      onForward={onForward}
      onTrash={onTrash}
      onToggleRead={onToggleRead}
      onMarkRead={deleted || messagesFetching ? undefined : onMarkRead}
      onPreviewAttachment={onPreviewAttachment}
      onDownloadAttachment={onDownloadAttachment}
      onGetAttachmentData={onGetAttachmentData}
      loadingAttachmentId={loadingAttachmentId}
      isInScheduledFolder={!deleted && isInScheduledFolder}
      onScheduledSendCanceled={onScheduledSendCanceled}
      onBodyReady={deleted ? undefined : onInitialMessageReady}
    />
  );

  return (
    <div className="mail-thread-detail">
      <div className="mail-thread-detail__toolbar">
        {/* Archive */}
        <button className="mail-detail-action-btn mail-detail-toolbar__archive" onClick={handleArchive} disabled={!archiveFolderId && mailProviderType !== 'gmail'} title={t('mail.archive', 'Archive')}>
          <Archive size={15} />
          <span>{t('mail.archive', 'Archive')}</span>
        </button>

        {/* Delete */}
        <button
          className="mail-detail-action-btn mail-detail-action-btn--danger mail-detail-toolbar__delete"
          onClick={onDeleteThread}
          title={t('mail.delete', 'Delete')}
        >
          <Trash2 size={15} />
        </button>

        {/* Spam / Not spam */}
        <div className="mail-detail-toolbar__spam-action">
        {isInSpamFolder ? (
          <button
            className="mail-detail-action-btn"
            onClick={() => onMove('inbox')}
            title={t('mail.notSpam', 'Not spam')}
          >
            <ShieldAlert size={15} />
          </button>
        ) : (
          <button
            className="mail-detail-action-btn"
            onClick={onMarkAsSpam}
            title={t('mail.reportSpam', 'Report spam')}
          >
            <ShieldAlert size={15} />
          </button>
        )}
        </div>

        {/* Snooze */}
        {supportsSnooze && <div className="mail-actions-dropdown mail-detail-toolbar__snooze">
          <button
            className="mail-detail-action-btn"
            onClick={() => {
              if (snoozeOpen) { setSnoozeOpen(false); setSnoozeMode('menu'); }
              else { setSnoozeOpen(true); setSnoozeMode('menu'); }
            }}
            title={t('mail.snooze', 'Snooze')}
          >
            <Clock size={15} />
          </button>
          {snoozeOpen && (
            <>
              <button type="button" aria-label="Close" className="mail-thread-toolbar__overlay" onClick={() => { setSnoozeOpen(false); setSnoozeMode('menu'); }} />
              <div className="mail-actions-menu mail-snooze-menu">
                {snoozeMode === 'menu' ? (
                  <>
                    <button className="mail-actions-menu__item" onClick={() => { onSnooze(laterToday.toISOString()); setSnoozeOpen(false); setSnoozeMode('menu'); }}>
                      {t('mail.laterToday', 'Plus tard aujourd\'hui')} · {laterTodayLabel}
                    </button>
                    <button className="mail-actions-menu__item" onClick={() => { onSnooze(tomorrowMorning.toISOString()); setSnoozeOpen(false); setSnoozeMode('menu'); }}>
                      {t('mail.tomorrowMorning', 'Demain matin')} · 9:00
                    </button>
                    <button className="mail-actions-menu__item" onClick={() => { onSnooze(tomorrowAfternoon.toISOString()); setSnoozeOpen(false); setSnoozeMode('menu'); }}>
                      {t('mail.tomorrowAfternoon', 'Demain après-midi')} · 14:00
                    </button>
                    <button className="mail-actions-menu__item" onClick={() => { onSnooze(nextWeek.toISOString()); setSnoozeOpen(false); setSnoozeMode('menu'); }}>
                      {t('mail.nextWeek', 'La semaine prochaine')} {nextWeekDayName} · 9:00
                    </button>
                    <div className="mail-actions-menu__separator" />
                    <button className="mail-actions-menu__item" onClick={() => setSnoozeMode('custom')}>
                      <Clock size={13} />
                      {t('mail.snoozeChooseDateTime', 'Choisir une date et une heure')}
                    </button>
                  </>
                ) : (
                  <div className="mail-snooze-custom">
                    <div className="mail-snooze-custom__fields">
                      <input
                        type="datetime-local"
                        value={customSnoozeValue}
                        min={new Date().toISOString().slice(0, 16)}
                        onChange={e => setCustomSnoozeValue(e.target.value)}
                      />
                    </div>
                    <div className="mail-snooze-custom__actions">
                      <button onClick={() => { setSnoozeOpen(false); setSnoozeMode('menu'); setCustomSnoozeValue(''); }}>
                        {t('mail.cancel', 'Annuler')}
                      </button>
                      <button
                        className="mail-snooze-custom__ok"
                        disabled={!customSnoozeValue}
                        onClick={() => {
                          if (customSnoozeValue) {
                            onSnooze(new Date(customSnoozeValue).toISOString());
                            setSnoozeOpen(false);
                            setSnoozeMode('menu');
                            setCustomSnoozeValue('');
                          }
                        }}
                      >
                        {t('mail.snoozeOk', 'OK')}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
        </div>}

        {/* Move */}
        <div className="mail-actions-dropdown mail-detail-toolbar__move">
          <button
            className="mail-detail-action-btn"
            onClick={() => setMoveOpen(o => !o)}
            title={t('mail.move', 'Move to folder')}
          >
            <FolderInput size={15} />
          </button>
          {moveOpen && (
            <>
              <button type="button" aria-label="Close" className="mail-thread-toolbar__overlay" onClick={() => setMoveOpen(false)} />
              <FolderPickerPopover
                folders={moveFolders}
                onSelect={folderId => { onMove(folderId); setMoveOpen(false); }}
                sources={moveSources}
                currentAccountId={moveSourceAccountId}
                onSelectDestination={onTransfer ? (accountId, folderId, operation) => { onTransfer(accountId, folderId, operation); setMoveOpen(false); } : undefined}
                onClose={() => setMoveOpen(false)}
              />
            </>
          )}
        </div>

        {/* More */}
        <div className="mail-actions-dropdown mail-detail-toolbar__more" style={{ marginLeft: 'auto' }}>
          <button
            className="mail-detail-action-btn"
            onClick={() => setMoreOpen(o => !o)}
            title={t('mail.more', 'More')}
          >
            <MoreHorizontal size={15} />
          </button>
          {moreOpen && (
            <>
              <button type="button" aria-label="Close" className="mail-thread-toolbar__overlay" onClick={() => setMoreOpen(false)} />
              <div className="mail-actions-menu" style={{ right: 0, left: 'auto' }}>
                <button className="mail-actions-menu__item" onClick={() => { onToggleThreadRead(); setMoreOpen(false); }}>
                  {isUnread ? <MailOpen size={13} /> : <Mail size={13} />}
                  {isUnread ? t('mail.markRead', 'Mark as read') : t('mail.markUnread', 'Mark as unread')}
                </button>
                <div className="mail-actions-menu__separator" />
                <button className="mail-actions-menu__item" onClick={() => { (isInSpamFolder ? onMove('inbox') : onMarkAsSpam?.()); setMoreOpen(false); }}>
                  <ShieldAlert size={13} />
                  {isInSpamFolder ? t('mail.notSpam', 'Not spam') : t('mail.reportSpam', 'Report spam')}
                </button>
                <div className="mail-actions-menu__separator mail-detail-toolbar__desktop-only" />
                <button className="mail-actions-menu__item mail-detail-toolbar__forward-action" onClick={() => { if (lastMsg) onForward(lastMsg); setMoreOpen(false); }}>
                  <Forward size={13} />
                  {t('mail.forward', 'Forward')}
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      <div className="mail-thread-detail__header">
        <button type="button" className="mail-thread-detail__header-back" aria-label={t('mail.backToList')} onClick={onBack}>
          <ChevronLeft size={30} />
        </button>
        <div className="mail-thread-detail__header-content">
          <h2 className="mail-thread-detail__subject">{subject.text || t('mail.noSubject')}
            {subject.external && <span className="mail-reader-type">{t('mail.threadType.external')}</span>}
            {subject.jira && <span className="mail-reader-type">{t('mail.threadType.jira')}</span>}
          </h2>
          {(people.length > 0 || sourceLabel) && <div className="mail-reader-people">
            {people.length > 0 && <><span className="mail-reader-avatars" aria-hidden="true">{people.slice(0, 5).map(p => {
              const name = readerName(p, names);
              return <span key={p.email || p.name} title={name} style={{ background: avatarColor(name) }}>{initials(name)}</span>;
            })}</span>
            <span className="mail-reader-people__summary">{people.slice(0, 3).map(p => readerName(p, names).split(/\s+/)[0]).join(', ')}
              {people.length > 3 && ` +${people.length - 3}`} · {t('mail.reader.messages', { count: Math.max((thread.message_count || 0) - deletedCount, messages.length) })}
              {deletedCount > 0 && <> · {t('mail.reader.deletedCount', { count: deletedCount })}</>}
            </span></>}
            {sourceLabel && (
              <span
                className="mail-thread-detail__source"
                title={sourceLabel}
                style={{ '--source-color': sourceColor ?? 'var(--primary)' } as React.CSSProperties}
              >
                <span className="mail-thread-detail__source-dot" style={{ background: sourceColor }} />
                {sourceLabel}
              </span>
            )}
          </div>}
        </div>
      </div>

      {isSnoozed && (
        <div className="mail-snooze-banner">
          <AlarmClock size={18} className="mail-snooze-banner__icon" />
          <span className="mail-snooze-banner__text">
            {snoozeUntil
              ? <>{t('mail.snoozedUntilLabel', 'Snoozed until')}{' '}<strong title={new Date(snoozeUntil).toLocaleString()}>{formatSnoozeDate(snoozeUntil, t)}</strong></>
              : t('mail.snoozed', 'Snoozed')}
          </span>
          <button className="mail-snooze-banner__btn" onClick={() => { setSnoozeBannerDismissed(true); onUnsnooze(); }}>
            {t('mail.unsnooze', 'Unsnooze')}
          </button>
        </div>
      )}

      <div className="mail-thread-detail__messages">
        {deletedHistory.pending.size > 0 && <p className="mail-restore-status" role="status" aria-busy="true">{t('mail.reader.restoring')}</p>}
        {deletedHistory.restored > 0 && <p className="mail-restore-status" role="status">{t('mail.reader.restored')}</p>}
        {deletedHistory.supported && !messagesLoading && (deletedHistory.count.isError || deletedCount > 0) && (
          <section className="mail-deleted-history" aria-label={t('mail.reader.deletedHistory')}>
            {deletedHistory.count.isError && <div className="mail-deleted-history__error" role="alert">
              <span>{t('mail.reader.deletedCountError')}</span>
              <button type="button" className="btn-ghost" disabled={deletedHistory.count.isFetching}
                aria-busy={deletedHistory.count.isFetching}
                onClick={() => void deletedHistory.count.refetch()}>{t('mail.reader.retryHistory')}</button>
            </div>}
            {deletedCount > 0 && <>
              <button type="button" className="mail-deleted-history__toggle"
                aria-expanded={deletedHistory.expanded}
                aria-controls={deletedHistoryId}
                onClick={deletedHistory.toggle}>
                <Trash2 size={16} aria-hidden="true" />
                <span>{t(deletedHistory.expanded ? 'mail.reader.hideDeleted' : 'mail.reader.showDeleted', { count: deletedCount })}</span>
                {deletedHistory.expanded ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
              </button>
              {deletedHistory.expanded && <div id={deletedHistoryId} className="mail-deleted-history__content">
                <p className="mail-deleted-history__help">{t('mail.reader.deletedReadOnly')}</p>
                {deletedHistory.messages.isLoading && <p role="status">{t('mail.reader.loadingDeleted')}</p>}
                {deletedHistory.messages.isError && <div className="mail-deleted-history__error" role="alert">
                  <span>{t('mail.reader.deletedHistoryError')}</span>
                  <button type="button" className="btn-ghost" disabled={deletedHistory.messages.isFetching}
                    aria-busy={deletedHistory.messages.isFetching}
                    onClick={() => void deletedHistory.messages.refetch()}>{t('mail.reader.retryHistory')}</button>
                </div>}
                {deletedHistory.messages.data && <>
                  <span className="mail-deleted-history__status" role="status">{t('mail.reader.deletedLoaded', { count: deletedHistory.messages.data.length })}</span>
                  <div className="mail-thread-detail__messages mail-deleted-history__messages">
                    {deletedHistory.messages.data.filter(message => !deletedHistory.pending.has(message.item_id))
                      .map(message => renderMessage(message, true))}
                  </div>
                </>}
              </div>}
            </>}
          </section>
        )}
        {messagesLoading && (
          <div className="mail-detail-empty">
            <RefreshCw size={32} strokeWidth={1.5} className="spin" style={{ opacity: 0.4 }} />
          </div>
        )}
        {!messagesLoading && groupedCount > 0 && (
            <CollapsedMessagesBar
              messages={messages.slice(0, groupedCount)}
              names={names}
              onExpand={() => setMiddleExpandedConversationId(thread.conversation_id)}
            />
        )}
        {!messagesLoading && messages.slice(groupedCount).map(msg => renderMessage(msg))}

        {(replyingTo || composerRestoreData) && (
          <div ref={composerAnchorRef} className="mail-thread-detail__composer-anchor">
            <MailComposer
              key={composerRestoreData
                ? `draft:${composerRestoreData.draftItemId ?? ''}`
                : `${replyingTo?.item_id ?? 'reply'}:${replyMode}`}
              ref={composerRef}
              replyTo={replyingTo ?? (composerRestoreData?.replyingToMsg ?? undefined)}
              mode={replyMode}
              contacts={contacts}
              provider={provider}
              currentUserEmail={currentUserEmail}
              restoreData={composerRestoreData}
              identities={identities}
              selectedIdentityId={selectedIdentityId}
              onIdentityChange={onIdentityChange}
              onGetAttachmentData={onGetAttachmentData}
              onSend={onSend}
              scheduledSend={scheduledSend}
              onCancel={onCancelReply}
              onSaveDraft={onSaveDraft}
            />
          </div>
        )}
      </div>

    </div>
  );
}
