import { app, BrowserWindow, dialog, ipcMain, Menu } from 'electron';
import fs from 'node:fs/promises';
import path from 'node:path';
import { sendRequest, describeError } from './http-client.js';
import { createStore } from './store.js';

const root = path.join(import.meta.dirname, '..');
const dataDir =
  process.env.MY_QUEST_DATA_DIR ||
  (app.isPackaged ? path.join(app.getPath('userData'), 'data') : path.join(root, 'data'));

const store = createStore(dataDir);
const inFlight = new Map();
let window = null;

ipcMain.handle('store:load', () => store.load());
ipcMain.handle('store:save', (_event, collections) => store.save(collections));

ipcMain.handle('http:send', async (_event, id, request) => {
  const controller = new AbortController();
  inFlight.set(id, controller);
  try {
    return { ok: true, response: await sendRequest(request, { signal: controller.signal }) };
  } catch (err) {
    if (controller.signal.aborted) return { ok: false, cancelled: true };
    return { ok: false, error: describeError(err) };
  } finally {
    inFlight.delete(id);
  }
});
ipcMain.handle('http:cancel', (_event, id) => inFlight.get(id)?.abort());

ipcMain.handle('file:save', async (_event, { name, body, encoding }) => {
  const { canceled, filePath } = await dialog.showSaveDialog(window, { defaultPath: name });
  if (canceled) return false;
  await fs.writeFile(filePath, Buffer.from(body, encoding));
  return true;
});

function createWindow() {
  window = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 860,
    minHeight: 540,
    title: 'my-quest',
    show: false,
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });

  const { webContents } = window;
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  // The only web permission the UI needs is writing to the clipboard.
  webContents.session.setPermissionRequestHandler((_contents, permission, allow) =>
    allow(permission === 'clipboard-sanitized-write'),
  );
  webContents.on('will-navigate', (event) => event.preventDefault());
  webContents.on('before-input-event', (_event, input) => {
    if (input.type === 'keyDown' && input.key === 'F12') webContents.toggleDevTools();
  });
  // The UI blocks closing while there are unsaved changes; ask the user here.
  webContents.on('will-prevent-unload', (event) => {
    const choice = dialog.showMessageBoxSync(window, {
      type: 'warning',
      message: 'Some requests have unsaved changes.',
      detail: 'If you close now, those changes will be lost.',
      buttons: ['Close without saving', 'Go back'],
      defaultId: 1,
      cancelId: 1,
    });
    if (choice === 0) event.preventDefault();
  });

  window.once('ready-to-show', () => window.show());
  window.on('closed', () => (window = null));
  window.loadFile(path.join(root, 'renderer', 'index.html'));
}

// Two instances at once would overwrite each other's collections file.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!window) return;
    if (window.isMinimized()) window.restore();
    window.focus();
  });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(() => {
    // macOS needs a menu for Cmd+C, Cmd+V and Cmd+Q to work. There is no File menu on
    // purpose: its Cmd+W would close the window instead of the tab.
    const macMenu = [{ role: 'appMenu' }, { role: 'editMenu' }, { role: 'windowMenu' }];
    Menu.setApplicationMenu(
      process.platform === 'darwin' ? Menu.buildFromTemplate(macMenu) : null,
    );
    createWindow();
  });
}
