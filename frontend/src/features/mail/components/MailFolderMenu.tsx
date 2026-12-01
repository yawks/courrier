import { MoreVertical, Pencil, Trash2 } from 'lucide-react';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';

export function MailFolderMenu({ name, onAction }: {
  name: string;
  onAction: (action: 'rename' | 'delete') => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [position, setPosition] = useState<{ top: number; left: number } | null>(null);
  const close = (restoreFocus = false) => {
    setPosition(null);
    if (restoreFocus) trigger.current?.focus();
  };
  const open = (last = false) => {
    const rect = trigger.current!.getBoundingClientRect();
    const width = Math.min(220, window.innerWidth - 16);
    setPosition({
      left: Math.max(8, Math.min(rect.right - width, window.innerWidth - width - 8)),
      top: rect.bottom + 112 < window.innerHeight ? rect.bottom + 4 : Math.max(8, rect.top - 108),
    });
    focusLast.current = last;
  };
  const focusLast = useRef(false);
  useLayoutEffect(() => {
    if (!position || !menu.current) return;
    const height = menu.current.getBoundingClientRect().height;
    const top = Math.max(8, Math.min(position.top, window.innerHeight - height - 8));
    if (top !== position.top) setPosition({ ...position, top });
  }, [position]);
  useEffect(() => {
    if (!position) return;
    const items = menu.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]');
    items?.[focusLast.current ? items.length - 1 : 0]?.focus();
    const outside = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node) && !trigger.current?.contains(event.target as Node)) close();
    };
    const dismiss = () => close();
    document.addEventListener('pointerdown', outside);
    window.addEventListener('resize', dismiss);
    document.addEventListener('scroll', dismiss, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      window.removeEventListener('resize', dismiss);
      document.removeEventListener('scroll', dismiss, true);
    };
  }, [position]);

  return <>
    <button ref={trigger} type="button" className="mail-folder-action mail-folder-action--overlay" aria-label={t('folderManager.more', { name })}
      title={t('folderManager.more', { name })} aria-haspopup="menu" aria-expanded={!!position}
      aria-controls={position ? id : undefined} onClick={() => position ? close(true) : open()}
      onKeyDown={event => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault(); open(event.key === 'ArrowUp');
        }
      }}>
      <MoreVertical size={16} aria-hidden="true" />
    </button>
    {position && createPortal(
      <div ref={menu} id={id} role="menu" aria-label={t('folderManager.more', { name })}
        className="mail-folder-menu" style={position} onKeyDown={event => {
          const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
          const index = items.indexOf(document.activeElement as HTMLButtonElement);
          if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
            event.preventDefault(); event.stopPropagation();
            const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
              : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
            items[next]?.focus();
          } else if (event.key === 'Escape' || event.key === 'Tab') {
            event.stopPropagation();
            if (event.key === 'Escape') event.preventDefault();
            close(true);
          }
        }}>
        <button type="button" role="menuitem" onClick={() => { close(true); onAction('rename'); }}>
          <Pencil size={15} aria-hidden="true" />{t('folderManager.rename')}
        </button>
        <button type="button" role="menuitem" className="mail-folder-menu__danger" onClick={() => { close(true); onAction('delete'); }}>
          <Trash2 size={15} aria-hidden="true" />{t('folderManager.delete')}
        </button>
      </div>, document.body,
    )}
  </>;
}
