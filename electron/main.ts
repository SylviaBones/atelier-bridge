// Electron shell: runs the bridge inside the app and shows its web page in a window.
// Config and data live in the per-user app folder (%APPDATA%/Atelier Bridge on Windows),
// so the installed program never writes next to its own files.
import { app, BrowserWindow, dialog, ipcMain, shell } from "electron";
import { initUpdates } from "./updates";
import fs from "node:fs";
import path from "node:path";

let bridge: { stop(): void; cfg: { port: number } } | null = null;
let win: BrowserWindow | null = null;

async function pickVault(): Promise<string | null> {
  const r = await dialog.showOpenDialog({
    title: "Choose your Obsidian vault folder",
    properties: ["openDirectory"],
  });
  return r.canceled ? null : r.filePaths[0];
}

async function boot(): Promise<void> {
  const userDir = app.getPath("userData");
  const configFile = path.join(userDir, "config.json");
  fs.mkdirSync(userDir, { recursive: true });

  // First run (or a config without a usable vault): ask for the vault once.
  let needVault = true;
  try {
    const c = JSON.parse(fs.readFileSync(configFile, "utf8"));
    needVault = !c.vaultPath || !fs.existsSync(c.vaultPath);
  } catch {
    /* no config yet */
  }
  if (needVault) {
    const vault = await pickVault();
    if (!vault) return app.quit();
    let existing = {};
    try {
      existing = JSON.parse(fs.readFileSync(configFile, "utf8"));
    } catch {
      /* fresh config */
    }
    fs.writeFileSync(configFile, JSON.stringify({ ...existing, vaultPath: vault }, null, 2));
  }

  const uiFile = path.join(app.getAppPath(), "ui", "index.html");
  const { startBridge } = await import("../src/server");
  try {
    bridge = startBridge(configFile, uiFile, { docsDir: app.getPath("documents") });
  } catch (e) {
    dialog.showErrorBox("Atelier Bridge could not start", e instanceof Error ? e.message : String(e));
    return app.quit();
  }

  win = new BrowserWindow({
    width: 1400,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: "Atelier Bridge",
    icon: path.join(app.getAppPath(), "build", "icon.png"),
    backgroundColor: "#0c0620",
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      preload: path.join(__dirname, "preload.cjs"),
    },
  });
  // The page's "Browse..." button asks for a folder. Only our own window may ask.
  const ours = (event: Electron.IpcMainInvokeEvent) => !!event.senderFrame?.url.startsWith(`http://localhost:${bridge!.cfg.port}`);
  ipcMain.handle("pick-folder", async (event) => {
    if (!ours(event)) return null;
    const r = await dialog.showOpenDialog(win!, { title: "Choose your Obsidian vault folder", properties: ["openDirectory"] });
    return r.canceled ? null : r.filePaths[0];
  });
  // The page is plain local web content; never let it navigate elsewhere. The only windows it may open are
  // creator tabs (the ⧉ button, /creator/?tab=...), which get the same rules; web links go to the browser.
  const home = `http://localhost:${bridge.cfg.port}`;
  const guard = (wc: Electron.WebContents) => {
    wc.setWindowOpenHandler(({ url }) => {
      if (url.startsWith(`${home}/creator/?tab=`))
        return {
          action: "allow",
          overrideBrowserWindowOptions: {
            width: 1200,
            height: 850,
            minWidth: 600,
            minHeight: 400,
            icon: path.join(app.getAppPath(), "build", "icon.png"),
            backgroundColor: "#0c0620",
            autoHideMenuBar: true,
            webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
          },
        };
      if (/^https?:/.test(url)) void shell.openExternal(url);
      return { action: "deny" };
    });
    wc.on("will-navigate", (e, url) => {
      if (!url.startsWith(home)) e.preventDefault();
    });
    wc.on("did-create-window", (child) => guard(child.webContents));
  };
  guard(win.webContents);
  // Updates from GitHub: checked once at start unless "Offline only" is on (see electron/updates.ts).
  const updates = initUpdates(win, configFile);
  ipcMain.handle("app-info", (event) =>
    ours(event) ? { version: app.getVersion(), dataDir: userDir, offline: updates.offline(), updateText: updates.text() } : null,
  );
  ipcMain.handle("set-offline", (event, on: unknown) => (ours(event) ? updates.setOffline(!!on) : null));
  ipcMain.handle("check-updates", (event) => (ours(event) ? updates.check(true) : null));
  // Settings › Folders: open Backups or Shared with Claude in Explorer (only those two, only inside Documents/Atelier Bridge).
  ipcMain.handle("open-folder", async (event, which: unknown) => {
    if (!ours(event) || (which !== "Backups" && which !== "Shared with Claude")) return false;
    const dir = path.join(app.getPath("documents"), "Atelier Bridge", which);
    fs.mkdirSync(dir, { recursive: true });
    return (await shell.openPath(dir)) === "";
  });
  await win.loadURL(`http://localhost:${bridge.cfg.port}`);
  updates.startup();
  win.on("closed", () => (win = null));
}

// One bridge at a time: a second launch just focuses the first window.
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on("second-instance", () => {
    if (win) {
      if (win.isMinimized()) win.restore();
      win.focus();
    }
  });
  app.whenReady().then(boot);
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", () => bridge?.stop());
}
