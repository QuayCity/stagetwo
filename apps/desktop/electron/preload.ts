// The only bridge between the window and the main process: four narrow calls, nothing else.

import { contextBridge, ipcRenderer } from 'electron'

contextBridge.exposeInMainWorld('stagetwo', {
  invoke: (name: string, args?: Record<string, unknown>) => ipcRenderer.invoke('stagetwo:invoke', name, args),
  pickFolder: () => ipcRenderer.invoke('stagetwo:pick-folder'),
  saveFile: (name: string, text: string) => ipcRenderer.invoke('stagetwo:save-file', name, text),
  setTheme: (theme: string) => ipcRenderer.invoke('stagetwo:set-theme', theme),
})
