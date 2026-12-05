/// <reference types="vite/client" />
import type { OpenSpeakDesktopBridge } from '../electron/preload';

declare global {
  interface Window {
    openspeak: OpenSpeakDesktopBridge;
  }
}

export {};
