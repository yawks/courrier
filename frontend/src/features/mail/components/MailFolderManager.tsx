import { FormEvent, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { ChevronDown, FolderCog, X } from 'lucide-react';
import { MAIL_KEYS, useMailFolders } from '../hooks/useMailQueries';
import type { MailProvider } from '../providers/MailProvider';
import type { MailFolder } from '../types';
import { isManageableMailFolder } from '../utils/folderManagement';

type Action = 'create' | 'rename' | 'delete';
interface Props {
  accounts: { id: string; email: string }[];
  providers: Map<string, MailProvider>;
  initialAccountId: string;
  initialAction?: Action;
  initialFolder?: MailFolder;
  onClose: () => void;
  onChanged: (accountId: string, folderId: string, remaining?: MailFolder[]) => void;
}

export function MailFolderManager({ accounts, providers, initialAccountId, initialAction, initialFolder, onClose, onChanged }: Props) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const [accountId, setAccountId] = useState(initialAccountId);
  const [action, setAction] = useState<Action>(initialAction ?? 'create');
  const [folderId, setFolderId] = useState(initialFolder?.folder_id ?? '');
  const [name, setName] = useState(initialFolder?.display_name.split('/').at(-1) ?? '');
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const provider = providers.get(accountId) ?? null;
  const query = useMailFolders(accountId, provider);
  const folders = query.data.filter(isManageableMailFolder).sort((a, b) => a.display_name.localeCompare(b.display_name));
  const selected = folders.find(folder => folder.folder_id === folderId);

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    dialog.current?.showModal();
    if (initialAction === 'rename') {
      const input = dialog.current?.querySelector<HTMLInputElement>('input');
      input?.focus();
      input?.select();
    }
    return () => {
      if (previous?.isConnected) previous.focus();
      else document.querySelector<HTMLElement>('.mail-folders-header__toggle')?.focus();
    };
  }, []);

  const reset = () => { setFolderId(''); setName(''); setFeedback(null); setConfirmDelete(false); };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (lock.current || !provider?.manageFolder || (action !== 'create' && !selected)) return;
    if (action === 'delete' && !confirmDelete) { setConfirmDelete(true); return; }
    const requestedName = name.trim();
    if (action !== 'delete' && (!requestedName || /[/\u0000-\u001f\u007f]/.test(requestedName))) {
      setFeedback({ error: true, text: t('folderManager.invalidName') });
      return;
    }
    lock.current = true;
    setBusy(true);
    setFeedback(null);
    const key = MAIL_KEYS.folders(accountId);
    await client.cancelQueries({ queryKey: key });
    const previous = client.getQueryData<MailFolder[]>(key);
    // Names are predictable and reversible; creation IDs and deletion are not.
    const oldName = selected?.display_name ?? '';
    const parentName = oldName.includes('/') ? oldName.slice(0, oldName.lastIndexOf('/') + 1) : '';
    const newName = `${parentName}${requestedName}`;
    const optimistic = action === 'rename'
      ? previous?.map(folder => folder.folder_id === folderId ? { ...folder, display_name: newName }
        : provider.providerType === 'imap' && folder.display_name.startsWith(`${oldName}/`)
          ? { ...folder, display_name: newName + folder.display_name.slice(oldName.length) } : folder)
      : undefined;
    if (optimistic) client.setQueryData(key, optimistic);
    const optimisticValue = optimistic ? client.getQueryData(key) : undefined;
    let confirmed = false;
    let refreshed: MailFolder[] | undefined;
    try {
      try {
        await provider.manageFolder(action, folderId, requestedName);
        confirmed = true;
      } catch (reason) {
        // A timeout may follow a committed write. Read before offering a retry.
        refreshed = await provider.listFolders().catch(() => undefined);
        const old = refreshed?.find(folder => folder.folder_id === folderId);
        confirmed = Boolean(refreshed && (
          action === 'delete' ? !old
            : action === 'create' ? refreshed.some(folder => folder.display_name === requestedName)
              && !previous?.some(folder => folder.display_name === requestedName)
              : oldName !== newName && (old?.display_name === newName || (provider.providerType === 'imap' && !old
                && refreshed.some(folder => !previous?.some(before => before.folder_id === folder.folder_id)
                  && (folder.display_name === requestedName || folder.display_name.endsWith(`/${requestedName}`)
                    || folder.display_name.endsWith(`.${requestedName}`)))))
        ));
        if (!confirmed) throw reason;
      }
      setFeedback({ error: false, text: t('folderManager.success') });
      setConfirmDelete(false);
      setName('');
      setFolderId('');
    } catch (reason) {
      const code = String(reason);
      const known = ['folder_invalid_name', 'folder_protected', 'folder_not_empty', 'folder_not_found']
        .find(value => code.includes(value));
      setFeedback({ error: true, text: known
        ? t(`folderManager.${known}`)
        : t('folderManager.failed') });
    } finally {
      // Do not undo a newer cache update, or call a refresh failure a write failure.
      if (!confirmed && optimistic && client.getQueryData(key) === optimisticValue) client.setQueryData(key, previous);
      refreshed ??= await provider.listFolders().catch(() => undefined);
      if (refreshed) client.setQueryData(key, refreshed);
      if (confirmed && action !== 'create') onChanged(accountId, folderId, refreshed);
      void client.invalidateQueries({ queryKey: ['mail', accountId] }).catch(() => {});
      setBusy(false);
      lock.current = false;
    }
  };

  const selectControl = (control: React.ReactNode) => <span className="mail-folder-manager__select">{control}<ChevronDown size={16} aria-hidden="true" /></span>;
  return createPortal(
    <dialog ref={dialog} className="mail-folder-manager" aria-labelledby="folder-manager-title"
      onCancel={event => { event.preventDefault(); if (!lock.current) onClose(); }}>
      <header className="mail-folder-manager__header">
        <FolderCog size={20} aria-hidden="true" />
        <h2 id="folder-manager-title">{t(initialAction ? `folderManager.${initialAction}` : 'folderManager.title')}</h2>
        <button type="button" className="btn-ghost" disabled={busy} onClick={onClose} aria-label={t('folderManager.close')}><X size={18} /></button>
      </header>
      <form className="config-form mail-folder-manager__form" onSubmit={submit} aria-busy={busy}>
        <div className="mail-folder-manager__grid">
          {!initialFolder && <label className={initialAction ? 'mail-folder-manager__wide' : undefined}>{t('folderManager.account')}{selectControl(
            <select value={accountId} disabled={busy} onChange={event => { setAccountId(event.target.value); reset(); }}>
              {accounts.map(account => <option key={account.id} value={account.id}>{account.email}</option>)}
            </select>)}</label>}
          {initialFolder && <p className="mail-folder-manager__context mail-folder-manager__wide">
            <span>{accounts.find(account => account.id === accountId)?.email}</span>
            <strong>{query.data.find(folder => folder.folder_id === initialFolder.folder_id)?.display_name ?? initialFolder.display_name}</strong>
          </p>}
          {!initialAction && <label>{t('folderManager.action')}{selectControl(
            <select value={action} disabled={busy} onChange={event => { setAction(event.target.value as Action); reset(); }}>
              {(['create', 'rename', 'delete'] as const).map(value => <option key={value} value={value}>{t(`folderManager.${value}`)}</option>)}
            </select>)}</label>}
          {action !== 'create' && !initialFolder && <label className="mail-folder-manager__wide">{t('folderManager.folder')}{selectControl(
            <select value={folderId} required disabled={busy || query.isLoading} onChange={event => {
              setFolderId(event.target.value);
              const folder = folders.find(value => value.folder_id === event.target.value);
              setName(folder?.display_name.split('/').at(-1) ?? '');
              setConfirmDelete(false); setFeedback(null);
            }}>
              <option value="">{t(query.isLoading ? 'folderManager.loading' : 'folderManager.choose')}</option>
              {folders.map(folder => <option key={folder.folder_id} value={folder.folder_id}>{folder.display_name}</option>)}
            </select>)}
            {selected && <span aria-hidden="true" className="mail-folder-manager__help">{selected.display_name}</span>}
          </label>}
          {action !== 'delete' && <label className="mail-folder-manager__wide">{t('folderManager.name')}
            <input value={name} onChange={event => setName(event.target.value)} required disabled={busy}
              autoComplete="off" maxLength={255} />
          </label>}
        </div>
        <p className="mail-folder-manager__help">{t('folderManager.help')}</p>
        {action === 'delete' && <p className="mail-folder-manager__help">{t(provider?.providerType === 'gmail'
          ? 'folderManager.gmailDelete' : provider?.providerType === 'ews' ? 'folderManager.ewsDelete' : 'folderManager.emptyDelete')}</p>}
        {confirmDelete && <p className="mail-folder-manager__warning" role="alert">{t('folderManager.confirm', { name: selected?.display_name })}</p>}
        {!!query.error && <p role="alert" className="mail-folder-manager__warning">{t('folderManager.loadFailed')}
          <button type="button" className="btn-ghost" disabled={busy} onClick={() => void query.refetch()}>{t('folderManager.retry')}</button>
        </p>}
        {feedback && <p role={feedback.error ? 'alert' : 'status'} className={feedback.error ? 'mail-folder-manager__warning' : 'mail-folder-manager__status'}>{feedback.text}</p>}
        <footer className="mail-folder-manager__actions">
          <button type="submit" className={action === 'delete' ? 'btn-ghost mail-folder-manager__danger' : 'btn-primary'}
            disabled={busy || query.isLoading || !!query.error || !provider?.manageFolder || (action !== 'create' && !selected)}>
            {t(busy ? 'folderManager.saving' : confirmDelete ? 'folderManager.confirmDelete' : `folderManager.${action}`)}
          </button>
          <button type="button" className="btn-ghost" disabled={busy} onClick={onClose}>{t('folderManager.close')}</button>
        </footer>
      </form>
    </dialog>, document.body,
  );
}
