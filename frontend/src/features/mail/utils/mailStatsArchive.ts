import { createStatsFile, fetchStatsFile, type NextcloudConfigLocation } from '../../../shared/api/configSyncApi';
import { decryptVaultWithKey, encryptVaultWithKey, importVaultKey, recoveryKeyToBytes } from '../../../shared/security/vaultCrypto';
import type { MailProvider } from '../providers/MailProvider';
import type { MailThread } from '../types';

export const ARCHIVE_SETTING = 'mail-stats-archive-enabled';
type Direction = 'sent' | 'received';
interface Counts { sent: number; received: number }
interface Contact extends Counts { email: string; name: string }
export interface StatsDay extends Counts { day: string; contacts: Contact[] }
interface Archive { version: 1; scope: string; week: string; days: StatsDay[] }
type Range = { from: Date; to: Date };

export function monday(date: Date) {
  const start = new Date(date);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - (start.getDay() + 6) % 7);
  return start;
}
export function plusDays(date: Date, days: number) {
  const next = new Date(date);
  next.setDate(next.getDate() + days);
  return next;
}
export function localDay(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const skipped = new Set(['sentitems', 'sent', 'sent items', 'sent mail', 'draft', 'drafts', 'brouillons',
  'trash', 'deleteditems', 'deleted items', 'éléments supprimés', 'spam', 'junkemail', 'junk', 'junk email',
  'indésirables', 'snoozed', 'scheduled']);

async function scan(provider: MailProvider, from: Date, until: Date, active: () => boolean) {
  const days = new Map<string, Counts & { contacts: Map<string, Contact> }>();
  const folders = await provider.listFolders();
  const received = folders.filter(f => !skipped.has(f.folder_id.toLowerCase()) && !skipped.has(f.display_name.toLowerCase()));
  const seen = { sent: new Set<string>(), received: new Set<string>() };
  async function readFolder(folder: string, kind: Direction) {
    const size = 50;
    for (let offset = 0; ; offset += size) {
      if (!active()) throw new Error('statsCancelled');
      const page = provider.listStatsThreads ? await provider.listStatsThreads(folder, size, offset)
        : await provider.listThreads(folder, size, offset);
      for (const thread of page) {
        const date = new Date(thread.last_delivery_time);
        if (!(date >= from && date < until) || seen[kind].has(thread.conversation_id)) continue;
        seen[kind].add(thread.conversation_id);
        const key = localDay(date);
        const day = days.get(key) ?? { received: 0, sent: 0, contacts: new Map<string, Contact>() };
        days.set(key, day);
        day[kind]++;
        addContacts(thread, kind, day.contacts);
      }
      if (page.length < size || page.every(t => new Date(t.last_delivery_time) < from)) break;
    }
  }
  for (const folder of received.length ? received.map(f => f.folder_id) : ['inbox']) await readFolder(folder, 'received');
  await readFolder('sentitems', 'sent');
  return Array.from(days, ([day, counts]) => ({ ...counts, day, contacts: [...counts.contacts.values()] }));
}

function addContacts(thread: MailThread, kind: Direction, contacts: Map<string, Contact>) {
  const people = kind === 'sent' ? [...thread.to_recipients ?? [], ...thread.cc_recipients ?? []]
    : thread.unique_senders?.length ? thread.unique_senders : [{ email: thread.from_email, name: thread.from_name }];
  const seen = new Set<string>();
  for (const person of people) {
    const email = person.email?.trim().toLowerCase() ?? '';
    const name = person.name?.trim() || email;
    const key = email || name.toLowerCase();
    if (!key || seen.has(key)) continue;
    seen.add(key);
    const contact = contacts.get(key) ?? { email, name, sent: 0, received: 0 };
    if (name && contact.name === contact.email) contact.name = name;
    contact[kind]++;
    contacts.set(key, contact);
  }
}

// Read all requested files first, then scan the provider once for the missing span.
// Only a fully scanned account can publish a file, using WebDAV If-None-Match.
export async function loadAccountDays(provider: MailProvider, ranges: Range[], location: NextcloudConfigLocation | null,
  now = new Date(), active = () => true) {
  const weeks = new Set<string>();
  for (const { from, to } of ranges)
    for (let d = monday(from); d <= to && d <= now; d = plusDays(d, 7)) weeks.add(localDay(d));
  const days: StatsDay[] = [];
  let created = false;
  if (!weeks.size) return { days, created };
  const current = localDay(monday(now));
  const key = location?.recoveryKey ? await importVaultKey(recoveryKeyToBytes(location.recoveryKey)) : null;
  const identity = JSON.stringify([provider.providerType, provider.accountId, Intl.DateTimeFormat().resolvedOptions().timeZone, location?.recoveryKey]);
  const scope = key ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(identity))),
    n => n.toString(16).padStart(2, '0')).join('') : '';
  async function read(week: string) {
    const file = await fetchStatsFile(location!, week, scope);
    if (!file) return null;
    const payload = await decryptVaultWithKey<Archive>(file, key!);
    if (payload.version !== 1 || payload.scope !== scope || payload.week !== week || !Array.isArray(payload.days))
      throw new Error('invalidStatsArchive');
    return payload.days;
  }
  const missing: string[] = [];
  for (const week of [...weeks].sort()) {
    if (!active()) return { days, created };
    const cached = key && week < current ? await read(week) : null;
    if (cached) days.push(...cached);
    else missing.push(week);
  }
  if (!missing.length || !active()) return { days, created };
  const start = (s: string) => new Date(`${s}T00:00:00`);
  const fresh = await scan(provider, start(missing[0]), plusDays(start(missing[missing.length - 1]), 7), active);
  for (const week of missing) {
    const end = localDay(plusDays(start(week), 7));
    let part = fresh.filter(d => d.day >= week && d.day < end);
    if (location && key && week < current && active()) {
      const file = await encryptVaultWithKey({ version: 1, week, scope, days: part } satisfies Archive, key, crypto.getRandomValues(new Uint8Array(16)), 600_000);
      if (!active()) break;
      const stored = await createStatsFile(location, week, scope, file).catch(() => false);
      if (stored) created = true;
      else {
        // A racing device or timed-out PUT may already have created the file.
        const confirmed = await read(week);
        if (!confirmed) throw new Error('statsUploadFailed');
        part = confirmed;
      }
    }
    days.push(...part);
  }
  return { days, created };
}
