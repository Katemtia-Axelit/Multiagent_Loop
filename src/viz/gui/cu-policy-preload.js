'use strict';

/** The narrow bridge for the separate user-intent control window. */
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('cuPolicy', Object.freeze({
  read: () => ipcRenderer.invoke('cu-policy:read'),
  set: (request) => ipcRenderer.invoke('cu-policy:set', request),
  status: () => ipcRenderer.invoke('cu-policy:status')
}));
