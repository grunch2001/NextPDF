import type { JSONContent } from '@tiptap/core';

const BLOCK_TYPES = new Set(['paragraph', 'heading', 'listItem', 'taskItem', 'blockquote', 'codeBlock', 'tableCell', 'tableHeader', 'horizontalRule']);

/** Plain text of a TipTap document, blocks separated by newlines. */
export function docToText(doc: JSONContent | undefined): string {
  if (!doc) return '';
  const parts: string[] = [];
  const walk = (node: JSONContent) => {
    if (node.type === 'text' && node.text) parts.push(node.text);
    else if (node.type === 'hardBreak') parts.push('\n');
    if (node.content) for (const child of node.content) walk(child);
    if (node.type && BLOCK_TYPES.has(node.type)) parts.push('\n');
  };
  walk(doc);
  return parts.join('').replace(/\n{2,}/g, '\n').trim();
}

/** Nothing typed yet (an empty box goes away when it loses the focus). */
export function isDocEmpty(doc: JSONContent | undefined): boolean {
  if (!doc || !doc.content || doc.content.length === 0) return true;
  const hasStructure = (node: JSONContent): boolean => {
    if (node.type === 'text' && node.text && node.text.trim()) return true;
    if (['table', 'horizontalRule', 'taskList', 'image', 'bulletList', 'orderedList'].includes(node.type ?? '')) return true;
    if (node.attrs && (node.attrs as Record<string, unknown>).tag) return true;
    return (node.content ?? []).some(hasStructure);
  };
  return !doc.content.some(hasStructure);
}

export function paragraphDoc(text: string): JSONContent {
  const lines = text.split(/\r?\n/);
  return {
    type: 'doc',
    content: lines.map((line) => (line ? { type: 'paragraph', content: [{ type: 'text', text: line }] } : { type: 'paragraph' })),
  };
}
