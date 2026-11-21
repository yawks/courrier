import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ChevronDown, ChevronLeft, ChevronRight, X } from 'lucide-react';
import type { CalendarConfig, CalendarEvent, CalendarGroup, Tag, EventTagMapping } from '../../../shared/types';
import { useInsightsScope } from '../hooks/useInsightsScope';
import { calculateTagInsights } from '../utils/tagInsights';
import { periodChoices, shiftPeriod, statsPeriods, type StatsPeriod } from '../utils/statsPeriods';

interface Props {
  date: Date;
  calendars: CalendarConfig[];
  groups: CalendarGroup[];
  events: CalendarEvent[];
  tags: Tag[];
  eventTags: EventTagMapping;
  onClose: () => void;
}

export default function CalendarStats({ date, calendars, groups, events, tags, eventTags, onClose }: Props) {
  const { t, i18n } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [period, setPeriod] = useState<StatsPeriod>('month');
  const [anchor, setAnchor] = useState(date);
  const scope = useInsightsScope(calendars, groups, false);
  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);
  const { range, summary, series } = useMemo(() => {
    const range = statsPeriods(anchor, period);
    const selected = events.filter(e => scope.ids.has(e.calendarId) && Date.parse(e.end) > +range.start && Date.parse(e.start) < +range.end);
    const summary = calculateTagInsights(selected, eventTags, tags, range);
    const series = range.buckets.map(bucket => ({ ...bucket, ms: calculateTagInsights(selected, {}, [], bucket).totalMs }));
    return { range, summary, series };
  }, [anchor, period, scope.ids, events, eventTags, tags]);
  const choices = useMemo(() => periodChoices(range.start, period), [range, period]);
  const locale = i18n.language;
  const hours = new Intl.NumberFormat(locale, { style: 'unit', unit: 'hour', maximumFractionDigits: 1 });
  const minutes = new Intl.NumberFormat(locale, { style: 'unit', unit: 'minute', maximumFractionDigits: 1 });
  const duration = (ms: number) => ms && ms < 3600000 ? minutes.format(ms / 60000) : hours.format(ms / 3600000);
  const dates = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', year: 'numeric' });
  const max = Math.max(1, ...series.map(b => b.ms));
  return <dialog className="calendar-stats" ref={dialog} aria-labelledby="calendar-stats-title" onCancel={onClose}>
    <header><h2 id="calendar-stats-title">{t('calendarStats.title')}</h2>
      <button className="btn-icon" onClick={onClose} aria-label={t('event.close')}><X size={18} /></button></header>
    <div className="calendar-stats__scope">
      <label className="calendar-stats__picker">
        <span>{t('calendarStats.group')}</span>
        <select value={scope.groupId} onChange={e => scope.chooseGroup(e.target.value)}>
          <option value="">{t('insights.allGroups')}</option>
          {scope.groupOptions.map(g => <option key={g.id} value={g.id}>{g.name}</option>)}
        </select><ChevronDown size={16} aria-hidden="true" />
      </label>
      <label className="calendar-stats__picker">
        <span>{t('calendarStats.calendar')}</span>
        <select value={scope.calendarId} onChange={e => scope.chooseCalendar(e.target.value)}>
          <option value="">{t('insights.allCalendars')}</option>
          {scope.calendarOptions.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
        </select><ChevronDown size={16} aria-hidden="true" />
      </label>
    </div>
    <div className="calendar-stats__periods" role="group" aria-label={t('calendarStats.period')}>
      {(['week', 'month', 'quarter', 'year'] as const).map(p => <button key={p} className={period === p ? 'btn-primary' : 'btn-ghost'} aria-pressed={period === p} onClick={() => setPeriod(p)}>{t(`calendarStats.${p}`)}</button>)}
    </div>
    <div className="calendar-stats__navigation">
      <button className="btn-icon" aria-label={t('header.prev')} title={t('header.prev')} onClick={() => setAnchor(shiftPeriod(range.start, period, -1))}><ChevronLeft size={18} /></button>
      {period === 'year' ? <strong>{choices.year}</strong> : <label className="calendar-stats__picker">
        <span>{t(`calendarStats.${period}`)}</span>
        <select value={+range.start} onChange={e => setAnchor(new Date(Number(e.target.value)))}>
          {choices.starts.map((d, i) => <option key={+d} value={+d}>{period === 'month' ? d.toLocaleDateString(locale, { month: 'long', year: 'numeric' }) : t(`calendarStats.${period}Number`, { n: i + 1, year: choices.year })}</option>)}
        </select><ChevronDown size={16} aria-hidden="true" />
      </label>}
      <button className="btn-icon" aria-label={t('header.next')} title={t('header.next')} onClick={() => setAnchor(shiftPeriod(range.start, period, 1))}><ChevronRight size={18} /></button>
    </div>
    <p className="calendar-stats__range" role="status">{dates.formatRange(range.start, new Date(+range.end - 1))}</p>
    <dl className="calendar-stats__summary">
      <div><dt>{t('calendarStats.busy')}</dt><dd>{duration(summary.totalMs)}</dd></div>
      <div><dt>{t('calendarStats.events')}</dt><dd>{summary.eventCount}</dd></div>
    </dl>
    <h3>{t(`calendarStats.trend_${period}`)}</h3>
    {summary.totalMs === 0 ? <p>{t('insights.noEvents')}</p> : <ul className="calendar-stats__chart">
      {series.map(b => <li key={+b.start}>
        <span>{period === 'month' ? new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short' }).formatRange(b.start, new Date(+b.end - 1)) : b.start.toLocaleDateString(locale, period === 'week' ? { weekday: 'short', day: 'numeric' } : { month: 'short' })}</span>
        <span className="calendar-stats__track" aria-hidden="true"><i style={{ width: `${100 * b.ms / max}%` }} /></span>
        <span>{duration(b.ms)}</span>
      </li>)}
    </ul>}
    {summary.totalMs > 0 && <>
      <h3>{t('calendarStats.byTag')}</h3>
      <ul className="calendar-stats__tags">
        {[...summary.rows.map(({ tag, durationMs }) => ({ id: tag.id, name: tag.name, color: tag.color, ms: durationMs })),
          ...(summary.untaggedMs ? [{ id: null, name: t('insights.withoutTag'), color: 'var(--text-muted)', ms: summary.untaggedMs }] : [])].map(row =>
          <li key={JSON.stringify(row.id)}>
            <span className="calendar-stats__tag-name"><i style={{ backgroundColor: row.color }} />{row.name}</span>
            <span>{duration(row.ms)} · {new Intl.NumberFormat(locale, { style: 'percent' }).format(row.ms / summary.totalMs)}</span>
          </li>)}
      </ul>
    </>}
    <p className="calendar-stats__note">{t('calendarStats.scope')}</p>
  </dialog>;
}
