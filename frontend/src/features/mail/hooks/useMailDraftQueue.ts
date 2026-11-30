import { useEffect, useRef, useState } from 'react';
import { useVault } from '../../../shared/security/VaultProvider';
import type { ComposerAttachment } from '../providers/MailProvider';

export interface PendingMailDraft {
  id: string;
  accountId: string;
  to: string[];
  cc: string[];
  bcc: string[];
  subject: string;
  bodyHtml: string;
  attachments: ComposerAttachment[];
  conversationId?: string;
  draftItemId?: string;
  fromIdentityId?: string;
}
const KEY = 'courrier:pending-mail-drafts';
const CHANGED = 'courrier:pending-mail-drafts-changed';
const activeSaves = new Set<string>();
const failedSaves = new Set<string>();

/** Keep an encrypted recovery copy until the server confirms the draft. */
export function useMailDraftQueue(
  saveRemote: (draft: PendingMailDraft) => Promise<unknown>,
  onSaved: () => void,
) {
  const vault = useVault();
  const [initial] = useState(() => vault.read<PendingMailDraft[]>(KEY, []));
  const pending = useRef(initial);
  const [remaining, setRemaining] = useState(pending.current.length);
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  const blocked = useRef(pending.current.length > 0);
  const saveRef = useRef(saveRemote);
  saveRef.current = saveRemote;
  useEffect(() => {
    const synchronize = () => {
      pending.current = vault.read<PendingMailDraft[]>(KEY, []);
      setRemaining(pending.current.length);
      setBusy(activeSaves.size > 0);
      if (!pending.current.length) blocked.current = false;
    };
    globalThis.addEventListener(CHANGED, synchronize);
    return () => globalThis.removeEventListener(CHANGED, synchronize);
  }, [vault.read]);
  const persist = () => {
    vault.write(KEY, pending.current);
    setRemaining(pending.current.length);
    globalThis.dispatchEvent(new Event(CHANGED));
  };
  const drain = async () => {
    if (running.current || blocked.current) return;
    running.current = true;
    setBusy(true);
    try {
      while (pending.current.length) {
        const draft = pending.current[0];
        if (failedSaves.has(draft.id)) { blocked.current = true; return; }
        if (activeSaves.has(draft.id)) return;
        activeSaves.add(draft.id);
        globalThis.dispatchEvent(new Event(CHANGED));
        try {
          await saveRef.current(draft);
        } catch (error) {
          failedSaves.add(draft.id);
          throw error;
        } finally {
          activeSaves.delete(draft.id);
        }
        // Another mail screen may have mounted while this request was in flight.
        pending.current = vault.read<PendingMailDraft[]>(KEY, pending.current).filter(item => item.id !== draft.id);
        persist();
        onSaved();
      }
    } catch {
      blocked.current = true;
      // No automatic retry: the local encrypted copy stays recoverable.
    } finally {
      running.current = false;
      setBusy(activeSaves.size > 0);
      globalThis.dispatchEvent(new Event(CHANGED));
    }
  };
  return {
    remaining, busy,
    retry: () => {
      for (const draft of pending.current) failedSaves.delete(draft.id);
      blocked.current = false;
      void drain();
    },
    enqueue: (draft: Omit<PendingMailDraft, 'id'>) => {
      pending.current = [...vault.read<PendingMailDraft[]>(KEY, pending.current), { ...draft, id: crypto.randomUUID() }];
      persist();
      void drain();
    },
  };
}
