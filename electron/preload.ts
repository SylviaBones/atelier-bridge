// Gives the bridge page one thing: a native "choose a folder" dialog. Nothing else from Node or Electron is exposed.
import { contextBridge, ipcRenderer } from "electron";

contextBridge.exposeInMainWorld("bridgeHost", {
  pickFolder: (): Promise<string | null> => ipcRenderer.invoke("pick-folder"),
});
