import { useState, type ReactNode } from 'react';
import { Check, Eraser, FolderOpen, Hand, LoaderCircle, Menu, Maximize2, Minus, Plus, Redo2, Save, Type, Undo2, X } from 'lucide-react';
import { useEditorState } from '@tiptap/react';
import { getActiveEditor, lastInputKind, useActiveEditor } from '../editor/active';
import { HIGHLIGHTER_INK_COLORS, INK_COLORS } from '../model/colors';
import { docActions, useDoc } from '../state/doc';
import { saveNow, useSession } from '../state/session';
import { useSettings, type ThemeMode } from '../state/settings';
import { useUI, type PenPreset } from '../state/ui';
import { platform } from '../platform';
import { SpectrumPicker } from './ColorPicker';
import { Popover, usePopover } from './Popover';
import { useIsDark } from './theme';
import { viewerApi } from './Viewer';
import { fileActions } from './fileActions';

/** Keeps the focus where it is (buttons must not take it away from the page). */
const keep = (e: React.MouseEvent) => e.preventDefault();

function TButton({
  icon,
  label,
  onClick,
  active,
  disabled,
  title,
}: {
  icon: ReactNode;
  label?: string;
  onClick(e: React.MouseEvent<HTMLButtonElement>): void;
  active?: boolean;
  disabled?: boolean;
  title: string;
}) {
  return (
    <button
      type="button"
      className={`tbtn${active ? ' active' : ''}${label ? ' labeled' : ''}`}
      onMouseDown={keep}
      onClick={onClick}
      disabled={disabled}
      title={title}
      aria-label={title}
      aria-pressed={active}
    >
      {icon}
      {label && <span>{label}</span>}
    </button>
  );
}

function PenEditor({ preset, colors, sizes, onChange }: { preset: PenPreset; colors: string[]; sizes: number[]; onChange(p: Partial<PenPreset>): void }) {
  const [spectrumOpen, setSpectrumOpen] = useState(false);
  const custom = !colors.some((c) => c.toLowerCase() === preset.color.toLowerCase());
  // shrink the preview dots proportionally so the thickest one still fits its button
  const dotScale = Math.min(1, 26 / (Math.max(...sizes) + 2));
  return (
    <div className="pen-editor">
      <div className="pen-sizes">
        {sizes.map((s) => {
          const active = Math.abs(preset.size - s) < 0.01;
          const dot = (s + 2) * dotScale;
          return (
            <button key={s} type="button" className={`pen-size${active ? ' active' : ''}`} onClick={() => onChange({ size: s })} aria-label={`Stärke ${s}`} aria-pressed={active}>
              <span style={{ width: dot, height: dot, background: preset.color }} />
            </button>
          );
        })}
      </div>
      <div className="swatch-grid">
        {colors.map((c) => (
          <button key={c} type="button" className={`swatch${preset.color.toLowerCase() === c.toLowerCase() ? ' current' : ''}`} style={{ background: c }} onClick={() => onChange({ color: c })} aria-label={c} />
        ))}
        <button
          type="button"
          className={`swatch swatch-spectrum${custom ? ' current' : ''}`}
          onClick={() => setSpectrumOpen((o) => !o)}
          aria-label="Eigene Farbe"
          aria-expanded={spectrumOpen}
          title="Eigene Farbe aus dem ganzen Farbspektrum"
        >
          {custom && <span style={{ background: preset.color }} />}
        </button>
      </div>
      {spectrumOpen && <SpectrumPicker color={preset.color} onChange={(color) => onChange({ color })} />}
    </div>
  );
}

function PenButton({ preset, active, kind, onSelect, onChange }: { preset: PenPreset; active: boolean; kind: 'pen' | 'highlighter'; onSelect(): void; onChange(p: Partial<PenPreset>): void }) {
  const pop = usePopover();
  const dark = useIsDark();
  return (
    <span className="pen-btn-wrap">
      <button
        type="button"
        className={`pen-btn ${kind}${active ? ' active' : ''}`}
        onMouseDown={keep}
        onClick={(e) => {
          if (active) pop.toggle(e.currentTarget);
          else onSelect();
        }}
        title={kind === 'pen' ? 'Stift (nochmal tippen für Farbe & Stärke)' : 'Textmarker (nochmal tippen für Farbe & Stärke)'}
        aria-label={kind === 'pen' ? 'Stift' : 'Textmarker'}
        aria-pressed={active}
      >
        <svg viewBox="0 0 24 40" width="18" height="30" aria-hidden="true">
          {kind === 'pen' ? (
            <>
              <path d="M8 13 L12 2 L16 13 Z" fill={preset.color} stroke={dark ? '#bbb' : '#555'} strokeWidth="0.8" />
              <rect x="7" y="13" width="10" height="25" rx="2" fill={dark ? '#e6e6e6' : '#fafafa'} stroke={dark ? '#bbb' : '#666'} strokeWidth="0.8" />
              <rect x="7" y="16" width="10" height={Math.min(10, 3 + preset.size)} fill={preset.color} />
            </>
          ) : (
            <>
              <path d="M7 12 L9 3 L17 3 L17 12 Z" fill={preset.color} stroke={dark ? '#bbb' : '#555'} strokeWidth="0.8" />
              <rect x="6" y="12" width="12" height="26" rx="2" fill={preset.color} opacity="0.85" stroke={dark ? '#bbb' : '#666'} strokeWidth="0.8" />
            </>
          )}
        </svg>
      </button>
      {pop.open && (
        <Popover anchor={pop.anchor} onClose={pop.close}>
          <PenEditor
            preset={preset}
            colors={kind === 'pen' ? INK_COLORS : HIGHLIGHTER_INK_COLORS}
            sizes={kind === 'pen' ? [1, 1.5, 2.5, 4, 6, 9, 14] : [8, 12, 16, 22, 30]}
            onChange={onChange}
          />
        </Popover>
      )}
    </span>
  );
}

function EraserButton() {
  const tool = useUI((s) => s.tool);
  const mode = useUI((s) => s.eraserMode);
  const size = useUI((s) => s.eraserSize);
  const pop = usePopover();
  return (
    <span>
      <TButton
        icon={<Eraser size={20} />}
        title="Radierer (nochmal tippen für Art & Größe)"
        active={tool === 'eraser'}
        onClick={(e) => {
          if (tool === 'eraser') pop.toggle(e.currentTarget);
          else useUI.getState().setTool('eraser');
        }}
      />
      {pop.open && (
        <Popover anchor={pop.anchor} onClose={pop.close} className="menu-pop">
          <button type="button" className={`menu-item${mode === 'stroke' ? ' active' : ''}`} onClick={() => useUI.setState({ eraserMode: 'stroke' })}>
            Ganze Striche radieren
          </button>
          <button type="button" className={`menu-item${mode === 'point' ? ' active' : ''}`} onClick={() => useUI.setState({ eraserMode: 'point' })}>
            Punktgenau radieren
          </button>
          <div className="menu-sep" />
          {(
            [
              ['Klein', 8],
              ['Mittel', 16],
              ['Groß', 32],
            ] as const
          ).map(([label, s]) => (
            <button key={label} type="button" className={`menu-item${size === s ? ' active' : ''}`} onClick={() => useUI.setState({ eraserSize: s })}>
              Radierer {label}
            </button>
          ))}
        </Popover>
      )}
    </span>
  );
}

function Toggle({ label, value, onChange }: { label: string; value: boolean; onChange(v: boolean): void }) {
  return (
    <label className="menu-item menu-check">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function MainMenu() {
  const pop = usePopover();
  const st = useSettings();
  const open = useSession((s) => s.status === 'open');
  const run = (fn: () => void) => () => {
    pop.close();
    fn();
  };
  const themes: Array<[ThemeMode, string]> = [
    ['system', 'Wie System'],
    ['light', 'Hell'],
    ['dark', 'Dunkel'],
  ];
  return (
    <span>
      <TButton icon={<Menu size={20} />} title="Menü" active={pop.open} onClick={(e) => pop.toggle(e.currentTarget)} />
      {pop.open && (
        <Popover anchor={pop.anchor} onClose={pop.close} className="menu-pop main-menu">
          <button type="button" className="menu-item" onClick={run(() => void fileActions.open())}>
            <FolderOpen size={16} /> PDF öffnen …
          </button>
          <button type="button" className="menu-item" disabled={!open} onClick={run(() => void fileActions.saveAs())}>
            <Save size={16} /> Speichern unter …
          </button>
          <button type="button" className="menu-item" disabled={!open} onClick={run(() => void fileActions.close())}>
            <X size={16} /> Schließen
          </button>
          <div className="menu-sep" />
          <div className="menu-label">Stift</div>
          <Toggle label="S Pen zeichnet immer (auch mit der Hand)" value={st.penAlwaysDraws} onChange={(v) => st.set('penAlwaysDraws', v)} />
          <Toggle label="Mit dem Finger zeichnen" value={st.drawWithFinger} onChange={(v) => st.set('drawWithFinger', v)} />
          {platform.kind === 'android' && <Toggle label="Seitentaste radiert" value={st.penButtonErases} onChange={(v) => st.set('penButtonErases', v)} />}
          <Toggle label="Strichstärke folgt dem Druck" value={st.pressure} onChange={(v) => st.set('pressure', v)} />
          <div className="menu-sep" />
          <div className="menu-label">Darstellung</div>
          <div className="menu-segments">
            {themes.map(([id, label]) => (
              <button key={id} type="button" className={st.theme === id ? 'active' : ''} onClick={() => st.set('theme', id)}>
                {label}
              </button>
            ))}
          </div>
        </Popover>
      )}
    </span>
  );
}

/** Undo/redo: in the text box after typing (the editor's own history), otherwise the annotations'. */
function doUndo() {
  const ed = getActiveEditor();
  if (ed && lastInputKind === 'text' && ed.can().undo()) ed.chain().focus().undo().run();
  else docActions.undo();
}

function doRedo() {
  const ed = getActiveEditor();
  if (ed && lastInputKind === 'text' && ed.can().redo()) ed.chain().focus().redo().run();
  else docActions.redo();
}

function UndoRedo() {
  const canUndo = useDoc((s) => s.undoStack.length > 0);
  const canRedo = useDoc((s) => s.redoStack.length > 0);
  const editor = useActiveEditor();
  const ed = useEditorState({
    editor,
    selector: ({ editor: e }) => ({ undo: e?.can().undo() ?? false, redo: e?.can().redo() ?? false }),
  });
  return (
    <>
      <TButton icon={<Undo2 size={20} />} title="Rückgängig (Strg+Z)" disabled={!canUndo && !ed?.undo} onClick={doUndo} />
      <TButton icon={<Redo2 size={20} />} title="Wiederholen (Strg+Y)" disabled={!canRedo && !ed?.redo} onClick={doRedo} />
    </>
  );
}

function SaveStatus() {
  const save = useSession((s) => s.save);
  const locked = useSession((s) => s.locked);
  if (locked) return null;
  switch (save.kind) {
    case 'saved':
      return (
        <span className="save-status ok" title="Alle Änderungen sind in der Datei gespeichert">
          <Check size={15} /> Gespeichert
        </span>
      );
    case 'pending':
    case 'saving':
      return (
        <button type="button" className="save-status busy" onClick={() => void saveNow()} title="Jetzt speichern (Strg+S)">
          <LoaderCircle size={15} className={save.kind === 'saving' ? 'spin' : ''} /> {save.kind === 'saving' ? 'Wird gespeichert …' : 'Ungespeichert'}
        </button>
      );
    default:
      return (
        <span className="save-status bad">
          <X size={15} /> Nicht gespeichert
        </span>
      );
  }
}

export function Toolbar() {
  const ui = useUI();
  const file = useSession((s) => s.file);
  const open = useSession((s) => s.status === 'open');
  const locked = useSession((s) => !!s.locked);
  const tool = ui.tool;
  const inkDisabled = !open || locked;
  return (
    <header className="toolbar">
      <div className="tb-group tb-file">
        <MainMenu />
        {file ? (
          <div className="tb-title">
            <span className="tb-name" title={file.name}>
              {file.name.replace(/\.pdf$/i, '')}
            </span>
            {open && <SaveStatus />}
          </div>
        ) : (
          <span className="tb-name">NextPDF</span>
        )}
      </div>
      {open && (
        <div className="tb-group tb-tools" role="toolbar" aria-label="Werkzeuge">
          <TButton icon={<Hand size={20} />} title="Hand: blättern und zoomen" active={tool === 'hand'} onClick={() => ui.setTool('hand')} />
          <div className="tb-sep" />
          {ui.pens.map((p, i) => (
            <PenButton
              key={`p${i}`}
              preset={p}
              kind="pen"
              active={!inkDisabled && tool === 'pen' && ui.penIndex === i}
              onSelect={() => !inkDisabled && ui.setPen(i)}
              onChange={(patch) => ui.setPen(i, patch)}
            />
          ))}
          {ui.highlighters.map((p, i) => (
            <PenButton
              key={`h${i}`}
              preset={p}
              kind="highlighter"
              active={!inkDisabled && tool === 'highlighter' && ui.highlighterIndex === i}
              onSelect={() => !inkDisabled && ui.setHighlighter(i)}
              onChange={(patch) => ui.setHighlighter(i, patch)}
            />
          ))}
          {!inkDisabled && <EraserButton />}
          {!inkDisabled && (
            <TButton icon={<Type size={20} />} title="Text: auf die Seite tippen, um ein Textfeld einzufügen" active={tool === 'text'} onClick={() => ui.setTool('text')} />
          )}
          <div className="tb-sep" />
          <UndoRedo />
        </div>
      )}
      {open && (
        <div className="tb-group tb-zoom">
          <TButton icon={<Minus size={18} />} title="Verkleinern (Strg+-)" onClick={() => viewerApi.zoomTo(ui.zoom / 1.15)} />
          <button type="button" className="zoom-value" onMouseDown={keep} onClick={() => viewerApi.zoomTo(1)} title="Auf 100 % zurücksetzen">
            {Math.round(ui.zoom * 100)} %
          </button>
          <TButton icon={<Plus size={18} />} title="Vergrößern (Strg++)" onClick={() => viewerApi.zoomTo(ui.zoom * 1.15)} />
          <TButton icon={<Maximize2 size={17} />} title="Seitenbreite (Strg+0)" onClick={() => viewerApi.fitWidth()} />
        </div>
      )}
    </header>
  );
}
