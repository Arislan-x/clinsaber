const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('clinSaberDesktop', {
    platform: process.platform,
    ownsBackend: process.argv.includes('--clinsaber-owned'),
    configure: (dark, showLabel, quitLabel) => ipcRenderer.send('desktop:configure', dark, showLabel, quitLabel),
    hide: () => ipcRenderer.send('desktop:hide'),
    quit: () => ipcRenderer.invoke('desktop:quit'),
    onClose: listener => {
      const handler = (_event, reason) => listener(reason);
      ipcRenderer.on('desktop:close', handler);
      return () => ipcRenderer.removeListener('desktop:close', handler);
    }
  });
}
