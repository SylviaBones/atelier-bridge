// Updates: the app asks GitHub (SylviaBones/atelier-bridge releases) whether a newer version exists,
// downloads it in the background and installs it when you choose "Restart and update" (or the next time
// the app quits). "Offline only" in Settings turns every check off; the app never needs the internet to run.
import { app, BrowserWindow, dialog } from "electron";
import fs from "node:fs";
import { autoUpdater } from "electron-updater";

export function initUpdates(win: BrowserWindow, configFile: string) {
  const readCfg = (): Record<string, unknown> => {
    try {
      return JSON.parse(fs.readFileSync(configFile, "utf8"));
    } catch {
      return {};
    }
  };
  let text = "";
  const tell = (t: string) => {
    text = t;
    if (!win.isDestroyed()) win.webContents.send("update-text", t);
  };
  const offline = () => readCfg().offline === true;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;
  autoUpdater.on("update-available", (i) => tell(`Downloading version ${i.version}…`));
  autoUpdater.on("update-not-available", () => tell(`You have the newest version (${app.getVersion()}).`));
  autoUpdater.on("error", () => tell("Couldn't reach GitHub to check for updates."));
  autoUpdater.on("update-downloaded", async (i) => {
    tell(`Version ${i.version} is ready. It installs when you close the app.`);
    const r = await dialog.showMessageBox(win, {
      type: "info",
      buttons: ["Restart and update", "Later"],
      defaultId: 0,
      cancelId: 1,
      title: "Atelier Bridge update",
      message: `Version ${i.version} is ready.`,
      detail: "Restart now to use it, or keep working: it installs the next time you close the app.",
    });
    if (r.response === 0) autoUpdater.quitAndInstall();
  });

  async function check(byHand = false): Promise<string> {
    if (!app.isPackaged) return "Updates only work in the installed app.";
    if (offline() && !byHand) return "Offline only is on.";
    tell("Checking for updates…");
    try {
      await autoUpdater.checkForUpdates();
    } catch {
      tell("Couldn't reach GitHub to check for updates.");
    }
    return text;
  }
  return {
    offline,
    text: () => text,
    setOffline(on: boolean) {
      fs.writeFileSync(configFile, JSON.stringify({ ...readCfg(), offline: on }, null, 2));
      return on;
    },
    check,
    startup() {
      if (!offline()) setTimeout(() => void check(), 4000);
    },
  };
}
