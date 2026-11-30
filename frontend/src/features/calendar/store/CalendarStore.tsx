import { createContext, useContext, useReducer, useEffect, ReactNode, useMemo } from 'react';
import { CalendarConfig } from '../../../shared/types';
import { useVault } from '../../../shared/security/VaultProvider';

import { OTHER_CALENDARS_GROUP, sameCalendar } from '../utils/sharedCalendars';

const STORAGE_KEY = 'calendar-desktop-calendars';

type Action =
  | { type: 'ADD'; payload: CalendarConfig }
  | { type: 'REMOVE'; payload: string }
  | { type: 'TOGGLE'; payload: string }
  | { type: 'UPDATE'; payload: { id: string; data: Partial<CalendarConfig> } }
  | { type: 'REORDER'; payload: CalendarConfig[] };

function reducer(state: CalendarConfig[], action: Action): CalendarConfig[] {
  switch (action.type) {
    case 'ADD':
      // Reconnecting Exchange refreshes credentials, not the calendar's local
      // identity or presentation settings. Also guard repeated auth callbacks.
      return state.some(cal => (action.payload.shared || action.payload.type === 'exchange')
        && sameCalendar(cal, action.payload)) ? state : [...state, action.payload];
    case 'REMOVE':
      return state.filter((c) => c.id !== action.payload && c.shared?.sourceCalendarId !== action.payload);
    case 'TOGGLE':
      return state.map((c) =>
        c.id === action.payload ? { ...c, visible: !c.visible } : c
      );
    case 'UPDATE':
      return state.map((c) =>
        c.id === action.payload.id ? c.shared ? {
          ...c, name: action.payload.data.name ?? c.name, color: action.payload.data.color ?? c.color,
          visible: action.payload.data.visible ?? c.visible, groupId: OTHER_CALENDARS_GROUP,
        } : { ...c, ...action.payload.data } : c
      );
    case 'REORDER':
      return action.payload;
  }
}

interface CalendarContextValue {
  calendars: CalendarConfig[];
  addCalendar: (cal: Omit<CalendarConfig, 'id'>) => void;
  removeCalendar: (id: string) => void;
  toggleCalendar: (id: string) => void;
  updateCalendar: (id: string, data: Partial<CalendarConfig>) => void;
  reorderCalendars: (calendars: CalendarConfig[]) => void;
}

const CalendarContext = createContext<CalendarContextValue | null>(null);

export function CalendarProvider({ children }: { readonly children: ReactNode }) {
  const vault = useVault();
  const [calendars, dispatch] = useReducer(reducer, [], () => vault.read<CalendarConfig[]>(STORAGE_KEY, []));

  useEffect(() => {
    vault.write(STORAGE_KEY, calendars);
  }, [calendars]);

  const addCalendar = (cal: Omit<CalendarConfig, 'id'>) =>
    dispatch({ type: 'ADD', payload: { ...cal, ...(cal.shared ? { groupId: OTHER_CALENDARS_GROUP } : {}), id: crypto.randomUUID() } });

  const removeCalendar = (id: string) => dispatch({ type: 'REMOVE', payload: id });

  const toggleCalendar = (id: string) => dispatch({ type: 'TOGGLE', payload: id });

  const updateCalendar = (id: string, data: Partial<CalendarConfig>) =>
    dispatch({ type: 'UPDATE', payload: { id, data } });

  const reorderCalendars = (newCalendars: CalendarConfig[]) =>
    dispatch({ type: 'REORDER', payload: newCalendars.map(cal => cal.shared ? { ...cal, groupId: OTHER_CALENDARS_GROUP } : cal) });

  const contextValue = useMemo(() => ({
    calendars, addCalendar, removeCalendar, toggleCalendar, updateCalendar, reorderCalendars
  }), [calendars]);

  return (
    <CalendarContext.Provider value={contextValue}>
      {children}
    </CalendarContext.Provider>
  );
}

export function useCalendars() {
  const ctx = useContext(CalendarContext);
  if (!ctx) throw new Error('useCalendars must be used within CalendarProvider');
  return ctx;
}
