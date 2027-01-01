import { app, Menu, type MenuItemConstructorOptions } from 'electron'

export interface AppMenuOptions {
  openDataFolder: () => void
  openSettings: () => void
  isDev: boolean
}

/**
 * Builds the native application menu.
 *
 * Deliberately omits Electron's default macOS Preferences item (⌘,) and the
 * Edit → Undo/Redo roles so OneList's own shortcuts (zoom out ⌘,, app undo ⌘Z)
 * reach the renderer instead of being intercepted by the menu.
 */
export function buildAppMenu(options: AppMenuOptions): Menu {
  const isMac = process.platform === 'darwin'
  const template: MenuItemConstructorOptions[] = []

  if (isMac) {
    template.push({
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        // No accelerator: keep ⌘, available for Zoom out in the outline.
        { label: 'Settings…', click: () => options.openSettings() },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    })
  }

  const fileSubmenu: MenuItemConstructorOptions[] = [
    { label: 'Open Data Folder…', click: () => options.openDataFolder() },
  ]
  if (!isMac) {
    fileSubmenu.push(
      { type: 'separator' },
      { label: 'Settings…', click: () => options.openSettings() },
      { type: 'separator' },
      { role: 'quit' },
    )
  } else {
    fileSubmenu.push(
      { type: 'separator' },
      { role: 'close' },
    )
  }
  template.push({ label: 'File', submenu: fileSubmenu })

  template.push({
    label: 'Edit',
    submenu: [
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'pasteAndMatchStyle' },
      { type: 'separator' },
      { role: 'selectAll' },
    ],
  })

  const viewSubmenu: MenuItemConstructorOptions[] = []
  if (options.isDev) {
    viewSubmenu.push(
      { role: 'reload' },
      { role: 'toggleDevTools' },
      { type: 'separator' },
    )
  }
  viewSubmenu.push({ role: 'togglefullscreen' })
  template.push({ label: 'View', submenu: viewSubmenu })

  template.push({
    label: 'Window',
    role: 'windowMenu',
    submenu: isMac
      ? [
          { role: 'minimize' },
          { role: 'zoom' },
          { type: 'separator' },
          { role: 'front' },
        ]
      : [
          { role: 'minimize' },
          { role: 'close' },
        ],
  })

  return Menu.buildFromTemplate(template)
}
