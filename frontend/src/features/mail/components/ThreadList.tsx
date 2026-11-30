import { Fragment, forwardRef, useState, useEffect, useRef, useImperativeHandle } from 'react';
import { MailThread } from '../types';
import { ListFilter, RefreshCw, Search, SearchX, Inbox, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ThreadItem } from './ThreadItem';
import { Capacitor } from '@capacitor/core';

const PULL_TO_REFRESH_THRESHOLD = 64;
const PULL_TO_REFRESH_MAX_DISTANCE = 96;

export interface ThreadListProps {
  readonly threads: MailThread[];
  readonly loading: boolean;
  readonly loadingMore: boolean;
  readonly totalCount?: number;
  /** Complete unread-message count reported by the selected folder. */
  readonly unreadCount?: number;
  readonly scrollResetKey?: string;
  readonly hasMore?: boolean;
  /** Returns false when the request cannot be started yet (for example during a refresh). */
  readonly onLoadMore?: () => boolean | void;
  readonly onRefresh?: () => Promise<void> | void;
  readonly refreshing?: boolean;
  readonly selectedId: string | null;
  readonly snoozedMap: Record<string, string>;
  readonly isInSnoozedFolder: boolean;
  readonly isSentFolder?: boolean;
  readonly isInScheduledFolder?: boolean;
  readonly isInDraftsFolder?: boolean;
  readonly isSearchMode?: boolean;
  readonly draftConversationIds?: Set<string>;
  readonly archiveAction?: (thread: MailThread) => (() => void) | undefined;
  readonly snoozeAction?: (thread: MailThread) => (() => void) | undefined;
  readonly selectedAccountId?: string;
  readonly onSelect: (t: MailThread) => void;
  readonly onToggleRead: (t: MailThread) => void;
  readonly onDelete: (t: MailThread) => void;
  readonly selectedThreadIds: Set<string>;
  readonly onToggleSelect: (t: MailThread, range?: MailThread[]) => void;
  readonly onSelectAll: () => void;
  readonly onClearSelection: () => void;
  readonly filter: 'all' | 'unread';
  readonly onFilterChange: (filter: 'all' | 'unread') => void;
  readonly provider?: import('../providers/MailProvider').MailProvider | null;
  readonly resolveProvider?: (thread: MailThread) => import('../providers/MailProvider').MailProvider | null;
}

export const ThreadList = forwardRef<HTMLDivElement, ThreadListProps>(
  (
    {
      threads,
      loading,
      loadingMore,
      totalCount,
      unreadCount,
      scrollResetKey,
      hasMore = false,
      onLoadMore,
      onRefresh,
      refreshing = false,
      selectedId,
      snoozedMap,
      isInSnoozedFolder,
      isSentFolder = false,
      isInScheduledFolder = false,
      isInDraftsFolder = false,
      isSearchMode = false,
      draftConversationIds,
      archiveAction, snoozeAction, selectedAccountId,
      onSelect,
      onToggleRead,
      onDelete,
      selectedThreadIds,
      onToggleSelect,
      onSelectAll,
      onClearSelection,
      filter,
      onFilterChange,
      provider,
      resolveProvider,
    },
    ref
  ) => {
    const { t } = useTranslation();
    const lastCheckedIdRef = useRef<string | null>(null);
    const suppressReleaseClick = useRef(false);
    const threadVersionsRef = useRef<Map<string, string> | null>(null);
    const arrivalTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
    const [arrivingIds, setArrivingIds] = useState<Set<string>>(new Set());

    useEffect(() => {
      if (selectedThreadIds.size === 0) lastCheckedIdRef.current = null;
    }, [selectedThreadIds.size]);
    useEffect(() => {
      threadVersionsRef.current = null;
      setArrivingIds(new Set());
    }, [scrollResetKey]);
    useEffect(() => () => {
      if (arrivalTimerRef.current) clearTimeout(arrivalTimerRef.current);
    }, []);
    useEffect(() => {
      if (loading) return;
      const next = new Map(threads.map(thread => [thread.conversation_id, thread.last_delivery_time]));
      const previous = threadVersionsRef.current;
      threadVersionsRef.current = next;
      if (!previous) return;
      const latestDelivery = Math.max(0, ...[...previous.values()].map(version => Date.parse(version) || 0));
      const arriving = new Set([...next].filter(([id, version]) =>
        Date.parse(version) > (previous.has(id) ? Date.parse(previous.get(id)!) || 0 : latestDelivery)
      ).map(([id]) => id));
      if (arriving.size === 0) return;
      setArrivingIds(arriving);
      if (arrivalTimerRef.current) clearTimeout(arrivalTimerRef.current);
      arrivalTimerRef.current = setTimeout(() => setArrivingIds(new Set()), 900);
    }, [loading, threads]);
    const [filterOpen, setFilterOpen] = useState(false);
    const containerRef = useRef<HTMLDivElement>(null);
    const loadMoreSentinelRef = useRef<HTMLDivElement>(null);
    const loadMoreRequestedRef = useRef(false);
    const loadedThreadCountRef = useRef(threads.length);
    const touchStartYRef = useRef<number | null>(null);
    const pullDistanceRef = useRef(0);
    const [pullDistance, setPullDistance] = useState(0);

    useImperativeHandle(ref, () => containerRef.current!);

    // Folder counters cover every page, including conversations not loaded yet.
    const needsUnreadPage = !isSearchMode && filter === 'unread' && unreadCount !== undefined
      && threads.reduce((total, thread) => total + thread.unread_count, 0) < unreadCount;

    useEffect(() => {
      if (containerRef.current) containerRef.current.scrollTop = 0;
      loadMoreRequestedRef.current = false;
      loadedThreadCountRef.current = threads.length;
    }, [scrollResetKey]);

    useEffect(() => {
      const container = containerRef.current;
      if (!container || !onLoadMore) return;

      if (!loadingMore) loadMoreRequestedRef.current = false;
      // Keep the loaded list filled when deletions or moves remove rows,
      // even when the user is still above the scroll pagination threshold.
      loadedThreadCountRef.current = Math.max(loadedThreadCountRef.current, threads.length);

      const handleScroll = () => {
        if (!hasMore || loading || loadingMore || loadMoreRequestedRef.current) return;
        const { scrollTop, scrollHeight, clientHeight } = container;
        if (needsUnreadPage || threads.length < loadedThreadCountRef.current || scrollHeight - scrollTop - clientHeight < 200) {
          loadMoreRequestedRef.current = true;
          const accepted = onLoadMore();
          // A background refresh can temporarily prevent pagination. Do not
          // leave the scroll guard latched when no load-more request started.
          if (accepted === false) loadMoreRequestedRef.current = false;
        }
      };

      container.addEventListener('scroll', handleScroll, { passive: true });
      // Also re-evaluate when fetching/availability changes while the viewport
      // is already at the bottom and therefore emits no new scroll event.
      handleScroll();
      return () => container.removeEventListener('scroll', handleScroll);
    }, [onLoadMore, hasMore, loading, loadingMore, threads.length, needsUnreadPage]);

    useEffect(() => {
      const container = containerRef.current;
      const sentinel = loadMoreSentinelRef.current;
      if (!container || !sentinel || !onLoadMore || !hasMore) return;

      const observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)
          || loadingMore
          || loadMoreRequestedRef.current) return;
        loadMoreRequestedRef.current = true;
        const accepted = onLoadMore();
        if (accepted === false) loadMoreRequestedRef.current = false;
      }, { root: container, rootMargin: '0px 0px 200px 0px' });

      observer.observe(sentinel);
      return () => observer.disconnect();
    }, [hasMore, loadingMore, onLoadMore, scrollResetKey, threads.length]);

    useEffect(() => {
      const container = containerRef.current;
      const isMobileLayout = globalThis.matchMedia?.('(max-width: 700px)').matches ?? false;
      if (!container || !onRefresh || (Capacitor.getPlatform() !== 'android' && !isMobileLayout)) return;

      const handleTouchStart = (event: TouchEvent) => {
        if (refreshing || container.scrollTop > 0 || event.touches.length !== 1) {
          touchStartYRef.current = null;
          return;
        }
        touchStartYRef.current = event.touches[0].clientY;
      };

      const handleTouchMove = (event: TouchEvent) => {
        if (touchStartYRef.current === null || event.touches.length !== 1) return;
        const delta = event.touches[0].clientY - touchStartYRef.current;
        if (delta <= 0 || container.scrollTop > 0) {
          pullDistanceRef.current = 0;
          setPullDistance(0);
          return;
        }
        event.preventDefault();
        const nextDistance = Math.min(PULL_TO_REFRESH_MAX_DISTANCE, delta * 0.5);
        pullDistanceRef.current = nextDistance;
        setPullDistance(nextDistance);
      };

      const resetPull = () => {
        touchStartYRef.current = null;
        pullDistanceRef.current = 0;
        setPullDistance(0);
      };

      const finishPull = () => {
        const shouldRefresh = pullDistanceRef.current >= PULL_TO_REFRESH_THRESHOLD && !refreshing;
        resetPull();
        if (shouldRefresh) void onRefresh();
      };

      container.addEventListener('touchstart', handleTouchStart, { passive: true });
      container.addEventListener('touchmove', handleTouchMove, { passive: false });
      container.addEventListener('touchend', finishPull);
      container.addEventListener('touchcancel', resetPull);
      return () => {
        container.removeEventListener('touchstart', handleTouchStart);
        container.removeEventListener('touchmove', handleTouchMove);
        container.removeEventListener('touchend', finishPull);
        container.removeEventListener('touchcancel', resetPull);
      };
    }, [onRefresh, refreshing]);

    // Android already animates the refresh action in the app header. Keep the
    // pull affordance while the finger is down, then reclaim its vertical space
    // as soon as the refresh starts.
    const showPersistentRefreshIndicator = refreshing && Capacitor.getPlatform() !== 'android';
    const pullIndicator = ((pullDistance > 0 && !refreshing) || showPersistentRefreshIndicator) && (
      <div
        className={'mail-pull-to-refresh' + (refreshing ? ' mail-pull-to-refresh--refreshing' : '')}
        style={{ height: refreshing ? 42 : pullDistance }}
        aria-hidden="true"
      >
        <RefreshCw
          size={20}
          className={refreshing ? 'spin' : ''}
          style={{ transform: refreshing ? undefined : 'rotate(' + Math.min(180, pullDistance * 2.8) + 'deg)' }}
        />
      </div>
    );

    useEffect(() => {
      const el = containerRef.current;
      if (!el) return;
      let timer: ReturnType<typeof setTimeout>;
      const onScroll = () => {
        el.style.setProperty('scrollbar-color', 'color-mix(in srgb, var(--text-muted) 55%, transparent) transparent');
        clearTimeout(timer);
        timer = setTimeout(() => el.style.setProperty('scrollbar-color', 'transparent transparent'), 1000);
      };
      el.addEventListener('scroll', onScroll, { passive: true });
      return () => { el.removeEventListener('scroll', onScroll); clearTimeout(timer); };
    }, [loading]); // re-run quand loading passe à false pour que le ref soit attaché

    const allSelected = threads.length > 0 && selectedThreadIds.size === threads.length;

    const handleToolbarCheckbox = () => {
      if (allSelected) {
        onClearSelection();
      } else {
        onSelectAll();
      }
    };

    const visibleThreads = (!isSearchMode && filter === 'unread')
      ? threads.filter(t => t.unread_count > 0)
      : threads;
    const today = new Date();
    today.setHours(0, 0, 0, 0);
    const monday = new Date(today);
    monday.setDate(today.getDate() - (today.getDay() + 6) % 7);
    const showPeriods = !isSearchMode && !isInScheduledFolder && !isInSnoozedFolder;
    const periods = showPeriods ? visibleThreads.map(thread => {
      const received = Date.parse(thread.last_delivery_time);
      if (received >= today.getTime()) return 'mail.period.today';
      return received >= monday.getTime() ? 'mail.period.week' : 'mail.period.older';
    }) : [];

    const toolbar = (
      <div className={`mail-thread-toolbar${isSearchMode || filter === 'unread' ? ' mail-thread-toolbar--filtered' : ''}`}>
        <input
          type="checkbox"
          className="mail-thread-toolbar__checkbox"
          checked={allSelected}
          onChange={handleToolbarCheckbox}
          aria-label={t('mail.selectAll', 'Select all')}
        />
        {isSearchMode ? (
          <span className="mail-thread-toolbar__search-count" role="status">
            <Search size={16} aria-hidden="true" />
            {t('mail.search.resultsHeading')}
            {!loading && <span className="mail-thread-toolbar__count">{threads.length}</span>}
          </span>
        ) : (
          <div className="mail-actions-dropdown">
            <button
              className="btn-icon--labeled mail-thread-toolbar__filter-btn"
              aria-expanded={filterOpen}
              onClick={() => setFilterOpen(o => !o)}
            >
              {filter === 'unread' && <ListFilter size={16} aria-hidden="true" />}
              {filter === 'unread' ? t('mail.filterUnreadOnly') : t('mail.filterAll', 'All mail')}
              <svg width="10" height="10" viewBox="0 0 10 10" fill="none" style={{ opacity: 0.5 }}>
                <path d="M2 3.5L5 6.5L8 3.5" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round"/>
              </svg>
            </button>
            {filterOpen && (
              <>
                <button type="button" aria-label={t('common.close')} className="mail-thread-toolbar__overlay" onClick={() => setFilterOpen(false)} />
                <div className="mail-actions-menu">
                  <button
                    className={`mail-actions-menu__item${filter === 'all' ? ' mail-actions-menu__item--active' : ''}`}
                    onClick={() => { onFilterChange('all'); setFilterOpen(false); }}
                  >
                    {t('mail.filterAll', 'All mail')}
                  </button>
                  <button
                    className={`mail-actions-menu__item${filter === 'unread' ? ' mail-actions-menu__item--active' : ''}`}
                    onClick={() => { onFilterChange('unread'); setFilterOpen(false); }}
                  >
                    {t('mail.filterUnread', 'Unread')}
                  </button>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    );

    if (loading) {
      return (
        <div className="mail-thread-list-wrapper">
          {toolbar}
          <div className="mail-thread-list mail-thread-list--loading">
            {Array.from({ length: 12 }, (_, index) => (
              <div className="mail-thread-item mail-thread-list-skeleton" key={index} aria-hidden="true">
                <span className="mail-thread-list-skeleton__avatar" />
                <span className="mail-thread-list-skeleton__content">
                  <span className="mail-thread-list-skeleton__top">
                    <span className="mail-thread-list-skeleton__sender" />
                    <span className="mail-thread-list-skeleton__date" />
                  </span>
                  <span className="mail-thread-list-skeleton__subject" />
                  <span className="mail-thread-list-skeleton__preview" />
                </span>
              </div>
            ))}
          </div>
        </div>
      );
    }

    const countFooter = !isSearchMode && (
      <footer className="mail-thread-list__count-chip">
        <span>{totalCount === undefined || filter === 'unread'
          ? visibleThreads.length
          : `${visibleThreads.length} / ${Math.max(visibleThreads.length, totalCount)}`} {t('mail.conversations')}</span>
      </footer>
    );
    if (visibleThreads.length === 0) {
      return (
        <div className="mail-thread-list-wrapper">
          {toolbar}
          <div className="mail-thread-list" ref={containerRef}>
            {pullIndicator}
            <div className="mail-thread-list--empty">
              {isSearchMode
                ? <SearchX size={40} strokeWidth={1} style={{ opacity: 0.25 }} />
                : <Inbox size={40} strokeWidth={1} style={{ opacity: 0.25 }} />}
              <p style={{ opacity: 0.4 }}>
                {isSearchMode
                  ? t('mail.search.noResults', 'No results')
                  : t('mail.empty', 'No messages')}
              </p>
            </div>
          </div>
          {countFooter}
        </div>
      );
    }

    return (
      <div className="mail-thread-list-wrapper">
        {toolbar}
        <div className={`mail-thread-list${selectedThreadIds.size ? ' mail-thread-list--selecting' : ''}`} ref={containerRef}
          onPointerDownCapture={() => { suppressReleaseClick.current = false; }}
          onClickCapture={event => {
            // Showing the selection header can shift a different row under the finger.
            if (!suppressReleaseClick.current || event.detail === 0) return;
            suppressReleaseClick.current = false;
            event.preventDefault();
            event.stopPropagation();
          }}>
          {pullIndicator}
          {selectedThreadIds.size > 0 && (
            <div className="mail-mobile-selection-header">
              <strong>{selectedThreadIds.size} sélectionnée{selectedThreadIds.size > 1 ? "s" : ""}</strong>
              <button type="button" onClick={onClearSelection} aria-label={t("mail.selection.clear", "Clear selection")}>
                <X size={24} />
              </button>
            </div>
          )}
          {visibleThreads.map((thread, index) => (
            <Fragment key={(thread.accountId ?? '') + '_' + thread.conversation_id}>
            {periods[index] && periods[index] !== periods[index - 1] && (
              <h3 className="mail-thread-period">{t(periods[index])}</h3>
            )}
            <ThreadItem
              thread={thread}
              isSelected={thread.conversation_id === selectedId && (!selectedAccountId || !thread.accountId || thread.accountId === selectedAccountId)}
              isChecked={selectedThreadIds.has(thread.conversation_id)}
              selectionActive={selectedThreadIds.size > 0}
              onLongPress={() => { suppressReleaseClick.current = true; }}
              snoozeUntil={thread.snoozed_until ?? snoozedMap[thread.conversation_id]}
              isInSnoozedFolder={isInSnoozedFolder}
              isSentFolder={isSentFolder}
              isInScheduledFolder={isInScheduledFolder}
              isInDraftsFolder={isInDraftsFolder}
              hasDraft={draftConversationIds?.has(thread.conversation_id) ?? false}
              onArchive={archiveAction?.(thread)}
              onSnooze={snoozeAction?.(thread)}
              provider={resolveProvider?.(thread) ?? provider}
              animateArrival={arrivingIds.has(thread.conversation_id)}
              onSelect={onSelect}
              onToggleRead={onToggleRead}
              onDelete={onDelete}
              onToggleCheck={(clickedThread, shiftKey) => {
                const anchorIndex = lastCheckedIdRef.current
                  ? visibleThreads.findIndex(t => t.conversation_id === lastCheckedIdRef.current)
                  : -1;
                const clickedIndex = visibleThreads.findIndex(t => t.conversation_id === clickedThread.conversation_id);

                if (shiftKey && anchorIndex >= 0 && clickedIndex >= 0) {
                  const start = Math.min(anchorIndex, clickedIndex);
                  const end = Math.max(anchorIndex, clickedIndex);
                  onToggleSelect(clickedThread, visibleThreads.slice(start, end + 1));
                  lastCheckedIdRef.current = clickedThread.conversation_id;
                  return;
                }

                onToggleSelect(clickedThread);
                if (!selectedThreadIds.has(clickedThread.conversation_id)) {
                  lastCheckedIdRef.current = clickedThread.conversation_id;
                }
              }}
            />
            </Fragment>
          ))}
          {loadingMore && (
            <div style={{ display: 'flex', justifyContent: 'center', padding: '12px', opacity: 0.5 }}>
              <RefreshCw size={18} className="spin" />
            </div>
          )}
          {hasMore && <div ref={loadMoreSentinelRef} className="mail-thread-list__load-more-sentinel" aria-hidden="true" />}
        </div>
        {countFooter}
      </div>
    );
  }
);
ThreadList.displayName = 'ThreadList';
