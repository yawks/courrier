import { respondToNextcloudInvitation } from '../../calendar/utils/nextcloudInvitation';
import { matchCounterProposal } from '../../calendar/utils/counterProposal';
/**
 * ICSInvitationCard
 *
 * Shown when a mail message contains a .ics attachment.
 * Parses the ICS file, displays the event invitation with RSVP actions,
 * and shows a read-only day timeline of the event's date on the side.
 */
// @ts-ignore – ical.js has no bundled types for v1.x
import ICAL from 'ical.js';
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { CalendarCheck, ChevronDown, MapPin, Clock, Users, Check, Minus, X, Plus, Loader2 } from 'lucide-react';
import { CalendarConfig, CalendarEvent, AttendeeStatus } from '../../../shared/types';
import { MailAttachment } from '../types';
import { useCalendars } from '../../calendar/store/CalendarStore';
import { useGoogleAuth } from '../../../shared/store/GoogleAuthStore';
import { useExchangeAuth } from '../../../shared/store/ExchangeAuthStore';
import { CALENDAR_KEYS, useCalendarEvents } from '../../calendar/hooks/useCalendarQueries';
import { useGoogleEvents, patchGoogleCachedRsvp } from '../../calendar/hooks/useGoogleEvents';
import { useNextcloudEvents, patchNextcloudCachedRsvp } from '../../calendar/hooks/useNextcloudEvents';
import { patchEWSCachedRsvp } from '../../calendar/hooks/useEWSEvents';
import { applyInvitationReply, beginInvitationReply } from '../../calendar/hooks/useInvitationRsvp';
import EventModal from '../../calendar/components/EventModal';
import { DayEventsTimeline } from '../../calendar/components/DayEventsTimeline';
import { respondToGoogleEvent, updateEvent as updateGoogleEvent, createEvent as createGoogleEvent } from '../../calendar/utils/googleCalendarApi';
import { isEventEditable } from '../../calendar/utils/eventPermissions';
import { isCalendarWritable } from '../../calendar/utils/sharedCalendars';
import { respondToNextcloudEvent, updateNextcloudEvent, createNextcloudEvent } from '../../calendar/utils/nextcloudCalendarApi';
import { EmailHtmlBody } from './EmailHtmlBody';
import { exchangeCalendarApi } from '../../../shared/api/exchangeCalendarApi';
import './ICSInvitationCard.css';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';

// ── Helpers ───────────────────────────────────────────────────────────────────

function decodeBase64Utf8(b64: string): string {
  const bytes = Uint8Array.from(atob(b64), c => c.codePointAt(0) ?? 0);
  return new TextDecoder().decode(bytes);
}

function escapeInvitationText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;')
    .replaceAll('\n', '<br>');
}

function invitationDescriptionToHtml(description: string): string {
  return /<[a-z][\s\S]*?>/i.test(description)
    ? description
    : escapeInvitationText(description);
}

function isSameDay(a: Date, b: Date): boolean {
  return a.getFullYear() === b.getFullYear()
    && a.getMonth() === b.getMonth()
    && a.getDate() === b.getDate();
}

function dateAreSimilar(a: string, b: string): boolean {
  const da = new Date(a);
  const db = new Date(b);
  // Same day + within 5 minutes (handles minor timezone diffs)
  return isSameDay(da, db) && Math.abs(da.getTime() - db.getTime()) < 5 * 60 * 1000;
}

function normTitle(t: string): string {
  return t.trim().toLowerCase().replaceAll(/\s+/g, ' ');
}

/**
 * Loose title match: handles server-side prefixes added by Exchange/Outlook when
 * an event is cancelled — e.g. "Événement annulé: <title> - mer. 10 juin…".
 * After stripping the first "word(s): " prefix, checks whether the remainder
 * *starts with* the ICS title (ignoring any trailing date/email suffix).
 */
function titlesMatch(evTitle: string, icsTitle: string): boolean {
  const a = normTitle(evTitle);
  const b = normTitle(icsTitle);
  if (a === b) return true;
  const colonIdx = a.indexOf(': ');
  if (colonIdx !== -1 && a.slice(colonIdx + 2).startsWith(b)) return true;
  return false;
}

/** Find the best matching calendar event for the ICS invitation */
function matchEvent(
  invitation: ICSEventData,
  allEvents: CalendarEvent[],
): CalendarEvent | null {
  const { title: icsTitle, start: icsStart, end: icsEnd } = invitation;
  const related = invitation.relatedItemId
    ? allEvents.filter(event => event.sourceId?.split('|')[0] === invitation.relatedItemId)
    : [];
  if (related.length === 1) return related[0];
  const sameUid = invitation.uid ? allEvents.filter(event => event.icalUid === invitation.uid) : [];
  if (sameUid.length) {
    const occurrences = sameUid.filter(event => Date.parse(event.recurrenceId ?? event.start)
      === Date.parse(invitation.recurrenceId ?? invitation.start));
    if (occurrences.length === 1) return occurrences[0];
    return sameUid.length === 1 && !sameUid[0].isRecurringInstance && !invitation.recurrenceId ? sameUid[0] : null;
  }
  // A different known UID is not the same meeting, even with the same title.
  allEvents = allEvents.filter(event => !invitation.uid || !event.icalUid);
  const icsStartDay = new Date(icsStart);
  const icsEndDay = new Date(icsEnd);
  // Strict: title match + within 5 min on start + same end day
  for (const ev of allEvents) {
    if (titlesMatch(ev.title, icsTitle)
      && dateAreSimilar(ev.start, icsStart)
      && isSameDay(new Date(ev.end), icsEndDay)) {
      return ev;
    }
  }
  // Relax: title match + same start day + same end day
  for (const ev of allEvents) {
    if (titlesMatch(ev.title, icsTitle)
      && isSameDay(new Date(ev.start), icsStartDay)
      && isSameDay(new Date(ev.end), icsEndDay)) {
      return ev;
    }
  }
  return null;
}

function resolveHighlightedId(isCancelled: boolean, matchedId: string | undefined, isAllday: boolean | undefined): string | undefined {
  if (isCancelled) return undefined;
  return matchedId ?? (isAllday ? undefined : ICS_PREVIEW_ID);
}

function supportsRsvp(type: CalendarConfig['type']): boolean {
  return type === 'google' || type === 'nextcloud' || type === 'exchange';
}

function statusClass(status: AttendeeStatus | undefined): string {
  switch (status) {
    case 'ACCEPTED':  return 'ics-status--accepted';
    case 'DECLINED':  return 'ics-status--declined';
    case 'TENTATIVE': return 'ics-status--tentative';
    default:          return 'ics-status--pending';
  }
}

// ── Raw ICS event data (provider-agnostic) ────────────────────────────────────

interface ICSEventData {
  title: string;
  start: string;       // ISO
  end: string;         // ISO
  isAllday: boolean;
  location?: string;
  description?: string;
  descriptionHtml?: string;
  organizer?: { name: string; email: string };
  attendees: Array<{ name: string; email: string; status: AttendeeStatus; isOrganizer?: boolean }>;
  uid?: string;
  sequence?: number;
  recurrenceId?: string;
  relatedItemId?: string;
  method?: string;     // VCALENDAR METHOD property (e.g. "CANCEL", "REQUEST", "REPLY")
}

function parseRawICS(icsText: string): ICSEventData | null {
  try {
    const comp = new ICAL.Component(ICAL.parse(icsText));
    const vevent = comp.getFirstSubcomponent('vevent');
    if (!vevent) return null;

    const ev = new ICAL.Event(vevent);
    const htmlDescriptionProp = vevent.getFirstProperty('x-alt-desc');
    const htmlDescription = htmlDescriptionProp
      && String(htmlDescriptionProp.getParameter('fmttype') ?? '').toLowerCase() === 'text/html'
      ? String(htmlDescriptionProp.getFirstValue() ?? '')
      : undefined;

    const toISO = (t: unknown, property: string): string => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const ict = t as any;
      if (ict?.isDate) {
        const y = ict.year, m = String(ict.month).padStart(2, '0'), d = String(ict.day).padStart(2, '0');
        return `${y}-${m}-${d}T00:00:00`;
      }
      const tzid = vevent.getFirstProperty(property)?.getParameter('tzid');
      const zone = tzid && comp.getAllSubcomponents('vtimezone')
        .find((component: { getFirstPropertyValue: (name: string) => unknown }) => component.getFirstPropertyValue('tzid') === tzid);
      if (zone) ict.zone = new ICAL.Timezone(zone);
      return ict?.toJSDate?.()?.toISOString?.() ?? '';
    };

    const attendees: ICSEventData['attendees'] = [];

    const orgProp = vevent.getFirstProperty('organizer');
    let orgEmail = '';
    if (orgProp) {
      orgEmail = (orgProp.getFirstValue() as string).replace(/^mailto:/i, '').toLowerCase();
      const orgName = orgProp.getParameter('cn') ?? orgEmail;
      attendees.push({ name: orgName, email: orgEmail, status: 'ACCEPTED', isOrganizer: true });
    }

    const validStatuses = new Set(['ACCEPTED', 'DECLINED', 'TENTATIVE', 'NEEDS-ACTION', 'DELEGATED']);
    for (const prop of vevent.getAllProperties('attendee')) {
      const email = (prop.getFirstValue() as string).replace(/^mailto:/i, '').toLowerCase();
      if (email === orgEmail) continue;
      const name = prop.getParameter('cn') ?? email;
      const raw = ((prop.getParameter('partstat') as string | null) ?? 'NEEDS-ACTION').toUpperCase();
      const status = validStatuses.has(raw) ? (raw as AttendeeStatus) : 'NEEDS-ACTION';
      attendees.push({ name, email, status });
    }

    const methodProp = comp.getFirstProperty('method');
    const method = methodProp
      ? (methodProp.getFirstValue() as string).toUpperCase()
      : undefined;

    return {
      title:    ev.summary    ?? '(sans titre)',
      start:    toISO(ev.startDate, 'dtstart'),
      end:      toISO(ev.endDate, 'dtend'),
      isAllday: ev.startDate?.isDate === true,
      location: ev.location   ?? undefined,
      description: ev.description ?? undefined,
      descriptionHtml: htmlDescription || undefined,
      organizer: orgEmail ? { name: attendees[0]?.name ?? orgEmail, email: orgEmail } : undefined,
      attendees,
      uid: ev.uid ?? undefined,
      sequence: vevent.getFirstPropertyValue('sequence') ?? 0,
      relatedItemId: vevent.getFirstPropertyValue('x-courrier-ews-item-id') ?? undefined,
      recurrenceId: vevent.getFirstPropertyValue('recurrence-id') ? toISO(vevent.getFirstPropertyValue('recurrence-id'), 'recurrence-id') : undefined,
      method,
    };
  } catch (e) {
    console.error('[ICSInvitationCard] parse error', e);
    return null;
  }
}

// ── RSVP execution ─────────────────────────────────────────────────────────────

async function executeRsvp(
  cal: CalendarConfig,
  event: CalendarEvent,
  status: 'ACCEPTED' | 'DECLINED' | 'TENTATIVE',
  getGoogleToken: (id: string) => Promise<string | null>,
  getExchangeToken: (id: string) => Promise<string | null>,
): Promise<void> {
  if (cal.type === 'google') {
    if (!cal.googleAccountId || !event.sourceId || !cal.ownerEmail) throw new Error('Informations manquantes');
    const token = await getGoogleToken(cal.googleAccountId);
    if (!token) throw new Error('Token Google invalide');
    await respondToGoogleEvent(token, cal, event.sourceId, cal.ownerEmail, status);
  } else if (cal.type === 'nextcloud') {
    if (!event.sourceId || !cal.ownerEmail) throw new Error('Informations manquantes');
    await respondToNextcloudEvent(cal, event.sourceId, cal.ownerEmail, status);
  } else if (cal.type === 'exchange') {
    if (!cal.exchangeAccountId || !event.sourceId) throw new Error('Informations manquantes');
    const token = await getExchangeToken(cal.exchangeAccountId);
    if (!token) throw new Error('Token Exchange invalide');
    const [itemId, changeKey] = event.sourceId.split('|');
    const responseTypeMap: Record<string, string> = { ACCEPTED: 'accept', DECLINED: 'decline', TENTATIVE: 'tentative' };
    const responseType = responseTypeMap[status];
    await exchangeCalendarApi.respond({
      accessToken: token,
      itemId,
      changeKey,
      responseType,
      ownerEmail: cal.ownerEmail,
      body: null,
    });
  } else {
    throw new Error('Ce calendrier ne supporte pas le RSVP');
  }
}

async function addToCalendar(
  cal: CalendarConfig,
  icsData: ICSEventData,
  getGoogleToken: (id: string) => Promise<string | null>,
  getExchangeToken: (id: string) => Promise<string | null>,
): Promise<void> {
  const payload = {
    title: icsData.title,
    start: icsData.start,
    end:   icsData.end,
    isAllday: icsData.isAllday,
    calendarId: cal.id,
    location: icsData.location,
    description: icsData.description,
    attendees: icsData.attendees.map(a => ({ email: a.email, name: a.name })),
  };

  if (cal.type === 'google') {
    if (!cal.googleAccountId) throw new Error('Compte Google introuvable');
    const token = await getGoogleToken(cal.googleAccountId);
    if (!token) throw new Error('Token Google invalide');
    await createGoogleEvent(token, cal, payload);
  } else if (cal.type === 'nextcloud') {
    await createNextcloudEvent(cal, payload);
  } else if (cal.type === 'exchange') {
    if (!cal.exchangeAccountId) throw new Error('Compte Exchange introuvable');
    const token = await getExchangeToken(cal.exchangeAccountId);
    if (!token) throw new Error('Token Exchange invalide');
    await exchangeCalendarApi.create({
      accessToken: token,
      title: payload.title,
      start: payload.start,
      end: payload.end,
      isAllDay: payload.isAllday,
      location: payload.location ?? null,
      description: payload.description ?? null,
      attendees: null,
    });
  } else {
    throw new Error('Type de calendrier non supporté');
  }
}

// ── Sub-components ─────────────────────────────────────────────────────────────

function CalendarSelector({
  calendars,
  selectedId,
  onChange,
}: {
  readonly calendars: CalendarConfig[];
  readonly selectedId: string;
  readonly onChange: (id: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [dropdownStyle, setDropdownStyle] = useState<React.CSSProperties>({});
  const selected = calendars.find(c => c.id === selectedId);

  useLayoutEffect(() => {
    if (!open) return;

    const positionDropdown = () => {
      const button = buttonRef.current;
      if (!button) return;
      const rect = button.getBoundingClientRect();
      const viewportPadding = 8;
      const gap = 4;
      const availableBelow = window.innerHeight - rect.bottom - gap - viewportPadding;
      const availableAbove = rect.top - gap - viewportPadding;
      const openAbove = availableBelow < 180 && availableAbove > availableBelow;
      const maxHeight = Math.max(96, Math.min(260, openAbove ? availableAbove : availableBelow));
      const width = Math.max(200, rect.width);
      const left = Math.min(rect.left, window.innerWidth - width - viewportPadding);

      setDropdownStyle({
        top: openAbove ? undefined : rect.bottom + gap,
        bottom: openAbove ? window.innerHeight - rect.top + gap : undefined,
        left: Math.max(viewportPadding, left),
        width,
        maxHeight,
      });
    };

    positionDropdown();
    window.addEventListener('resize', positionDropdown);
    window.addEventListener('scroll', positionDropdown, true);
    return () => {
      window.removeEventListener('resize', positionDropdown);
      window.removeEventListener('scroll', positionDropdown, true);
    };
  }, [open]);

  return (
    <div className="ics-cal-selector">
      <button
        ref={buttonRef}
        className="ics-cal-selector__btn"
        onClick={() => setOpen(v => !v)}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
      >
        {selected && (
          <span className="ics-cal-dot" style={{ background: selected.color }} />
        )}
        <span className="ics-cal-selector__name">
          {selected?.name ?? 'Choisir un calendrier'}
        </span>
        <ChevronDown size={13} />
      </button>
      {open && createPortal(
        <>
          <button
            type="button"
            className="ics-cal-selector__overlay"
            onClick={() => setOpen(false)}
            onKeyDown={e => { if (e.key === 'Escape') setOpen(false); }}
            aria-label="Fermer"
          />
          <div className="ics-cal-selector__dropdown" role="listbox" style={dropdownStyle}>
            {calendars.map(cal => (
              <button
                key={cal.id}
                className={`ics-cal-selector__option${cal.id === selectedId ? ' ics-cal-selector__option--active' : ''}`}
                onClick={() => { onChange(cal.id); setOpen(false); }}
                type="button"
                role="option"
                aria-selected={cal.id === selectedId}
              >
                <span className="ics-cal-dot" style={{ background: cal.color }} />
                <span>{cal.name}</span>
                {cal.ownerEmail && (
                  <span className="ics-cal-selector__owner">{cal.ownerEmail}</span>
                )}
              </button>
            ))}
          </div>
        </>,
        document.body,
      )}
    </div>
  );
}

// ── RSVP persistence (localStorage) ──────────────────────────────────────────

function rsvpStorageKey(icsData: ICSEventData, calendarId: string): string {
  // Prefer UID if present; otherwise fall back to title + date
  const id = icsData.uid ?? `${icsData.title}::${icsData.start.split('T')[0]}`;
  return `ics-rsvp:v2:${JSON.stringify([calendarId, id, icsData.recurrenceId, icsData.sequence, icsData.start, icsData.end])}`;
}

function loadStoredRsvp(icsData: ICSEventData, calendarId: string): AttendeeStatus | undefined {
  try {
    const raw = localStorage.getItem(rsvpStorageKey(icsData, calendarId));
    return (raw as AttendeeStatus | null) ?? undefined;
  } catch {
    return undefined;
  }
}

function saveStoredRsvp(icsData: ICSEventData, calendarId: string, status: AttendeeStatus): void {
  try {
    localStorage.setItem(rsvpStorageKey(icsData, calendarId), status);
  } catch {
    // fail silently
  }
}

// ── Main component ─────────────────────────────────────────────────────────────

/** Source of the ICS content: either a file attachment or raw text from MIME */
type ICSSource =
  | { kind: 'attachment'; attachment: MailAttachment; getAttachmentData: (att: MailAttachment) => Promise<string> }
  | { kind: 'text'; icsText: string };

export interface ICSInvitationCardProps {
  readonly source: ICSSource;
  /** Email address of the mail account that received this message */
  readonly currentUserEmail?: string;
  /** Provider of the mail account (determines default calendar selection) */
  readonly mailProviderType?: 'gmail' | 'ews';
  /** Resolved message HTML, used when the ICS has no X-ALT-DESC (common with EWS). */
  readonly invitationHtml?: string;
  readonly invitationText?: string;
  readonly onDeclineCounter?: (icsText: string, title: string) => Promise<void>;
}

const ICS_PREVIEW_ID   = '__ics_preview__';
const ICS_CANCELLED_ID = '__ics_cancelled__';

export function ICSInvitationCard({
  source, currentUserEmail, mailProviderType, invitationHtml, invitationText, onDeclineCounter,
}: ICSInvitationCardProps) {
  const { t, i18n } = useTranslation();
  const translatedStatus = useCallback((status: AttendeeStatus | undefined) =>
    t(`invitation.status.${status ?? 'NONE'}`), [t]);
  // ── Data loading ─────────────────────────────────────────────────────────
  const [icsData, setIcsData] = useState<ICSEventData | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Stable key derived from content — the parent creates a new `source` object
  // on every render (inline literal), so using `source` directly as an effect
  // dep would re-trigger parsing on every mouse-hover re-render of the parent.
  const sourceKey = source.kind === 'text'
    ? `text:${source.icsText}`
    : `att:${source.attachment.attachment_id}`;

  // Keep a ref so the effect always calls the latest `getAttachmentData`
  // without needing it in the dep array.
  const sourceRef = useRef(source);
  sourceRef.current = source;

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setLoadError(null);

    const src = sourceRef.current;
    const resolve = src.kind === 'text'
      ? Promise.resolve(src.icsText)
      : src.getAttachmentData(src.attachment).then(decodeBase64Utf8);

    resolve
      .then(text => {
        if (cancelled) return;
        const parsed = parseRawICS(text);
        if (parsed) {
          setIcsData(parsed);
        } else {
          setLoadError(t('invitation.readError'));
        }
      })
      .catch(e => {
        if (!cancelled) setLoadError(String(e));
      })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [sourceKey, t]); // eslint-disable-line react-hooks/exhaustive-deps

  // ── Calendar + event data ─────────────────────────────────────────────────
  const { calendars: allCalendars } = useCalendars();
  const queryClient = useQueryClient();
  const { getValidToken: getGoogleToken } = useGoogleAuth();
  const { getValidToken: getExchangeToken, accounts: exchangeAccounts } = useExchangeAuth();

  // Personal provider calendars only, for both invitation actions and the day preview.
  const writableCalendars = useMemo(
    () => allCalendars.filter(isCalendarWritable),
    [allCalendars],
  );

  // Load only the calendars eligible for this invitation card.
  const { events: googleEvents, refresh: refreshGoogleEvents } = useGoogleEvents(writableCalendars);
  const { events: ncEvents, refresh: refreshNextcloudEvents } = useNextcloudEvents(writableCalendars);
  const { events: ewsEvents }    = useCalendarEvents(writableCalendars);
  const allEvents = useMemo(
    () => [...googleEvents, ...ncEvents, ...ewsEvents],
    [googleEvents, ncEvents, ewsEvents],
  );

  // Default calendar: match the mail account email with a calendar account
  const defaultCalendarId = useMemo(() => {
    if (!currentUserEmail || writableCalendars.length === 0) return writableCalendars[0]?.id ?? '';
    const email = currentUserEmail.toLowerCase();

    // Try to match by provider type first
    if (mailProviderType === 'gmail') {
      const match = writableCalendars.find(
        c => c.type === 'google' && c.googleAccountId?.toLowerCase() === email,
      );
      if (match) return match.id;
    }
    if (mailProviderType === 'ews') {
      const match = writableCalendars.find(
        c => c.type === 'exchange' && c.exchangeAccountId?.toLowerCase() === email,
      );
      if (match) return match.id;
    }

    // Fallback: any calendar whose ownerEmail matches
    const byOwner = writableCalendars.find(
      c => c.ownerEmail?.toLowerCase() === email,
    );
    return byOwner?.id ?? writableCalendars[0]?.id ?? '';
  }, [currentUserEmail, mailProviderType, writableCalendars]);

  // Match the ICS event against known calendar events (writable calendars only)
  const writableCalIds = useMemo(() => new Set(writableCalendars.map(c => c.id)), [writableCalendars]);
  const matchedEvent = useMemo(() => {
    if (!icsData) return null;
    const writableEvents = allEvents.filter(ev => writableCalIds.has(ev.calendarId));
    if (icsData.method === 'COUNTER') return matchCounterProposal(icsData, writableEvents.filter(event =>
      !!event.sourceId && !event.isCancelled && isEventEditable(event, writableCalendars.find(cal => cal.id === event.calendarId), exchangeAccounts)));
    const result = matchEvent(icsData, writableEvents);

    // ── Debug matching (remove once resolved) ────────────────────────────────
    if (!result && writableEvents.length > 0) {
      const icsDay = icsData.start.slice(0, 10);
      const nearby = writableEvents.filter(ev => Math.abs(
        new Date(ev.start).getTime() - new Date(icsData.start).getTime()
      ) < 7 * 24 * 60 * 60 * 1000); // within 1 week
      console.debug('[ICSCard] no match for:', {
        icsTitle: icsData.title,
        icsStart: icsData.start,
        icsEnd: icsData.end,
        icsDay,
        writableEventsTotal: writableEvents.length,
        nearbyEvents: nearby.map(ev => ({
          title: ev.title,
          start: ev.start,
          end: ev.end,
          calendarId: ev.calendarId,
          titleMatch: titlesMatch(ev.title, icsData.title),
          startDiffMin: Math.round((new Date(ev.start).getTime() - new Date(icsData.start).getTime()) / 60000),
        })),
      });
    }
    // ─────────────────────────────────────────────────────────────────────────

    return result;
  }, [icsData, allEvents, writableCalIds, writableCalendars, exchangeAccounts]);

  const [previewEvent, setPreviewEvent] = useState<CalendarEvent | null>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setPreviewEvent(null); }, [sourceKey]);

  const [userSelectedCalId, setUserSelectedCalId] = useState<string | null>(null);
  // Derived — no state sync needed, avoids extra renders
  const selectedCalId = userSelectedCalId ?? matchedEvent?.calendarId ?? defaultCalendarId;

  const selectedCal = useMemo(
    () => writableCalendars.find(c => c.id === selectedCalId) ?? null,
    [writableCalendars, selectedCalId],
  );

  // Matched event for the selected calendar specifically
  const matchedInSelected = useMemo(() => {
    if (!icsData || !selectedCal) return null;
    const selectedEvents = allEvents.filter(event => event.calendarId === selectedCal.id);
    return matchEvent(icsData, selectedEvents);
  }, [icsData, selectedCal, allEvents]);

  // RSVP override set by the user in this session; takes priority over localStorage.
  const [rsvpOverride, setRsvpOverride] = useState<AttendeeStatus | undefined>(undefined);
  // Synchronous localStorage read — avoids one extra render cycle vs useState+useEffect.
  const storedStatus = icsData ? loadStoredRsvp(icsData, selectedCalId) : undefined;

  const isCancelled = icsData?.method === 'CANCEL';
  const isCounter = icsData?.method === 'COUNTER';
  const isDeclineCounter = icsData?.method === 'DECLINECOUNTER';
  const isReply = icsData?.method === 'REPLY' || isDeclineCounter;
  const replyResponder = icsData?.method === 'REPLY' ? (icsData?.attendees.find(a => !a.isOrganizer) ?? null) : null;
  // A session override is immediate; otherwise prefer the live calendar event
  // over localStorage, which may contain an older response.
  const liveStatus = matchedInSelected?.selfRsvpStatus;
  const hasNewSchedule = icsData?.method === 'REQUEST' && !!matchedInSelected
    && (Date.parse(matchedInSelected.start) !== Date.parse(icsData.start)
      || Date.parse(matchedInSelected.end) !== Date.parse(icsData.end)
      || matchedInSelected.isAllday !== icsData.isAllday);
  const currentStatus = isCounter ? undefined : rsvpOverride
    ?? (hasNewSchedule ? storedStatus ?? 'NEEDS-ACTION' : liveStatus ?? storedStatus);
  const previewDescriptionHtml = icsData?.descriptionHtml
    || (!isCounter && matchedInSelected?.description
      ? invitationDescriptionToHtml(matchedInSelected.description)
      : invitationHtml)
    || (icsData?.description ? escapeInvitationText(icsData.description) : '');
  const canRsvp = !isCancelled && !isReply && !isCounter && (selectedCal ? supportsRsvp(selectedCal.type) : false);
  const isInCalendar = matchedInSelected !== null;
  const counterCandidates = allEvents.filter(event => event.calendarId === selectedCalId
    && !event.isCancelled && !!event.sourceId
    && isEventEditable(event, selectedCal ?? undefined, exchangeAccounts));
  const counterEvent = icsData ? matchCounterProposal(icsData, counterCandidates) : null;


  const [loadingAction, setLoadingAction] = useState<'ACCEPTED' | 'DECLINED' | 'TENTATIVE' | 'add' | 'counter' | 'refuseCounter' | null>(null);
  const [acceptedCounter, setAcceptedCounter] = useState<CalendarEvent | null>(null);
  const [actionError, setActionError]     = useState<string | null>(null);
  const [actionSuccess, setActionSuccess] = useState<string | null>(null);

  // Events for the day timeline
  const targetDate = useMemo(
    () => icsData ? new Date(icsData.start) : new Date(),
    [icsData],
  );

  const dayEvents = useMemo(() => {
    if (!icsData) return [];
    const day = new Date(icsData.start);
    day.setHours(0, 0, 0, 0);
    const dayEnd = new Date(day);
    dayEnd.setHours(23, 59, 59, 999);
    const timelineEvents = acceptedCounter
      ? [...allEvents.filter(event => event.id !== acceptedCounter.id), acceptedCounter]
      : allEvents;
    const previewEvents = hasNewSchedule && matchedInSelected
      ? timelineEvents.map(event => event.id === matchedInSelected.id ? {
        ...event, title: icsData.title, start: icsData.start, end: icsData.end, isAllday: icsData.isAllday,
        location: icsData.location, description: icsData.descriptionHtml || icsData.description,
        category: icsData.isAllday ? 'allday' as const : 'time' as const,
      } : event)
      : timelineEvents;
    const filtered = previewEvents.filter(ev => {
      const s = new Date(ev.start);
      return s >= day && s <= dayEnd;
    }).map((ev) => ev.id === matchedInSelected?.id && currentStatus ? {
      ...ev,
      selfRsvpStatus: currentStatus,
      isDeclined: currentStatus === 'DECLINED',
      isUnaccepted: currentStatus !== 'ACCEPTED',
    } : ev);
    if (!icsData.isAllday) {
      if (!isReply && !isCancelled && (isCounter ? !acceptedCounter && !actionSuccess : !matchedInSelected)) {
        // Keep the invitation visible until the real calendar event is available.
        return [...filtered, { id: ICS_PREVIEW_ID, calendarId: selectedCalId || '', title: icsData.title, start: icsData.start, end: icsData.end, location: icsData.location, description: icsData.descriptionHtml || icsData.description, attendees: icsData.attendees, isAllday: false, category: 'time' as const, selfRsvpStatus: currentStatus ?? 'NEEDS-ACTION' as const, isUnaccepted: currentStatus !== 'ACCEPTED', isDeclined: currentStatus === 'DECLINED' }];
      }
      if (isCancelled && !matchedInSelected) {
        // CANCEL but real event not matched: replace any same-title event with the
        // struck-through ghost so we don't show two blocks side by side.
        const withoutDuplicate = filtered.filter(ev => !titlesMatch(ev.title, icsData.title));
        return [...withoutDuplicate, { id: ICS_CANCELLED_ID, calendarId: selectedCalId || '', title: icsData.title, start: icsData.start, end: icsData.end, location: icsData.location, description: icsData.descriptionHtml || icsData.description, attendees: icsData.attendees, isAllday: false, category: 'time' as const }];
      }
    }
    return filtered;
  }, [allEvents, icsData, matchedInSelected, selectedCalId, currentStatus, isReply, isCancelled, isCounter, actionSuccess, acceptedCounter, hasNewSchedule]);

  // ── Actions ──────────────────────────────────────────────────────────────


  useEffect(() => {
    setActionError(null);
    setActionSuccess(null);
    setAcceptedCounter(null);
    setRsvpOverride(undefined);
  }, [sourceKey, selectedCalId]);

  const rsvpSaving = useRef(false);
  const handleRsvp = useCallback(async (status: 'ACCEPTED' | 'DECLINED' | 'TENTATIVE') => {
    if (!selectedCal || !icsData || rsvpSaving.current) return;
    rsvpSaving.current = true;
    const prevOverride = rsvpOverride; // capture for rollback
    setRsvpOverride(status);           // optimistic update — UI reflects choice instantly
    setLoadingAction(status);
    setActionError(null);
    setActionSuccess(null);
    let reply: ReturnType<typeof beginInvitationReply> | undefined;
    let saved = false;
    try {
      let event = matchedInSelected;
      if (!event) {
        // A stale or still-loading cache must never turn an RSVP into a new meeting.
        let refreshed: CalendarEvent[] = [];
        if (selectedCal.type === 'google') {
          refreshed = await refreshGoogleEvents(selectedCal.id) ?? [];
        } else if (selectedCal.type === 'nextcloud') {
          refreshed = await refreshNextcloudEvents(selectedCal.id) ?? [];
        } else if (selectedCal.type === 'exchange') {
          await queryClient.invalidateQueries({ queryKey: CALENDAR_KEYS.events(selectedCal.id) });
          refreshed = queryClient.getQueryData<CalendarEvent[]>(CALENDAR_KEYS.events(selectedCal.id)) ?? [];
        }
        event = matchEvent(icsData,
          refreshed.filter(candidate => candidate.calendarId === selectedCal.id));
      }
      if (event) reply = beginInvitationReply(event, status);
      if (selectedCal.type === 'nextcloud' && (!event || icsData.method === 'PUBLISH')) {
        const src = sourceRef.current;
        const text = src.kind === 'text' ? src.icsText : decodeBase64Utf8(await src.getAttachmentData(src.attachment));
        await respondToNextcloudInvitation(selectedCal, text, selectedCal.ownerEmail || currentUserEmail || '', status, currentUserEmail);
      } else {
        if (!event) throw new Error(t('invitation.notInCalendar'));
        try {
          await executeRsvp(selectedCal, event, status, getGoogleToken, getExchangeToken);
        } catch (error) {
          // The response may have been lost after the server recorded it.
          let remote: CalendarEvent[] | undefined;
          if (selectedCal.type === 'exchange') {
            const key = CALENDAR_KEYS.events(selectedCal.id);
            try {
              await queryClient.refetchQueries({ queryKey: key, exact: true }, { throwOnError: true });
            } catch { throw error; }
            remote = queryClient.getQueryData<CalendarEvent[]>(key);
          } else {
            remote = await (selectedCal.type === 'google' ? refreshGoogleEvents : refreshNextcloudEvents)(selectedCal.id);
          }
          const current = matchEvent(icsData, (remote ?? []).filter(item => item.calendarId === selectedCal.id));
          if (current?.selfRsvpStatus !== status || Date.parse(current.start) !== Date.parse(icsData.start)
            || Date.parse(current.end) !== Date.parse(icsData.end)) throw error;
        }
      }
      saved = true;
      if (reply && !reply.current()) return;
      saveStoredRsvp(icsData, selectedCal.id, status);
      // Patch the IndexedDB cache so the calendar view reflects the change
      if (event) {
        const { id: eventId, calendarId } = event;
        if (selectedCal.type === 'exchange') {
          const target = event;
          const key = CALENDAR_KEYS.events(calendarId);
          await queryClient.cancelQueries({ queryKey: key, exact: true });
          if (!reply?.current()) return;
          queryClient.setQueryData<CalendarEvent[]>(key, events => events?.map(item => applyInvitationReply(item, { event: target, status })));
          await patchEWSCachedRsvp(calendarId, eventId, status);
        } else if (selectedCal.type === 'google') {
          await patchGoogleCachedRsvp(calendarId, eventId, status);
        } else if (selectedCal.type === 'nextcloud') {
          await patchNextcloudCachedRsvp(calendarId, eventId, status);
        }
      }
      const successMsgMap: Record<string, string> = { ACCEPTED: t('invitation.acceptedSuccess'), DECLINED: t('invitation.declinedSuccess'), TENTATIVE: t('invitation.tentativeSuccess') };
      setActionSuccess(selectedCal.type === 'nextcloud' && icsData.method === 'PUBLISH'
        ? t('invitation.publishedSaved') : successMsgMap[status] ?? '');
      if (!event) {
        const refreshed = await refreshNextcloudEvents(selectedCal.id).catch(() => undefined);
        const created = matchEvent(icsData, (refreshed ?? []).filter(item => item.calendarId === selectedCal.id));
        if (created) beginInvitationReply(created, status).finish(true);
      }
    } catch (e) {
      if (!saved) {
        setRsvpOverride(prevOverride);
        setActionError(String(e));
      }
    } finally {
      reply?.finish(saved);
      rsvpSaving.current = false;
      setLoadingAction(null);
    }
  }, [currentUserEmail, selectedCal, icsData, matchedInSelected, getGoogleToken, getExchangeToken, rsvpOverride, t, refreshNextcloudEvents, refreshGoogleEvents, queryClient]);

  const handleAddToCalendar = useCallback(async () => {
    if (!selectedCal || !icsData) return;
    setLoadingAction('add');
    setActionError(null);
    setActionSuccess(null);
    try {
      await addToCalendar(selectedCal, icsData, getGoogleToken, getExchangeToken);
      if (selectedCal.type === 'nextcloud') {
        await refreshNextcloudEvents(selectedCal.id);
      } else if (selectedCal.type === 'google') {
        await refreshGoogleEvents(selectedCal.id);
      } else if (selectedCal.type === 'exchange') {
        await queryClient.invalidateQueries({ queryKey: CALENDAR_KEYS.events(selectedCal.id) });
      }
      setActionSuccess(t('invitation.addedSuccess'));
    } catch (e) {
      setActionError(String(e));
    } finally {
      setLoadingAction(null);
    }
  }, [selectedCal, icsData, getGoogleToken, getExchangeToken, t, refreshNextcloudEvents, refreshGoogleEvents, queryClient]);

  const counterSaving = useRef(false);
  const handleAcceptCounter = async () => {
    if (!selectedCal || !icsData) return;
    if (!counterEvent?.sourceId) {
      setActionError(t('invitation.counterMissing'));
      return;
    }
    if (counterSaving.current || loadingAction !== null || acceptedCounter) return;
    counterSaving.current = true;
    setAcceptedCounter({ ...counterEvent, start: icsData.start, end: icsData.end, isAllday: icsData.isAllday,
      selfRsvpStatus: 'ACCEPTED', isUnaccepted: false, isDeclined: false });
    setLoadingAction('counter');
    setActionError(null);
    setActionSuccess(null);
    let saved = false;
    try {
      const payload = {
        ...counterEvent, start: icsData.start, end: icsData.end, isAllday: icsData.isAllday,
        attendees: counterEvent.attendees?.filter(a => !a.isOrganizer).map(a => ({ email: a.email, name: a.name })),
      };
      if (selectedCal.type === 'google') {
        const token = selectedCal.googleAccountId && await getGoogleToken(selectedCal.googleAccountId);
        if (!token) throw new Error(t('calendarPage.invalidToken'));
        await updateGoogleEvent(token, selectedCal, counterEvent.sourceId, payload, undefined, true);
      } else if (selectedCal.type === 'nextcloud') {
        await updateNextcloudEvent(selectedCal, counterEvent.sourceId, payload, counterEvent);
      } else if (selectedCal.type === 'exchange') {
        const token = selectedCal.exchangeAccountId && await getExchangeToken(selectedCal.exchangeAccountId);
        if (!token) throw new Error(t('calendarPage.invalidToken'));
        const [itemId, changeKey] = counterEvent.sourceId.split('|');
        try {
          await exchangeCalendarApi.update({ accessToken: token, itemId, changeKey,
            title: payload.title, start: payload.start, end: payload.end, isAllDay: payload.isAllday,
            location: payload.location ?? null, description: payload.description ?? null,
            attendees: null, updateSeries: false });
        } catch (error) {
          if (!String(error).includes('ErrorIrresolvableConflict')) throw error;
          // A previous save can succeed before a duplicate request reports a stale ChangeKey.
          await queryClient.refetchQueries({ queryKey: CALENDAR_KEYS.events(selectedCal.id), type: 'active' });
          const refreshed = queryClient.getQueryData<CalendarEvent[]>(CALENDAR_KEYS.events(selectedCal.id)) ?? [];
          const current = refreshed.find(event => event.sourceId?.split('|')[0] === itemId);
          if (!current || Date.parse(current.start) !== Date.parse(payload.start)
            || Date.parse(current.end) !== Date.parse(payload.end) || current.isAllday !== payload.isAllday) throw error;
        }
      }
      saved = true;
      setActionSuccess(t('invitation.counterAccepted'));
      if (selectedCal.type === 'google') await refreshGoogleEvents(selectedCal.id);
      else if (selectedCal.type === 'nextcloud') await refreshNextcloudEvents(selectedCal.id);
      else await queryClient.invalidateQueries({ queryKey: CALENDAR_KEYS.events(selectedCal.id) });
    } catch (e) {
      if (!saved) {
        setAcceptedCounter(null);
        setActionError(String(e));
      }
    } finally {
      counterSaving.current = false;
      setLoadingAction(null);
    }
  };

  const handleDeclineCounter = async () => {
    if (!icsData || !onDeclineCounter) {
      setActionError(t('invitation.counterReplyUnavailable'));
      return;
    }
    setLoadingAction('refuseCounter');
    setActionError(null);
    try {
      const src = sourceRef.current;
      const text = src.kind === 'text' ? src.icsText : decodeBase64Utf8(await src.getAttachmentData(src.attachment));
      await onDeclineCounter(text, icsData.title);
      setActionSuccess(t('invitation.counterDeclined'));
    } catch (error) {
      setActionError(String(error));
    } finally {
      setLoadingAction(null);
    }
  };

  // ── Render ────────────────────────────────────────────────────────────────
  if (loading) {
    return (
      <div className="ics-card ics-card--loading">
        <Loader2 size={18} className="ics-spinner" />
        <span>{t('invitation.loading')}</span>
      </div>
    );
  }

  if (loadError || !icsData) {
    return (
      <div className="ics-card ics-card--error">
        <CalendarCheck size={18} />
        <span>{loadError ?? t('invitation.readError')}</span>
      </div>
    );
  }

  const eventDate = new Date(icsData.start);
  const eventEnd  = new Date(icsData.end);

  const locale = i18n.resolvedLanguage === 'fr' ? 'fr-FR' : 'en-GB';
  const dateStr = eventDate.toLocaleDateString(locale, {
    weekday: 'long', day: 'numeric', month: 'long', year: 'numeric',
  });
  const timeStr = icsData.isAllday
    ? t('invitation.allDay')
    : `${eventDate.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })} – ${eventEnd.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' })}`;

  const organizer = icsData.attendees.find(a => a.isOrganizer);
  const otherAttendees = icsData.attendees.filter(a => !a.isOrganizer);

  return (
    <div className="ics-card" ref={cardRef}>
      {/* ── Left: invitation details ── */}
      <div className="ics-card__main">
        <div className="ics-card__header">
          <CalendarCheck size={18} className="ics-card__icon" />
          <span className="ics-card__label">
            {t(isCancelled ? 'invitation.cancellation' : isDeclineCounter ? 'invitation.counterDeclineTitle' : isReply ? 'invitation.reply' : isCounter ? 'invitation.counter' : 'invitation.title')}
          </span>
        </div>

        <h3 className="ics-card__title" style={currentStatus === 'DECLINED' || isCancelled ? { textDecoration: 'line-through' } : undefined}>{icsData.title}</h3>

        {isCounter && (
          <p className="ics-card__counter-help" role="status">{t('invitation.counterHelp')}</p>
        )}

        {isDeclineCounter && <p className="ics-card__counter-help" role="status">{t('invitation.counterDeclineReceived')}</p>}

        {isCancelled && (
          <div className="ics-status ics-status--cancelled">{t('invitation.cancelled')}</div>
        )}

        <div className="ics-card__meta">
          <div className="ics-card__meta-row">
            <Clock size={13} className="ics-card__meta-icon" />
            <span>{dateStr} · {timeStr}</span>
          </div>
          {icsData.location && (
            <div className="ics-card__meta-row">
              <MapPin size={13} className="ics-card__meta-icon" />
              <span>{icsData.location}</span>
            </div>
          )}
          {organizer && (
            <div className="ics-card__meta-row">
              <Users size={13} className="ics-card__meta-icon" />
              <span>
                {t('invitation.organizer')} : <strong>{organizer.name}</strong>
                {otherAttendees.length > 0 && (
                  <> · {t('invitation.participants', { count: otherAttendees.length })}</>
                )}
              </span>
            </div>
          )}
        </div>

        {previewDescriptionHtml && (
          <div className="ics-card__description">
            <EmailHtmlBody
              html={previewDescriptionHtml}
              bodyText={icsData.description || invitationText}
              expandFirstQuote
            />
          </div>
        )}

        {/* Responder info — only for REPLY method */}
        {isReply && replyResponder && (
          <div className="ics-reply-info">
            <strong>{replyResponder.name}</strong>{' '}{t('invitation.responded')} :{' '}
            <span className={`ics-status ${statusClass(replyResponder.status)}`}>
              {translatedStatus(replyResponder.status)}
            </span>
          </div>
        )}

        {/* Status badge — hidden for REPLY (responder block takes over) */}
        {!isReply && !isCounter && currentStatus && (
          <div className={`ics-status ${statusClass(currentStatus)}`}>
            {translatedStatus(currentStatus)}
          </div>
        )}

        {/* Calendar selector — hidden for cancellations and replies */}
        {!isCancelled && !isReply && !isCounter && writableCalendars.length > 0 && selectedCalId && (
          <div className="ics-card__cal-row">
            <span className="ics-card__cal-label">{t('invitation.calendar')} :</span>
            <CalendarSelector
              calendars={writableCalendars}
              selectedId={selectedCalId}
              onChange={id => {
                setUserSelectedCalId(id);
                setRsvpOverride(undefined);
                setActionError(null);
                setActionSuccess(null);
              }}
            />
          </div>
        )}

        {isCounter && (
          <div className="ics-card__actions">
            <button type="button" className="ics-btn ics-btn--accept" onClick={handleAcceptCounter}
              disabled={loadingAction !== null || actionSuccess !== null} aria-busy={loadingAction === 'counter'}>
              {loadingAction === 'counter' ? <Loader2 size={13} className="ics-spinner" /> : <Check size={13} />}
              {t('invitation.accept')}
            </button>
            <button type="button" className="ics-btn ics-btn--decline" onClick={handleDeclineCounter}
              disabled={loadingAction !== null || actionSuccess !== null} aria-busy={loadingAction === 'refuseCounter'}>
              {loadingAction === 'refuseCounter' ? <Loader2 size={13} className="ics-spinner" /> : <X size={13} />}
              {t('invitation.decline')}
            </button>
          </div>
        )}

        {/* Actions — hidden for cancellations and replies */}
        {!isCancelled && !isReply && !isCounter && (<div className="ics-card__actions">
          {canRsvp ? (
            <>
              <button
                className={`ics-btn ics-btn--accept${currentStatus === 'ACCEPTED' ? ' ics-btn--active' : ''}`}
                onClick={() => handleRsvp('ACCEPTED')}
                disabled={loadingAction !== null || currentStatus === 'ACCEPTED'}
                type="button"
              >
                {loadingAction === 'ACCEPTED' ? <Loader2 size={13} className="ics-spinner" /> : <Check size={13} />} {t('invitation.accept')}
              </button>
              <button
                className={`ics-btn ics-btn--tentative${currentStatus === 'TENTATIVE' ? ' ics-btn--active' : ''}`}
                onClick={() => handleRsvp('TENTATIVE')}
                disabled={loadingAction !== null || currentStatus === 'TENTATIVE'}
                type="button"
              >
                {loadingAction === 'TENTATIVE' ? <Loader2 size={13} className="ics-spinner" /> : <Minus size={13} />} {t('invitation.tentative')}
              </button>
              <button
                className={`ics-btn ics-btn--decline${currentStatus === 'DECLINED' ? ' ics-btn--active' : ''}`}
                onClick={() => handleRsvp('DECLINED')}
                disabled={loadingAction !== null || currentStatus === 'DECLINED'}
                type="button"
              >
                {loadingAction === 'DECLINED' ? <Loader2 size={13} className="ics-spinner" /> : <X size={13} />} {t('invitation.decline')}
              </button>
            </>
          ) : isInCalendar ? (
            <span className={`ics-status ${statusClass(currentStatus)}`}>
              {currentStatus ? translatedStatus(currentStatus) : t('invitation.inCalendar')}
            </span>
          ) : (
            <button
              className="ics-btn ics-btn--add"
              onClick={handleAddToCalendar}
              disabled={loadingAction !== null || actionSuccess !== null}
              type="button"
            >
              {loadingAction === 'add' ? <Loader2 size={13} className="ics-spinner" /> : <Plus size={13} />} {t('invitation.addToCalendar')}
            </button>
          )}
        </div>)}

        {actionError   && <p role="alert" className="ics-card__feedback ics-card__feedback--error">{actionError}</p>}
        {actionSuccess && <p role="status" className="ics-card__feedback ics-card__feedback--success">{actionSuccess}</p>}
      </div>

      {/* ── Right: day timeline ── */}
      <DayEventsTimeline
        events={dayEvents}
        calendars={writableCalendars}
        onEventClick={setPreviewEvent}
        targetDate={targetDate}
        highlightedEventId={resolveHighlightedId(isCancelled, isCounter ? acceptedCounter?.id : matchedInSelected?.id, icsData?.isAllday)}
        cancelledEventId={isCancelled ? (matchedInSelected?.id ?? ICS_CANCELLED_ID) : undefined}
      />
      {previewEvent && createPortal(<EventModal
        event={previewEvent}
        calendar={writableCalendars.find(calendar => calendar.id === previewEvent.calendarId) ?? null}
        onClose={() => setPreviewEvent(null)}
        readOnly
        anchorElement={cardRef.current?.closest<HTMLElement>('.mail-thread-detail')}
        allowTagEditing={previewEvent.id !== ICS_PREVIEW_ID && previewEvent.id !== ICS_CANCELLED_ID}
      />, document.body)}
    </div>
  );
}
