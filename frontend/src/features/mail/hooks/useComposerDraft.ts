import { useLayoutEffect, useRef } from 'react';

/** Only authored text counts: generated signatures/history and empty markup do not. */
export function hasDraftText(html: string): boolean {
  const doc = new DOMParser().parseFromString(html, 'text/html');
  doc.querySelectorAll('[data-courrier-sig], .mail-quoted, script, style').forEach(node => node.remove());
  return !!doc.body.textContent?.replace(/[\s\u200B-\u200D\uFEFF]/g, '');
}

/**
 * Save on disposal, regardless of which navigation/action replaced the editor.
 * The body is captured on every editor update, before child refs are detached.
 */
export function useComposerDraft(initialHTML: string, save: (bodyHtml: string) => void) {
  const body = useRef(initialHTML);
  const saveRef = useRef(save);
  saveRef.current = save;
  const suppressed = useRef(false);
  const saveOnce = () => {
    if (suppressed.current || !hasDraftText(body.current)) return;
    suppressed.current = true;
    saveRef.current(body.current);
  };
  const generation = useRef(0);
  useLayoutEffect(() => {
    const mounted = ++generation.current;
    return () => {
      const html = body.current;
      const onSave = saveRef.current;
      // React StrictMode replays effects; only a real disposal should save.
      queueMicrotask(() => {
        if (generation.current !== mounted || suppressed.current || !hasDraftText(html)) return;
        suppressed.current = true;
        onSave(html);
      });
    };
  }, []);
  return {
    body,
    save: saveOnce,
    suppress: () => { suppressed.current = true; },
    resume: () => { suppressed.current = false; },
    onHTMLChange: (html: string) => { body.current = html; },
  };
}
