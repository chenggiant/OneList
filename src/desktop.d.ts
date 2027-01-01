export interface OneListDesktopBridge {
  platform: string
  version: string
  openDataFolder: () => Promise<void>
  onOpenSettings?: (callback: () => void) => () => void
}

declare global {
  interface Window {
    onelistDesktop?: OneListDesktopBridge
  }
}
