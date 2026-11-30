import { Extension } from '@tiptap/core';
import { DOMParser, DOMSerializer } from '@tiptap/pm/model';
import { Plugin } from '@tiptap/pm/state';
import MarkdownIt from 'markdown-it';

// Raw HTML is always text, and unsafe link protocols are rejected by markdown-it.
// Tables are left as text: the mail editor does not have table nodes.
const markdown = new MarkdownIt({ html: false, breaks: true }).disable('table');
const formattedTokens = new Set([
  'heading_open', 'bullet_list_open', 'ordered_list_open', 'blockquote_open',
  'fence', 'code_block', 'hr', 'strong_open', 'em_open', 's_open',
  'code_inline', 'link_open', 'image',
]);

export function markdownClipboardHTML(text: string): string | null {
  const tokens = markdown.parse(text, {});
  const hasFormatting = tokens.some(token =>
    formattedTokens.has(token.type) ||
    token.children?.some(child => formattedTokens.has(child.type)),
  );
  return hasFormatting ? markdown.renderer.render(tokens, markdown.options, {}) : null;
}

export const MarkdownPaste = Extension.create({
  name: 'markdownPaste',
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        // ProseMirror calls this only for textual clipboard content, not rich
        // HTML. Its plain flag also covers the native "paste as plain text".
        clipboardTextParser(text, $context, plain, view) {
          const dom = document.createElement('div');
          const html = plain ? null : markdownClipboardHTML(text);
          if (html !== null) {
            dom.innerHTML = html;
          } else {
            // Preserve ProseMirror's normal text-paste behavior and active marks.
            const serializer = DOMSerializer.fromSchema(view.state.schema);
            for (const block of text.split(/(?:\r\n?|\n)+/)) {
              const paragraph = dom.appendChild(document.createElement('p'));
              if (block) {
                paragraph.appendChild(serializer.serializeNode(
                  view.state.schema.text(block, $context.marks()),
                ));
              }
            }
          }
          return DOMParser.fromSchema(view.state.schema).parseSlice(dom, {
            preserveWhitespace: true,
            context: $context,
          });
        },
      },
    })];
  },
});
