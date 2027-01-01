const {
  app,
  BrowserWindow,
  Tray,
  Menu,
  ipcMain,
  globalShortcut,
  screen,
  clipboard,
  nativeImage
} = require('electron');
const fs = require('fs');
const path = require('path');
const { OverlayServer } = require('./server');
const { YouTubeChatReader } = require('./youtube-chat');

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

// Prevent Windows DWM/DirectComposition ghost title bar artifact on transparent frameless overlays
if (process.platform === 'win32') {
  app.disableHardwareAcceleration();
}

const DEFAULT_SETTINGS = {
  streamUrl: '',
  lifetimeSec: 15,
  maxMessages: 7,
  fontSize: 16,
  bgOpacity: 72,
  showAvatars: true,
  showBadges: true,
  widgetRect: null
};

let settings = { ...DEFAULT_SETTINGS };
let settingsFile = null;
let overlayWindow = null;
let settingsWindow = null;
let tray = null;
let editMode = false;
let isQuitting = false;
let testIndex = 0;

const chatReader = new YouTubeChatReader();
let overlayServer = null;

function createTrayIcon() {
  // 16x16 RGBA chat bubble icon (cyan-blue)
  const size = 16;
  const buf = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const idx = (y * size + x) * 4;
      const inBubble = x >= 2 && x <= 13 && y >= 2 && y <= 10;
      const inCorner =
        (x === 2 && y === 2) ||
        (x === 13 && y === 2) ||
        (x === 2 && y === 10) ||
        (x === 13 && y === 10);
      const inTail = (y === 11 && (x === 4 || x === 5 || x === 6)) || (y === 12 && (x === 4 || x === 5)) || (y === 13 && x === 4);
      const inDot =
        y === 6 && (x === 5 || x === 8 || x === 11);

      if ((inBubble && !inCorner) || inTail) {
        if (inDot) {
          buf[idx] = 255;
          buf[idx + 1] = 255;
          buf[idx + 2] = 255;
          buf[idx + 3] = 255;
        } else {
          // BGRA order for createFromBitmap on Windows
          buf[idx] = 233;
          buf[idx + 1] = 165;
          buf[idx + 2] = 14;
          buf[idx + 3] = 255;
        }
      }
    }
  }
  return nativeImage.createFromBitmap(buf, { width: size, height: size });
}

function loadSettings() {
  settingsFile = path.join(app.getPath('userData'), 'settings.json');
  try {
    if (fs.existsSync(settingsFile)) {
      const raw = JSON.parse(fs.readFileSync(settingsFile, 'utf8'));
      settings = { ...DEFAULT_SETTINGS, ...raw };
    }
  } catch {
    settings = { ...DEFAULT_SETTINGS };
  }
}

function saveSettingsToDisk() {
  if (!settingsFile) return;
  try {
    fs.writeFileSync(settingsFile, JSON.stringify(settings, null, 2), 'utf8');
  } catch {
    // Ignore write errors
  }
}

function getOverlayBounds() {
  const display = screen.getPrimaryDisplay();
  const { x, y, width, height } = display.workArea;
  // Offset height by 1px so Windows DWM never switches the transparent window into opaque fullscreen mode
  return { x, y, width, height: Math.max(100, height - 1) };
}

function getObsUrl() {
  return overlayServer ? `${overlayServer.getUrl()}?obs=1` : 'http://127.0.0.1:3939/overlay?obs=1';
}

function broadcastState() {
  overlayServer?.broadcast({ type: 'settings', data: settings });
  overlayServer?.broadcast({ type: 'editMode', enabled: editMode });
  settingsWindow?.webContents.send('settings-updated', settings);
  settingsWindow?.webContents.send('edit-mode-updated', editMode);
}

function applyEditMode(enabled) {
  editMode = Boolean(enabled);
  if (overlayWindow && !overlayWindow.isDestroyed()) {
    if (editMode) {
      overlayWindow.setIgnoreMouseEvents(false);
    } else {
      overlayWindow.setIgnoreMouseEvents(true, { forward: true });
    }
  }
  overlayServer?.broadcast({ type: 'editMode', enabled: editMode });
  settingsWindow?.webContents.send('edit-mode-updated', editMode);
  updateTrayMenu();
}

function sendTestMessage() {
  const samples = [
    {
      id: `test-${Date.now()}-1`,
      type: 'text',
      author: {
        name: 'Дмитрий',
        avatar: null,
        isOwner: false,
        isModerator: true,
        isMember: false,
        badges: [{ label: 'Модератор', role: 'moderator' }]
      },
      parts: [
        { kind: 'text', text: 'Всем привет на стриме! Оверлей работает отлично ' },
        {
          kind: 'emoji',
          url: 'https://www.youtube.com/s/gaming/emoji/7ff574f2/emoji_u1f525.png',
          alt: '🔥',
          isCustom: false
        },
        { kind: 'text', text: ' ' },
        {
          kind: 'emoji',
          url: 'https://www.youtube.com/s/gaming/emoji/7ff574f2/emoji_u1f3ae.png',
          alt: '🎮',
          isCustom: false
        }
      ],
      timestamp: Date.now()
    },
    {
      id: `test-${Date.now()}-2`,
      type: 'text',
      author: {
        name: 'Катя',
        avatar: null,
        isOwner: false,
        isModerator: false,
        isMember: true,
        badges: []
      },
      parts: [
        { kind: 'text', text: 'С Новым годом! ' },
        {
          kind: 'emoji',
          url: 'https://www.youtube.com/s/gaming/emoji/7ff574f2/emoji_u1f384.png',
          alt: '🎄',
          isCustom: false
        },
        { kind: 'text', text: ' Видно смайлики и кастомные эмодзи канала!' }
      ],
      timestamp: Date.now()
    },
    {
      id: `test-${Date.now()}-3`,
      type: 'superchat',
      author: {
        name: 'Алексей',
        avatar: null,
        isOwner: false,
        isModerator: false,
        isMember: false,
        badges: []
      },
      amount: '250 ₽',
      bgColor: 'rgba(21, 101, 192, 0.9)',
      parts: [
        { kind: 'text', text: 'Тестовый суперчат — всё чётко поверх окон! ' },
        {
          kind: 'emoji',
          url: 'https://www.youtube.com/s/gaming/emoji/7ff574f2/emoji_u2728.png',
          alt: '✨',
          isCustom: false
        }
      ],
      timestamp: Date.now()
    }
  ];

  const msg = samples[testIndex % samples.length];
  testIndex += 1;
  overlayServer?.broadcast({ type: 'message', data: msg });
}

function createOverlayWindow() {
  const bounds = getOverlayBounds();
  overlayWindow = new BrowserWindow({
    x: bounds.x,
    y: bounds.y,
    width: bounds.width,
    height: bounds.height,
    title: '',
    show: false,
    transparent: true,
    frame: false,
    titleBarStyle: 'hidden',
    thickFrame: false,
    roundedCorners: false,
    backgroundMaterial: 'none',
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    movable: false,
    closable: false,
    skipTaskbar: true,
    hasShadow: false,
    focusable: false,
    alwaysOnTop: true,
    webPreferences: {
      preload: path.join(__dirname, 'preload-overlay.js'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  overlayWindow.setBackgroundColor('#00000000');
  overlayWindow.setMenu(null);
  overlayWindow.setMenuBarVisibility(false);
  overlayWindow.setAlwaysOnTop(true, 'screen-saver');
  overlayWindow.setIgnoreMouseEvents(true, { forward: true });
  overlayWindow.on('page-title-updated', (e) => e.preventDefault());
  overlayWindow.once('ready-to-show', () => {
    if (overlayWindow && !overlayWindow.isDestroyed()) {
      overlayWindow.showInactive();
    }
  });
  overlayWindow.loadURL(overlayServer.getUrl());

  overlayWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      overlayWindow.hide();
    }
  });
}

function createSettingsWindow() {
  if (settingsWindow && !settingsWindow.isDestroyed()) {
    settingsWindow.show();
    settingsWindow.focus();
    return;
  }

  settingsWindow = new BrowserWindow({
    width: 460,
    height: 700,
    minWidth: 400,
    minHeight: 580,
    autoHideMenuBar: true,
    backgroundColor: '#0f1117',
    title: 'YT Chat Overlay — Настройки',
    icon: createTrayIcon(),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true
    }
  });

  settingsWindow.loadFile(path.join(__dirname, 'settings.html'));
  settingsWindow.on('close', (e) => {
    if (!isQuitting) {
      e.preventDefault();
      settingsWindow.hide();
    }
  });
}

function updateTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: 'Настройки и подключение', click: () => createSettingsWindow() },
    {
      label: editMode ? 'Закрепить виджет (click-through)' : 'Перемещать виджет',
      accelerator: 'Ctrl+Shift+C',
      click: () => applyEditMode(!editMode)
    },
    { label: 'Отправить тест-сообщение', click: () => sendTestMessage() },
    { label: 'Очистить чат', click: () => overlayServer?.broadcast({ type: 'clear' }) },
    {
      label: 'Скопировать ссылку для OBS',
      click: () => clipboard.writeText(getObsUrl())
    },
    { type: 'separator' },
    {
      label: 'Выход',
      click: () => {
        isQuitting = true;
        app.quit();
      }
    }
  ]);
  tray.setContextMenu(menu);
}

function setupTray() {
  tray = new Tray(createTrayIcon());
  tray.setToolTip('YT Chat Overlay');
  tray.on('double-click', () => createSettingsWindow());
  updateTrayMenu();
}

function setupIpc() {
  ipcMain.handle('get-state', () => ({
    settings,
    status: chatReader.status,
    editMode,
    obsUrl: getObsUrl()
  }));

  ipcMain.handle('save-settings', (_e, partial) => {
    settings = { ...settings, ...(partial || {}) };
    saveSettingsToDisk();
    broadcastState();
    return settings;
  });

  ipcMain.handle('connect-chat', (_e, url) => {
    if (typeof url === 'string') {
      settings.streamUrl = url.trim();
      saveSettingsToDisk();
    }
    chatReader.connect(settings.streamUrl);
  });

  ipcMain.handle('disconnect-chat', () => {
    chatReader.disconnect();
  });

  ipcMain.handle('send-test-message', () => {
    sendTestMessage();
  });

  ipcMain.handle('clear-chat', () => {
    overlayServer?.broadcast({ type: 'clear' });
  });

  ipcMain.handle('toggle-edit-mode', () => {
    applyEditMode(!editMode);
    return editMode;
  });

  ipcMain.handle('copy-obs-url', () => {
    clipboard.writeText(getObsUrl());
    return getObsUrl();
  });

  ipcMain.handle('reset-position', () => {
    settings.widgetRect = null;
    saveSettingsToDisk();
    overlayServer?.broadcast({ type: 'settings', data: settings });
  });

  // Minimal HUD controls from overlay corner
  ipcMain.on('overlay-ignore-mouse', (_e, ignore) => {
    if (!overlayWindow || overlayWindow.isDestroyed()) return;
    if (editMode) {
      overlayWindow.setIgnoreMouseEvents(false);
    } else if (ignore) {
      overlayWindow.setIgnoreMouseEvents(true, { forward: true });
    } else {
      overlayWindow.setIgnoreMouseEvents(false);
    }
  });

  ipcMain.on('open-settings', () => {
    createSettingsWindow();
  });

  ipcMain.on('save-widget-rect', (_e, rect) => {
    if (!rect || typeof rect !== 'object') return;
    settings.widgetRect = {
      left: Math.round(Number(rect.left) || 0),
      top: Math.round(Number(rect.top) || 0),
      width: Math.max(240, Math.round(Number(rect.width) || 420)),
      height: Math.max(160, Math.round(Number(rect.height) || 500))
    };
    saveSettingsToDisk();
  });
}

app.whenReady().then(async () => {
  loadSettings();

  overlayServer = new OverlayServer({
    port: 3939,
    getState: () => ({
      settings,
      status: chatReader.status,
      editMode
    })
  });
  await overlayServer.start();

  chatReader.on('status', (status) => {
    settingsWindow?.webContents.send('status-updated', status);
    overlayServer?.broadcast({ type: 'status', data: status });
  });

  chatReader.on('message', (msg) => {
    overlayServer?.broadcast({ type: 'message', data: msg });
  });

  setupIpc();
  createOverlayWindow();
  createSettingsWindow();
  setupTray();

  globalShortcut.register('CommandOrControl+Shift+C', () => {
    applyEditMode(!editMode);
  });

  if (settings.streamUrl) {
    chatReader.connect(settings.streamUrl);
  }
});

app.on('second-instance', () => {
  createSettingsWindow();
});

app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  chatReader.disconnect(true);
  overlayServer?.stop();
});
