import { useMailContentRules } from '../../../shared/store/MailContentRulesStore';
import { filterMailHtml, filterMailText } from '../utils/mailContentFilter';
import { useEffect, useId, useMemo, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useTheme } from '../../../shared/store/ThemeStore';
import { useFontSize } from '../../../shared/store/FontSizeStore';
import { openExternalUrl } from '../../../shared/services/fileService';
import { platform } from '../../../shared/platform';
import { disableSenderDarkModeCss, protectEmailEmojis } from '../utils/emailDarkMode';
import { installEmailPinchZoom } from '../utils/emailPinchZoom';
import { findQuoteMarker, processEmailQuotes } from '../utils/emailQuoteParser';

function measureMailBody<T>(instance: string, stage: string, operation: () => T): T {
  if (!import.meta.env.DEV) return operation();
  const start = performance.now();
  try {
    return operation();
  } finally {
    const durationMs = Math.round(performance.now() - start);
    if (durationMs >= 50) console.info('[MailPerf]', { instance, stage, durationMs });
  }
}

function parseHexColor(raw: string): [number, number, number] | null {
  const m = /^#([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})$/i.exec(raw.trim());
  return m ? [Number.parseInt(m[1], 16), Number.parseInt(m[2], 16), Number.parseInt(m[3], 16)] : null;
}

function installEmailLinkHandler(doc: Document): () => void {
  const openLink = (event: Event) => {
    if (event.type === 'keydown' && (event as KeyboardEvent).key !== 'Enter') return;
    if (event.type === 'click' && (event as MouseEvent).button !== 0) return;
    // Nodes belong to the iframe realm, so instanceof Element from the parent
    // window would reject them. Delegation also survives restored message HTML.
    const target = event.target as Node | null;
    const element = target?.nodeType === 1 ? target as Element : target?.parentElement;
    const anchor = element?.closest<HTMLAnchorElement>('a[href]');
    if (!anchor) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    openExternalUrl(anchor.href);
  };
  doc.addEventListener('click', openLink, true);
  doc.addEventListener('keydown', openLink, true);
  return () => {
    doc.removeEventListener('click', openLink, true);
    doc.removeEventListener('keydown', openLink, true);
  };
}

function sanitizeEmailHtml(html: string, isDark: boolean): string {
  const parsed = new DOMParser().parseFromString(html, 'text/html');
  parsed.querySelectorAll('script, iframe, frame, object, embed, base, meta[http-equiv="refresh"]').forEach(element => element.remove());
  parsed.querySelectorAll<HTMLElement>('*').forEach(element => {
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      const value = attribute.value.trim().toLowerCase();
      if (name.startsWith('on') || ((name === 'href' || name === 'src') && value.startsWith('javascript:'))) {
        element.removeAttribute(attribute.name);
      }
    }
  });
  if (isDark) protectEmailEmojis(parsed.body);
  // Outlook defines paragraph/list spacing in head styles, not always inline.
  return Array.from(parsed.head.querySelectorAll('style'), style => style.outerHTML).join('') + parsed.body.innerHTML;
}

export function EmailHtmlBody({ html, bodyText, onReady, expandFirstQuote = false, showHiddenContent = false, onHiddenContentChange }: {
  readonly html: string;
  readonly bodyText?: string;
  readonly onReady?: () => void;
  readonly expandFirstQuote?: boolean;
  readonly showHiddenContent?: boolean;
  readonly onHiddenContentChange?: (hidden: boolean) => void;
}) {
  const { t } = useTranslation();
  const { rules } = useMailContentRules();
  const instance = useId();
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    console.debug('[MailPerf]', { instance, stage: 'mount' });
    return () => console.debug('[MailPerf]', { instance, stage: 'unmount' });
  }, [instance]);
  const filtered = useMemo(() => measureMailBody(instance, 'filter-html', () => filterMailHtml(html, rules)), [html, rules, instance]);
  const filteredText = useMemo(() => measureMailBody(instance, 'filter-text', () => filterMailText(bodyText ?? '', rules)), [bodyText, rules, instance]);
  const hasHiddenContent = filtered.changed || filteredText !== (bodyText ?? '').trim();
  useEffect(() => { onHiddenContentChange?.(hasHiddenContent); }, [hasHiddenContent, onHiddenContentChange]);
  const displayText = showHiddenContent ? bodyText : filteredText;

  const { resolved } = useTheme();
  const { fontSize } = useFontSize();
  const fontScale = fontSize === 'small' ? 0.85 : fontSize === 'medium' ? 1 : fontSize === 'intermediate' ? 1.1 : 1.2;
  const isDark = resolved === 'dark';
  const iframeRef = useRef<HTMLIFrameElement>(null);
  const pinchCleanupRef = useRef<(() => void) | null>(null);
  const linkCleanupRef = useRef<(() => void) | null>(null);
  const resizeObserverRef = useRef<ResizeObserver | null>(null);

  const bgRaw = getComputedStyle(document.documentElement).getPropertyValue('--bg');
  const bgParsed = parseHexColor(bgRaw) ?? [28, 30, 32];
  const [bgR, bgG, bgB] = bgParsed;
  const bgCss = `rgb(${bgR}, ${bgG}, ${bgB})`;

  useEffect(() => () => {
    resizeObserverRef.current?.disconnect();
    pinchCleanupRef.current?.();
    linkCleanupRef.current?.();
  }, []);

  const kr = ((255 + bgR) / 255).toFixed(4);
  const kg = ((255 + bgG) / 255).toFixed(4);
  const kb = ((255 + bgB) / 255).toFixed(4);
  const darkModeSvg = isDark
    ? `<svg xmlns="http://www.w3.org/2000/svg" style="display:none">
        <filter id="dm" color-interpolation-filters="sRGB">
          <feColorMatrix type="matrix"
            values="-1 0 0 0 ${kr}  0 -1 0 0 ${kg}  0 0 -1 0 ${kb}  0 0 0 1 0"/>
        </filter>
       </svg>`
    : '';
  const darkModeStyle = isDark ? `
  html, body { background: ${bgCss}; }
  .ew { filter: url(#dm); }
  /* Applying the involutive filter a second time keeps media colours unchanged.
     !important prevents styles embedded by the sender from overriding it. */
  .ew .ew-emoji { display: inline-block; }
  .ew img, .ew video, .ew canvas, .ew iframe, .ew svg, .ew .ew-emoji,
  .ew .qt-inner::before, .ew .qt-toggle::before {
    filter: url(#dm) !important;
  }
  .ew .ew-bg-media-host { isolation: isolate; }
  .ew .ew-bg-media-layer {
    position: absolute !important;
    inset: 0 !important;
    z-index: -1 !important;
    display: block !important;
    pointer-events: none !important;
    border-radius: inherit;
    filter: url(#dm) !important;
  }` : '';

  const prevMsgLabel = t('mail.previousMessage', 'Previous message');
  const attributionTemplate = t('mail.quoteAttribution', {
    date: '%DATE%', sender: '%SENDER%', defaultValue: 'On %DATE%, %SENDER% wrote:',
  });

  // Detect quote boundary from plain text, then pass the marker to the iframe script.
  const quoteMarker = useMemo(() => displayText ? findQuoteMarker(displayText) : null, [displayText]);

  const safeHtml = useMemo(() => measureMailBody(instance, 'sanitize-html', () => {
    let source = showHiddenContent ? html : filtered.html;
    if (!html) {
      const el = document.createElement('div');
      el.textContent = displayText ?? '';
      source = `<pre>${el.innerHTML}</pre>`;
    }
    return sanitizeEmailHtml(disableSenderDarkModeCss(source), isDark)
      .replaceAll(/\bsrc=["']cid:[^"']*["']/gi, 'src=""');
  }), [html, showHiddenContent, filtered.html, displayText, isDark, instance]);

  // Android WebView can expose the top-level layout viewport to srcdoc media
  // queries instead of the iframe width. Apply the mobile constraints without
  // a media query there so fixed-width email templates cannot escape the frame.
  const responsiveWidthRules = `
    .ew {
      width: 100% !important;
      max-width: 100% !important;
      min-width: 0 !important;
    }
    .ew > table {
      width: 100% !important;
    }
    .ew img, .ew video, .ew canvas, .ew svg {
      max-width: 100% !important;
      height: auto !important;
    }
  `;
  const responsiveWidthStyle = platform.isNativeAndroid
    ? responsiveWidthRules
    : `@media only screen and (max-width: 720px) { ${responsiveWidthRules} }`;

  const handleFrameLoad = () => {
    pinchCleanupRef.current?.();
    const frame = iframeRef.current;
    const doc = frame?.contentDocument;
    if (!frame || !doc?.body || !doc.documentElement) return;

    // Install before optional layout/quote processing can fail.
    linkCleanupRef.current?.();
    linkCleanupRef.current = installEmailLinkHandler(doc);
    const root = doc.querySelector<HTMLElement>('.ew') ?? doc.body;
    // Quote recognition is an enhancement: malformed or unusually nested
    // sender HTML must never prevent the iframe from being measured/revealed.
    // Keep a pristine copy because the transformer mutates the DOM as it goes
    // and may otherwise leave a partially folded, invisible message behind.
    const originalHtml = root.innerHTML;
    try {
      measureMailBody(instance, 'fold-quotes', () => processEmailQuotes(root, { label: prevMsgLabel,
        showLabel: t('mail.reader.showQuote'), hideLabel: t('mail.reader.hideQuote'), quoteMarker, attributionTemplate, expandFirstQuote }));
    } catch (error) {
      root.innerHTML = originalHtml;
      console.error('[EmailHtmlBody] Quote processing failed; displaying original message', error);
    }

    if (platform.isNativeAndroid) {
      root.style.setProperty('width', '100%', 'important');
      root.style.setProperty('max-width', '100%', 'important');
      root.style.setProperty('min-width', '0', 'important');
      root.style.setProperty('overflow-x', 'hidden', 'important');

      const reportLayout = () => {
        const elements = Array.from(root.querySelectorAll<HTMLElement>('*'));
        const widest = elements.reduce<HTMLElement | null>((current, element) => {
          if (!current) return element;
          return element.getBoundingClientRect().width > current.getBoundingClientRect().width ? element : current;
        }, null);
        console.info('[EmailHtmlBody:layout]', JSON.stringify({
          frameClientWidth: frame.clientWidth,
          frameRectWidth: Math.round(frame.getBoundingClientRect().width),
          documentClientWidth: doc.documentElement.clientWidth,
          documentScrollWidth: doc.documentElement.scrollWidth,
          bodyClientWidth: doc.body.clientWidth,
          bodyScrollWidth: doc.body.scrollWidth,
          rootClientWidth: root.clientWidth,
          rootScrollWidth: root.scrollWidth,
          widestTag: widest?.tagName ?? null,
          widestWidth: widest ? Math.round(widest.getBoundingClientRect().width) : null,
        }));
      };
      reportLayout();
      requestAnimationFrame(() => {
        reportLayout();
      });
    }

    if (isDark) {
      doc.querySelectorAll<HTMLElement>('.ew *').forEach(element => {
        if (element.matches('img, video, canvas, iframe, svg, .qt-toggle')) return;
        const computed = frame.contentWindow?.getComputedStyle(element);
        if (!computed?.backgroundImage || computed.backgroundImage === 'none') return;
        const layer = doc.createElement('span');
        layer.className = 'ew-bg-media-layer';
        for (const [property, value] of [
          ['background-image', computed.backgroundImage], ['background-size', computed.backgroundSize],
          ['background-position', computed.backgroundPosition], ['background-repeat', computed.backgroundRepeat],
          ['background-origin', computed.backgroundOrigin], ['background-clip', computed.backgroundClip],
          ['background-attachment', computed.backgroundAttachment],
        ]) layer.style.setProperty(property, value, 'important');
        if (computed.position === 'static') element.style.setProperty('position', 'relative', 'important');
        element.style.setProperty('background-image', 'none', 'important');
        element.classList.add('ew-bg-media-host');
        element.insertBefore(layer, element.firstChild);
      });
    }

    const fitToFrameWidth = () => {
      // A wide Outlook signature must not shrink the surrounding message text.
      const tables = Array.from(root.querySelectorAll<HTMLTableElement>('table'))
        .filter(table => !table.parentElement?.closest('table'));
      for (const table of tables) table.style.removeProperty('zoom');
      for (const table of tables) {
        const availableWidth = Math.min(doc.documentElement.clientWidth, table.parentElement?.clientWidth || doc.documentElement.clientWidth);
        const contentWidth = Math.max(table.scrollWidth, table.getBoundingClientRect().width);
        if (availableWidth > 0 && contentWidth > availableWidth + 1) {
          table.style.setProperty('zoom', String(availableWidth / contentWidth), 'important');
        }
      }
    };

    const resize = (reveal = false) => {
      // Fixed-width sender templates must fit before their overflow is hidden.
      fitToFrameWidth();
      // Document heights include the iframe viewport and would feed its
      // previous height back into the observer on every measurement.
      const bounds = root.getBoundingClientRect();
      const height = Math.ceil(bounds.height + Math.min(0, bounds.top));
      if (height <= 0) return;

      // Apply the initial measurement directly to the element. Going through
      // React here lets WebView paint the arbitrary fallback height for one
      // frame, which makes the message visibly grow after it appears.
      frame.style.height = `${height + 4}px`;
      if (reveal) {
        frame.style.visibility = 'visible';
        onReady?.();
      }
    };
    if (platform.isNativeAndroid) {
      pinchCleanupRef.current = installEmailPinchZoom(frame, root, () => resize());
    }
    resizeObserverRef.current?.disconnect();
    const observer = new ResizeObserver(() => resize());
    observer.observe(frame);
    observer.observe(root);
    resizeObserverRef.current = observer;
    doc.addEventListener('load', () => resize(), true);
    if (platform.isNativeAndroid) {
      // Android may finish its width-constraining layout on the next frame.
      // Keep the frame hidden until that final layout has been measured.
      requestAnimationFrame(() => resize(true));
    } else {
      resize(true);
    }
  };

  const srcdoc = `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<style>
  *, *::before, *::after { box-sizing: border-box; }
  html, body { width: 100%; max-width: 100%; margin: 0; padding: 0; overflow: hidden; }
  .ew {
    width: 100%; max-width: 100%; overflow: hidden;
    padding: 4px 0;
    font-family: -apple-system, 'Helvetica Neue', Arial, sans-serif;
    font-size: ${14 * fontScale}px; line-height: 1.6;
    color: #202124; background: #fff;
    word-break: break-word; overflow-wrap: anywhere;
  }
  img, video, canvas, svg { max-width: 100%; height: auto; }
  a { color: #1a73e8; cursor: pointer; }
  pre, code { white-space: pre-wrap; word-break: break-all; font-size: ${13 * fontScale}px; }
  table { max-width: 100%; }
  ${responsiveWidthStyle}
  blockquote {
    border-left: 3px solid #dadce0;
    margin: 8px 0; padding-left: 12px; color: #70757a;
  }
  .qt { margin-top: 12px; border-radius: 4px; overflow: hidden; }
  .qt-level-1 { --quote-accent: hsl(210 70% 55%); }
  .qt-level-2 { --quote-accent: hsl(145 55% 45%); }
  .qt-level-3 { --quote-accent: hsl(35 80% 50%); }
  .qt-level-4 { --quote-accent: hsl(300 45% 55%); }
  .qt-toggle {
    display: inline-flex; align-items: center; gap: 6px; width: fit-content; max-width: 100%;
    padding: 4px 9px; margin: 3px; font-size: ${12 * fontScale}px;
    background: rgba(127,127,127,.12); border: 0; color: inherit;
    border-radius: 7px; cursor: pointer;
    font-family: -apple-system, 'Helvetica Neue', Arial, sans-serif;
  }
  .qt-toggle:hover { background: rgba(127,127,127,.22); }
  .qt-toggle::before { content: ''; width: 3px; height: 1em; background: var(--quote-accent); border-radius: 2px; }
  .qt-toggle:focus-visible { outline: 2px solid currentColor; outline-offset: 2px; }
  .qt-inner { position: relative; isolation: isolate; padding: 2px 12px 10px; }
  .qt-inner::before {
    content: ''; position: absolute; inset: 0; z-index: -1; pointer-events: none;
    border-inline-start: 3px solid var(--quote-accent); background: color-mix(in srgb, var(--quote-accent) 6%, transparent);
  }
  .qt-inner > :first-child { margin-top: 0; }${darkModeStyle}
  .qt-attribution { margin: 4px 0 10px; font-size: ${12 * fontScale}px; color: #5f6368; }
</style>
</head>
<body>${darkModeSvg}<div class="ew">${safeHtml}</div></body>
</html>`;

  useEffect(() => {
    // WebKit/WebView can swallow an exception raised from an iframe load
    // callback without forwarding it to the parent console. Never let that
    // leave a successfully loaded message at its initial height of zero.
    const fallback = window.setTimeout(() => {
      const frame = iframeRef.current;
      const doc = frame?.contentDocument;
      if (!frame || !doc?.body || !doc.documentElement || frame.style.visibility === 'visible') return;

      linkCleanupRef.current?.();
      linkCleanupRef.current = installEmailLinkHandler(doc);
      const root = doc.querySelector<HTMLElement>('.ew') ?? doc.body;
      // The failed load handler may have stopped after partially folding or
      // restyling the document. Restore the sanitized source before revealing
      // it instead of exposing that intermediate DOM.
      root.innerHTML = safeHtml;
      if (!(root.textContent ?? '').trim() && displayText?.trim()) {
        const fallbackText = doc.createElement('pre');
        fallbackText.style.whiteSpace = 'pre-wrap';
        fallbackText.style.fontFamily = 'inherit';
        fallbackText.textContent = displayText;
        root.replaceChildren(fallbackText);
      }

      const height = Math.ceil(root.getBoundingClientRect().height);
      frame.style.height = `${Math.max(height, 24) + 4}px`;
      frame.style.visibility = 'visible';
      console.warn('[EmailHtmlBody] Restored and revealed message using the iframe load fallback', {
        htmlLength: safeHtml.length,
        textLength: (root.textContent ?? '').trim().length,
        height,
      });
      onReady?.();
    }, 500);

    return () => window.clearTimeout(fallback);
  }, [displayText, onReady, safeHtml, srcdoc]);

  return (
    <iframe
      key={srcdoc}
      ref={iframeRef}
      srcDoc={srcdoc}
      sandbox="allow-same-origin allow-scripts"
      onLoad={() => measureMailBody(instance, 'frame-load', handleFrameLoad)}
      className="mail-email-iframe"
      title="email-body"
    />
  );
}
