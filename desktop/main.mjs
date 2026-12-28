import { app, BrowserWindow, dialog, ipcMain, Menu, nativeImage, shell, Tray } from 'electron';
import { existsSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { startBackend } from './backend.mjs';

const root = app.getAppPath();
const windows = process.platform === 'win32';
const dataDir = path.resolve(process.env.CLINSABER_DATA_DIR || process.env.MEDAGI_DATA_DIR ||
  path.join(app.isPackaged ? app.getPath('userData') : root, '.data'));
const profile = path.join(dataDir, 'desktop');
if (app.isPackaged) {
  process.env.CLINSABER_PROJECTS_DIR ||= path.join(app.getPath('documents'), 'ClinSaber', 'Projects');
}
mkdirSync(profile, { recursive: true });
app.setPath('userData', profile);
app.setName('ClinSaber');
if (windows) app.setAppUserModelId('org.clinsaber.workstation');

let win;
let tray;
let backend;
let quitting = false;
let configured = false;

function show() {
  if (!win || win.isDestroyed()) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}

async function shutdown() {
  if (quitting) return;
  quitting = true;
  if (await backend?.shutdown() === 'busy') {
    quitting = false;
    return 'busy';
  }
  tray?.destroy();
  app.quit();
}

async function requestClose(reason) {
  if (quitting || !win) return;
  if (reason === 'quit') show();
  if (configured && !win.webContents.isCrashed()) {
    win.webContents.send('desktop:close', reason);
    return;
  }
  // An older attached web client or a failed renderer cannot present the React dialog.
  const choice = await dialog.showMessageBox(win, {
    type: 'question', message: '退出 ClinSaber？ / Quit ClinSaber?',
    buttons: ['取消 / Cancel', '退出 / Quit'], cancelId: 0, defaultId: 0
  });
  if (choice.response === 1 && await shutdown() === 'busy') {
    dialog.showErrorBox('ClinSaber', '任务进行中，请稍后退出。 / A task is running. Try again later.');
  }
}

function trusted(event) {
  return win && !win.isDestroyed() && event.sender === win.webContents &&
    event.senderFrame === win.webContents.mainFrame && event.senderFrame.url.split('#')[0] === backend.origin + '/';
}

function wireControls() {
  ipcMain.on('desktop:configure', (event, dark, showLabel, quitLabel) => {
    if (!trusted(event)) return;
    configured = true;
    if (windows) win.setTitleBarOverlay({
      color: dark ? '#18241f' : '#ffffff', symbolColor: dark ? '#ecf5f0' : '#42584b', height: 49
    });
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: showLabel, click: show },
      { type: 'separator' },
      { label: quitLabel, click: () => requestClose('quit') }
    ]));
  });
  ipcMain.on('desktop:hide', event => {
    if (trusted(event) && !quitting) win.hide();
  });
  ipcMain.handle('desktop:quit', event => {
    if (trusted(event)) return shutdown();
    return 'failed';
  });
}

async function start() {
  if (!existsSync(path.join(root, 'dist/index.html'))) throw new Error('请先构建前端 / Run pnpm build first.');
  backend = await startBackend({
    root, dataDir,
    onUnexpectedExit() {
      show();
      dialog.showErrorBox('ClinSaber', '后台服务已停止，请重新启动工作站。 / Backend stopped. Restart ClinSaber.');
    }
  });
  const icon = nativeImage.createFromPath(path.join(root, 'dist/brand/clinsaber-icon.png'));
  if (process.platform !== 'darwin') Menu.setApplicationMenu(null);
  win = new BrowserWindow({
    width: 1520, height: 960, minWidth: 900, minHeight: 620,
    show: false, title: 'ClinSaber', icon, backgroundColor: '#f8faf8',
    ...(windows ? { titleBarStyle: 'hidden', titleBarOverlay: { height: 49 } } : {}),
    webPreferences: {
      preload: path.join(import.meta.dirname, 'preload.cjs'),
      sandbox: true, contextIsolation: true, nodeIntegration: false,
      additionalArguments: backend.owned ? ['--clinsaber-owned'] : []
    }
  });
  tray = new Tray(icon.resize({ width: 20, height: 20 }));
  tray.setToolTip('ClinSaber');
  tray.on('click', show);
  tray.on('double-click', show);
  wireControls();
  const contents = win.webContents;
  // A remote font stylesheet must not block startup on offline workstations.
  contents.session.webRequest.onBeforeRequest({ urls: ['https://fonts.googleapis.com/*'] }, (request, done) => {
    done({ cancel: request.resourceType === 'stylesheet' && request.frame === contents.mainFrame });
  });
  contents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//i.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', event => event.preventDefault());
  contents.on('will-redirect', event => event.preventDefault());
  contents.on('did-start-navigation', details => {
    if (details.isMainFrame && !details.isInPlace) configured = false;
  });
  contents.session.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
  win.on('close', event => {
    if (quitting) return;
    event.preventDefault();
    void requestClose('window');
  });
  win.once('ready-to-show', show);
  await win.loadURL(backend.origin + '/');
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', show);
  app.on('activate', show);
  app.on('before-quit', event => {
    if (quitting || !win) return;
    event.preventDefault();
    void requestClose('quit');
  });
  app.whenReady().then(start).catch(error => {
    dialog.showErrorBox('ClinSaber', error.message);
    void shutdown();
  });
}
