// The desktop app's main process: one window, and the commands (commands.ts) the screens call.

import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from 'electron'
import * as fs from 'node:fs'
import * as path from 'node:path'
import { asStageTwoError } from '../../../packages/stagetwo/src/core/errors.ts'
import { commands, type Host } from '../../../packages/stagetwo/src/host/commands.ts'

const configDir = path.join(app.getPath('appData'), 'app.stagetwo.desktop')

function createWindow(): BrowserWindow {
  const win = new BrowserWindow({
    title: 'StageTwo',
    icon: path.join(import.meta.dirname, '..', 'electron', 'icon.png'),
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: false,
    webPreferences: { preload: path.join(import.meta.dirname, 'preload.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false },
  })
  win.removeMenu()
  win.once('ready-to-show', () => win.show())
  // Links never open inside the app; documentation links (https) open in the browser.
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) void shell.openExternal(url)
    return { action: 'deny' }
  })
  win.webContents.on('will-navigate', (e) => e.preventDefault())
  const devUrl = process.env.STAGETWO_DEV_URL
  if (devUrl) void win.loadURL(devUrl)
  else void win.loadFile(path.join(import.meta.dirname, '..', 'dist', 'index.html'))
  return win
}

app.whenReady().then(() => {
  const win = createWindow()
  const host: Host = { configDir }

  // Errors cross to the window as a plain report, so the screens get the code and the message.
  ipcMain.handle('stagetwo:invoke', async (_e, name: string, args: Record<string, unknown>) => {
    const command = commands[name]
    if (!command) return { ok: false, error: { code: 'STAGETWO_INTERNAL', exit_code: 1, message: `unknown command ${name}` } }
    try {
      return { ok: true, value: (await command(args ?? {}, host)) ?? null }
    } catch (e) {
      return { ok: false, error: asStageTwoError(e).report() }
    }
  })

  ipcMain.handle('stagetwo:set-theme', (_e, theme: unknown) => {
    if (theme === 'system' || theme === 'light' || theme === 'dark') nativeTheme.themeSource = theme
  })
  ipcMain.handle('stagetwo:pick-folder', async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openDirectory'] })
    return r.canceled ? null : (r.filePaths[0] ?? null)
  })
  // Only where the person chose in the dialog, and only text: the window cannot name a path itself.
  ipcMain.handle('stagetwo:save-file', async (_e, name: unknown, text: unknown) => {
    if (typeof name !== 'string' || typeof text !== 'string') return null
    const r = await dialog.showSaveDialog(win, { defaultPath: path.basename(name), filters: [{ name: 'Web page', extensions: ['html'] }] })
    if (r.canceled || !r.filePath) return null
    await fs.promises.writeFile(r.filePath, text)
    return r.filePath
  })
})

app.on('window-all-closed', () => app.quit())
