import { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, net, protocol, screen, shell } from 'electron';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const DEV_URL = process.env.NEXTPDF_DEV_URL;
const DIST = path.join(__dirname, '..', 'dist');
const CSP =
  "default-src 'self' app:; img-src 'self' app: data: blob:; style-src 'self' app: 'unsafe-inline'; script-src 'self' app: 'wasm-unsafe-eval'; worker-src 'self' app: blob:; font-src 'self' app: data:; connect-src 'self' app: blob: data:; object-src 'none'; base-uri 'none'";

protocol.registerSchemesAsPrivileged([{ scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true, codeCache: true } }]);

/** The PDF named on a command line ("Öffnen mit" passes the path as an argument). */
function pdfFromArgs(argv: string[], cwd = process.cwd()): string | null {
  const args = argv.slice(1).filter((a) => !a.startsWith('-') && /\.pdf$/i.test(a));
  for (const a of args.reverse()) {
    const p = path.resolve(cwd, a);
    if (fs.existsSync(p)) return p;
  }
  return null;
}

if (!app.requestSingleInstanceLock()) {
  // another instance is running: it gets the file via 'second-instance'
  app.exit(0);
}

let win: BrowserWindow | null = null;
let startFile: string | null = pdfFromArgs(process.argv);
/** The page agreed to close (its changes are saved, or the user accepted to lose them). */
let closeAllowed = false;
let closeTimer: ReturnType<typeof setTimeout> | null = null;

// ------------------------------------------------------------------ window state

interface WindowState {
  x?: number;
  y?: number;
  width: number;
  height: number;
  maximized: boolean;
}

const statePath = () => path.join(app.getPath('userData'), 'window-state.json');

function loadState(): WindowState {
  try {
    const s = JSON.parse(fs.readFileSync(statePath(), 'utf8')) as WindowState;
    const visible = screen.getAllDisplays().some((d) => {
      const b = d.workArea;
      return s.x !== undefined && s.y !== undefined && s.x < b.x + b.width - 100 && s.x + s.width > b.x + 100 && s.y >= b.y - 20 && s.y < b.y + b.height - 100;
    });
    if (!visible) return { width: s.width, height: s.height, maximized: s.maximized };
    return s;
  } catch {
    return { width: 1200, height: 900, maximized: false };
  }
}

function saveState(w: BrowserWindow) {
  try {
    const b = w.getNormalBounds();
    fs.writeFileSync(statePath(), JSON.stringify({ x: b.x, y: b.y, width: b.width, height: b.height, maximized: w.isMaximized() }));
  } catch {
    // ignore
  }
}

// ------------------------------------------------------------------ files

const stampOf = (st: fs.Stats) => `${Math.round(st.mtimeMs)}:${st.size}`;
const errCode = (e: unknown) => (e as NodeJS.ErrnoException)?.code ?? '';
const NO_WRITE = new Set(['EACCES', 'EPERM', 'EROFS']);

ipcMain.handle('startFile', () => {
  const f = startFile;
  startFile = null;
  return f;
});

ipcMain.handle('openDialog', async () => {
  const opts = { title: 'PDF öffnen', properties: ['openFile' as const], filters: [{ name: 'PDF-Dokumente', extensions: ['pdf'] }] };
  const r = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
  return r.canceled ? null : (r.filePaths[0] ?? null);
});

ipcMain.handle('saveDialog', async (_e, name: string) => {
  const opts = { title: 'Speichern unter', defaultPath: name, filters: [{ name: 'PDF-Dokumente', extensions: ['pdf'] }] };
  const r = win ? await dialog.showSaveDialog(win, opts) : await dialog.showSaveDialog(opts);
  if (r.canceled || !r.filePath) return null;
  return /\.pdf$/i.test(r.filePath) ? r.filePath : `${r.filePath}.pdf`;
});

ipcMain.handle('readFile', async (_e, file: string) => {
  try {
    const bytes = await fs.promises.readFile(file);
    const st = await fs.promises.stat(file);
    return { ok: true, bytes: new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength), stamp: stampOf(st) };
  } catch (e) {
    const code = errCode(e);
    const msg = code === 'ENOENT' ? 'Die Datei gibt es nicht mehr.' : NO_WRITE.has(code) ? 'Kein Zugriff auf die Datei.' : (e as Error).message;
    return { ok: false, error: msg };
  }
});

ipcMain.handle('stat', async (_e, file: string) => {
  try {
    return stampOf(await fs.promises.stat(file));
  } catch {
    return null;
  }
});

/**
 * Writes the file as a whole: first into a temporary file next to it, which then replaces it, so
 * that the file is never half written (Nextcloud's client ignores "~*.tmp"). If replacing is not
 * possible (e.g. another program holds the file open) it is written directly.
 */
ipcMain.handle('writeFile', async (_e, file: string, bytes: Uint8Array) => {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  try {
    await fs.promises.access(file, fs.constants.W_OK).catch((e) => {
      if (errCode(e) !== 'ENOENT') throw e;
    });
    const tmp = path.join(path.dirname(file), `~${path.basename(file)}.${process.pid}.nextpdf.tmp`);
    try {
      await fs.promises.writeFile(tmp, data);
      await fs.promises.rename(tmp, file);
    } catch (e) {
      await fs.promises.rm(tmp, { force: true }).catch(() => {});
      if (errCode(e) === 'ENOSPC') throw e;
      await fs.promises.writeFile(file, data);
    }
    return { ok: true, stamp: stampOf(await fs.promises.stat(file)) };
  } catch (e) {
    const code = errCode(e);
    if (NO_WRITE.has(code)) return { ok: false, readOnly: true, error: 'In diese Datei darf nicht geschrieben werden (schreibgeschützt oder von einem anderen Programm gesperrt).' };
    if (code === 'EBUSY') return { ok: false, readOnly: false, error: 'Die Datei ist in einem anderen Programm geöffnet.' };
    if (code === 'ENOSPC') return { ok: false, readOnly: false, error: 'Der Datenträger ist voll.' };
    if (code === 'ENOENT') return { ok: false, readOnly: false, error: 'Der Ordner der Datei existiert nicht mehr.' };
    return { ok: false, readOnly: false, error: (e as Error).message };
  }
});

ipcMain.on('closeReady', (_e, close: boolean) => {
  if (closeTimer) clearTimeout(closeTimer);
  closeTimer = null;
  if (!close || !win) return;
  closeAllowed = true;
  win.close();
});

// ------------------------------------------------------------------ window

function createWindow() {
  const state = loadState();
  win = new BrowserWindow({
    x: state.x,
    y: state.y,
    width: state.width,
    height: state.height,
    minWidth: 560,
    minHeight: 420,
    title: 'NextPDF',
    show: false,
    autoHideMenuBar: true,
    backgroundColor: nativeTheme.shouldUseDarkColors ? '#1d1b1b' : '#eceae8',
    icon: path.join(__dirname, '..', 'build-resources', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
    },
  });
  const w = win;
  if (state.maximized) w.maximize();
  w.once('ready-to-show', () => w.show());
  w.on('close', (e) => {
    saveState(w);
    if (closeAllowed) return;
    // the page saves first, then answers with closeReady
    e.preventDefault();
    w.webContents.send('closeRequest');
    if (closeTimer) clearTimeout(closeTimer);
    // a page that does not answer must not keep the window open forever
    closeTimer = setTimeout(() => {
      closeAllowed = true;
      w.close();
    }, 30_000);
  });
  w.on('focus', () => w.webContents.send('focus'));
  w.on('blur', () => w.webContents.send('blur'));
  w.on('closed', () => (win = null));

  w.webContents.setWindowOpenHandler(({ url }) => {
    if (/^(https?|mailto):/i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  w.webContents.on('will-navigate', (e, url) => {
    if (!url.startsWith('app://') && !(DEV_URL && url.startsWith(DEV_URL))) {
      e.preventDefault();
      if (/^https?:/i.test(url)) void shell.openExternal(url);
    }
  });
  w.webContents.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      w.setFullScreen(!w.isFullScreen());
      e.preventDefault();
    } else if (input.key === 'F12' || (input.control && input.shift && input.key.toLowerCase() === 'i')) {
      w.webContents.toggleDevTools();
      e.preventDefault();
    }
  });
  void w.loadURL(DEV_URL ?? 'app://nextpdf/index.html');
}

app.on('second-instance', (_e, argv, cwd) => {
  const file = pdfFromArgs(argv, cwd);
  if (!win) {
    startFile = file ?? startFile;
    return;
  }
  if (win.isMinimized()) win.restore();
  win.focus();
  if (file) win.webContents.send('openFile', file);
});

app.whenReady().then(() => {
  protocol.handle('app', async (req) => {
    const url = new URL(req.url);
    let rel = decodeURIComponent(url.pathname);
    if (rel === '/' || rel === '') rel = '/index.html';
    const file = path.normalize(path.join(DIST, rel));
    if (!file.startsWith(DIST)) return new Response('Forbidden', { status: 403 });
    const res = await net.fetch(pathToFileURL(file).toString());
    const headers = new Headers(res.headers);
    if (/\.m?js$/.test(file)) headers.set('Content-Type', 'text/javascript; charset=utf-8');
    else if (file.endsWith('.wasm')) headers.set('Content-Type', 'application/wasm');
    else if (file.endsWith('.html')) {
      headers.set('Content-Security-Policy', CSP);
      headers.set('Content-Type', 'text/html; charset=utf-8');
    } else return res;
    return new Response(res.body, { status: res.status, headers });
  });
  Menu.setApplicationMenu(null);
  createWindow();
});

app.on('window-all-closed', () => app.quit());
