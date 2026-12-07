// Electron entry point: runs the built web app (dist/) as a desktop program.
const { app, BrowserWindow, dialog, ipcMain, Menu, net, protocol, shell } = require('electron');
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

// Serve dist/ from a private app:// scheme so ES modules and storage behave
// exactly like they do on a web server.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true } },
]);

const DIST = path.join(__dirname, '..', 'dist');

function createWindow() {
  const win = new BrowserWindow({
    width: 1500,
    height: 920,
    minWidth: 1000,
    minHeight: 640,
    title: 'AFAD BIM',
    icon: path.join(__dirname, 'icon.png'),
    backgroundColor: '#15181d',
    show: false,
    webPreferences: { contextIsolation: true, sandbox: true, preload: path.join(__dirname, 'preload.cjs') },
  });
  win.once('ready-to-show', () => {
    win.maximize();
    win.show();
  });
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith('https://')) shell.openExternal(url);
    return { action: 'deny' };
  });
  win.loadURL('app://bundle/index.html');
}

// ---------- DWG export through the free ODA File Converter ----------

/** Finds ODAFileConverter.exe in the usual install folders (newest version first). */
function findOda() {
  if (process.env.AFAD_ODA && fs.existsSync(process.env.AFAD_ODA)) return process.env.AFAD_ODA;
  const roots = [process.env.ProgramFiles, process.env['ProgramFiles(x86)'], 'C:\\Program Files', '/usr/bin', '/Applications']
    .filter(Boolean)
    .map((r) => path.join(r, 'ODA'));
  for (const root of roots) {
    if (!fs.existsSync(root)) continue;
    const dirs = fs.readdirSync(root).filter((d) => /^ODAFileConverter/i.test(d)).sort().reverse();
    for (const d of dirs) {
      for (const exe of ['ODAFileConverter.exe', 'ODAFileConverter']) {
        const p = path.join(root, d, exe);
        if (fs.existsSync(p)) return p;
      }
    }
  }
  for (const p of ['/usr/bin/ODAFileConverter', '/Applications/ODAFileConverter.app/Contents/MacOS/ODAFileConverter']) if (fs.existsSync(p)) return p;
  return null;
}

ipcMain.handle('afad:dwg', async (event, name, dxf) => {
  if (typeof dxf !== 'string' || dxf.length > 512 * 1024 * 1024) return { ok: false, error: 'invalid drawing' };
  const oda = findOda();
  if (!oda) return { ok: false, needsOda: true };
  const base = String(name).replace(/[^\w.-]+/g, '_').slice(0, 80) || 'Drawings';
  const win = BrowserWindow.fromWebContents(event.sender);
  const { canceled, filePath } = await dialog.showSaveDialog(win, {
    title: 'Save DWG',
    defaultPath: `${base}.dwg`,
    filters: [{ name: 'AutoCAD Drawing', extensions: ['dwg'] }],
  });
  if (canceled || !filePath) return { ok: false, error: 'cancelled' };
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'afad-dwg-'));
  const inDir = path.join(tmp, 'in');
  const outDir = path.join(tmp, 'out');
  fs.mkdirSync(inDir);
  fs.mkdirSync(outDir);
  try {
    fs.writeFileSync(path.join(inDir, `${base}.dxf`), dxf);
    await new Promise((resolve, reject) =>
      execFile(oda, [inDir, outDir, 'ACAD2018', 'DWG', '0', '1', '*.DXF'], { timeout: 180000, windowsHide: true }, (err) => (err ? reject(err) : resolve())),
    );
    const out = fs.readdirSync(outDir).find((f) => /\.dwg$/i.test(f));
    if (!out) return { ok: false, error: 'ODA File Converter produced no DWG' };
    fs.copyFileSync(path.join(outDir, out), filePath);
    return { ok: true, path: filePath };
  } catch (e) {
    return { ok: false, error: e.message };
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const [win] = BrowserWindow.getAllWindows();
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });

  app.whenReady().then(() => {
    protocol.handle('app', (req) => {
      const { pathname } = new URL(req.url);
      const file = path.normalize(path.join(DIST, decodeURIComponent(pathname)));
      if (!file.startsWith(DIST)) return new Response('Forbidden', { status: 403 });
      return net.fetch(pathToFileURL(file).toString());
    });
    Menu.setApplicationMenu(null);
    createWindow();
  });

  app.on('window-all-closed', () => app.quit());
}
