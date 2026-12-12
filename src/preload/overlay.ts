import { contextBridge, ipcRenderer } from 'electron';
import { IPC, type OverlayPayload } from '../shared/types.js';

const api = {
  onShow: (callback: (payload: OverlayPayload) => void) => {
    const listener = (_event: unknown, payload: OverlayPayload) => callback(payload);
    ipcRenderer.on(IPC.overlayShow, listener);
    return () => {
      ipcRenderer.removeListener(IPC.overlayShow, listener);
    };
  },
  ready: () => {
    ipcRenderer.send(IPC.overlayReady);
  },
  done: (token: number) => {
    ipcRenderer.send(IPC.overlayDone, token);
  },
};

export type OverlayApi = typeof api;

contextBridge.exposeInMainWorld('pickleoverlay', api);
