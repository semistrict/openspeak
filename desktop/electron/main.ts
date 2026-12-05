import fs from 'node:fs';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  ipcMain,
  nativeImage,
  safeStorage,
  session,
  shell,
  systemPreferences,
} from 'electron';

app.setName('OpenSpeak');

function resolveAppIconPath(): string | undefined {
  const candidates = [
    path.resolve(__dirname, '../assets/icon.png'),
    path.resolve(__dirname, '../../assets/icon.png'),
    path.resolve(process.cwd(), 'assets/icon.png'),
  ];
  return candidates.find(candidate => fs.existsSync(candidate));
}

function getLogFilePath(): string {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'openspeak.log');
}

function writeLog(tag: string, message: string): void {
  const line = `[${new Date().toISOString()}] [${tag}] ${message}\n`;
  try {
    fs.appendFileSync(getLogFilePath(), line, 'utf8');
  } catch {
    // Ignore file write errors
  }
  process.stderr.write(line);
}

function parseDotEnvFile(filePath: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!fs.existsSync(filePath)) {
    return out;
  }
  const raw = fs.readFileSync(filePath, 'utf8');
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) {
      continue;
    }
    const eq = trimmed.indexOf('=');
    if (eq <= 0) {
      continue;
    }
    const key = trimmed.slice(0, eq).trim();
    let val = trimmed.slice(eq + 1).trim();
    if (
      (val.startsWith('"') && val.endsWith('"')) ||
      (val.startsWith("'") && val.endsWith("'"))
    ) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

function loadMergedEnv(): Record<string, string> {
  // Check workspace root .env first, then desktop/.env
  const candidates = [
    path.resolve(__dirname, '../../.env'),
    path.resolve(__dirname, '../.env'),
    path.resolve(process.cwd(), '../.env'),
    path.resolve(process.cwd(), '.env'),
  ];
  const merged: Record<string, string> = {};
  for (const candidate of candidates) {
    Object.assign(merged, parseDotEnvFile(candidate));
  }
  for (const key of Object.keys(merged)) {
    if (process.env[key]) {
      merged[key] = process.env[key] as string;
    }
  }
  return merged;
}

function getSecretsFilePath(): string {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'secrets.json');
}

function getChatFilePath(): string {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, 'chat.json');
}

function readSecretsStore(): Record<string, { encrypted: boolean; value: string }> {
  try {
    const raw = fs.readFileSync(getSecretsFilePath(), 'utf8');
    return JSON.parse(raw) as Record<string, { encrypted: boolean; value: string }>;
  } catch {
    return {};
  }
}

function writeSecretsStore(store: Record<string, { encrypted: boolean; value: string }>): void {
  fs.writeFileSync(getSecretsFilePath(), JSON.stringify(store, null, 2), { mode: 0o600 });
}

function getSecret(key: string): string {
  const store = readSecretsStore();
  const entry = store[key];
  if (!entry) {
    return '';
  }
  try {
    if (entry.encrypted && safeStorage.isEncryptionAvailable()) {
      return safeStorage.decryptString(Buffer.from(entry.value, 'base64'));
    }
    return entry.value;
  } catch (err) {
    writeLog('SECRETS', `Failed to decrypt key=${key}: ${String(err)}`);
    return '';
  }
}

function setSecret(key: string, value: string): void {
  const store = readSecretsStore();
  const trimmed = value.trim();
  if (!trimmed) {
    delete store[key];
    writeSecretsStore(store);
    return;
  }
  if (safeStorage.isEncryptionAvailable()) {
    const encrypted = safeStorage.encryptString(trimmed).toString('base64');
    store[key] = { encrypted: true, value: encrypted };
  } else {
    store[key] = { encrypted: false, value: trimmed };
  }
  writeSecretsStore(store);
}

let mainWindow: BrowserWindow | null = null;

function createWindow(): void {
  const iconPath = resolveAppIconPath();
  // iPhone 16 Pro compact companion form factor on macOS
  mainWindow = new BrowserWindow({
    width: 402,
    height: 844,
    minWidth: 368,
    maxWidth: 480,
    minHeight: 680,
    title: 'OpenSpeak',
    ...(iconPath ? { icon: iconPath } : {}),
    backgroundColor: '#FAF4E8',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 15 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.webContents.on('console-message', event => {
    const levelLabel = String(event.level).toUpperCase();
    writeLog(
      `RENDERER:${levelLabel}`,
      `${event.message} (${path.basename(event.sourceId || 'app')}:${event.lineNumber})`,
    );
  });

  mainWindow.webContents.on('render-process-gone', (_event, details) => {
    writeLog('RENDERER:CRASH', JSON.stringify(details));
  });

  const devUrl = process.env.OPENSPEAK_DEV_URL;
  if (devUrl) {
    writeLog('MAIN', `Loading dev renderer: ${devUrl}`);
    void mainWindow.loadURL(devUrl);
  } else {
    const htmlPath = path.resolve(__dirname, '../dist/index.html');
    writeLog('MAIN', `Loading built renderer: ${htmlPath}`);
    void mainWindow.loadFile(htmlPath);
  }

  mainWindow.on('closed', () => {
    mainWindow = null;
  });
}

app.whenReady().then(() => {
  writeLog('MAIN', `OpenSpeak Electron starting (logFile=${getLogFilePath()})`);

  const dockIconPath = resolveAppIconPath();
  if (process.platform === 'darwin' && dockIconPath && app.dock) {
    const img = nativeImage.createFromPath(dockIconPath);
    if (!img.isEmpty()) {
      app.dock.setIcon(img);
    }
  }

  // Automatically grant microphone permission requests from our trusted renderer
  session.defaultSession.setPermissionCheckHandler((_webContents, permission) => {
    if (permission === 'media' || permission === 'clipboard-read') {
      return true;
    }
    return false;
  });

  session.defaultSession.setPermissionRequestHandler((_webContents, permission, callback) => {
    if (permission === 'media' || permission === 'clipboard-read') {
      writeLog('PERM', `Granting renderer permission: ${permission}`);
      callback(true);
      return;
    }
    callback(false);
  });

  const mergedEnv = loadMergedEnv();
  writeLog(
    'MAIN',
    `Env loaded: serverUrl=${mergedEnv.OPENSPEAK_TOKEN_SERVER_URL || '(direct)'} realtime=${mergedEnv.OPENAI_REALTIME_MODEL || 'gpt-realtime-2.1'} subagent=${mergedEnv.OPENAI_SCENE_DESIGNER_MODEL || 'gpt-6.2-sol'}`,
  );

  ipcMain.handle('openspeak:getEnv', () => mergedEnv);
  ipcMain.handle('openspeak:getSecret', (_e, key: string) => getSecret(key));
  ipcMain.handle('openspeak:setSecret', (_e, key: string, value: string) => {
    setSecret(key, value);
    return true;
  });
  ipcMain.handle('openspeak:openExternal', async (_e, rawUrl: string) => {
    try {
      const parsed = new URL(rawUrl);
      if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
        return false;
      }
      await shell.openExternal(parsed.toString());
      return true;
    } catch {
      return false;
    }
  });
  ipcMain.handle('openspeak:loadChat', () => {
    try {
      return fs.readFileSync(getChatFilePath(), 'utf8');
    } catch {
      return null;
    }
  });
  ipcMain.handle('openspeak:saveChat', (_e, rawJson: string) => {
    fs.writeFileSync(getChatFilePath(), rawJson, 'utf8');
    return true;
  });
  ipcMain.handle('openspeak:requestMicPermission', async () => {
    if (process.platform === 'darwin') {
      const current = systemPreferences.getMediaAccessStatus('microphone');
      writeLog('MIC', `macOS microphone TCC status before ask: ${current}`);
      if (current === 'granted') {
        return true;
      }
      const granted = await systemPreferences.askForMediaAccess('microphone');
      writeLog('MIC', `macOS askForMediaAccess result: ${granted}`);
      return granted;
    }
    return true;
  });
  ipcMain.handle('openspeak:log', (_e, tag: string, message: string) => {
    writeLog(tag, message);
    return true;
  });
  ipcMain.handle('openspeak:getLogPath', () => getLogFilePath());
  ipcMain.handle('openspeak:readRecentLogs', (_e, maxLines = 120) => {
    try {
      const lines = fs.readFileSync(getLogFilePath(), 'utf8').trim().split('\n');
      return lines.slice(-maxLines).join('\n');
    } catch {
      return '';
    }
  });

  createWindow();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});
