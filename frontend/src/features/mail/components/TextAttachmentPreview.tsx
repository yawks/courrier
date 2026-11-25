import { useEffect, useMemo, useState } from 'react';

export function TextAttachmentPreview({ bytes, language, contentType, name }: {
  bytes: Uint8Array; language: string; contentType: string; name: string;
}) {
  const text = useMemo(() => {
    const charset = /;\s*charset\s*=\s*["']?([^;"'\s]+)/i.exec(contentType)?.[1];
    const bom = bytes[0] === 0xff && bytes[1] === 0xfe ? 'utf-16le'
      : bytes[0] === 0xfe && bytes[1] === 0xff ? 'utf-16be' : undefined;
    try { return new TextDecoder(bom ?? charset).decode(bytes); }
    catch { return new TextDecoder().decode(bytes); }
  }, [bytes, contentType]);
  const [highlight, setHighlight] = useState<{ text: string; language: string; html: string } | null>(null);
  useEffect(() => {
    let active = true;
    // Large attachments remain readable without tokenizing them on the UI thread.
    if (language !== 'plaintext' && text.length <= 100_000) {
      void import('highlight.js/lib/common').then(({ default: hljs }) => {
        if (active) setHighlight({ text, language, html: hljs.highlight(text, { language }).value });
      }).catch(() => { /* The plain source stays visible. */ });
    }
    return () => { active = false; };
  }, [text, language]);
  return <pre className="mail-preview-modal__text" tabIndex={0} aria-label={name}>
    {highlight?.text === text && highlight.language === language
      // highlight.js escapes the attachment text before adding its token spans.
      ? <code dangerouslySetInnerHTML={{ __html: highlight.html }} />
      : <code>{text}</code>}
  </pre>;
}
