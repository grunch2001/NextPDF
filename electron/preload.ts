import { contextBridge, ipcRenderer, webUtils } from 'electron';

contextBridge.exposeInMainWorld('nextpdfNative', {
  startFile: () => ipcRenderer.invoke('startFile'),
  onOpenFile: (cb: (path: string) => void) => {
    ipcRenderer.on('openFile', (_e, path: string) => cb(path));
  },
  openDialog: () => ipcRenderer.invoke('openDialog'),
  saveDialog: (name: string) => ipcRenderer.invoke('saveDialog', name),
  readFile: (path: string) => ipcRenderer.invoke('readFile', path),
  writeFile: (path: string, bytes: Uint8Array) => ipcRenderer.invoke('writeFile', path, bytes),
  stat: (path: string) => ipcRenderer.invoke('stat', path),
  onFocus: (cb: () => void) => {
    ipcRenderer.on('focus', () => cb());
  },
  onBlur: (cb: () => void) => {
    ipcRenderer.on('blur', () => cb());
  },
  onCloseRequest: (cb: () => void) => {
    ipcRenderer.on('closeRequest', () => cb());
  },
  closeReady: (close: boolean) => ipcRenderer.send('closeReady', close),
  pathForFile: (file: File) => webUtils.getPathForFile(file),
  os: process.platform,
});
