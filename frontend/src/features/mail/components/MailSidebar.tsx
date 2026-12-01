import { Link } from 'react-router-dom';
import { Archive, Settings, CalendarClock, ChevronRight, Clock, FileText, Folder as FolderIcon, Plus, Inbox, Pencil, Send, ShieldAlert, Trash2 } from 'lucide-react';
import { Folder, MailFolder } from '../types';
import { useEffect, useId, useRef, useState, type CSSProperties } from 'react';
import { MailFolderMenu } from './MailFolderMenu';
import { isManageableMailFolder } from '../utils/folderManagement';

import { useTranslation } from 'react-i18next';

export type DynamicFolderEntry = MailFolder & { accountId?: string; accountColor?: string; accountLabel?: string };
export type FolderManagementRequest = { action: 'create' | 'rename' | 'delete'; folder?: DynamicFolderEntry };

interface FolderNode {
  entry: DynamicFolderEntry;
  label: string;
  children: FolderNode[];
  isVirtual: boolean;
}

interface MailSidebarProps {
  readonly unified: boolean;
  readonly selectedFolderAccountId?: string;
  readonly selectedAccountColor?: string;
  readonly selectedFolder: Folder;
  readonly onSelectFolder: (f: Folder, accountId?: string) => void;
  readonly onCompose: () => void;
  readonly folderUnreadCounts?: Record<string, number>;
  /** The folders to display in the sidebar (excluding static ones). */
  readonly dynamicFolders: DynamicFolderEntry[];
  readonly supportsScheduledSend?: boolean;
  readonly onManageFolders?: (request: FolderManagementRequest) => void;
}

function buildFolderTree(folders: DynamicFolderEntry[]): FolderNode[] {
  // Pass 1 – collect all names that need a node (real + implied parents)
  const allNames = new Set<string>();
  for (const f of folders) {
    const parts = f.display_name.split('/');
    for (let i = 1; i <= parts.length; i++) {
      allNames.add(parts.slice(0, i).join('/'));
    }
  }

  const nodeMap = new Map<string, FolderNode>();

  for (const name of allNames) {
    const realFolders = folders.filter(f => f.display_name === name);
    if (realFolders.length === 1) {
      // Single entry: normal real node
      const f = realFolders[0];
      const parts = name.split('/');
      nodeMap.set(name, { entry: f, label: parts[parts.length - 1], children: [], isVirtual: false });
    } else if (realFolders.length > 1) {
      // Multiple accounts share this name: create a virtual parent and add each as a child
      const parts = name.split('/');
      const virtualEntry: DynamicFolderEntry = {
        folder_id: `__virtual__:${name}`,
        display_name: name,
        total_count: 0,
        unread_count: 0,
      };
      const parentNode: FolderNode = { entry: virtualEntry, label: parts[parts.length - 1], children: [], isVirtual: true };
      for (const f of realFolders) {
        parentNode.children.push({
          entry: f,
          label: f.accountLabel ?? f.accountId ?? name,
          children: [],
          isVirtual: false
        });
      }
      nodeMap.set(name, parentNode);
    } else {
      // Implied parent – virtual node
      const parts = name.split('/');
      const descendants = folders.filter(folder => folder.display_name.startsWith(`${name}/`));
      const owners = new Set(descendants.map(folder => folder.accountId));
      const virtualEntry: DynamicFolderEntry = {
        folder_id: `__virtual__:${name}`,
        display_name: name,
        total_count: 0,
        unread_count: 0,
        accountColor: owners.size === 1 ? descendants[0]?.accountColor : undefined,
      };
      nodeMap.set(name, { entry: virtualEntry, label: parts[parts.length - 1], children: [], isVirtual: true });
    }
  }

  // Pass 3 – link children to parents and collect roots
  const roots: FolderNode[] = [];
  for (const [name, node] of nodeMap) {
    const parts = name.split('/');
    if (parts.length === 1) {
      roots.push(node);
    } else {
      const parentName = parts.slice(0, -1).join('/');
      const parent = nodeMap.get(parentName);
      if (parent && !parent.children.includes(node)) {
        parent.children.push(node);
      } else if (!parent) {
        roots.push(node);
      }
    }
  }

  roots.sort((a, b) => a.entry.display_name.localeCompare(b.entry.display_name));
  function sortChildren(nodes: FolderNode[]) {
    nodes.sort((a, b) => a.label.localeCompare(b.label));
    for (const n of nodes) sortChildren(n.children);
  }
  sortChildren(roots);

  return roots;
}

function FolderTreeNode({
  unified, selectedFolderAccountId,
  node,
  depth,
  selectedFolder,
  onSelectFolder,
  expandedFolders,
  onToggleExpand,
  archive = false,
  onManageFolders,
}: {
  readonly unified: boolean;
  readonly selectedFolderAccountId?: string;
  readonly node: FolderNode;
  readonly depth: number;
  readonly selectedFolder: Folder;
  readonly onSelectFolder: (f: Folder, accountId?: string) => void;
  readonly expandedFolders: Set<string>;
  readonly onToggleExpand: (id: string) => void;
  readonly archive?: boolean;
  readonly onManageFolders?: MailSidebarProps['onManageFolders'];
}) {
  const { t } = useTranslation();
  const { entry, label, children, isVirtual } = node;
  const hasChildren = children.length > 0;
  const isExpanded = expandedFolders.has(entry.folder_id);
  const isActive = selectedFolder === entry.folder_id && !isVirtual
    && (!unified || !selectedFolderAccountId || selectedFolderAccountId === entry.accountId);
  const source = unified && !isVirtual ? entry.accountLabel : undefined;
  const canManage = !isVirtual && !archive && !!onManageFolders && isManageableMailFolder(entry);

  const handleMainClick = () => {
    if (isVirtual) {
      onToggleExpand(entry.folder_id);
    } else {
      onSelectFolder(entry.folder_id, entry.accountId);
    }
  };

  return (
    <>
      <div
        className={`mail-folder-row${isActive ? ' active' : ''}${canManage ? ' mail-folder-row--actions' : ''}${hasChildren ? ' mail-folder-row--branch' : ''}`}
        style={{
          paddingLeft: `${depth * 14}px`,
          '--mail-folder-account-color': archive ? undefined : entry.accountColor
            ?? (isVirtual ? 'var(--mail-selected-account-color, var(--text-muted))' : 'var(--mail-selected-account-color, var(--primary))'),
        } as CSSProperties}
      >
        <button className="mail-folder-main" onClick={handleMainClick}
          title={source ? `${entry.display_name} · ${source}` : entry.display_name}
          aria-label={source ? `${entry.display_name} · ${source}` : undefined}>
          {archive
            ? <Archive size={16} aria-hidden="true" />
            : <FolderIcon size={16} fill="currentColor" className="mail-folder-account-icon" aria-hidden="true" />}
          <span className="mail-folder-btn__name">{archive ? t('mail.sidebar.archive') : label}</span>
        </button>
        {canManage && onManageFolders && <MailFolderMenu
          name={source ? `${entry.display_name} · ${source}` : entry.display_name}
          onAction={action => onManageFolders({ action, folder: entry })} />}
        {hasChildren && (
          <button
            className="mail-folder-chevron"
            onClick={() => onToggleExpand(entry.folder_id)}
            aria-expanded={isExpanded}
            aria-label={t(isExpanded ? 'mail.sidebar.collapse' : 'mail.sidebar.expand', { name: label })}
          >
            <ChevronRight
              size={13}
              style={{ transform: isExpanded ? 'rotate(90deg)' : 'none', transition: 'transform 0.15s' }}
            />
          </button>
        )}
      </div>

      {hasChildren && isExpanded && children.map(child => (
        <FolderTreeNode
          key={`${child.entry.accountId ?? ''}:${child.entry.folder_id}`}
          node={child}
          unified={unified} selectedFolderAccountId={selectedFolderAccountId}
          depth={depth + 1}
          selectedFolder={selectedFolder}
          onSelectFolder={onSelectFolder}
          expandedFolders={expandedFolders}
          onToggleExpand={onToggleExpand}
          onManageFolders={onManageFolders}
        />
      ))}
    </>
  );
}

export function MailSidebar({
  unified, selectedFolderAccountId,
  selectedAccountColor,
  selectedFolder,
  onSelectFolder,
  onCompose,
  folderUnreadCounts = {},
  dynamicFolders,
  supportsScheduledSend = false,
  onManageFolders,
}: MailSidebarProps) {
  const { t } = useTranslation();
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(new Set());
  const [showFolders, setShowFolders] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  const folderListId = useId();

  useEffect(() => {
    const el = navRef.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout>;
    const onScroll = () => {
      el.style.setProperty('scrollbar-color', 'color-mix(in srgb, var(--text-muted) 55%, transparent) transparent');
      clearTimeout(timer);
      timer = setTimeout(() => el.style.setProperty('scrollbar-color', 'transparent transparent'), 1000);
    };
    el.addEventListener('scroll', onScroll, { passive: true });
    return () => { el.removeEventListener('scroll', onScroll); clearTimeout(timer); };
  }, []);

  const isArchive = (f: DynamicFolderEntry) => /^archives?$/i.test(f.display_name) || f.folder_id.toLowerCase() === 'archive';
  const folders = dynamicFolders.filter(f => !isArchive(f));
  const archives = buildFolderTree(dynamicFolders.filter(isArchive).map(f => ({ ...f, display_name: 'Archive' })));

  const handleToggleExpand = (id: string) => {
    setExpandedFolders(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  };

  const staticFolders = [
    { id: 'inbox', label: t('mail.inbox', 'Inbox'), Icon: Inbox },
    { id: 'drafts', label: t('mail.drafts', 'Drafts'), Icon: FileText },
    ...(supportsScheduledSend ? [{ id: 'scheduled', label: t('mail.scheduled', 'Scheduled'), Icon: CalendarClock }] : []),
    { id: 'sentitems', label: t('mail.sent', 'Sent'), Icon: Send },
    { id: 'snoozed', label: t('mail.snoozed', 'Snoozed'), Icon: Clock },
  ];
  const secondaryFolders = [
    { id: 'deleteditems', label: t('mail.trash', 'Trash'), Icon: Trash2 },
    { id: 'spam', label: t('mail.spam', 'Spam'), Icon: ShieldAlert },
  ];
  const row = ({ id, label, Icon }: typeof staticFolders[number]) => <button key={id}
    className={`mail-folder-btn${selectedFolder === id ? ' active' : ''}`} onClick={() => onSelectFolder(id)}>
    <Icon size={16} /><span className="mail-folder-btn__name">{label}</span>
    {(folderUnreadCounts[id] ?? 0) > 0 && <span className={`mail-folder-btn__badge${id === 'inbox' ? '' : ' mail-folder-btn__badge--muted'}`}>{folderUnreadCounts[id]}</span>}
  </button>;
  const treeRow = (node: FolderNode, archive = false) => <FolderTreeNode
    key={`${node.entry.accountId ?? ''}:${node.entry.folder_id}`} node={node} depth={0} archive={archive}
    unified={unified} selectedFolderAccountId={selectedFolderAccountId}
    selectedFolder={selectedFolder} onSelectFolder={onSelectFolder}
    expandedFolders={expandedFolders} onToggleExpand={handleToggleExpand} onManageFolders={onManageFolders} />;

  return (
    <nav className="mail-sidebar" ref={navRef} style={{
      '--mail-selected-account-color': unified ? undefined : selectedAccountColor ?? 'var(--primary)',
    } as CSSProperties}>
      <div className="mobile-drawer-content">
      <button className="mail-compose-btn" onClick={onCompose} aria-keyshortcuts="C">
        <span className="mail-compose-btn__main">
          <Pencil size={17} />
          {t('mail.compose', 'Nouveau message')}
          <kbd aria-hidden="true">C</kbd>
        </span>
      </button>

      <h3 className="mail-sidebar-title">{t('mail.sidebar.favorites')}</h3>
      {staticFolders.map(row)}
      {archives.map(node => treeRow(node, true))}
      <div className="mail-sidebar-secondary">{secondaryFolders.map(row)}</div>
      {(folders.length > 0 || onManageFolders) && <>
        <div className="mail-folders-header">
          <h3 className="mail-sidebar-title">
            <button type="button" className="mail-folders-header__toggle" aria-expanded={showFolders}
              aria-controls={folderListId} onClick={() => setShowFolders(value => !value)}>
              <ChevronRight size={14} aria-hidden="true" className={showFolders ? 'mail-sidebar-chevron-open' : ''} />
              <span>{t('mail.sidebar.folders')}</span>
            </button>
          </h3>
          {onManageFolders && <button type="button" className="mail-folder-action"
            aria-label={t('folderManager.create')} title={t('folderManager.create')}
            onClick={() => onManageFolders({ action: 'create' })}>
            <Plus size={16} aria-hidden="true" />
          </button>}
        </div>
        <div id={folderListId} hidden={!showFolders}>
          {buildFolderTree(folders).map(node => treeRow(node))}
        </div>
      </>}
      </div>
      <Link className="mobile-drawer-settings" to="/config">
        <Settings size={20} aria-hidden="true" />
        <span>{t('mail.settings')}</span>
      </Link>
    </nav>
  );
}
