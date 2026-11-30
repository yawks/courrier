// @vitest-environment jsdom
import { Editor } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MarkdownPaste, markdownClipboardHTML } from './markdownPaste';

const editors: Editor[] = [];
function createEditor(content = '') {
  const editor = new Editor({
    enablePasteRules: false,
    extensions: [StarterKit, MarkdownPaste],
    content,
    editorProps: { handleScrollToSelection: () => true },
  });
  editors.push(editor);
  return editor;
}

function paste(editor: Editor, text: string, html = '', plain = false) {
  const event = new Event('paste', { bubbles: true, cancelable: true });
  Object.defineProperty(event, 'clipboardData', { value: {
    getData: (type: string) => type === 'text/html' ? html : type === 'text/plain' ? text : '',
    files: [],
    items: [],
  } });
  if (plain) editor.view.pasteText(text, event as ClipboardEvent);
  else editor.view.dom.dispatchEvent(event);
  return event;
}

afterEach(() => {
  editors.splice(0).forEach(editor => editor.destroy());
});

describe('Markdown clipboard paste', () => {
  it('formats headings, inline marks, nested lists, quotes, links and code', () => {
    const editor = createEditor();
    const event = paste(editor, [
      '# Bonjour', '', '**Gras**, *italique*, ~~barré~~ et `code`.',
      '', '- Premier', '  - Enfant', '- Second',
      '', '1. Étape', '2. Suite', '', '> Citation',
      '', '[Site](https://example.com)', '', '```js', 'const x = 1;', '```',
    ].join('\n'));
    expect(event.defaultPrevented).toBe(true);
    const html = editor.getHTML();
    for (const fragment of [
      '<h1>Bonjour</h1>', '<strong>Gras</strong>', '<em>italique</em>',
      '<s>barré</s>', '<code>code</code>', '<ul>', '<ol>', '<blockquote>',
      'href="https://example.com"', '<pre><code class="language-js">const x = 1;',
    ]) expect(html).toContain(fragment);
    expect(editor.view.dom.querySelectorAll('ul ul')).toHaveLength(1);
  });

  it('replaces only the selection, not surrounding content, and supports undo', () => {
    const editor = createEditor('<p>Avant remplacer après</p><p>Signature</p>');
    editor.commands.setTextSelection({ from: 7, to: 16 });
    paste(editor, '**nouveau**');
    expect(editor.getHTML()).toBe('<p>Avant <strong>nouveau</strong> après</p><p>Signature</p>');
    editor.commands.undo();
    expect(editor.getHTML()).toBe('<p>Avant remplacer après</p><p>Signature</p>');
  });

  it('keeps rich HTML clipboard formatting rather than interpreting its text as Markdown', () => {
    const editor = createEditor();
    paste(editor, '**littéral**', '<p><em>**littéral**</em></p>');
    expect(editor.getHTML()).toBe('<p><em>**littéral**</em></p>');
  });

  it('leaves normal text alone and preserves line breaks', () => {
    expect(markdownClipboardHTML('Bonjour,\nRendez-vous à 10h.\nMerci !')).toBeNull();
    const editor = createEditor();
    paste(editor, 'Bonjour,\r\nRendez-vous à 10h.\r\nMerci !');
    expect(editor.getHTML()).toBe('<p>Bonjour,</p><p>Rendez-vous à 10h.</p><p>Merci !</p>');
  });

  it('keeps Markdown and HTML literal when explicitly pasting plain text', () => {
    const editor = createEditor();
    paste(editor, '**littéral** <b>texte</b>', '', true);
    expect(editor.getHTML()).toBe('<p>**littéral** &lt;b&gt;texte&lt;/b&gt;</p>');
  });

  it('does not interpret Markdown pasted inside a code block', () => {
    const editor = createEditor('<pre><code></code></pre>');
    editor.commands.setTextSelection(1);
    paste(editor, '**littéral**\n# titre');
    expect(editor.view.dom.querySelector('pre')?.textContent).toBe('**littéral**\n# titre');
    expect(editor.view.dom.querySelector('strong, h1')).toBeNull();
  });

  it('escapes raw HTML and rejects unsafe Markdown links', () => {
    const editor = createEditor();
    const alert = vi.spyOn(window, 'alert').mockImplementation(() => {});
    paste(editor, '**Texte** <script>alert(1)</script>\n\n[lien](javascript:alert(1))');
    expect(editor.getHTML()).toContain('&lt;script&gt;');
    expect(editor.view.dom.querySelector('script, [onclick], a[href^="javascript:"]')).toBeNull();
    expect(editor.getText()).toContain('[lien](javascript:alert(1))');
    expect(alert).not.toHaveBeenCalled();
    alert.mockRestore();
  });
});
