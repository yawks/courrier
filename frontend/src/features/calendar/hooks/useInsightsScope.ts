import { useMemo, useState } from 'react';
import type { CalendarConfig, CalendarGroup } from '../../../shared/types';

/** The sidebar owns the saved default; a stats dialog explores a local copy. */
export function useInsightsScope(calendars: CalendarConfig[], groups: CalendarGroup[], persist: boolean) {
  const [savedGroup, setGroup] = useState(() => localStorage.getItem('insights-group') ?? '');
  const [savedCalendar, setCalendar] = useState(() => localStorage.getItem('insights-calendar') ?? '');
  const groupOptions = groups.filter(g => g.id !== 'other-calendars');
  const groupId = groupOptions.some(g => g.id === savedGroup) ? savedGroup : '';
  const calendarOptions = useMemo(() => calendars.filter(c =>
    !c.shared && (!groupId || (c.groupId ?? 'default') === groupId)), [calendars, groupId]);
  const calendarId = calendarOptions.some(c => c.id === savedCalendar) ? savedCalendar : '';
  const ids = useMemo(() => new Set(calendarOptions.filter(c => !calendarId || calendarId === c.id).map(c => c.id)), [calendarOptions, calendarId]);
  function chooseCalendar(id: string) {
    setCalendar(id);
    if (persist) localStorage.setItem('insights-calendar', id);
  }
  function chooseGroup(id: string) {
    setGroup(id);
    if (persist) localStorage.setItem('insights-group', id);
    if (savedCalendar && (!calendarId || (id && !calendars.some(c => c.id === calendarId && (c.groupId ?? 'default') === id)))) chooseCalendar('');
  }
  return { groupOptions, groupId, chooseGroup, calendarOptions, calendarId, chooseCalendar, ids };
}
