import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { recordContactObservations, searchContactIndex, usableContactName, type ContactObservation } from './contactIndex';

describe('contact index normalization', () => {
  it('rejects low-quality and generated names', () => {
    expect(usableContactName('person@example.com', 'person@example.com')).toBeUndefined();
    expect(usableContactName('550e8400-e29b-41d4-a716-446655440000', 'person@example.com')).toBeUndefined();
    expect(usableContactName('Other Person', 'person@example.com')).toBe('Other Person');
  });
});

it('keeps scores idempotent across overlapping batches and simultaneous indexers', async () => {
  const occurredAt = Math.floor(Date.now() / 1000);
  const rows: ContactObservation[] = Array.from({ length: 300 }, (_, n) => ({
    email: n % 2 ? 'Peer@example.org' : 'peer@example.org', displayName: n === 200 ? 'Peer Person' : 'Peer',
    kind: n % 2 ? 'sent' : 'received', occurredAt, eventId: String(n),
  }));
  const counts = await Promise.all([
    recordContactObservations('work', [...rows, ...rows]),
    recordContactObservations('work', rows.slice(50)),
  ]);
  expect(counts[0] + counts[1]).toBe(300);
  expect(await recordContactObservations('personal', [rows[0]])).toBe(1);
  expect(await searchContactIndex(['work'], 'peer')).toMatchObject([{
    email: 'peer@example.org', name: 'Peer Person', sentCount: 150, receivedCount: 150,
  }]);
  expect(await searchContactIndex(['work', 'personal'])).toMatchObject([{ receivedCount: 151 }]);
});
