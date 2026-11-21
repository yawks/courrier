export type StatsPeriod = 'week' | 'month' | 'quarter' | 'year';

export function shiftPeriod(start: Date, period: StatsPeriod, step: number) {
  const next = new Date(start);
  if (period === 'week') next.setDate(next.getDate() + step * 7);
  else next.setMonth(next.getMonth() + step * ({ month: 1, quarter: 3, year: 12 }[period]));
  return next;
}

/** The ISO week-year is the calendar year containing the week's Thursday. */
export function periodChoices(start: Date, period: StatsPeriod) {
  const anchor = new Date(start);
  if (period === 'week') anchor.setDate(anchor.getDate() + 3);
  const year = anchor.getFullYear();
  const first = period === 'week' ? statsPeriods(new Date(year, 0, 4), 'week').start : new Date(year, 0, 1);
  const stop = period === 'week' ? statsPeriods(new Date(year + 1, 0, 4), 'week').start : new Date(year + 1, 0, 1);
  const starts: Date[] = [];
  for (let d = first; d < stop; d = shiftPeriod(d, period, 1)) starts.push(d);
  return { year, starts };
}

/** Local civil dates, with an exclusive end. Weeks begin on Monday. */
export function statsPeriods(date: Date, period: StatsPeriod) {
  const month = period === 'quarter' ? Math.floor(date.getMonth() / 3) * 3 : date.getMonth();
  const start = new Date(date.getFullYear(), period === 'year' ? 0 : month, period === 'week' ? date.getDate() : 1);
  if (period === 'week') start.setDate(start.getDate() - (start.getDay() + 6) % 7);
  const end = shiftPeriod(start, period, 1);
  const buckets = [];
  for (let cursor = start; cursor < end;) {
    const next = new Date(cursor);
    if (period === 'year' || period === 'quarter') next.setMonth(next.getMonth() + 1);
    else next.setDate(next.getDate() + (period === 'week' ? 1 : 7 - (next.getDay() + 6) % 7));
    const stop = next > end ? end : next;
    buckets.push({ start: cursor, end: stop });
    cursor = stop;
  }
  return { start, end, buckets };
}
