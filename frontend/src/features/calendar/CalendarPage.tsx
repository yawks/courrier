import { eventMarkers } from './utils/eventOptions';
import '@toast-ui/calendar/dist/toastui-calendar.min.css';

import { CalendarEvent } from '../../shared/types';
import { type CSSProperties, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';

import AppHeader, { EventVisibilityStatus } from './components/AppHeader';
import Calendar from '@toast-ui/react-calendar';
import SearchModal from './components/SearchModal';
import CalendarStats from './components/CalendarStats';
import SearchResultsView from './components/SearchResultsView';
import CreateEventModal from './components/CreateEventModal';
import EventModal from './components/EventModal';
import CalDavTaskEditModal from './components/CalDavTaskEditModal';
import { canEditCalDavTask } from './utils/caldavTaskApi';
import RecurringChoiceModal from './components/RecurringChoiceModal';
import Sidebar from './components/Sidebar';
import { useCalendarLogic } from './hooks/useCalendarLogic';
import { UNTAGGED_HIGHLIGHT, formatDateLabel, CALENDAR_THEME, toTUIEvents, escapeCalendarText, getViewRange, formatTime } from './utils/calendarUtils';

import { isCalendarWritable, visibleSharedAttendees } from './utils/sharedCalendars';

import EventCreationStatus from './components/EventCreationStatus';
import { useCalendarSources } from './hooks/useCalendarSources';
import { CalendarSourcesSidebar } from './components/CalendarSourcesSidebar';

export default function CalendarPage() {
  const { t } = useTranslation();
  const [isMobile, setIsMobile] = useState(() => globalThis.matchMedia?.('(max-width: 700px)').matches ?? false);
  const [mobileSidebarOpen, setMobileSidebarOpen] = useState(false);
  const [searchOpen, setSearchOpen] = useState(false);
  const [statsOpen, setStatsOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<CalendarEvent | null>(null);
  const [highlightingTag, setHighlightingTag] = useState<string | null>(null);
  const highlightBusy = useRef(false);
  const [highlight, setHighlight] = useState<{ scope: string; tagId: string } | null>(null);
  const [searchQuery, setSearchQuery] = useState<string | null>(null);
  const [calendarTransition, setCalendarTransition] = useState<'previous' | 'next' | null>(null);
  const swipeStartRef = useRef<{ x: number; y: number } | null>(null);
  const [visibleEventStatuses, setVisibleEventStatuses] = useState<Set<EventVisibilityStatus>>(
    () => new Set(['accepted', 'tentative', 'pending', 'declined', 'cancelled'])
  );

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'k' && (e.metaKey || e.ctrlKey)) {
        e.preventDefault();
        setSearchOpen((prev) => !prev);
      }
    };
    globalThis.addEventListener('keydown', handleKeyDown);
    return () => globalThis.removeEventListener('keydown', handleKeyDown);
  }, []);

  useEffect(() => {
    const closeOnBrowserBack = () => setMobileSidebarOpen(false);
    globalThis.addEventListener('popstate', closeOnBrowserBack);
    return () => globalThis.removeEventListener('popstate', closeOnBrowserBack);
  }, []);

  const toggleSidebar = () => {
    if (!isMobile) {
      handleCollapseToggle();
      return;
    }
    if (mobileSidebarOpen) {
      if (globalThis.history.state?.calendarSidebar) globalThis.history.back();
      else setMobileSidebarOpen(false);
      return;
    }
    globalThis.history.pushState({ ...globalThis.history.state, calendarSidebar: true }, '');
    setMobileSidebarOpen(true);
  };

  const closeMobileSidebar = () => {
    if (globalThis.history.state?.calendarSidebar) globalThis.history.back();
    else setMobileSidebarOpen(false);
  };

  const {
    calendarRef,
    view,
    currentDate,
    selectedEvent,
    setSelectedEvent,
    sidebarCollapsed,
    sidebarWidth,
    handleCollapseToggle,
    handleResizeStart,
    calendars,
    toggleCalendar,
    updateCalendar,
    reorderCalendars,
    groups,
    addGroup,
    removeGroup,
    updateGroup,
    tags,
    eventTags,
    addTag,
    removeTag,
    updateTag,
    events,
    loading,
    errors,
    refresh,
    theme,
    createModalState,
    setCreateModalState,
    editEvent,
    setEditEvent,
    handlePrev,
    handleNext,
    handleToday,
    getValidToken,
    getExchangeRefreshToken,
    getExchangeToken,
    handleNavigateToDate,
    handleViewChange,
    handleSaveEvent,
    eventCreations,
    dismissEventCreation,
    retryEventCreation,
    recheckEventCreation,
    loadEventRecurrence,
    handleRsvp,
    handleDeleteEvent,
    handleCancelEvent,
    handleStartEdit,
    handleBeforeUpdateEvent,
    isEventEditable,
    isExchangeOrganizer,
    showRecurringModal,
    handleRecurringModalChoice,
  } = useCalendarLogic();

  useEffect(() => {
    const media = globalThis.matchMedia('(max-width: 700px)');
    const update = () => setIsMobile(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  const [selectedSourceId, setSelectedSourceId] = useState<string>(
    () => localStorage.getItem('courrier:calendar-selected-source') || 'all'
  );
  const handleSelectSource = (id: string) => {
    setSelectedSourceId(id);
    localStorage.setItem('courrier:calendar-selected-source', id);
  };
  const calendarSources = useCalendarSources(calendars);
  const selectedSource = calendarSources.find((s) => s.id === selectedSourceId);
  const displayedCalendars = useMemo(() => {
    if (selectedSourceId === 'all' || !selectedSource) return calendars;
    return calendars.filter(selectedSource.matches);
  }, [calendars, selectedSourceId, selectedSource]);

  const visibleEvents = useMemo(() => events.filter((event) => {
    if (!displayedCalendars.some((calendar) => calendar.id === event.calendarId && calendar.visible)) return false;
    let status: EventVisibilityStatus = 'accepted';
    if (event.isCancelled) status = 'cancelled';
    else if (event.isDeclined || event.selfRsvpStatus === 'DECLINED') status = 'declined';
    else if (event.selfRsvpStatus === 'TENTATIVE') status = 'tentative';
    else if (event.isUnaccepted || event.selfRsvpStatus === 'NEEDS-ACTION' || event.selfRsvpStatus === 'DELEGATED') status = 'pending';
    return visibleEventStatuses.has(status);
  }), [events, displayedCalendars, visibleEventStatuses]);
  const eventsRef = useRef(events);
  eventsRef.current = events;

  const handleClickCalendarEvent = useCallback(({ event }: any) => {
    const rawEvent = event.raw as CalendarEvent | undefined;
    const selected = rawEvent?.id
      ? rawEvent
      : eventsRef.current.find((candidate) => candidate.id === event.id);
    if (!selected) return;
    // Toast UI emits through its own event bus. Flush this external update so
    // Android WebView does not defer opening the dialog until the next tap.
    flushSync(() => setSelectedEvent(selected));
  }, [setSelectedEvent]);

  const handleToggleEventStatus = (status: EventVisibilityStatus) => {
    setVisibleEventStatuses((current) => {
      const next = new Set(current);
      if (next.has(status)) next.delete(status);
      else next.add(status);
      return next;
    });
  };

  const viewRange = useMemo(() => getViewRange(currentDate, view), [currentDate, view]);
  const scope = `${view}:${viewRange.start.getTime()}`;
  const highlightedTagId = highlight?.scope === scope ? highlight.tagId : null;
  const activeHighlightedTagId = (highlightedTagId === UNTAGGED_HIGHLIGHT || tags.some(tag => tag.id === highlightedTagId)) ? highlightedTagId : null;
  const handleHighlightTag = useCallback(async (tagId: string | null) => {
    if (highlightBusy.current) return;
    highlightBusy.current = true;
    flushSync(() => setHighlightingTag(tagId));
    const nextFrame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    try {
      // Let the busy indicator paint before Toast UI updates all visible events.
      await nextFrame();
      await nextFrame();
      flushSync(() => setHighlight(current =>
        !tagId || (current?.scope === scope && current.tagId === tagId) ? null : { scope, tagId }
      ));
      await nextFrame();
    } finally {
      highlightBusy.current = false;
      setHighlightingTag(null);
    }
  }, [scope]);
  const tuiEvents = useMemo(() =>
    toTUIEvents(visibleEvents, displayedCalendars, theme === 'dark', tags, eventTags, activeHighlightedTagId, viewRange),
    [visibleEvents, displayedCalendars, theme, tags, eventTags, activeHighlightedTagId, viewRange]
  );

  const tuiCalendars = useMemo(() => displayedCalendars
    .filter((c) => c.visible)
    .map((c) => ({
      id: c.id,
      name: c.name,
      color: '#fff',
      backgroundColor: c.color,
      dragBackgroundColor: c.color,
      borderColor: c.color,
    })), [displayedCalendars]);

  useEffect(() => {
    if (searchQuery !== null) return;
    calendarRef.current?.getInstance()?.setDate(currentDate);
  }, [searchQuery]);

  type TuiEventStyle = { backgroundColor: string; color: string; borderColor: string; customStyle: Record<string, string>; state: string; title: string; markers: string };
  const prevTuiStylesRef = useRef<Map<string, TuiEventStyle>>(new Map());
  useEffect(() => {
    const inst = calendarRef.current?.getInstance() as any;
    if (!inst?.updateEvent) return;
    const prevMap = prevTuiStylesRef.current;
    tuiEvents.forEach((ev) => {
      const prev = prevMap.get(ev.id);
      if (!prev) return;
      if (
        prev.backgroundColor !== ev.backgroundColor ||
        prev.color !== ev.color ||
        prev.state !== ev.state ||
        prev.title !== ev.title ||
        prev.markers !== eventMarkers(ev.raw) ||
        JSON.stringify(prev.customStyle) !== JSON.stringify(ev.customStyle)
      ) {
        inst.updateEvent(ev.id, ev.calendarId, {
          backgroundColor: ev.backgroundColor,
          color: ev.color,
          borderColor: ev.borderColor,
          customStyle: ev.customStyle,
          state: ev.state,
          title: ev.title,
          raw: ev.raw,
        });
      }
    });
    const newMap = new Map<string, TuiEventStyle>();
    tuiEvents.forEach((ev) => newMap.set(ev.id, {
      backgroundColor: ev.backgroundColor,
      color: ev.color,
      borderColor: ev.borderColor,
      customStyle: ev.customStyle,
      state: ev.state,
      title: ev.title,
      markers: eventMarkers(ev.raw),
    }));
    prevTuiStylesRef.current = newMap;
  }, [tuiEvents]);

  // Initial vertical position of the time grid: one hour before the earliest
  // timed event of the range, or 08:00. Keyed by value, not by the events
  // array identity, so re-renders and background syncs never move the grid
  // while the user is scrolling it.
  const autoScrollMinutes = useMemo(() => {
    if (view === 'month' || searchQuery !== null) return null;
    let earliest: number | null = null;
    for (const ev of visibleEvents) {
      if (ev.isAllday) continue;
      const start = new Date(ev.start).getTime();
      if (start < viewRange.start.getTime() || start > viewRange.end.getTime()) continue;
      if (earliest === null || start < earliest) earliest = start;
    }
    if (earliest === null) return 8 * 60;
    const d = new Date(earliest);
    return Math.max(0, d.getHours() * 60 + d.getMinutes() - 60);
  }, [visibleEvents, view, viewRange, searchQuery]);

  useEffect(() => {
    if (autoScrollMinutes === null) return;
    const timer = setTimeout(() => {
      const scrollPanel = document.querySelector('.toastui-calendar-panel.toastui-calendar-time') as HTMLElement | null;
      if (!scrollPanel) return;
      scrollPanel.scrollTop = (autoScrollMinutes / (24 * 60)) * scrollPanel.scrollHeight;
    }, 100);
    return () => clearTimeout(timer);
  }, [autoScrollMinutes, view, viewRange, isMobile]);

  const isWorkweek = view === 'workweek';
  const tuiView = isWorkweek ? 'week' : view;
  const writableCalendars = useMemo(() => calendars.filter(
    isCalendarWritable
  ), [calendars]);

  const handleCalendarTouchStart = (event: React.TouchEvent<HTMLDivElement>) => {
    if (!isMobile || event.touches.length !== 1) return;
    swipeStartRef.current = { x: event.touches[0].clientX, y: event.touches[0].clientY };
  };

  const navigateCalendar = (direction: 'previous' | 'next') => {
    if (direction === 'next') handleNext();
    else handlePrev();
    setCalendarTransition(direction);
  };

  const handleCalendarTouchEnd = (event: React.TouchEvent<HTMLDivElement>) => {
    const start = swipeStartRef.current;
    swipeStartRef.current = null;
    if (!isMobile || !start || event.changedTouches.length !== 1) return;
    const deltaX = event.changedTouches[0].clientX - start.x;
    const deltaY = event.changedTouches[0].clientY - start.y;
    if (Math.abs(deltaX) < 12 && Math.abs(deltaY) < 12) {
      const touch = event.changedTouches[0];
      const pointTarget = document.elementFromPoint(touch.clientX, touch.clientY);
      const pathTarget = event.nativeEvent.composedPath().find((node): node is Element => node instanceof Element);
      const eventElement = pointTarget?.closest<HTMLElement>('[data-event-id][data-calendar-id]')
        ?? pathTarget?.closest<HTMLElement>('[data-event-id][data-calendar-id]')
        ?? (event.target as Element).closest<HTMLElement>('[data-event-id][data-calendar-id]');
      if (eventElement) {
        const eventId = eventElement.dataset.eventId;
        const calendarId = eventElement.dataset.calendarId;
        const selected = eventsRef.current.find((candidate) =>
          candidate.id === eventId && candidate.calendarId === calendarId
        ) ?? eventsRef.current.find((candidate) => candidate.id === eventId);
        if (selected) flushSync(() => setSelectedEvent(selected));
      }
      return;
    }
    if (Math.abs(deltaX) < 60 || Math.abs(deltaX) < Math.abs(deltaY) * 1.25) return;
    navigateCalendar(deltaX < 0 ? 'next' : 'previous');
  };

  return (
    <div className={`app calendar-app${sidebarCollapsed ? ' calendar-app--sidebar-collapsed' : ''} ${theme === 'dark' ? 'dark-theme' : ''}`}
      style={{ '--calendar-sidebar-width': `${sidebarWidth}px` } as CSSProperties}>
      <div className="calendar-layout">
        <CalendarSourcesSidebar
          sources={calendarSources}
          selectedSourceId={selectedSourceId}
          onSelectSource={handleSelectSource}
          loading={loading}
          onRefresh={refresh}
        />
        <div className="calendar-main-pane">
          <AppHeader
            view={view}
            onViewChange={handleViewChange}
            onPrev={() => navigateCalendar('previous')}
            onNext={() => navigateCalendar('next')}
            onToday={handleToday}
            onRefresh={refresh}
            dateLabel={formatDateLabel(currentDate, view)}
            loading={loading}
            onToggleSidebar={toggleSidebar}
            onSearch={() => setSearchOpen(true)}
            onStats={() => setStatsOpen(true)}
            visibleEventStatuses={visibleEventStatuses}
            onToggleEventStatus={handleToggleEventStatus}
          />

          {statsOpen && <CalendarStats date={currentDate} events={events} calendars={displayedCalendars} groups={groups} tags={tags} eventTags={eventTags} onClose={() => setStatsOpen(false)} />}
          <EventCreationStatus operations={eventCreations} onDismiss={dismissEventCreation} onRetry={retryEventCreation} onRecheck={recheckEventCreation} />
          <div className="app-body">
            {isMobile && mobileSidebarOpen && (
              <button
                type="button"
                className="calendar-sidebar-backdrop"
                aria-label={t('event.close')}
                onClick={closeMobileSidebar}
              />
            )}
            {(isMobile ? mobileSidebarOpen : !sidebarCollapsed) && (
              <>
              <Sidebar
                calendars={displayedCalendars}
                calendarSources={calendarSources}
                selectedSourceId={selectedSourceId}
                onSelectSource={(id) => {
                  handleSelectSource(id);
                  if (isMobile) closeMobileSidebar();
                }}
                groups={groups}
                tags={tags}
                onToggle={toggleCalendar}
                onUpdate={updateCalendar}
                onReorderCalendars={reorderCalendars}
                onAddGroup={addGroup}
                onUpdateGroup={updateGroup}
                onRemoveGroup={removeGroup}
                onAddTag={addTag}
                onUpdateTag={updateTag}
                onRemoveTag={removeTag}
                events={events}
                eventTags={eventTags}
                highlightingTag={highlightingTag}
                highlightedTagId={activeHighlightedTagId}
                onHighlightTag={handleHighlightTag}
                viewRange={viewRange}
                loading={loading}
                errors={errors}
                width={sidebarWidth}
                currentDate={currentDate}
                onNavigateToDate={(date) => {
                  handleNavigateToDate(date);
                  if (isMobile) closeMobileSidebar();
                }}
              />
          {isMobile && (
            <button
              type="button"
              className="calendar-mobile-sidebar-close"
              aria-label={t('event.close')}
              onClick={closeMobileSidebar}
            >
              <X size={22} />
            </button>
          )}
          </>
        )}
        {!isMobile && !sidebarCollapsed && (
          <button
            type="button"
            className="sidebar-resize-handle"
            aria-label={t('header.resizeSidebar')}
            onMouseDown={handleResizeStart}
          />
        )}

        <div
          className={`calendar-container${calendarTransition ? ` calendar-container--${calendarTransition}` : ''}`}
          onTouchStartCapture={handleCalendarTouchStart}
          onTouchEndCapture={handleCalendarTouchEnd}
          onAnimationEnd={(event) => {
            if (event.animationName.startsWith('calendar-period-enter-')) setCalendarTransition(null);
          }}
        >
          {searchQuery === null ? <Calendar
            ref={calendarRef as any}
            height="100%"
            view={tuiView}
            calendars={tuiCalendars}
            events={tuiEvents}
            theme={CALENDAR_THEME}
            onClickEvent={handleClickCalendarEvent}
            onSelectDateTime={({ start, end }: any) => {
               const toISO = (d: unknown) => {
                if (d instanceof Date) return d.toISOString();
                if (d && typeof (d as any).toDate === 'function') return (d as any).toDate().toISOString();
                return String(d);
              };
              setCreateModalState({ start: toISO(start), end: toISO(end) });
            }}
            onBeforeUpdateEvent={handleBeforeUpdateEvent}
             template={{
              time: (event: any) => {
                const start = formatTime(event.start);
                const end = formatTime(event.end);
                const timeLabel = start && end ? `de ${start} à ${end}` : '';
                const tagColor = event.raw?.tagColor;
                const isDeclined = event.raw?.isDeclined || event.raw?.isCancelled;
                const dot = tagColor
                  ? `<span class="calendar-event-content__tag" style="background:${tagColor}"></span>`
                  : '';
                return `<div class="calendar-event-content calendar-event-content--time${tagColor ? ' calendar-event-content--tagged' : ''}">
                  <div class="calendar-event-content__title${isDeclined ? ' calendar-event-content__title--declined' : ''}">${eventMarkers(event.raw ?? {})} ${escapeCalendarText(String(event.title))}</div>
                  ${timeLabel ? `<div class="calendar-event-content__time">${timeLabel}</div>` : ''}
                  ${dot}
                </div>`;
              },
              allday: (event: any) => {
                const tagColor = event.raw?.tagColor;
                const isDeclined = event.raw?.isDeclined || event.raw?.isCancelled;
                const dot = tagColor
                  ? `<span class="calendar-event-content__tag calendar-event-content__tag--allday" style="background:${tagColor}"></span>`
                  : '';
                return `<div class="calendar-event-content calendar-event-content--allday">
                  <span class="calendar-event-content__title${isDeclined ? ' calendar-event-content__title--declined' : ''}">${eventMarkers(event.raw ?? {})} ${escapeCalendarText(String(event.title))}</span>${dot}
                </div>`;
              },
            }}
            week={{
              startDayOfWeek: 1,
              workweek: isWorkweek,
              taskView: false,
              eventView: ['allday', 'time'],
              hourStart: 0,
              hourEnd: 24,
            }}
            month={{ startDayOfWeek: 1, visibleEventCount: isMobile ? 4 : undefined }}
          /> : (
            <SearchResultsView
              query={searchQuery}
              events={visibleEvents}
              calendars={calendars}
              onClose={() => setSearchQuery(null)}
              onEventClick={(ev) => { setSearchQuery(null); setSelectedEvent(ev); }}
            />
          )}
        </div>
      </div>
      </div>
      </div>

      {selectedEvent && (
        <EventModal
          onEditTask={canEditCalDavTask(selectedEvent, calendars.find(cal => cal.id === selectedEvent.calendarId)) ? () => { setEditingTask(selectedEvent); setSelectedEvent(null); } : undefined}
          readOnly={selectedEvent.readOnly}
          event={selectedEvent}
          calendar={calendars.find(c => c.id === selectedEvent.calendarId) || null}
          onClose={() => setSelectedEvent(null)}
          onEdit={
            isEventEditable(selectedEvent)
              ? () => { void handleStartEdit(selectedEvent); }
              : undefined
          }
          onDelete={isCalendarWritable(calendars.find(cal => cal.id === selectedEvent.calendarId)) ? () => handleDeleteEvent(selectedEvent).then(() => setSelectedEvent(null)) : undefined}
          onCancelEvent={
            isEventEditable(selectedEvent) &&
            (selectedEvent.attendees?.length ?? 0) > 0
              ? () => handleCancelEvent(selectedEvent).then(() => setSelectedEvent(null))
              : undefined
          }
          onRsvp={
            !calendars.find(cal => cal.id === selectedEvent.calendarId)?.shared && selectedEvent.selfRsvpStatus && !isExchangeOrganizer(selectedEvent)
              ? (status, comment) => handleRsvp(selectedEvent, status, comment)
              : undefined
          }
          isOrganizer={isExchangeOrganizer(selectedEvent)}
          overlayChildren={showRecurringModal ? <RecurringChoiceModal onChoice={handleRecurringModalChoice} /> : null}
        />
      )}

      {editingTask && calendars.find(cal => cal.id === editingTask.calendarId) && <CalDavTaskEditModal event={editingTask} calendar={calendars.find(cal => cal.id === editingTask.calendarId)!} onClose={() => setEditingTask(null)} onSaved={() => { void refresh(); }} />}

      {!selectedEvent && showRecurringModal && (
        <RecurringChoiceModal onChoice={handleRecurringModalChoice} />
      )}

      {createModalState && writableCalendars.length > 0 && (
        <CreateEventModal
          initialStart={createModalState.start}
          initialAttendees={visibleSharedAttendees(calendars)}
          initialEnd={createModalState.end}
          writableCalendars={writableCalendars}
          calendars={calendars}
          allEvents={events}
          onSubmit={async (payload) => { await handleSaveEvent(payload); }}
          onClose={() => {
            setCreateModalState(null);
            calendarRef.current?.getInstance()?.clearGridSelections();
          }}
          getValidToken={getValidToken}
          getExchangeRefreshToken={getExchangeRefreshToken}
          getExchangeToken={getExchangeToken}
        />
      )}

      <SearchModal
        open={searchOpen}
        onClose={() => setSearchOpen(false)}
        events={events}
        calendars={calendars}
        onSearch={(q) => { setSearchQuery(q); setSearchOpen(false); }}
      />

      {editEvent && writableCalendars.length > 0 && (
        <CreateEventModal
          initialStart={editEvent.start}
          initialEnd={editEvent.end}
          writableCalendars={writableCalendars}
          calendars={calendars}
          allEvents={events}
          editEvent={editEvent}
          loadRecurrence={loadEventRecurrence}
          onSubmit={async (payload, scope, moveOnly) => {
            const save = handleSaveEvent(payload, editEvent, scope, moveOnly);
            await save;
            setEditEvent(null);
          }}
          onClose={() => setEditEvent(null)}
          getValidToken={getValidToken}
          getExchangeRefreshToken={getExchangeRefreshToken}
          getExchangeToken={getExchangeToken}
        />
      )}
    </div>
  );
}
