const { contextBridge, ipcRenderer } = require('electron');

if (process.isMainFrame) {
  contextBridge.exposeInMainWorld('clinSaberDesktop', {
    platform: process.platform,
    ownsBackend: process.argv.includes('--clinsaber-owned'),
    fixedDirectory: process.argv.includes('--clinsaber-fixed'),
    service: command => ipcRenderer.invoke('desktop:service', command),
    onManuscript: listener => {
      const handler = (_event, doc) => listener(doc);
      ipcRenderer.on('desktop:manuscript', handler);
      ipcRenderer.send('desktop:ready');
      return () => ipcRenderer.removeListener('desktop:manuscript', handler);
    },
    configure: (dark, showLabel, quitLabel) => ipcRenderer.send('desktop:configure', dark, showLabel, quitLabel),
    hide: () => ipcRenderer.send('desktop:hide'),
    quit: cancel => ipcRenderer.invoke('desktop:quit', cancel),
    onClose: listener => {
      const handler = (_event, reason) => listener(reason);
      ipcRenderer.on('desktop:close', handler);
      return () => ipcRenderer.removeListener('desktop:close', handler);
    }
  });
}
