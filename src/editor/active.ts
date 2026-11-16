import { useSyncExternalStore } from 'react';
import type { Editor } from '@tiptap/core';
import type { ID } from '../model/types';

let active: Editor | null = null;
let activeElementId: ID | null = null;
/** Whether an editor (or the text bar on its behalf) has the focus: then the text bar shows. */
let editing = false;
const listeners = new Set<() => void>();
const notify = () => listeners.forEach((l) => l());
const subscribe = (cb: () => void) => {
  listeners.add(cb);
  return () => listeners.delete(cb);
};

/** All mounted text box editors by element id. */
export const editorsById = new Map<ID, Editor>();

/** Whether the last user input was typing (editor undo) or a change of the annotations (document undo). */
export let lastInputKind: 'text' | 'page' = 'page';
export function setLastInputKind(kind: 'text' | 'page') {
  lastInputKind = kind;
}

export function setActiveEditor(editor: Editor | null, elementId: ID | null = null) {
  if (active === editor) return;
  active = editor;
  activeElementId = editor ? elementId : null;
  if (!editor) editing = false;
  notify();
}

export function setEditing(on: boolean) {
  if (editing === on) return;
  editing = on;
  notify();
}

export function getActiveEditor(): Editor | null {
  if (active && active.isDestroyed) {
    active = null;
    activeElementId = null;
  }
  return active;
}

export function getActiveElementId(): ID | null {
  return activeElementId;
}

export function useActiveEditor(): Editor | null {
  return useSyncExternalStore(subscribe, () => getActiveEditor());
}

export function useEditing(): boolean {
  return useSyncExternalStore(subscribe, () => editing && !!getActiveEditor());
}

/** Focus is in the text bar or one of its menus (it acts on the last editor then). */
export const inTextBar = (el: Element | null) => !!el?.closest('.text-bar, .popover');

/** The editor that text bar commands act on: the focused one, or the one the bar just took the focus from. */
export function targetEditor(): Editor | null {
  const ed = getActiveEditor();
  if (!ed || ed.isDestroyed) return null;
  if (ed.isFocused || inTextBar(document.activeElement) || editing) return ed;
  return null;
}

/** Takes the focus out of the text box being edited. */
export function blurEditor() {
  const ed = getActiveEditor();
  if (ed?.isFocused) ed.commands.blur();
  const a = document.activeElement as HTMLElement | null;
  if (a?.closest('.text-container')) a.blur();
  setEditing(false);
}
