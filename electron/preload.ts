// What the app's pages may ask of the desktop side: a folder picker, the app's version and data folder,
// and the update switches. Nothing else from Node or Electron is exposed.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("bridgeHost", {
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke("pick-folder"),
  appInfo: () => ipcRenderer.invoke("app-info"),
  setOffline: (on: boolean) => ipcRenderer.invoke("set-offline", on),
  checkUpdates: (): Promise<string> => ipcRenderer.invoke("check-updates"),
  openFolder: (which: "Backups" | "Shared with Claude"): Promise<boolean> => ipcRenderer.invoke("open-folder", which),
  onUpdate: (fn: (text: string) => void) => ipcRenderer.on("update-text", (_e, t: string) => fn(t)),
});
