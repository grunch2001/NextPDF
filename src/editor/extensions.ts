import { Extension, type AnyExtension } from '@tiptap/core';
import StarterKit from '@tiptap/starter-kit';
import { Color, FontFamily, FontSize, TextStyle } from '@tiptap/extension-text-style';
import { Highlight } from '@tiptap/extension-highlight';
import { TextAlign } from '@tiptap/extension-text-align';
import { Subscript } from '@tiptap/extension-subscript';
import { Superscript } from '@tiptap/extension-superscript';
import { TaskItem, TaskList } from '@tiptap/extension-list';
import { TableKit } from '@tiptap/extension-table';

export const FONTS: Array<{ label: string; value: string }> = [
  { label: 'Calibri', value: 'Calibri, Carlito, "Segoe UI", Roboto, sans-serif' },
  { label: 'Arial', value: 'Arial, Helvetica, "Liberation Sans", sans-serif' },
  { label: 'Segoe UI', value: '"Segoe UI", Roboto, "Noto Sans", sans-serif' },
  { label: 'Verdana', value: 'Verdana, "DejaVu Sans", sans-serif' },
  { label: 'Times New Roman', value: '"Times New Roman", Tinos, "Noto Serif", serif' },
  { label: 'Georgia', value: 'Georgia, "Noto Serif", serif' },
  { label: 'Courier New', value: '"Courier New", Cousine, "Roboto Mono", monospace' },
  { label: 'Comic Sans MS', value: '"Comic Sans MS", "Comic Neue", cursive' },
];

export const FONT_SIZES = [8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 32, 36, 48, 72];

/** Font and size of text without own formatting (NextNote's defaults, so text boxes look the same in both apps). */
export const DEFAULT_FONT = 'Calibri';
export const DEFAULT_FONT_SIZE = 11;

export function fontStack(label: string): string {
  return FONTS.find((f) => f.label === label)?.value ?? FONTS[0].value;
}

/** OneNote keyboard shortcuts that TipTap does not have by default (as in NextNote). */
const OneNoteShortcuts = Extension.create({
  name: 'oneNoteShortcuts',
  addKeyboardShortcuts() {
    return {
      'Mod-.': () => this.editor.commands.toggleBulletList(),
      'Mod-/': () => this.editor.commands.toggleOrderedList(),
      'Mod-Shift-n': () => this.editor.chain().setParagraph().unsetAllMarks().run(),
      'Mod-Shift-.': () => {
        const size = parseFloat(String(this.editor.getAttributes('textStyle').fontSize ?? DEFAULT_FONT_SIZE));
        const next = FONT_SIZES.find((s) => s > size) ?? size;
        return this.editor.commands.setFontSize(`${next}pt`);
      },
      'Mod-Shift-,': () => {
        const size = parseFloat(String(this.editor.getAttributes('textStyle').fontSize ?? DEFAULT_FONT_SIZE));
        const next = [...FONT_SIZES].reverse().find((s) => s < size) ?? size;
        return this.editor.commands.setFontSize(`${next}pt`);
      },
      Tab: () => {
        if (this.editor.isActive('listItem')) return this.editor.commands.sinkListItem('listItem');
        if (this.editor.isActive('taskItem')) return this.editor.commands.sinkListItem('taskItem');
        if (this.editor.isActive('table')) return false;
        return this.editor.commands.insertContent('\t');
      },
    };
  },
});

/**
 * NextNote's note tags. NextPDF has no buttons for them, but keeps them (and to-do lists and
 * tables), so that text written in NextNote is not lost when it is edited here.
 */
const KeepTags = Extension.create({
  name: 'noteTags',
  addGlobalAttributes() {
    return [
      {
        types: ['paragraph', 'heading'],
        attributes: {
          tag: {
            default: null,
            parseHTML: (el) => el.getAttribute('data-tag'),
            renderHTML: (attrs) => (attrs.tag ? { 'data-tag': attrs.tag } : {}),
          },
        },
      },
    ];
  },
});

export function editorExtensions(): AnyExtension[] {
  return [
    StarterKit.configure({
      heading: { levels: [1, 2, 3] },
      link: {
        openOnClick: false,
        autolink: true,
        linkOnPaste: true,
        HTMLAttributes: { rel: 'noopener noreferrer nofollow', target: null },
      },
      undoRedo: { depth: 300 },
      dropcursor: false,
    }),
    TextStyle,
    Color,
    FontFamily,
    FontSize,
    Highlight.configure({ multicolor: true }),
    TextAlign.configure({ types: ['heading', 'paragraph'] }),
    Subscript,
    Superscript,
    TaskList,
    TaskItem.configure({
      nested: true,
      a11y: { checkboxLabel: (node, checked) => `Aufgabe ${checked ? 'erledigt' : 'offen'}: ${node.textContent || 'leer'}` },
    }),
    TableKit.configure({ table: { resizable: false, cellMinWidth: 48 } }),
    KeepTags,
    OneNoteShortcuts,
  ];
}
