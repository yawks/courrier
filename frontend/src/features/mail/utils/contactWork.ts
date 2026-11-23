/** Pause background indexing between transactions, never with an open IDB transaction. */
export async function waitForContactWork(signal: AbortSignal) {
  signal.throwIfAborted();
  if (document.visibilityState !== 'hidden') return;
  await new Promise<void>((resolve, reject) => {
    const cleanup = () => {
      document.removeEventListener('visibilitychange', changed);
      signal.removeEventListener('abort', aborted);
    };
    const changed = () => {
      if (document.visibilityState === 'hidden') return;
      cleanup();
      resolve();
    };
    const aborted = () => { cleanup(); reject(signal.reason); };
    document.addEventListener('visibilitychange', changed);
    signal.addEventListener('abort', aborted, { once: true });
  });
}
