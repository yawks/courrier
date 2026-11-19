import { useEffect, useId, useMemo, useRef, useState, type CSSProperties } from 'react';
import { useTranslation } from 'react-i18next';
import type { FreeBusySlot } from '../utils/googleCalendarApi';
import { availabilitySegments } from '../utils/freeBusy';

export interface FreeBusyRow {
  email: string;
  label: string;
  color?: string;
  busy: FreeBusySlot[];
  /** Tentative / not-yet-accepted slots — shown with a hatched pattern */
  tentative: FreeBusySlot[];
  unavailable: boolean;
  isSelf: boolean;
}

interface Props {
  readonly rows: FreeBusyRow[];
  readonly windowStart: Date;
  readonly windowEnd: Date;
  readonly selectedStart: Date;
  readonly selectedEnd: Date;
  readonly loading: boolean;
  readonly onSelectTime?: (start: Date) => void;
}

function toPercent(date: Date, windowStart: Date, windowEnd: Date): number {
  const total = windowEnd.getTime() - windowStart.getTime();
  const offset = date.getTime() - windowStart.getTime();
  return Math.max(0, Math.min(100, (offset / total) * 100));
}

export default function FreeBusyGrid({
  rows,
  windowStart,
  windowEnd,
  selectedStart,
  selectedEnd,
  loading,
  onSelectTime,
}: Props) {
  const { t, i18n } = useTranslation();
  const [active, setActive] = useState<{ key: string; slots: FreeBusySlot[]; state: string; pinned?: boolean } | null>(null);
  const gridRef = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const timeFormat = new Intl.DateTimeFormat(i18n.language, { hour: '2-digit', minute: '2-digit' });
  const dateFormat = new Intl.DateTimeFormat(i18n.language, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  const formatTime = (date: Date) => date.toDateString() === windowStart.toDateString()
    ? timeFormat.format(date) : dateFormat.format(date);

  useEffect(() => {
    const dismiss = (event: PointerEvent) => {
      if (!gridRef.current?.contains(event.target as Node)) setActive(null);
    };
    document.addEventListener('pointerdown', dismiss);
    return () => document.removeEventListener('pointerdown', dismiss);
  }, []);
  useEffect(() => setActive(null), [rows, windowStart, windowEnd]);

  const hourMarkers = useMemo(() => {
    const markers: Array<{ label: string; percent: number }> = [];
    const cursor = new Date(windowStart);
    cursor.setMinutes(0, 0, 0);
    if (cursor.getTime() < windowStart.getTime()) {
      cursor.setHours(cursor.getHours() + 1);
    }
    while (cursor.getTime() <= windowEnd.getTime()) {
      const percent = toPercent(cursor, windowStart, windowEnd);
      markers.push({ label: `${String(cursor.getHours()).padStart(2, '0')}:00`, percent });
      cursor.setHours(cursor.getHours() + 2);
    }
    return markers;
  }, [windowStart, windowEnd]);

  const selectedLeft = toPercent(selectedStart, windowStart, windowEnd);
  const selectedRight = toPercent(selectedEnd, windowStart, windowEnd);
  const selectedWidth = Math.max(0, selectedRight - selectedLeft);

  function handleTimelineClick(e: React.MouseEvent<HTMLElement>) {
    if (!onSelectTime) return;
    if (e.detail === 0) {
      onSelectTime(selectedStart);
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const total = windowEnd.getTime() - windowStart.getTime();
    const clicked = new Date(windowStart.getTime() + ratio * total);
    // Round to nearest 15 minutes
    const rounded = new Date(Math.round(clicked.getTime() / (15 * 60 * 1000)) * (15 * 60 * 1000));
    onSelectTime(rounded);
  }

  return (
    <div ref={gridRef} className="freebusy-grid" aria-busy={loading}
      onKeyDown={event => { if (event.key === 'Escape' && active) { event.stopPropagation(); setActive(null); } }}>
      <div className="freebusy-section-title">
        {t('freeBusy.title')}
        {loading && <span role="status" aria-label={t('freeBusy.loading')} className="freebusy-loading-dot" />}
      </div>
      <div className="freebusy-legend">
        {(['busy', 'tentative', 'free'] as const).map(state => (
          <span key={state}><i className={`freebusy-swatch freebusy-swatch--${state}`} aria-hidden="true" />{t(`freeBusy.${state}`)}</span>
        ))}
      </div>

      {/* Time axis */}
      <div className="freebusy-axis">
        <div className="freebusy-label-col" />
        <div className="freebusy-timeline-col freebusy-axis-track">
          {hourMarkers.map((m) => (
            <span
              key={m.percent}
              className="freebusy-axis-label"
              style={{ left: `${m.percent}%` }}
            >
              {m.label}
            </span>
          ))}
        </div>
      </div>

      {/* Person rows */}
      {rows.map((row) => (
        <div key={row.email} className="freebusy-row"
          style={{ '--freebusy-color': row.color || 'var(--danger)' } as CSSProperties}
          onMouseLeave={() => setActive(current => current?.pinned ? current : null)}>
          <div className="freebusy-label-col" title={row.email}>
            <span className={`freebusy-label${row.isSelf ? ' freebusy-label--self' : ''}`}>
              {row.label}
            </span>
          </div>
          <div className="freebusy-timeline-col freebusy-timeline">
            <button type="button" className="freebusy-free" disabled={row.unavailable || !onSelectTime}
              aria-label={`${row.label} — ${t(row.unavailable ? 'freeBusy.privateCalendar' : 'freeBusy.selectTime')}`}
              onClick={event => { setActive(null); handleTimelineClick(event); }}
              onKeyDown={event => {
                if (!onSelectTime || !['ArrowLeft', 'ArrowRight'].includes(event.key)) return;
                event.preventDefault();
                const next = new Date(+selectedStart + (event.key === 'ArrowLeft' ? -1 : 1) * 15 * 60_000);
                if (next >= windowStart && next < windowEnd) onSelectTime(next);
              }} />
            {row.unavailable ? (
              <span className="freebusy-unavailable">{t('freeBusy.privateCalendar')}</span>
            ) : (
              <>
                {availabilitySegments(row.busy, row.tentative, windowStart, windowEnd).map(segment => {
                  const left = toPercent(segment.start, windowStart, windowEnd);
                  const right = toPercent(segment.end, windowStart, windowEnd);
                  const width = right - left;
                  const key = `${row.email}:${+segment.start}`;
                  const details = segment.slots.map(slot => `${slot.title || t('freeBusy.detailsUnavailable')} — ${formatTime(slot.start)}–${formatTime(slot.end)}`).join('; ');
                  const show = () => setActive(current => current?.pinned ? current : { key, slots: segment.slots, state: segment.state });
                  return (
                    <button type="button"
                      key={key}
                      className={`freebusy-slot freebusy-${segment.state}`}
                      style={{ left: `${left}%`, width: `${width}%` }}
                      aria-label={`${row.label} — ${t(`freeBusy.${segment.state}`)} — ${details}`}
                      aria-describedby={active?.key === key ? popoverId : undefined}
                      onMouseEnter={show}
                      onFocus={show}
                      onBlur={() => setActive(null)}
                      onClick={() => setActive(current => current?.key === key && current.pinned ? null : { key, slots: segment.slots, state: segment.state, pinned: true })}
                    />
                  );
                })}
              </>
            )}
            {/* Selected time slot — spans full height via CSS */}
            {selectedWidth > 0 && (
              <div
                className="freebusy-selected"
                style={{ left: `${selectedLeft}%`, width: `${selectedWidth}%` }}
              />
            )}
          </div>
          {active?.key.startsWith(`${row.email}:`) && (
            <div id={popoverId} role="tooltip" className="freebusy-popover">
              <strong>{row.label} — {t(`freeBusy.${active.state}`)}</strong>
              {active.slots.map((slot, index) => (
                <div className="freebusy-popover-event" key={index}>
                  <span>{slot.title || t('freeBusy.detailsUnavailable')}</span>
                  <span>{formatTime(slot.start)} – {formatTime(slot.end)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ))}
    </div>
  );
}
