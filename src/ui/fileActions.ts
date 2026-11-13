import { platform, type FileRef } from '../platform';
import { closeFile, openFile, saveAs, useSession } from '../state/session';

/** Asked when the changes of the open file could not be saved. */
export function confirmLoss(): boolean {
  const s = useSession.getState();
  const why = s.save.kind === 'readonly' || s.save.kind === 'error' ? `\n\n${s.save.message}` : '';
  return window.confirm(`Die Änderungen an „${s.file?.name ?? 'der Datei'}“ konnten nicht gespeichert werden.${why}\n\nTrotzdem schließen? Die Änderungen gehen dann verloren.`);
}

export const fileActions = {
  async open() {
    const ref = await platform.pickOpen();
    if (ref) await openFile(ref, confirmLoss);
  },
  openRef(ref: FileRef) {
    return openFile(ref, confirmLoss);
  },
  saveAs,
  close() {
    return closeFile(confirmLoss);
  },
};
