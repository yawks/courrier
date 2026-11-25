import { ChevronsUpDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { MailMessage } from '../types';
import { readerName } from '../utils/threadPresentation';

export function CollapsedMessagesBar({ messages, names, onExpand }: {
  messages: MailMessage[]; names: ReadonlyMap<string, string>; onExpand: () => void;
}) {
  const { t, i18n } = useTranslation();
  const last = messages.at(-1);
  if (!last) return null;
  const unread = messages.reduce((count, message) => count + Number(!message.is_read), 0);
  const sender = readerName({ name: last.from_name, email: last.from_email ?? '' }, names) || t('mail.unknown');
  const date = new Date(last.date_time_received);
  return <button type="button" className="mail-collapsed-bar" onClick={onExpand} aria-expanded={false}>
    <ChevronsUpDown size={15} aria-hidden="true" />
    <strong>{t('mail.reader.previous', { count: messages.length })}</strong>
    {unread > 0 && <span className="mail-collapsed-bar__unread">{t('mail.reader.groupUnread', { count: unread })}</span>}
    <span>· {t('mail.reader.lastFrom', { sender })}
      {Number.isFinite(date.getTime()) && `, ${date.toLocaleString(i18n.language, { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })}`}
    </span>
  </button>;
}
