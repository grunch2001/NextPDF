import { FileText, FolderOpen, X } from 'lucide-react';
import { platform } from '../platform';
import { forgetRecent, useRecent } from '../state/session';
import { fileActions } from './fileActions';

const when = (ts: number) =>
  new Date(ts).toLocaleString('de-DE', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

/** Shown when no file is open: open a PDF, or one of the recent ones. */
export function StartScreen() {
  const recent = useRecent((s) => s.list);
  const hint =
    platform.kind === 'android'
      ? 'Oder öffne eine PDF aus einer anderen App (z. B. Nextcloud oder Eigene Dateien) mit „Öffnen mit → NextPDF“.'
      : platform.kind === 'electron'
        ? 'Oder öffne eine PDF im Explorer mit „Öffnen mit → NextPDF“, oder ziehe sie hierher.'
        : 'Anmerkungen werden direkt in die PDF-Datei gespeichert.';
  return (
    <div className="start">
      <div className="start-card">
        <img className="start-logo" src="./icon.svg" alt="" width={72} height={72} />
        <h1>NextPDF</h1>
        <p className="start-sub">PDFs mit Stift und Textmarker beschriften. Gespeichert wird direkt in die Datei.</p>
        <button type="button" className="btn primary big" onClick={() => void fileActions.open()}>
          <FolderOpen size={18} /> PDF öffnen …
        </button>
        <p className="start-hint">{hint}</p>
        {recent.length > 0 && (
          <div className="recent">
            <h2>Zuletzt geöffnet</h2>
            <ul>
              {recent.map((r) => (
                <li key={r.key}>
                  <button type="button" className="recent-item" onClick={() => void fileActions.openRef({ key: r.key, name: r.name, reopenable: true })} title={r.key}>
                    <FileText size={18} />
                    <span className="recent-name">{r.name.replace(/\.pdf$/i, '')}</span>
                    <span className="recent-when">{when(r.openedAt)}</span>
                  </button>
                  <button type="button" className="icon-btn small" onClick={() => forgetRecent(r.key)} title="Aus der Liste entfernen" aria-label="Aus der Liste entfernen">
                    <X size={14} />
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
