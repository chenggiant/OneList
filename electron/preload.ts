import { contextBridge, ipcRenderer } from 'electron'

declare const __ONELIST_VERSION__: string

const version = typeof __ONELIST_VERSION__ === 'string' ? __ONELIST_VERSION__ : '0.0.0'

contextBridge.exposeInMainWorld('onelistDesktop', {
  platform: process.platform,
  version,
  openDataFolder: (): Promise<void> => ipcRenderer.invoke('onelist:open-data-folder'),
  onOpenSettings: (callback: () => void): (() => void) => {
    const listener = () => {
      callback()
    }
    ipcRenderer.on('onelist:open-settings', listener)
    return () => {
      ipcRenderer.removeListener('onelist:open-settings', listener)
    }
  },
})
