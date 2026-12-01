import { declineCounterIcs } from '../utils/declineCounter';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { MailMessage, MailAttachment } from '../types';
import { MessageBlockHeader } from './MessageBlockHeader';
import { MailMessageSearch } from './MailMessageSearch';
import { EmailHtmlBody } from './EmailHtmlBody';
import { AttachmentList } from './AttachmentList';
import { ICSInvitationCard } from './ICSInvitationCard';
import { useTranslation } from 'react-i18next';
import { CalendarClock, ReplyAll } from 'lucide-react';
import { platform } from '../../../shared/platform';
import { useNotificationOpening } from '../../../shared/platform/notificationOpening';

export interface MessageBlockProps {
  readonly message: MailMessage;
  readonly onRestore?: (message: MailMessage) => void;
  readonly restoring?: boolean;
  readonly restoreError?: string;
  readonly quickReply?: boolean;
  readonly names?: ReadonlyMap<string, string>;
  readonly conversationId: string;
  readonly defaultExpanded?: boolean;
  readonly scrollIntoViewOnMount?: boolean;
  readonly currentUserEmail?: string;
  readonly mailProviderType?: 'gmail' | 'ews';
  readonly provider?: import('../providers/MailProvider').MailProvider | null;
  readonly onReply: (msg: MailMessage) => void;
  readonly onReplyAll: (msg: MailMessage) => void;
  readonly onNewToRecipients?: (msg: MailMessage) => void;
  readonly onForward: (msg: MailMessage) => void;
  readonly onTrash: (message: MailMessage) => void;
  readonly onToggleRead: (msg: MailMessage) => void;
  readonly onMarkRead?: (msgs: MailMessage[]) => void;
  readonly onPreviewAttachment: (att: MailAttachment) => void;
  readonly onDownloadAttachment: (att: MailAttachment) => void;
  readonly onGetAttachmentData: (att: MailAttachment) => Promise<string>;
  readonly loadingAttachmentId?: string | null;
  readonly isInScheduledFolder?: boolean;
  readonly onScheduledSendCanceled?: (message: MailMessage) => void;
  readonly onBodyReady?: () => void;
}

function findScrollParent(el: HTMLElement): HTMLElement | null {
  let current: HTMLElement | null = el.parentElement;
  while (current && current !== document.body) {
    const { overflow, overflowY } = getComputedStyle(current);
    if (/auto|scroll/.test(overflow) || /auto|scroll/.test(overflowY)) return current;
    current = current.parentElement;
  }
  return null;
}

async function decodeInlineImages(html: string): Promise<void> {
  const document = new DOMParser().parseFromString(html, 'text/html');
  const sources = [...document.querySelectorAll('img[src]')]
    .map(image => image.getAttribute('src'))
    .filter((source): source is string => !!source && source.startsWith('data:'));
  if (!sources.length) return;
  const decode = Promise.allSettled(sources.map(source => new Promise<void>(resolve => {
    const image = new Image();
    image.onload = () => { image.decode?.().catch(() => undefined).finally(resolve); };
    image.onerror = () => resolve();
    image.src = source;
  })));
  await Promise.race([decode, new Promise(resolve => setTimeout(resolve, 3000))]);
}

export function MessageBlock({
  message, conversationId, defaultExpanded = false, scrollIntoViewOnMount = false, currentUserEmail, mailProviderType, provider,
  onReply, onReplyAll, onForward, onNewToRecipients, onTrash, onToggleRead, onMarkRead,
  onPreviewAttachment, onDownloadAttachment, onGetAttachmentData, loadingAttachmentId,
  isInScheduledFolder = false, onScheduledSendCanceled,
  onBodyReady, quickReply, names, onRestore, restoring, restoreError,
}: MessageBlockProps) {
  const { t } = useTranslation();
  const notificationOpening = useNotificationOpening();
  const queryClient = useQueryClient();
  const [isExpanded, setIsExpanded] = useState(defaultExpanded);
  const [showHiddenContent, setShowHiddenContent] = useState(false);
  const [hasHiddenContent, setHasHiddenContent] = useState(false);
  useEffect(() => { setShowHiddenContent(false); }, [message.item_id]);
  const [bodyReady, setBodyReady] = useState(false);
  const [cancelingScheduled, setCancelingScheduled] = useState(false);
  const [scheduledCanceled, setScheduledCanceled] = useState(false);
  const blockRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (bodyReady) onBodyReady?.();
  }, [bodyReady, onBodyReady]);

  useEffect(() => {
    setIsExpanded(defaultExpanded);
  }, [defaultExpanded, message.item_id]);

  useEffect(() => {
    if (!scrollIntoViewOnMount) return;

    const frame = requestAnimationFrame(() => {
      const element = blockRef.current;
      if (!element) return;

      const scrollParent = findScrollParent(element);
      const elementTop = element.getBoundingClientRect().top;
      const visibleBottom = scrollParent?.getBoundingClientRect().bottom ?? window.innerHeight;

      // Leave a thread opened near the top untouched. When older collapsed
      // messages push the first unread header out of view, reveal it below the
      // sticky toolbar; scroll-margin-top keeps a glimpse of the older stack.
      if (elementTop >= visibleBottom - 24) {
        element.scrollIntoView({ block: 'start' });
      }
    });

    return () => cancelAnimationFrame(frame);
  }, [scrollIntoViewOnMount]);

  const contentQuery = useQuery({
    queryKey: ['mail', provider?.accountId, 'message-content', conversationId, message.item_id],
    queryFn: async () => {
      const content = await provider!.getMessageContent!(message.item_id, conversationId);
      void decodeInlineImages(content.body_html);
      return content;
    },
    enabled: isExpanded && message.body_loaded === false && !!provider?.getMessageContent,
    staleTime: Infinity,
    gcTime: 24 * 60 * 60 * 1000,
    // A body is immutable for the lifetime of a message id. Reopening a
    // conversation must reuse it instead of downloading its body and inline
    // resources again. The explicit reload button remains available.
    refetchOnMount: false,
    retry: false,
  });
  const displayedMessage = contentQuery.data ? { ...message, ...contentQuery.data, body_loaded: true } : message;
  const bodyLoading = isExpanded && displayedMessage.body_loaded === false && !contentQuery.isError;
  const markedMessageRef = useRef<string | null>(null);
  useEffect(() => {
    if (!isExpanded || bodyLoading || contentQuery.isError || message.is_read || !onMarkRead
      || markedMessageRef.current === message.item_id) return;
    // Only the opened block is read. Keep a manually restored unread state
    // until the user closes and opens this block again.
    markedMessageRef.current = message.item_id;
    onMarkRead([message]);
  }, [isExpanded, bodyLoading, contentQuery.isError, message, onMarkRead]);
  useEffect(() => {
    if ((!onBodyReady && !notificationOpening) || !isExpanded || bodyLoading) return;
    // Some Android WebView documents never produce a measurable height during
    // the iframe's first load callback, so EmailHtmlBody cannot emit onReady
    // even though the fetched body has already been mounted. Keep the precise
    // callback as the fast path, with a short post-paint guarantee so the
    // notification cover can never wait for its 60-second safety timeout.
    let secondFrame = 0;
    const firstFrame = requestAnimationFrame(() => {
      secondFrame = requestAnimationFrame(() => {
        const timeout = setTimeout(() => {
          if (onBodyReady) {
            onBodyReady();
            return;
          }
          // A direct notification thread may not yet carry accountId on its
          // optimistic MailThread. In that case MailPage cannot attach its
          // callback even though this is the expanded message whose body has
          // just rendered. Complete the cover from the leaf that knows the
          // content is ready instead of waiting for the safety timeout.
          void platform.diagnosticEvent?.('notification-body-ready-direct');
          globalThis.dispatchEvent(new CustomEvent('courrier:notification-opened', {
            detail: { accountId: provider?.accountId, conversationId },
          }));
        }, 250);
        secondFrame = -timeout;
      });
    });
    return () => {
      cancelAnimationFrame(firstFrame);
      if (secondFrame > 0) cancelAnimationFrame(secondFrame);
      else if (secondFrame < 0) clearTimeout(-secondFrame);
    };
  }, [bodyLoading, isExpanded, notificationOpening, onBodyReady, provider?.accountId, conversationId]);
  const scheduledQuery = useQuery({
    queryKey: ['mail-scheduled-send', provider?.accountId, message.item_id],
    queryFn: () => provider!.getScheduledSend!(message.item_id),
    enabled: isExpanded && isInScheduledFolder && !!provider?.getScheduledSend && !scheduledCanceled,
    staleTime: 30_000,
    retry: false,
  });
  const cancelScheduled = async () => {
    if (!scheduledQuery.data || !provider?.cancelScheduledSend) return;
    setCancelingScheduled(true);
    try {
      let draftMessage = displayedMessage;
      if (draftMessage.body_loaded === false && provider.getMessageContent) {
        const result = await contentQuery.refetch();
        if (result.data) draftMessage = { ...message, ...result.data, body_loaded: true };
      }
      await provider.cancelScheduledSend(scheduledQuery.data.submissionId);
      setScheduledCanceled(true);
      await queryClient.invalidateQueries({ queryKey: ['mail'] });
      onScheduledSendCanceled?.(draftMessage);
    } finally {
      setCancelingScheduled(false);
    }
  };
  const withContent = async (action: (loaded: MailMessage) => void) => {
    if (displayedMessage.body_loaded !== false) { action(displayedMessage); return; }
    const result = await contentQuery.refetch();
    if (result.data) action({ ...message, ...result.data, body_loaded: true });
  };

  const hasAttachments = displayedMessage.attachments && displayedMessage.attachments.length > 0;
  const icsAttachments = displayedMessage.attachments?.filter(
    att => att.content_type.includes('calendar') || att.name.toLowerCase().endsWith('.ics')
  ) ?? [];

  const handleToggleExpand = () => {
    if (isExpanded) {
      markedMessageRef.current = null;
      setIsExpanded(false);
      return;
    }

    setIsExpanded(true);
    requestAnimationFrame(() => {
      const element = blockRef.current;
      if (!element) return;
      const scrollParent = findScrollParent(element);
      const visibleTop = scrollParent?.getBoundingClientRect().top ?? 0;

      // A message opened lower in the reading pane should start just below the
      // sticky toolbar. Leave blocks already positioned there untouched.
      if (element.getBoundingClientRect().top > visibleTop + 86) {
        element.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    });
  };

  const onDeclineCounter = provider && displayedMessage.from_email ? async (icsText: string, title: string) => {
    const reply = declineCounterIcs(icsText, displayedMessage.from_email!, currentUserEmail);
    const bytes = new TextEncoder().encode(reply);
    await provider.sendMail({
      to: [displayedMessage.from_email!],
      subject: t('invitation.counterDeclineSubject', { title }),
      bodyHtml: `<p>${t('invitation.counterDeclineBody')}</p>`,
      attachments: [{
        name: 'reply.ics', contentType: 'text/calendar; method=DECLINECOUNTER; charset=UTF-8', size: bytes.length,
        data: btoa(Array.from(bytes, byte => String.fromCharCode(byte)).join('')),
      }],
    });
  } : undefined;


  return (
    <>
    <div ref={blockRef} className={`mail-message-block${isExpanded ? ' expanded' : ''}${message.is_read ? '' : ' unread'}${scrollIntoViewOnMount ? ' mail-message-block--initial-unread' : ''}`}>
      <MessageBlockHeader
        hasHiddenContent={hasHiddenContent}
        showHiddenContent={showHiddenContent}
        onToggleHiddenContent={() => setShowHiddenContent(value => !value)}
        message={message}
        onRestore={onRestore}
        restoring={restoring}
        restoreError={restoreError}
        names={names}
        expanded={isExpanded}
        onToggleExpand={handleToggleExpand}
        onReply={() => void withContent(onReply)}
        onReplyAll={() => void withContent(onReplyAll)}
        onNewToRecipients={onNewToRecipients ? () => void withContent(onNewToRecipients) : undefined}
        onForward={() => void withContent(onForward)}
        onTrash={onTrash}
        onToggleRead={msg => {
          // A manual unread action takes precedence over auto-read for this opening,
          // even when the block was already read (or its body is still loading).
          if (isExpanded && msg.is_read) markedMessageRef.current = msg.item_id;
          onToggleRead(msg);
        }}
        provider={provider}
      />
      {restoreError && <p className="mail-restore-error" role="alert">{restoreError}</p>}

      {isExpanded && <MailMessageSearch key={message.item_id} blockRef={blockRef} />}

      {isExpanded && scheduledQuery.data && !scheduledCanceled && (() => {
        const scheduledDate = new Date(scheduledQuery.data.scheduledAt);
        const remainingMs = scheduledDate.getTime() - Date.now();
        const remainingHours = Math.max(1, Math.round(remainingMs / 3_600_000));
        return <div className="mail-scheduled-banner">
          <CalendarClock size={26} className="mail-scheduled-banner__icon" />
          <div className="mail-scheduled-banner__content">
            <strong>{t('mail.willBeSentAt', 'Sera envoyé le {{date}}', { date: scheduledDate.toLocaleString(undefined, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }) })}</strong>
            <span>{remainingHours < 24
              ? t('mail.inHours', 'Dans {{count}} heure(s)', { count: remainingHours })
              : t('mail.inDaysHours', 'Dans {{days}} j {{hours}} h', { days: Math.floor(remainingHours / 24), hours: remainingHours % 24 })}</span>
          </div>
          <button type="button" className="mail-scheduled-banner__cancel" disabled={cancelingScheduled} onClick={() => void cancelScheduled()}>
            {cancelingScheduled ? t('mail.cancelingSend', 'Annulation…') : t('mail.cancelSend', 'Annuler l’envoi')}
          </button>
        </div>;
      })()}

      {isExpanded && (
        <div className="mail-message-block__body">
          {hasAttachments && (
            <AttachmentList
              attachments={displayedMessage.attachments}
              onPreview={onPreviewAttachment}
              onDownload={onDownloadAttachment}
              loadingAttachmentId={loadingAttachmentId}
            />
          )}
          {icsAttachments.map(att => (
            <ICSInvitationCard
              key={att.attachment_id}
              source={{ kind: 'attachment', attachment: att, getAttachmentData: onGetAttachmentData }}
              currentUserEmail={currentUserEmail}
              mailProviderType={mailProviderType}
              invitationHtml={displayedMessage.body_html}
              invitationText={displayedMessage.body_text}
              onDeclineCounter={onDeclineCounter}
            />
          ))}
          {displayedMessage.ics_mime && (
            <ICSInvitationCard
              key="ics_mime"
              source={{ kind: 'text', icsText: displayedMessage.ics_mime }}
              currentUserEmail={currentUserEmail}
              mailProviderType={mailProviderType}
              invitationHtml={displayedMessage.body_html}
              invitationText={displayedMessage.body_text}
              onDeclineCounter={onDeclineCounter}
            />
          )}
          {contentQuery.isError ? (
            <div className="mail-message-body-error">
              <div>{contentQuery.error instanceof Error ? contentQuery.error.message : String(contentQuery.error)}</div>
              <button type="button" className="mail-message-body-retry" onClick={() => contentQuery.refetch()}>
                {t('mail.messageContentLoadError', 'Impossible de charger le message — réessayer')}
              </button>
            </div>
          ) : (
            <>
              <div className={`mail-email-body-stage${bodyReady ? '' : ' mail-email-body-stage--loading'}`}>
                {!bodyReady && (
                  <div className="mail-message-body-skeleton" aria-busy="true">
                    <span /><span /><span /><span /><span /><span /><span /><span />
                  </div>
                )}
                {!bodyLoading && (
                  <EmailHtmlBody
                    showHiddenContent={showHiddenContent}
                    onHiddenContentChange={setHasHiddenContent}
                    html={displayedMessage.body_html || ''}
                    bodyText={displayedMessage.body_text}
                    onReady={() => setBodyReady(true)}
                  />
                )}
              </div>
            </>
          )}
        </div>
      )}
    </div>
    {quickReply && <button type="button" className="mail-reader-reply" disabled={bodyLoading}
      onClick={() => void withContent(onReplyAll)}>
      <ReplyAll size={16} />{t('mail.reader.quickReply')}
    </button>}
    </>
  );
}
