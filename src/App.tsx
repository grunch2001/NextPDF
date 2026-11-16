import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { platform } from './platform';
import { checkExternalChange, closeFile, flush, openFile, saveNow, useSession } from './state/session';
import { useSettings } from './state/settings';
import { confirmLoss, fileActions } from './ui/fileActions';
import { SaveBanner } from './ui/SaveBanner';
import { StartScreen } from './ui/StartScreen';
import { Toolbar } from './ui/Toolbar';
import { TextBarSlot } from './ui/TextBar';
import { Toasts } from './ui/Toasts';
import { useApplyTheme } from './ui/theme';
import { Viewer } from './ui/Viewer';

/** Set when the app was started for a file another app handed over: "back" returns there. */
let openedFromOutside = false;

/** Connects the app with the platform: files handed over, saving when it goes to the background or closes. */
export async function bootstrap() {
  platform.onOpenFile((ref) => {
    openedFromOutside = true;
    void openFile(ref, confirmLoss);
  });
  platform.onPause(() => void saveNow());
  platform.onResume(() => void checkExternalChange());
  platform.onCloseRequest?.(async () => (await flush()) || confirmLoss());
  platform.onBackButton?.(() => {
    if (document.querySelector('.popover')) {
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      return true;
    }
    if (useSession.getState().status === 'none') return false;
    void (async () => {
      if (!(await closeFile(confirmLoss))) return;
      if (openedFromOutside) {
        openedFromOutside = false;
        platform.exitApp?.();
      }
    })();
    return true;
  });
  if (platform.setPenButtonErases) {
    const apply = () => platform.setPenButtonErases?.(useSettings.getState().penButtonErases);
    apply();
    useSettings.subscribe(apply);
  }
  const start = await platform.initialFile().catch(() => null);
  if (start) {
    openedFromOutside = true;
    void openFile(start, confirmLoss);
  }
}

function Loading() {
  const name = useSession((s) => s.file?.name);
  return (
    <div className="center-note">
      <LoaderCircle size={22} className="spin" />
      <span>„{name}“ wird geöffnet …</span>
    </div>
  );
}

function OpenError() {
  const error = useSession((s) => s.error);
  const name = useSession((s) => s.file?.name);
  return (
    <div className="center-note">
      <p>
        „{name}“ konnte nicht geöffnet werden.
        <br />
        <span className="muted">{error}</span>
      </p>
      <div className="row">
        <button type="button" className="btn" onClick={() => void closeFile()}>
          Zurück
        </button>
        <button type="button" className="btn primary" onClick={() => void fileActions.open()}>
          Andere PDF öffnen …
        </button>
      </div>
    </div>
  );
}

export function App() {
  useApplyTheme();
  const status = useSession((s) => s.status);
  const [dropping, setDropping] = useState(false);

  // a PDF dropped onto the window opens
  useEffect(() => {
    if (!platform.fromDrop) return;
    const isFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes('Files');
    const onOver = (e: DragEvent) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
      setDropping(true);
    };
    const onLeave = (e: DragEvent) => {
      if (!e.relatedTarget) setDropping(false);
    };
    const onDrop = (e: DragEvent) => {
      setDropping(false);
      if (!isFiles(e) || !e.dataTransfer) return;
      e.preventDefault();
      void platform.fromDrop?.(e.dataTransfer).then((ref) => {
        if (ref) void openFile(ref, confirmLoss);
      });
    };
    window.addEventListener('dragover', onOver);
    window.addEventListener('dragleave', onLeave);
    window.addEventListener('drop', onDrop);
    return () => {
      window.removeEventListener('dragover', onOver);
      window.removeEventListener('dragleave', onLeave);
      window.removeEventListener('drop', onDrop);
    };
  }, []);

  return (
    <div className="app">
      <Toolbar />
      <TextBarSlot />
      <SaveBanner />
      <main className="main">
        {status === 'open' && <Viewer />}
        {status === 'loading' && <Loading />}
        {status === 'error' && <OpenError />}
        {status === 'none' && <StartScreen />}
        {dropping && <div className="drop-hint">PDF hier ablegen zum Öffnen</div>}
      </main>
      <Toasts />
    </div>
  );
}
