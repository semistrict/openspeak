import { contextBridge, ipcRenderer } from 'electron';

export interface OpenSpeakDesktopBridge {
  getEnv(): Promise<Record<string, string>>;
  getSecret(key: string): Promise<string>;
  setSecret(key: string, value: string): Promise<boolean>;
  loadChat(): Promise<string | null>;
  saveChat(rawJson: string): Promise<boolean>;
  requestMicPermission(): Promise<boolean>;
  log(tag: string, message: string): Promise<boolean>;
  getLogPath(): Promise<string>;
  readRecentLogs(maxLines?: number): Promise<string>;
  openExternal(url: string): Promise<boolean>;
}

const api: OpenSpeakDesktopBridge = {
  getEnv: () => ipcRenderer.invoke('openspeak:getEnv') as Promise<Record<string, string>>,
  getSecret: (key: string) => ipcRenderer.invoke('openspeak:getSecret', key) as Promise<string>,
  setSecret: (key: string, value: string) =>
    ipcRenderer.invoke('openspeak:setSecret', key, value) as Promise<boolean>,
  loadChat: () => ipcRenderer.invoke('openspeak:loadChat') as Promise<string | null>,
  saveChat: (rawJson: string) =>
    ipcRenderer.invoke('openspeak:saveChat', rawJson) as Promise<boolean>,
  requestMicPermission: () =>
    ipcRenderer.invoke('openspeak:requestMicPermission') as Promise<boolean>,
  log: (tag: string, message: string) =>
    ipcRenderer.invoke('openspeak:log', tag, message) as Promise<boolean>,
  getLogPath: () => ipcRenderer.invoke('openspeak:getLogPath') as Promise<string>,
  readRecentLogs: (maxLines = 120) =>
    ipcRenderer.invoke('openspeak:readRecentLogs', maxLines) as Promise<string>,
  openExternal: (url: string) =>
    ipcRenderer.invoke('openspeak:openExternal', url) as Promise<boolean>,
};

contextBridge.exposeInMainWorld('openspeak', api);
