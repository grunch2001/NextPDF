import { useState, type ReactNode } from 'react';
import { useEditorState } from '@tiptap/react';
import type { ChainedCommands, Editor } from '@tiptap/core';
import {
  AlignCenter,
  AlignLeft,
  AlignRight,
  Baseline,
  Bold,
  ChevronDown,
  Highlighter,
  IndentDecrease,
  IndentIncrease,
  Italic,
  List,
  ListOrdered,
  RemoveFormatting,
  Strikethrough,
  Subscript,
  Superscript,
  Trash2,
  Underline,
} from 'lucide-react';
import { DEFAULT_FONT, DEFAULT_FONT_SIZE, FONT_SIZES, FONTS, fontStack } from '../editor/extensions';
import { blurEditor, editorsById, getActiveEditor, getActiveElementId, targetEditor, useActiveEditor, useEditing } from '../editor/active';
import { useSession } from '../state/session';
import { useUI } from '../state/ui';
import { HIGHLIGHT_COLORS, TEXT_COLORS } from '../model/colors';
import { docActions } from '../state/doc';
import { Popover, usePopover } from './Popover';
import { viewerApi } from './Viewer';

/** Keeps the focus (and the selection) in the text box. */
const keep = (e: React.SyntheticEvent) => e.preventDefault();

function RButton({ icon, onClick, active, disabled, title }: { icon: ReactNode; onClick(): void; active?: boolean; disabled?: boolean; title: string }) {
  return (
    <button
      type="button"
      className={`rbtn${active ? ' active' : ''}`}
      onMouseDown={keep}
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={active}
    >
      {icon}
    </button>
  );
}

function Group({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="rgroup" role="group" aria-label={label}>
      <div className="rgroup-items">{children}</div>
      <div className="rgroup-label">{label}</div>
    </div>
  );
}

/** Runs a command on the text box being edited, or puts a new one into the middle of the view first. */
function withEditor(fn: (chain: ChainedCommands, editor: Editor) => void) {
  const ed = targetEditor();
  if (ed && !ed.isDestroyed) {
    fn(ed.chain().focus(), ed);
    return;
  }
  const id = viewerApi.createTextInView();
  if (!id) return;
  let tries = 0;
  const wait = () => {
    const e = editorsById.get(id);
    if (e) fn(e.chain().focus('end'), e);
    else if (tries++ < 30) setTimeout(wait, 30);
  };
  wait();
}

function ColorGrid({ colors, onPick, extra }: { colors: string[]; onPick(c: string | null): void; extra: string }) {
  return (
    <div className="color-pop">
      <button type="button" className="color-none" onMouseDown={keep} onClick={() => onPick(null)}>
        {extra}
      </button>
      <div className="swatch-grid">
        {colors.map((c) => (
          <button key={c} type="button" className="swatch" style={{ background: c }} onMouseDown={keep} onClick={() => onPick(c)} aria-label={c} />
        ))}
      </div>
    </div>
  );
}

function SplitColorButton({ icon, title, current, colors, extra, apply }: { icon: ReactNode; title: string; current: string; colors: string[]; extra: string; apply(c: string | null): void }) {
  const pop = usePopover();
  return (
    <span className="split">
      <button type="button" className="rbtn color-btn" onMouseDown={keep} onClick={() => apply(current)} title={title} aria-label={title}>
        {icon}
        <span className="color-bar" style={{ background: current }} />
      </button>
      <button type="button" className="rbtn caret" onMouseDown={keep} onClick={(e) => pop.toggle(e.currentTarget)} aria-label={`${title} wählen`}>
        <ChevronDown size={12} />
      </button>
      {pop.open && (
        <Popover anchor={pop.anchor} onClose={pop.close}>
          <ColorGrid
            colors={colors}
            extra={extra}
            onPick={(c) => {
              apply(c);
              pop.close();
            }}
          />
        </Popover>
      )}
    </span>
  );
}

const STYLES = [
  ['h1', 'Überschrift 1', (c: ChainedCommands) => c.setHeading({ level: 1 })],
  ['h2', 'Überschrift 2', (c: ChainedCommands) => c.setHeading({ level: 2 })],
  ['h3', 'Überschrift 3', (c: ChainedCommands) => c.setHeading({ level: 3 })],
  ['p', 'Standard', (c: ChainedCommands) => c.setParagraph()],
  ['quote', 'Zitat', (c: ChainedCommands) => c.setParagraph().toggleBlockquote()],
  ['code', 'Code', (c: ChainedCommands) => c.toggleCodeBlock()],
] as const;

/** Formatting of text boxes: what NextNote's "Start" tab offers (without note tags). */
export function TextBar() {
  const editor = useActiveEditor();
  const [textColor, setTextColor] = useState('#C00000');
  const [hlColor, setHlColor] = useState('#FFFF00');
  const st = useEditorState({
    editor,
    selector: ({ editor: e }) => {
      if (!e) return null;
      const ts = e.getAttributes('textStyle');
      return {
        bold: e.isActive('bold'),
        italic: e.isActive('italic'),
        underline: e.isActive('underline'),
        strike: e.isActive('strike'),
        sub: e.isActive('subscript'),
        sup: e.isActive('superscript'),
        bullet: e.isActive('bulletList'),
        ordered: e.isActive('orderedList'),
        left: e.isActive({ textAlign: 'left' }),
        center: e.isActive({ textAlign: 'center' }),
        right: e.isActive({ textAlign: 'right' }),
        h1: e.isActive('heading', { level: 1 }),
        h2: e.isActive('heading', { level: 2 }),
        h3: e.isActive('heading', { level: 3 }),
        quote: e.isActive('blockquote'),
        code: e.isActive('codeBlock'),
        fontFamily: (ts.fontFamily as string | undefined) ?? null,
        fontSize: (ts.fontSize as string | undefined) ?? null,
      };
    },
  });
  const run = (fn: (c: ChainedCommands) => ChainedCommands) => withEditor((c) => void fn(c).run());
  const fontLabel = st?.fontFamily ? (FONTS.find((f) => f.value === st.fontFamily)?.label ?? st.fontFamily.split(',')[0].replace(/"/g, '')) : DEFAULT_FONT;
  const sizeValue = st?.fontSize ? parseFloat(st.fontSize) : DEFAULT_FONT_SIZE;
  const style = st?.h1 ? 'h1' : st?.h2 ? 'h2' : st?.h3 ? 'h3' : st?.quote ? 'quote' : st?.code ? 'code' : 'p';
  const listItem = () => (getActiveEditor()?.isActive('taskItem') ? 'taskItem' : 'listItem');

  return (
    <div className="text-bar" role="toolbar" aria-label="Text formatieren">
      <Group label="Schriftart">
        <div className="rstack">
          <div className="rrow">
            <select className="rselect font" value={fontLabel} aria-label="Schriftart" onChange={(e) => run((c) => c.setFontFamily(fontStack(e.target.value)))}>
              {FONTS.map((f) => (
                <option key={f.label} value={f.label} style={{ fontFamily: f.value }}>
                  {f.label}
                </option>
              ))}
              {!FONTS.some((f) => f.label === fontLabel) && <option value={fontLabel}>{fontLabel}</option>}
            </select>
            <select className="rselect size" value={sizeValue} aria-label="Schriftgrad" onChange={(e) => run((c) => c.setFontSize(`${e.target.value}pt`))}>
              {FONT_SIZES.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
              {!FONT_SIZES.includes(sizeValue) && <option value={sizeValue}>{sizeValue}</option>}
            </select>
          </div>
          <div className="rrow">
            <RButton icon={<Bold size={17} />} title="Fett (Strg+B)" active={st?.bold} onClick={() => run((c) => c.toggleBold())} />
            <RButton icon={<Italic size={17} />} title="Kursiv (Strg+I)" active={st?.italic} onClick={() => run((c) => c.toggleItalic())} />
            <RButton icon={<Underline size={17} />} title="Unterstrichen (Strg+U)" active={st?.underline} onClick={() => run((c) => c.toggleUnderline())} />
            <RButton icon={<Strikethrough size={17} />} title="Durchgestrichen" active={st?.strike} onClick={() => run((c) => c.toggleStrike())} />
            <RButton icon={<Subscript size={17} />} title="Tiefgestellt" active={st?.sub} onClick={() => run((c) => c.toggleSubscript())} />
            <RButton icon={<Superscript size={17} />} title="Hochgestellt" active={st?.sup} onClick={() => run((c) => c.toggleSuperscript())} />
            <SplitColorButton
              icon={<Highlighter size={17} />}
              title="Texthervorhebungsfarbe"
              current={hlColor}
              colors={HIGHLIGHT_COLORS}
              extra="Keine Farbe"
              apply={(c) => {
                if (c) {
                  setHlColor(c);
                  run((ch) => ch.setHighlight({ color: c }));
                } else run((ch) => ch.unsetHighlight());
              }}
            />
            <SplitColorButton
              icon={<Baseline size={17} />}
              title="Schriftfarbe"
              current={textColor}
              colors={TEXT_COLORS}
              extra="Automatisch"
              apply={(c) => {
                if (c) {
                  setTextColor(c);
                  run((ch) => ch.setColor(c));
                } else run((ch) => ch.unsetColor());
              }}
            />
            <RButton icon={<RemoveFormatting size={17} />} title="Formatierung löschen" onClick={() => run((c) => c.unsetAllMarks().clearNodes())} />
          </div>
        </div>
      </Group>
      <Group label="Absatz">
        <div className="rstack">
          <div className="rrow">
            <RButton icon={<List size={17} />} title="Aufzählung (Strg+.)" active={st?.bullet} onClick={() => run((c) => c.toggleBulletList())} />
            <RButton icon={<ListOrdered size={17} />} title="Nummerierung (Strg+/)" active={st?.ordered} onClick={() => run((c) => c.toggleOrderedList())} />
            <RButton icon={<IndentDecrease size={17} />} title="Einzug verkleinern" onClick={() => run((c) => c.liftListItem(listItem()))} />
            <RButton icon={<IndentIncrease size={17} />} title="Einzug vergrößern" onClick={() => run((c) => c.sinkListItem(listItem()))} />
          </div>
          <div className="rrow">
            <RButton icon={<AlignLeft size={17} />} title="Linksbündig" active={st?.left} onClick={() => run((c) => c.setTextAlign('left'))} />
            <RButton icon={<AlignCenter size={17} />} title="Zentriert" active={st?.center} onClick={() => run((c) => c.setTextAlign('center'))} />
            <RButton icon={<AlignRight size={17} />} title="Rechtsbündig" active={st?.right} onClick={() => run((c) => c.setTextAlign('right'))} />
          </div>
        </div>
      </Group>
      <Group label="Formatvorlagen">
        <div className="styles-list">
          {STYLES.map(([key, label, fn]) => (
            <button key={key} type="button" className={`style-chip style-${key}${style === key ? ' active' : ''}`} onMouseDown={keep} onClick={() => run(fn)}>
              {label}
            </button>
          ))}
        </div>
      </Group>
      <Group label="Textfeld">
        <RButton
          icon={<Trash2 size={18} />}
          title="Textfeld löschen"
          disabled={!editor}
          onClick={() => {
            const id = getActiveElementId();
            if (!id) return;
            blurEditor();
            docActions.remove([id]);
          }}
        />
      </Group>
    </div>
  );
}

/** The text bar shows while a text box is edited or the text tool is chosen. */
export function TextBarSlot() {
  const editing = useEditing();
  const textTool = useUI((s) => s.tool === 'text');
  const can = useSession((s) => s.status === 'open' && !s.locked);
  return can && (editing || textTool) ? <TextBar /> : null;
}
