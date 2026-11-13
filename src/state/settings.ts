import { create } from 'zustand';
import { persist } from 'zustand/middleware';
import { platform } from '../platform';

export type ThemeMode = 'system' | 'light' | 'dark';

export interface Settings {
  theme: ThemeMode;
  /** The stylus always draws, even with the hand tool (like Samsung Notes). */
  penAlwaysDraws: boolean;
  /** Fingers draw instead of scrolling when a pen tool is active. */
  drawWithFinger: boolean;
  /** Holding the S Pen side button erases. */
  penButtonErases: boolean;
  /** The width of new strokes follows the stylus pressure (off: even width, like Samsung Notes' pen). */
  pressure: boolean;
  set<K extends keyof Omit<Settings, 'set'>>(key: K, value: Settings[K]): void;
}

export const useSettings = create<Settings>()(
  persist(
    (set) => ({
      theme: 'system',
      penAlwaysDraws: platform.kind === 'android',
      drawWithFinger: false,
      penButtonErases: true,
      pressure: false,
      set: (key, value) => set({ [key]: value } as Partial<Settings>),
    }),
    { name: 'nextpdf.settings', version: 1 },
  ),
);
