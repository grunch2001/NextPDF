export type PlatformKind = 'electron' | 'android' | 'web';

/** A file the app can read and (usually) write back. */
export interface FileRef {
  /** Identifies the file across launches: path, content URI, or for browser files a session id. */
  key: string;
  /** File name as shown, e.g. "Blatt 1.pdf". */
  name: string;
  /** Can be opened again later from the list of recent files. */
  reopenable: boolean;
}

/** The source does not allow writing into the file (e.g. a mail attachment on Android). */
export class ReadOnlyError extends Error {
  constructor(message = 'Diese App erlaubt kein Speichern in die Originaldatei.') {
    super(message);
    this.name = 'ReadOnlyError';
  }
}

export interface ReadFile {
  bytes: Uint8Array;
  /** Changes when the file changes (modification time and size); null if unknown. */
  stamp: string | null;
}

export interface Platform {
  kind: PlatformKind;
  read(ref: FileRef): Promise<ReadFile>;
  /** Writes the whole file. Throws ReadOnlyError when the source does not allow it. */
  write(ref: FileRef, bytes: Uint8Array): Promise<{ stamp: string | null }>;
  /** The current stamp of the file (see ReadFile.stamp). */
  stamp(ref: FileRef): Promise<string | null>;
  /** Lets the user choose a PDF; null if cancelled. */
  pickOpen(): Promise<FileRef | null>;
  /** "Speichern unter": lets the user choose where to save a copy; null if cancelled or not possible. */
  pickSaveAs(suggestedName: string): Promise<FileRef | null>;
  /** The file the app was started with (Windows: argument, Android: the intent). */
  initialFile(): Promise<FileRef | null>;
  /** A PDF dropped onto the window, if the platform can write it back (or at least read it). */
  fromDrop?(data: DataTransfer): Promise<FileRef | null>;
  /** Files handed over while the app runs (a second "Öffnen mit"). */
  onOpenFile(cb: (ref: FileRef) => void): void;
  /** Called when the app returns to the foreground. */
  onResume(cb: () => void): void;
  /** Called when the app goes to the background or is about to close: save now. */
  onPause(cb: () => void): void;
  /**
   * Windows: the window is about to close. The handler saves; it returns false to keep the window
   * open (the user cancelled). Without this hook the page only gets 'pagehide'.
   */
  onCloseRequest?(handler: () => Promise<boolean>): void;
  /** Android hardware back button. The handler returns true if it handled the event. */
  onBackButton?(handler: () => boolean): void;
  /** Android: leave the app (back to the app that opened the file). */
  exitApp?(): void;
  /** Android: strokes with the stylus side button held arrive as the eraser end of the pen. */
  setPenButtonErases?(enabled: boolean): void;
  /** Android 10+: a native low-latency layer draws the live pen stroke (see src/ink/nativeInk.ts). */
  nativeInk?: NativeInkBridge;
}

export interface NativeInkConfig {
  /** The pen draws: pen or highlighter, or the hand tool with "pen always draws". */
  enabled: boolean;
  /** Hand tool: a short tap is no stroke, so a stroke shows only once it moves. */
  auto: boolean;
  /** Highlighter: a polyline of even width, semi-transparent and handed over to the page right away. */
  highlighter: boolean;
  /** Ink colour as displayed, and its opacity. */
  color: string;
  alpha: number;
  /** Pen size (page units) and width per pressure, see ink/direct.ts. */
  size: number;
  widthBase: number;
  widthPressure: number;
  uniform: boolean;
  zoom: number;
  dpr: number;
  /** Client rectangle (CSS px: left, top, right, bottom) in which the pen draws. */
  rect: number[];
  /** Client rectangles in which the pen does not draw (buttons, grips, fields). */
  exclude: number[][];
}
export interface NativeStroke {
  seq: number;
  /** x, y (client CSS px), pressure triples; the first point is where the pen touched down. */
  pts: number[];
}
export interface NativeInkBridge {
  available(): Promise<boolean>;
  configure(cfg: NativeInkConfig): void;
  /** The pen contact that started at (x, y) is not a stroke: remove it from the layer. */
  reject(x: number, y: number): void;
  /** The page shows the stroke now. */
  shown(seq: number): void;
  clear(): void;
  onStroke(cb: (stroke: NativeStroke) => void): void;
}
