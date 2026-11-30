// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { expect, it, vi } from 'vitest';
import { useMailDraftQueue } from './useMailDraftQueue';
const f = vi.hoisted(() => ({ stored: [] as unknown[], write: vi.fn() }));
vi.mock('../../../shared/security/VaultProvider', () => ({ useVault: () => ({
  read: () => f.stored, write: (_key: string, value: unknown[]) => { f.stored = value; f.write(value); },
}) }));
(globalThis as typeof globalThis & { IS_REACT_ACT_ENVIRONMENT: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

it('keeps recovery data until confirmation and requires explicit retry after failure', async () => {
  f.stored = [];
  const root = createRoot(document.createElement('div'));
  let queue!: ReturnType<typeof useMailDraftQueue>;
  let resolve!: () => void;
  const save = vi.fn(() => new Promise<void>(done => { resolve = done; }));
  const saved = vi.fn();
  function Harness() { queue = useMailDraftQueue(save, saved); return null; }
  const draft = { accountId: 'account', to: [], cc: [], bcc: [], subject: 'Subject', bodyHtml: '<p>Body</p>', attachments: [] };
  try {
    await act(async () => root.render(<Harness />));
    await act(async () => queue.enqueue(draft));
    expect(queue.busy).toBe(true);
    expect(f.stored).toHaveLength(1);
    expect(saved).not.toHaveBeenCalled();
    await act(async () => resolve());
    expect(saved).toHaveBeenCalledOnce();
    expect(f.stored).toEqual([]);
    save.mockRejectedValue(new Error('offline'));
    await act(async () => queue.enqueue(draft));
    expect(f.stored).toHaveLength(1);
    expect(queue.busy).toBe(false);
    await act(async () => queue.enqueue({ ...draft, subject: 'Another draft' }));
    expect(save).toHaveBeenCalledTimes(2);
    expect(f.stored).toHaveLength(2);
    save.mockResolvedValue(undefined);
    await act(async () => queue.retry());
    expect(f.stored).toEqual([]);
    expect(saved).toHaveBeenCalledTimes(3);
  } finally { await act(async () => root.unmount()); f.stored = []; }
});

it('does not lose a newer draft or double-save an in-flight draft after the mail screen remounts', async () => {
  f.stored = [];
  const first = createRoot(document.createElement('div'));
  const second = createRoot(document.createElement('div'));
  let queue!: ReturnType<typeof useMailDraftQueue>;
  let resolve!: () => void;
  const save = vi.fn().mockImplementationOnce(() => new Promise<void>(done => { resolve = done; }))
    .mockResolvedValue(undefined);
  function Harness() { queue = useMailDraftQueue(save, () => {}); return null; }
  const draft = { accountId: 'account', to: [], cc: [], bcc: [], subject: 'First', bodyHtml: '<p>Body</p>', attachments: [] };
  try {
    await act(async () => first.render(<Harness />));
    await act(async () => queue.enqueue(draft));
    await act(async () => first.unmount());
    await act(async () => second.render(<Harness />));
    await act(async () => { queue.enqueue({ ...draft, subject: 'Second' }); queue.retry(); });
    expect(save).toHaveBeenCalledOnce();
    expect(f.stored).toHaveLength(2);
    await act(async () => resolve());
    expect(save).toHaveBeenCalledTimes(2);
    expect(save.mock.calls[1][0].subject).toBe('Second');
    expect(f.stored).toEqual([]);
    expect(queue.remaining).toBe(0);
  } finally { await act(async () => second.unmount()); f.stored = []; }
});
