import { useMailContentRules } from '../../../shared/store/MailContentRulesStore';
import {
  ChevronDown,
  ChevronUp,
  CodeXml,
  Eye,
  Forward,
  Mail,
  MailOpen,
  MoreHorizontal,
  Paperclip,
  Reply,
  ReplyAll,
  Trash2,
  Undo2,
  LoaderCircle,
} from 'lucide-react';
import { MouseEvent, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { decodeHtmlEntities, formatDate, formatFullDate, formatMailPreview, formatSize } from '../utils';
import { readerName } from '../utils/threadPresentation';
import { MailMessage, MailRecipient } from '../types';
import { ContactAvatar } from './ContactAvatar';
import type { MailProvider } from '../providers/MailProvider';
import { OriginalMessageModal } from './OriginalMessageModal';

// ── Props ──────────────────────────────────────────────────────────────────────

interface MessageBlockHeaderProps {
  readonly onRestore?: (message: MailMessage) => void;
  readonly restoring?: boolean;
  readonly restoreError?: string;
  readonly names?: ReadonlyMap<string, string>;
  readonly hasHiddenContent?: boolean;
  readonly showHiddenContent?: boolean;
  readonly onToggleHiddenContent?: () => void;
  readonly message: MailMessage;
  readonly expanded: boolean;
  readonly onToggleExpand: () => void;
  readonly onReply: (msg: MailMessage) => void;
  readonly onReplyAll: (msg: MailMessage) => void;
  readonly onNewToRecipients?: (msg: MailMessage) => void;
  readonly onForward: (msg: MailMessage) => void;
  readonly onTrash: (message: MailMessage) => void;
  readonly onToggleRead: (msg: MailMessage) => void;
  readonly onComposeToContact?: (recipient: MailRecipient) => void;
  readonly provider?: MailProvider | null;
}

// ── Recipient chip ─────────────────────────────────────────────────────────────

interface RecipientChipProps {
  readonly recipient: MailRecipient;
  readonly onClick?: (r: MailRecipient) => void;
}

function RecipientChip({ recipient, onClick }: RecipientChipProps) {
  const label = recipient.name
    ? `${recipient.name} <${recipient.email}>`
    : recipient.email;
  return (
    <button
      type="button"
      className="mail-recipient-chip"
      onClick={() => onClick?.(recipient)}
    >
      {label}
    </button>
  );
}

// ── Actions dropdown menu ──────────────────────────────────────────────────────

interface ActionsMenuProps {
  readonly hasHiddenContent?: boolean;
  readonly showHiddenContent?: boolean;
  readonly onToggleHiddenContent?: () => void;
  readonly message: MailMessage;
  readonly onReply: (m: MailMessage) => void;
  readonly onReplyAll: (m: MailMessage) => void;
  readonly onNewToRecipients?: (msg: MailMessage) => void;
  readonly onForward: (m: MailMessage) => void;
  readonly onToggleRead: (m: MailMessage) => void;
  readonly onTrash: (message: MailMessage) => void;
  readonly onShowOriginal: () => void;
  readonly onClose: () => void;
}

function ActionsMenu({ message, onReply, onReplyAll, onForward, onNewToRecipients, onToggleRead, onTrash, onShowOriginal, onClose, hasHiddenContent, showHiddenContent, onToggleHiddenContent }: ActionsMenuProps) {
  const { t } = useTranslation();
  const act = (e: MouseEvent, fn: () => void) => { e.stopPropagation(); fn(); onClose(); };
  return (
    <div className="mail-actions-menu">
      <button type="button" className="mail-actions-menu__item"
        onClick={e => act(e, () => onReply(message))}>
        <Reply size={14} /><span>{t('mail.reply', 'Reply')}</span>
      </button>
      <button type="button" className="mail-actions-menu__item"
        onClick={e => act(e, () => onReplyAll(message))}>
        <ReplyAll size={14} /><span>{t('mail.replyAll', 'Reply to all')}</span>
      </button>
      <button type="button" className="mail-actions-menu__item"
        onClick={e => act(e, () => onForward(message))}>
        <Forward size={14} /><span>{t('mail.forward', 'Forward')}</span>
      </button>
      <button type="button" className="mail-actions-menu__item"
        onClick={e => act(e, onShowOriginal)}>
        <CodeXml size={14} /><span>{t('mail.showOriginalMessage', 'Show original message')}</span>
      </button>

      {hasHiddenContent && onToggleHiddenContent && <button type="button" className="mail-actions-menu__item" aria-pressed={showHiddenContent}
        onClick={e => act(e, onToggleHiddenContent)}>
        <Eye size={14} /><span>{t(showHiddenContent ? 'settings.mailContentRules.hideOriginal' : 'settings.mailContentRules.showOriginal')}</span>
      </button>}

      {onNewToRecipients && <button type="button" className="mail-actions-menu__item"
        onClick={e => act(e, () => onNewToRecipients(message))}>
        <Mail size={14} /><span>{t('mail.newToSameRecipients')}</span>
      </button>}
      <div className="mail-actions-menu__separator" />

      <button type="button" className="mail-actions-menu__item"
        onClick={e => act(e, () => onToggleRead(message))}>
        {message.is_read
          ? <><MailOpen size={14} /><span>{t('mail.markUnread', 'Mark as unread')}</span></>
          : <><Mail size={14} /><span>{t('mail.markRead', 'Mark as read')}</span></>}
      </button>

      {!message.is_deleted && <><div className="mail-actions-menu__separator" />
      <button type="button" className="mail-actions-menu__item mail-actions-menu__item--danger"
        onClick={e => act(e, () => onTrash(message))}>
        <Trash2 size={14} /><span>{t('mail.delete', 'Delete')}</span>
      </button></>}
    </div>
  );
}

// ── Component ──────────────────────────────────────────────────────────────────

export function MessageBlockHeader({
  message, onRestore, restoring,
  expanded,
  onToggleExpand,
  onReply,
  onReplyAll,
  onForward,
  onNewToRecipients,
  onTrash,
  onToggleRead,
  onComposeToContact,
  provider, names,
  hasHiddenContent, showHiddenContent, onToggleHiddenContent,
}: MessageBlockHeaderProps) {
  const { rules } = useMailContentRules();
  const { t } = useTranslation();

  const [showHeaders, setShowHeaders] = useState(false);
  const [showActions, setShowActions] = useState(false);
  const [showOriginal, setShowOriginal] = useState(false);

  // Collapse headers panel when block collapses
  useEffect(() => { if (!expanded) setShowHeaders(false); }, [expanded]);

  const sender    = message.from_name ?? message.from_email ?? '?';
  const fromLabel = decodeHtmlEntities(message.from_name ?? message.from_email ?? t('mail.unknown', 'Unknown'));
  const recipientSummary = (recipients: MailRecipient[], max: number) =>
    recipients.slice(0, max).map(p => readerName(p, names)).join(', ') + (recipients.length > max ? ` +${recipients.length - max}` : '');
  const isMulti   = message.to_recipients.length > 1 || message.cc_recipients.length > 0;

  // Each action button stops propagation so the parent header's onClick
  // (which toggles expand/collapse) is not triggered.
  const sp = (e: MouseEvent) => e.stopPropagation();
  const deletedBadge = message.is_deleted && (onRestore ? <span className="mail-restore-control">
    <button type="button" className="mail-deleted-badge mail-deleted-badge--restore"
      disabled={restoring} aria-busy={restoring}
      aria-label={t('mail.reader.restoreToInbox')} title={t('mail.reader.restoreToInbox')}
      onClick={event => { event.stopPropagation(); onRestore(message); }}>
      {restoring ? <><LoaderCircle size={12} className="spin" aria-hidden="true" /><span>{t('mail.reader.restoring')}</span></> : <>
        <span className="mail-deleted-badge__idle"><Trash2 size={12} aria-hidden="true" />{t('mail.reader.deleted')}</span>
        <span className="mail-deleted-badge__action"><Undo2 size={12} aria-hidden="true" />{t('mail.reader.undelete')}</span>
      </>}
    </button>
  </span> : <span className="mail-deleted-badge" title={t('mail.reader.deleted')}>
    <Trash2 size={12} aria-hidden="true" /><span>{t('mail.reader.deleted')}</span>
  </span>);

  // ── Collapsed: compact accordion row ──────────────────────────────────────
  if (!expanded) {
    return (
      <div className="mail-message-block__header mail-message-block__header--compact" onClick={onToggleExpand}>
        <button type="button" className="mail-message-block__expand-row"
          aria-expanded={false} aria-label={`${fromLabel} ${formatDate(message.date_time_received)}`}
          onClick={event => { event.stopPropagation(); onToggleExpand(); }} />
        <ContactAvatar
          email={message.from_email ?? sender}
          name={message.from_name ?? undefined}
          provider={provider}
          size={24}
          className="mail-message-block__avatar mail-message-block__avatar--small"
        />
        <span
          className="mail-message-block__from--compact"
        >
          <span className="mail-message-block__sender-name">{fromLabel}</span>{deletedBadge}
        </span>
        <span className="mail-message-block__preview--collapsed">
          {formatMailPreview(message.body_html || message.body_text || '', rules)}
        </span>
        {message.has_attachments && <Paperclip size={11} className="mail-message-block__clip" />}
        <span className="mail-message-block__date">{formatDate(message.date_time_received)}</span>
        <ChevronDown size={14} style={{ flexShrink: 0, color: 'var(--text-muted)' }} />
      </div>
    );
  }

  return (
    <>
      {/* ── Clickable header ─────────────────────────────────────────────────── */}
      <div className="mail-message-block__header" onClick={onToggleExpand}>

        {/* Avatar */}
        <ContactAvatar
          email={message.from_email ?? sender}
          name={message.from_name ?? undefined}
          provider={provider}
          size={32}
          className="mail-message-block__avatar"
        />

        {/* 2-row content */}
        <div className="mail-message-block__header-content">

          {/* Row 1 — sender name (coloured) + date */}
          <div className="mail-message-block__row1">
            <span className="mail-message-block__sender">
              <span className="mail-message-block__from">{fromLabel}</span>
              {deletedBadge}
            </span>
            <span className="mail-message-block__message-meta">
              {message.has_attachments && <Paperclip size={13} className="mail-message-block__clip" />}
              <span className="mail-message-block__date" title={formatFullDate(message.date_time_received)}>
                {formatDate(message.date_time_received)}
              </span>
            </span>
          </div>

          {/* Row 2 — preview + show-headers chevron + actions + collapse icon
              Each interactive child stops propagation individually so that
              clicking an action button doesn't also toggle the block. */}
          <div className="mail-message-block__row2">

            {/* Preview text — clicking bubbles to the header div (toggles expand) */}
            {expanded ? (
              <div className="mail-message-block__recipients-preview">
                <span className="mail-message-block__preview">
                  <span className="mail-message-block__preview-label">{t('mail.to', 'To')}</span>
                  {' '}{recipientSummary(message.to_recipients, 3)}
                  {message.cc_recipients.length > 0 && <>
                    {' · '}<span className="mail-message-block__preview-label">{t('mail.cc')}</span>
                    {' '}{recipientSummary(message.cc_recipients, 2)}
                  </>}
                </span>
              </div>
            ) : (
              <span className="mail-message-block__preview">{message.subject}</span>
            )}

            {/* Show-headers chevron — immediately after recipients */}
            {expanded && (
              <button
                type="button"
                className="mail-headers-toggle"
                title={showHeaders ? t('mail.hideHeaders', 'Hide headers') : t('mail.showHeaders', 'Show headers')}
                onClick={e => { sp(e); setShowHeaders(v => !v); }}
              >
                {showHeaders ? <ChevronUp size={11} /> : <ChevronDown size={11} />}
              </button>
            )}

            {/* Spacer pushes action buttons to the right */}
            <span className="mail-message-block__row2-spacer" />

            {/* Reply / Reply to all */}
            {expanded && (isMulti ? (
              <button type="button" className="btn-icon--labeled"
                onClick={e => { sp(e); onReplyAll(message); }}>
                <ReplyAll size={13} /><span>{t('mail.replyAll', 'Reply to all')}</span>
              </button>
            ) : (
              <button type="button" className="btn-icon--labeled"
                onClick={e => { sp(e); onReply(message); }}>
                <Reply size={13} /><span>{t('mail.reply', 'Reply')}</span>
              </button>
            ))}

            {/* Actions dropdown */}
            {expanded && (
              <div className="mail-actions-dropdown">
                <button type="button" className="btn-icon--labeled"
                  aria-label={t('mail.actions')}
                  aria-expanded={showActions}
                  onClick={e => { sp(e); setShowActions(v => !v); }}>
                  <span className="mail-actions-label">{t('mail.actions', 'Actions')}</span>
                  <ChevronDown className="mail-actions-chevron" size={11} />
                  <MoreHorizontal className="mail-actions-more-icon" size={18} />
                </button>
                {showActions && (
                  <>
                    <div className="mail-actions-backdrop" onClick={e => { e.stopPropagation(); setShowActions(false); }} />
                    <ActionsMenu
                      hasHiddenContent={hasHiddenContent}
                      showHiddenContent={showHiddenContent}
                      onToggleHiddenContent={onToggleHiddenContent}
                      message={message}
                      onReply={onReply} onReplyAll={onReplyAll} onNewToRecipients={onNewToRecipients} onForward={onForward}
                      onToggleRead={onToggleRead} onTrash={onTrash}
                      onShowOriginal={() => setShowOriginal(true)}
                      onClose={() => setShowActions(false)}
                    />
                  </>
                )}
              </div>
            )}

            {/* Collapse chevron — clicking bubbles to the header div */}
            <ChevronUp size={14} className={expanded ? '' : 'mail-chevron--collapsed'} />
          </div>
        </div>
      </div>

      {/* ── Full headers panel ────────────────────────────────────────────────── */}
      {expanded && showHeaders && (
        <div className="mail-message-block__headers-panel" onClick={sp}>
          <div className="mail-headers-row">
            <span className="mail-headers-label">{t('mail.from', 'From')}</span>
            <span className="mail-headers-value">
              {message.from_name && <span>{message.from_name} </span>}
              {message.from_email && <span className="mail-meta-email">&lt;{message.from_email}&gt;</span>}
            </span>
          </div>

          {message.to_recipients.length > 0 && (
            <div className="mail-headers-row">
              <span className="mail-headers-label">{t('mail.to', 'To')}</span>
              <div className="mail-headers-recipients">
                {message.to_recipients.map((r, i) => (
                  <RecipientChip key={i} recipient={r} onClick={onComposeToContact} />
                ))}
              </div>
            </div>
          )}

          {message.cc_recipients.length > 0 && (
            <div className="mail-headers-row">
              <span className="mail-headers-label">Cc</span>
              <div className="mail-headers-recipients">
                {message.cc_recipients.map((r, i) => (
                  <RecipientChip key={i} recipient={r} onClick={onComposeToContact} />
                ))}
              </div>
            </div>
          )}

          <div className="mail-headers-row">
            <span className="mail-headers-label">{t('mail.subject', 'Subject')}</span>
            <span className="mail-headers-value">{message.subject}</span>
          </div>

          <div className="mail-headers-row">
            <span className="mail-headers-label">{t('mail.date', 'Date')}</span>
            <span className="mail-headers-value">{formatFullDate(message.date_time_received)}</span>
          </div>

          {message.size !== undefined && (
            <div className="mail-headers-row">
              <span className="mail-headers-label">{t('mail.size', 'Size')}</span>
              <span className="mail-headers-value">{formatSize(message.size)}</span>
            </div>
          )}
        </div>
      )}
      {showOriginal && (
        <OriginalMessageModal message={message} provider={provider} onClose={() => setShowOriginal(false)} />
      )}
    </>
  );
}
