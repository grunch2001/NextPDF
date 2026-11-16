import { memo, useEffect, useLayoutEffect, useRef } from 'react';
import { EditorContent, useEditor } from '@tiptap/react';
import type { JSONContent } from '@tiptap/core';
import { editorExtensions } from '../editor/extensions';
import { blurEditor, editorsById, getActiveEditor, inTextBar, setActiveEditor, setEditing, setLastInputKind } from '../editor/active';
import { isDocEmpty } from '../model/text';
import type { ID, TextElement } from '../model/types';
import { docActions, draftTexts, measured, useDoc } from '../state/doc';
import { useUI } from '../state/ui';

/** A box nothing was typed into goes away when it loses the focus. */
function removeIfEmpty(id: ID) {
  const el = useDoc.getState().elements[id];
  if (!el || el.type !== 'text') return;
  const editor = editorsById.get(id);
  if (editor?.isFocused || inTextBar(document.activeElement)) return;
  if (isDocEmpty(editor ? editor.getJSON() : el.doc)) {
    // a box that was never saved leaves nothing behind; one that was is deleted (and can be brought back)
    const draft = draftTexts.has(id);
    docActions.remove([id], !draft);
  }
}

/** Follows a pointer until it lifts. */
function track(e: React.PointerEvent, onMove: (ev: PointerEvent) => void, onEnd: () => void) {
  const target = e.currentTarget as HTMLElement;
  target.setPointerCapture(e.pointerId);
  const up = () => {
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', up);
    target.removeEventListener('pointercancel', up);
    onEnd();
  };
  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', up);
  target.addEventListener('pointercancel', up);
}

/** A text box on the PDF: a rich text editor (like NextNote's text containers), with a grip to move it and a handle for its width. */
export const TextBox = memo(function TextBox({ el, readOnly }: { el: TextElement; readOnly: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const lastDoc = useRef<JSONContent>(el.doc);
  const idRef = useRef(el.id);

  const editor = useEditor(
    {
      extensions: editorExtensions(),
      content: el.doc,
      editable: !readOnly,
      immediatelyRender: true,
      shouldRerenderOnTransaction: false,
      editorProps: {
        attributes: { class: 'nn-editor', spellcheck: 'true' },
        handleKeyDown: (_view, event) => {
          if (event.key !== 'Escape') return false;
          blurEditor();
          return true;
        },
      },
      onUpdate: ({ editor: ed }) => {
        const doc = ed.getJSON();
        lastDoc.current = doc;
        setLastInputKind('text');
        docActions.setTextDoc(idRef.current, doc);
      },
      onFocus: ({ editor: ed }) => {
        setActiveEditor(ed, idRef.current);
        setEditing(true);
        setLastInputKind('text');
      },
      onBlur: () => {
        const id = idRef.current;
        setTimeout(() => {
          const ed = editorsById.get(id);
          if (getActiveEditor() === ed && !ed?.isFocused && !inTextBar(document.activeElement)) setEditing(false);
          removeIfEmpty(id);
        }, 200);
      },
    },
    [],
  );

  // changes that came from elsewhere (another app changed the file)
  useEffect(() => {
    if (!editor || el.doc === lastDoc.current) return;
    lastDoc.current = el.doc;
    if (!editor.isFocused) editor.commands.setContent(el.doc, { emitUpdate: false });
  }, [el.doc, editor]);

  useEffect(() => {
    editor?.setEditable(!readOnly);
  }, [editor, readOnly]);

  useLayoutEffect(() => {
    if (!editor) return;
    editorsById.set(el.id, editor);
    return () => {
      editorsById.delete(el.id);
      if (getActiveEditor() === editor) setActiveEditor(null);
    };
  }, [editor, el.id]);

  const focusReq = useDoc((s) => (s.focusRequest?.id === el.id ? s.focusRequest : null));
  useEffect(() => {
    if (!focusReq || !editor) return;
    docActions.requestFocus(null);
    requestAnimationFrame(() => {
      if (focusReq.clientX !== undefined && focusReq.clientY !== undefined) {
        const pos = editor.view.posAtCoords({ left: focusReq.clientX, top: focusReq.clientY });
        editor.chain().focus().setTextSelection(pos?.pos ?? editor.state.doc.content.size).run();
      } else editor.commands.focus('end');
    });
  }, [focusReq, editor]);

  // its size on screen, so that the PDF version gets the same size
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const report = () => measured.set(el.id, { w: node.offsetWidth, h: node.offsetHeight });
    const ro = new ResizeObserver(report);
    ro.observe(node);
    report();
    return () => ro.disconnect();
  }, [el.id]);

  const startMove = (e: React.PointerEvent) => {
    if (readOnly) return;
    e.preventDefault();
    e.stopPropagation();
    const { clientX: sx, clientY: sy } = e;
    const x0 = el.x;
    const y0 = el.y;
    let moved = false;
    docActions.beginBatch();
    track(
      e,
      (ev) => {
        const z = useUI.getState().zoom;
        const dx = (ev.clientX - sx) / z;
        const dy = (ev.clientY - sy) / z;
        if (!moved && Math.hypot(dx, dy) < 2) return;
        moved = true;
        docActions.update({ [el.id]: { x: Math.round(Math.max(0, x0 + dx)), y: Math.round(Math.max(0, y0 + dy)) } });
      },
      () => {
        docActions.endBatch();
        if (!moved) editor?.commands.focus();
      },
    );
  };

  const startResize = (e: React.PointerEvent) => {
    if (readOnly) return;
    e.preventDefault();
    e.stopPropagation();
    const sx = e.clientX;
    const w0 = ref.current?.offsetWidth ?? 200;
    docActions.beginBatch();
    track(
      e,
      (ev) => {
        const z = useUI.getState().zoom;
        docActions.update({ [el.id]: { w: Math.max(60, Math.round(w0 + (ev.clientX - sx) / z)) } });
      },
      () => docActions.endBatch(),
    );
  };

  return (
    <div
      ref={ref}
      className={`text-container${el.w ? ' fixed-width' : ''}${el.layout === 'onenote' ? ' onenote-layout' : ''}`}
      style={{ left: el.x, top: el.y, width: el.w ?? undefined }}
      data-el={el.id}
    >
      <div className="tc-grip" data-own-pointer onPointerDown={startMove} title="Verschieben">
        <span />
      </div>
      <EditorContent editor={editor} className="tc-editor" />
      <div className="tc-resize" data-own-pointer onPointerDown={startResize} title="Breite ändern" />
    </div>
  );
});
