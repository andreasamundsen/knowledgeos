const { contextBridge, ipcRenderer } = require("electron");

const apiBase = ipcRenderer.sendSync("desktop:api-base") || "";

contextBridge.exposeInMainWorld("desktop", {
  isElectron: true,
  apiBase,
  showContextMenu: (payload) => ipcRenderer.invoke("desktop:context-menu", payload),
});
