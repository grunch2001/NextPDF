import { Capacitor, registerPlugin, type PluginListenerHandle } from '@capacitor/core';
import { App } from '@capacitor/app';
import { bytesToBase64 } from '../model/util';
import { ReadOnlyError, type FileRef, type NativeInkConfig, type NativeStroke, type Platform } from './types';

export { ReadOnlyError } from './types';
export type { FileRef } from './types';

// ------------------------------------------------------------------ Windows (Electron)

/** API exposed by electron/preload.ts */
export interface ElectronBridge {
  startFile(): Promise<string | null>;
  onOpenFile(cb: (path: string) => void): void;
  openDialog(): Promise<string | null>;
  saveDialog(suggestedName: string): Promise<string | null>;
  readFile(path: string): Promise<{ ok: true; bytes: Uint8Array; stamp: string } | { ok: false; error: string }>;
  writeFile(path: string, bytes: Uint8Array): Promise<{ ok: true; stamp: string } | { ok: false; readOnly: boolean; error: string }>;
  stat(path: string): Promise<string | null>;
  onFocus(cb: () => void): void;
  onBlur(cb: () => void): void;
  onCloseRequest(cb: () => void): void;
  /** Path of a dropped file. */
  pathForFile(file: File): string;
  /** Answer to a close request: true closes the window. */
  closeReady(close: boolean): void;
  os: string;
}

declare global {
  interface Window {
    nextpdfNative?: ElectronBridge;
  }
}

const baseName = (p: string) => p.split(/[\\/]/).pop() || p;
const pathRef = (path: string): FileRef => ({ key: path, name: baseName(path), reopenable: true });

function electronPlatform(bridge: ElectronBridge): Platform {
  return {
    kind: 'electron',
    async read(ref) {
      const r = await bridge.readFile(ref.key);
      if (!r.ok) throw new Error(r.error);
      return { bytes: r.bytes, stamp: r.stamp };
    },
    async write(ref, bytes) {
      const r = await bridge.writeFile(ref.key, bytes);
      if (!r.ok) throw r.readOnly ? new ReadOnlyError(r.error) : new Error(r.error);
      return { stamp: r.stamp };
    },
    stamp: (ref) => bridge.stat(ref.key),
    async pickOpen() {
      const p = await bridge.openDialog();
      return p ? pathRef(p) : null;
    },
    async pickSaveAs(name) {
      const p = await bridge.saveDialog(name);
      return p ? pathRef(p) : null;
    },
    async initialFile() {
      const p = await bridge.startFile();
      return p ? pathRef(p) : null;
    },
    onOpenFile: (cb) => bridge.onOpenFile((p) => cb(pathRef(p))),
    async fromDrop(data) {
      const f = Array.from(data.files).find((x) => /\.pdf$/i.test(x.name));
      const p = f ? bridge.pathForFile(f) : '';
      return p ? pathRef(p) : null;
    },
    onResume: (cb) => bridge.onFocus(cb),
    onPause: (cb) => {
      bridge.onBlur(cb);
      window.addEventListener('pagehide', cb);
    },
    onCloseRequest(handler) {
      bridge.onCloseRequest(() => {
        void handler().then(
          (close) => bridge.closeReady(close),
          () => bridge.closeReady(true),
        );
      });
    },
  };
}

// ------------------------------------------------------------------ Android

interface NativeFileInfo {
  uri?: string;
  name?: string;
  /** The app may open it again after a restart (the permission was persisted). */
  persistent?: boolean;
}

interface NativeFilePlugin {
  initial(): Promise<NativeFileInfo>;
  addListener(event: 'open', cb: (info: NativeFileInfo) => void): Promise<PluginListenerHandle>;
  /** Copies the file into the app's cache; the copy is read through Capacitor's local server. */
  read(opts: { uri: string }): Promise<{ file: string; stamp?: string }>;
  /** Appends base64 data to a transfer file (created if `file` is missing). */
  append(opts: { file?: string; bodyBase64: string }): Promise<{ file: string }>;
  /** Writes a transfer file into the document. Rejects with code READ_ONLY if that is not allowed. */
  write(opts: { uri: string; file: string }): Promise<{ stamp?: string }>;
  stamp(opts: { uri: string }): Promise<{ stamp?: string }>;
  pickOpen(): Promise<NativeFileInfo>;
  pickSave(opts: { name: string }): Promise<NativeFileInfo>;
  release(opts: { file: string }): Promise<void>;
}

interface NativePenPlugin {
  setButtonErases(opts: { enabled: boolean }): Promise<void>;
}

interface NativeInkPlugin {
  info(): Promise<{ available: boolean }>;
  configure(cfg: NativeInkConfig): Promise<void>;
  reject(opts: { x: number; y: number }): Promise<void>;
  shown(opts: { seq: number }): Promise<void>;
  clear(): Promise<void>;
  addListener(event: 'stroke', cb: (stroke: NativeStroke) => void): Promise<PluginListenerHandle>;
}

/** Larger files do not cross the bridge as one base64 string: they go through a file in pieces of this size. */
const CHUNK = 2 * 1024 * 1024;

function androidPlatform(): Platform {
  const NativeFile = registerPlugin<NativeFilePlugin>('NativeFile');
  const NativePen = registerPlugin<NativePenPlugin>('NativePen');
  const NativeInk = registerPlugin<NativeInkPlugin>('NativeInk');
  const uriRef = (info: NativeFileInfo): FileRef | null => (info.uri ? { key: info.uri, name: info.name || 'Dokument.pdf', reopenable: info.persistent !== false } : null);
  return {
    kind: 'android',
    async read(ref) {
      const r = await NativeFile.read({ uri: ref.key });
      try {
        const res = await fetch(Capacitor.convertFileSrc(r.file));
        if (!res.ok) throw new Error(`Die Datei konnte nicht gelesen werden (${res.status}).`);
        return { bytes: new Uint8Array(await res.arrayBuffer()), stamp: r.stamp ?? null };
      } finally {
        NativeFile.release({ file: r.file }).catch(() => {});
      }
    },
    async write(ref, bytes) {
      let file: string | undefined;
      try {
        for (let i = 0; i < bytes.length || i === 0; i += CHUNK) {
          file = (await NativeFile.append({ file, bodyBase64: bytesToBase64(bytes.subarray(i, i + CHUNK)) })).file;
        }
        const r = await NativeFile.write({ uri: ref.key, file: file as string });
        return { stamp: r.stamp ?? null };
      } catch (e) {
        const err = e as { code?: string; message?: string };
        if (err.code === 'READ_ONLY') throw new ReadOnlyError();
        throw new Error(err.message ?? String(e));
      } finally {
        if (file) NativeFile.release({ file }).catch(() => {});
      }
    },
    async stamp(ref) {
      try {
        return (await NativeFile.stamp({ uri: ref.key })).stamp ?? null;
      } catch {
        return null;
      }
    },
    pickOpen: async () => uriRef(await NativeFile.pickOpen()),
    pickSaveAs: async (name) => uriRef(await NativeFile.pickSave({ name })),
    initialFile: async () => uriRef(await NativeFile.initial()),
    onOpenFile(cb) {
      void NativeFile.addListener('open', (info) => {
        const ref = uriRef(info);
        if (ref) cb(ref);
      });
    },
    onResume(cb) {
      void App.addListener('resume', cb);
    },
    onPause(cb) {
      void App.addListener('pause', cb);
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') cb();
      });
    },
    onBackButton(handler) {
      void App.addListener('backButton', () => {
        if (!handler()) void App.minimizeApp();
      });
    },
    exitApp() {
      void App.exitApp();
    },
    setPenButtonErases(enabled) {
      NativePen.setButtonErases({ enabled }).catch(() => {});
    },
    nativeInk: {
      available: () => NativeInk.info().then((r) => r.available, () => false),
      configure: (cfg) => void NativeInk.configure(cfg).catch(() => {}),
      reject: (x, y) => void NativeInk.reject({ x, y }).catch(() => {}),
      shown: (seq) => void NativeInk.shown({ seq }).catch(() => {}),
      clear: () => void NativeInk.clear().catch(() => {}),
      onStroke: (cb) => void NativeInk.addListener('stroke', cb),
    },
  };
}

// ------------------------------------------------------------------ browser (development)

interface FsHandle {
  name: string;
  getFile(): Promise<File>;
  createWritable?(): Promise<{ write(data: BufferSource): Promise<void>; close(): Promise<void> }>;
  queryPermission?(opts: { mode: 'readwrite' }): Promise<string>;
  requestPermission?(opts: { mode: 'readwrite' }): Promise<string>;
}

type PickerWindow = Window & {
  showOpenFilePicker?(opts: unknown): Promise<FsHandle[]>;
  showSaveFilePicker?(opts: unknown): Promise<FsHandle>;
};

const PDF_TYPES = [{ description: 'PDF-Dokument', accept: { 'application/pdf': ['.pdf'] } }];

/**
 * In the browser files come from the File System Access API (Chrome), which can write them back,
 * or from a file input, which cannot (then "Speichern unter" is needed).
 */
function webPlatform(): Platform {
  const handles = new Map<string, FsHandle | File>();
  let seq = 0;
  const remember = (h: FsHandle | File): FileRef => {
    const key = `web:${++seq}:${h.name}`;
    handles.set(key, h);
    return { key, name: h.name, reopenable: false };
  };
  const fileOf = async (ref: FileRef) => {
    const h = handles.get(ref.key);
    if (!h) throw new Error('Die Datei ist nicht mehr verfügbar.');
    return h instanceof File ? h : h.getFile();
  };
  const w = window as PickerWindow;
  return {
    kind: 'web',
    async read(ref) {
      const f = await fileOf(ref);
      return { bytes: new Uint8Array(await f.arrayBuffer()), stamp: `${f.lastModified}:${f.size}` };
    },
    async write(ref, bytes) {
      const h = handles.get(ref.key);
      if (!h || h instanceof File || !h.createWritable) throw new ReadOnlyError('Der Browser erlaubt kein Speichern in die Originaldatei.');
      if (h.requestPermission && (await h.queryPermission?.({ mode: 'readwrite' })) !== 'granted') {
        if ((await h.requestPermission({ mode: 'readwrite' })) !== 'granted') throw new ReadOnlyError('Speichern in die Datei wurde nicht erlaubt.');
      }
      const out = await h.createWritable().catch((e: unknown) => {
        throw (e as DOMException)?.name === 'NotAllowedError' ? new ReadOnlyError('Der Browser erlaubt kein Speichern in die Originaldatei.') : e;
      });
      await out.write(bytes as BufferSource);
      await out.close();
      const f = await h.getFile();
      return { stamp: `${f.lastModified}:${f.size}` };
    },
    async stamp(ref) {
      const f = await fileOf(ref).catch(() => null);
      return f ? `${f.lastModified}:${f.size}` : null;
    },
    async pickOpen() {
      if (w.showOpenFilePicker) {
        try {
          const [h] = await w.showOpenFilePicker({ types: PDF_TYPES, multiple: false });
          return h ? remember(h) : null;
        } catch {
          return null;
        }
      }
      return new Promise((resolve) => {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = 'application/pdf,.pdf';
        input.onchange = () => resolve(input.files?.[0] ? remember(input.files[0]) : null);
        input.oncancel = () => resolve(null);
        input.click();
      });
    },
    async pickSaveAs(name) {
      if (!w.showSaveFilePicker) return null;
      try {
        return remember(await w.showSaveFilePicker({ suggestedName: name, types: PDF_TYPES }));
      } catch {
        return null;
      }
    },
    initialFile: async () => null,
    async fromDrop(data) {
      for (const item of Array.from(data.items)) {
        if (item.kind !== 'file') continue;
        const withHandle = item as DataTransferItem & { getAsFileSystemHandle?(): Promise<FsHandle | null> };
        const h = withHandle.getAsFileSystemHandle ? await withHandle.getAsFileSystemHandle().catch(() => null) : null;
        if (h && /\.pdf$/i.test(h.name)) return remember(h);
        const f = item.getAsFile();
        if (f && /\.pdf$/i.test(f.name)) return remember(f);
      }
      return null;
    },
    onOpenFile() {},
    onResume(cb) {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') cb();
      });
    },
    onPause(cb) {
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'hidden') cb();
      });
      window.addEventListener('pagehide', cb);
    },
  };
}

function detect(): Platform {
  if (typeof window !== 'undefined' && window.nextpdfNative) return electronPlatform(window.nextpdfNative);
  if (Capacitor.isNativePlatform() && Capacitor.getPlatform() === 'android') return androidPlatform();
  return webPlatform();
}

export const platform: Platform = detect();
