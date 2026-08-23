const { contextBridge, ipcRenderer, webFrame } = require("electron");

contextBridge.exposeInMainWorld("primeDesktop", {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
  setZoom: (delta) => {
    try {
      if (delta === 0) webFrame.setZoomLevel(0);
      else webFrame.setZoomLevel(webFrame.getZoomLevel() + delta);
      return webFrame.getZoomLevel();
    } catch { return null; }
  },
  getZoomLevel: () => {
    try { return webFrame.getZoomLevel(); } catch { return null; }
  },
  onTermEvent: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("term:event", handler);
    return () => ipcRenderer.removeListener("term:event", handler);
  },
  onCliEvent: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("cli:event", handler);
    return () => ipcRenderer.removeListener("cli:event", handler);
  },
  onCmdEvent: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("cmd:event", handler);
    return () => ipcRenderer.removeListener("cmd:event", handler);
  },
  onEvent: (callback) => {
    const handler = (_event, payload) => callback(payload);
    ipcRenderer.on("agent:event", handler);
    ipcRenderer.on("host:ready", handler);
    ipcRenderer.on("host:error", handler);
    return () => {
      ipcRenderer.removeListener("agent:event", handler);
      ipcRenderer.removeListener("host:ready", handler);
      ipcRenderer.removeListener("host:error", handler);
    };
  },
});
