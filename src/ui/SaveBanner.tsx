import { Lock, TriangleAlert } from 'lucide-react';
import { saveNow, useSession } from '../state/session';
import { fileActions } from './fileActions';

/** Shown when the strokes cannot go into the file: read-only source, an error, or a locked PDF. */
export function SaveBanner() {
  const save = useSession((s) => s.save);
  const locked = useSession((s) => s.locked);
  const open = useSession((s) => s.status === 'open');
  if (!open) return null;
  if (locked) {
    return (
      <div className="banner" role="status">
        <Lock size={16} />
        <span>{locked}</span>
      </div>
    );
  }
  if (save.kind === 'readonly') {
    return (
      <div className="banner warn" role="alert">
        <TriangleAlert size={16} />
        <span>
          {save.message} Speichere die PDF an einem anderen Ort, dann wird dort automatisch weiter gespeichert.
        </span>
        <button type="button" className="btn primary small" onClick={() => void fileActions.saveAs()}>
          Speichern unter …
        </button>
      </div>
    );
  }
  if (save.kind === 'error') {
    return (
      <div className="banner error" role="alert">
        <TriangleAlert size={16} />
        <span>Speichern fehlgeschlagen: {save.message}</span>
        <button
          type="button"
          className="btn small"
          onClick={() => {
            useSession.setState({ save: { kind: 'pending' } });
            void saveNow();
          }}
        >
          Erneut versuchen
        </button>
        <button type="button" className="btn primary small" onClick={() => void fileActions.saveAs()}>
          Speichern unter …
        </button>
      </div>
    );
  }
  return null;
}
