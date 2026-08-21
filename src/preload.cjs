const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("primeDesktop", {
  invoke: (channel, ...args) => ipcRenderer.invoke(channel, ...args),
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
