import Dexie, { type EntityTable } from 'dexie';
import { waitForContactWork } from './contactWork';

export interface ContactObservation {
  email: string;
  displayName?: string;
  kind: 'received' | 'sent' | 'event';
  occurredAt: number;
  eventId: string;
}

export interface IndexedContact {
  email: string; name?: string; receivedCount: number; sentCount: number;
  eventCount: number; lastSeenAt: number;
}

export interface ContactBackfillState { offset: number; completed: boolean }

interface ContactRow extends IndexedContact { key: string; accountId: string; nameQuality: number; firstSeenAt: number }
interface ObservationRow { key: string; contactKey: string; occurredAt: number }
interface BackfillRow extends ContactBackfillState { key: string; updatedAt: number }

class ContactDatabase extends Dexie {
  contacts!: EntityTable<ContactRow, 'key'>;
  observations!: EntityTable<ObservationRow, 'key'>;
  backfill!: EntityTable<BackfillRow, 'key'>;
  constructor() {
    super('courrier-contact-index');
    this.version(1).stores({
      contacts: '&key,accountId,email,lastSeenAt',
      observations: '&key,contactKey,occurredAt',
      backfill: '&key,updatedAt',
    });
  }
}

const db = new ContactDatabase();
const UUID_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function usableContactName(name: string | undefined, email: string): string | undefined {
  const value = name?.trim();
  if (!value || value.toLowerCase() === email.trim().toLowerCase() || UUID_NAME.test(value) || value.includes('@')) return undefined;
  return value;
}

function nameQuality(name?: string): number {
  if (!name) return 0;
  return /\s/.test(name) ? 3 : 2;
}

const BATCH_SIZE = 128;
async function writeBatch(accountId: string, observations: ContactObservation[]) {
  const unique = new Map<string, { key: string; contactKey: string; email: string; observation: ContactObservation }>();
  for (const observation of observations) {
    const email = observation.email.trim().toLowerCase();
    if (!email.includes('@') || /\s/.test(email)) continue;
    const contactKey = `${accountId}\0${email}`;
    const key = `${contactKey}\0${observation.kind}\0${observation.eventId}`;
    if (!unique.has(key)) unique.set(key, { key, contactKey, email, observation });
  }
  if (!unique.size) return 0;
  return db.transaction('rw', db.contacts, db.observations, async () => {
    const known = await db.observations.bulkGet([...unique.keys()]);
    const fresh = [...unique.values()].filter((_, i) => !known[i]);
    if (!fresh.length) return 0;
    const keys = [...new Set(fresh.map(item => item.contactKey))];
    const existing = await db.contacts.bulkGet(keys);
    const contacts = new Map(keys.map((key, index) => [key, existing[index]]));
    for (const { contactKey, email, observation } of fresh) {
      const candidateName = usableContactName(observation.displayName, email);
      const candidateQuality = nameQuality(candidateName);
      const row: ContactRow = contacts.get(contactKey) ?? {
        key: contactKey, accountId, email, nameQuality: 0, firstSeenAt: observation.occurredAt,
        receivedCount: 0, sentCount: 0, eventCount: 0, lastSeenAt: observation.occurredAt,
      };
      if (candidateQuality > row.nameQuality) { row.name = candidateName; row.nameQuality = candidateQuality; }
      row.firstSeenAt = Math.min(row.firstSeenAt, observation.occurredAt);
      row.lastSeenAt = Math.max(row.lastSeenAt, observation.occurredAt);
      if (observation.kind === 'sent') row.sentCount += 1;
      else if (observation.kind === 'event') row.eventCount += 1;
      else row.receivedCount += 1;
      contacts.set(contactKey, row);
    }
    await db.contacts.bulkPut(keys.map(key => contacts.get(key)!));
    await db.observations.bulkAdd(fresh.map(({ key, contactKey, observation }) => ({ key, contactKey, occurredAt: observation.occurredAt })));
    return fresh.length;
  });
}

export async function recordContactObservations(accountId: string, observations: Iterable<ContactObservation>, signal?: AbortSignal): Promise<number> {
  if (!accountId) return 0;
  let inserted = 0;
  let batch: ContactObservation[] = [];
  if (signal) await waitForContactWork(signal);
  for (const observation of observations) {
    batch.push(observation);
    if (batch.length < BATCH_SIZE) continue;
    inserted += await writeBatch(accountId, batch);
    batch = [];
    await new Promise(resolve => setTimeout(resolve, 0));
    if (signal) await waitForContactWork(signal);
  }
  if (batch.length) inserted += await writeBatch(accountId, batch);
  return inserted;
}

export async function searchContactIndex(accountIds: string[], query = '', maxCount = 200): Promise<IndexedContact[]> {
  if (accountIds.length === 0) return [];
  const allowed = new Set(accountIds);
  const normalizedQuery = query.trim().toLowerCase();
  const cutoff = Math.floor(Date.now() / 1000) - 365 * 86_400;
  const merged = new Map<string, IndexedContact>();
  for (const id of allowed) {
    const rows = await db.contacts.where('accountId').equals(id).toArray();
    for (const row of rows) {
      if (row.lastSeenAt < cutoff || (normalizedQuery && !row.email.startsWith(normalizedQuery) && !row.name?.toLowerCase().startsWith(normalizedQuery))) continue;
      const current = merged.get(row.email);
      merged.set(row.email, current ? {
        email: row.email, name: current.name ?? row.name,
        receivedCount: current.receivedCount + row.receivedCount, sentCount: current.sentCount + row.sentCount,
        eventCount: current.eventCount + row.eventCount, lastSeenAt: Math.max(current.lastSeenAt, row.lastSeenAt),
      } : row);
    }
  }
  const now = Math.floor(Date.now() / 1000);
  return [...merged.values()].sort((a, b) => {
    const score = (item: IndexedContact) => item.sentCount * 8 + item.receivedCount * 2 + item.eventCount * 4 + (item.lastSeenAt >= now - 7 * 86_400 ? 20 : item.lastSeenAt >= now - 90 * 86_400 ? 8 : 0);
    return score(b) - score(a) || b.lastSeenAt - a.lastSeenAt;
  }).slice(0, Math.min(maxCount, 1000));
}

export async function cleanupContactIndex(maxAgeDays = 365, signal?: AbortSignal): Promise<number> {
  const cutoff = Math.floor(Date.now() / 1000) - Math.max(1, maxAgeDays) * 86_400;
  let removed = 0;
  for (;;) {
    if (signal) await waitForContactWork(signal);
    const count = await db.transaction('rw', db.contacts, db.observations, async () => {
      const keys = await db.contacts.where('lastSeenAt').below(cutoff).limit(BATCH_SIZE).primaryKeys();
      if (!keys.length) return 0;
      await db.contacts.bulkDelete(keys);
      await db.observations.where('contactKey').anyOf(keys).delete();
      return keys.length;
    });
    removed += count;
    if (count < BATCH_SIZE) return removed;
    await new Promise(resolve => setTimeout(resolve, 0));
  }
}

export async function getContactBackfillState(accountId: string, folder: string): Promise<ContactBackfillState> {
  return await db.backfill.get(`${accountId}\0${folder}`) ?? { offset: 0, completed: false };
}

export async function setContactBackfillState(accountId: string, folder: string, offset: number, completed: boolean): Promise<void> {
  await db.backfill.put({ key: `${accountId}\0${folder}`, offset, completed, updatedAt: Date.now() });
}
