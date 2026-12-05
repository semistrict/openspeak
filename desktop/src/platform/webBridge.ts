import type { OpenSpeakDesktopBridge } from '../../electron/preload';

const SECRET_PREFIX = 'openspeak:secret:';
const CHAT_STORAGE_KEY = 'openspeak:chat:v1';
const LOG_BUFFER_LIMIT = 200;

let webMode = false;
const memoryLogs: string[] = [];

export function isWebRuntime(): boolean {
  return webMode;
}

export function isIosSafariNotInstalled(): boolean {
  if (typeof window === 'undefined' || typeof navigator === 'undefined') {
    return false;
  }
  const ua = navigator.userAgent || '';
  const isIos = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
  const isStandalone =
    window.matchMedia?.('(display-mode: standalone)').matches ||
    Boolean((navigator as Navigator & { standalone?: boolean }).standalone);
  return isIos && !isStandalone;
}

export function consumeBouncerCallbackHash(): { token?: string; error?: string } {
  if (typeof window === 'undefined') {
    return {};
  }
  const rawHash = window.location.hash.replace(/^#/, '');
  if (!rawHash) {
    return {};
  }
  const params = new URLSearchParams(rawHash);
  const token = params.get('bouncer_token')?.trim() || undefined;
  const error = params.get('auth_error')?.trim() || undefined;
  if (token || error) {
    window.history.replaceState(null, '', window.location.pathname + window.location.search);
  }
  return { token, error };
}

export function installWebBridgeIfNeeded(): void {
  if (typeof window === 'undefined') {
    return;
  }
  if (window.openspeak) {
    document.documentElement.dataset.platform = 'electron';
    webMode = false;
    return;
  }

  webMode = true;
  document.documentElement.dataset.platform = 'web';

  const origin = window.location.origin;

  const bridge: OpenSpeakDesktopBridge = {
    async getEnv() {
      return {
        OPENSPEAK_TOKEN_SERVER_URL: origin,
        OPENAI_REALTIME_MODEL: 'gpt-realtime-2.1',
        OPENAI_REALTIME_VOICE: 'marin',
        OPENAI_TRANSCRIPTION_MODEL: 'gpt-transcribe',
        OPENAI_SCENE_DESIGNER_MODEL: 'gpt-6.2-sol',
        OPENAI_PHRASE_MAPPER_MODEL: 'gpt-6.2-sol',
        OPENAI_TTS_MODEL: 'gpt-realtime-2.1-mini',
      };
    },
    async getSecret(key: string) {
      try {
        return window.localStorage.getItem(`${SECRET_PREFIX}${key}`) ?? '';
      } catch {
        return '';
      }
    },
    async setSecret(key: string, value: string) {
      try {
        if (!value) {
          window.localStorage.removeItem(`${SECRET_PREFIX}${key}`);
        } else {
          window.localStorage.setItem(`${SECRET_PREFIX}${key}`, value);
        }
        return true;
      } catch {
        return false;
      }
    },
    async loadChat() {
      try {
        return window.localStorage.getItem(CHAT_STORAGE_KEY);
      } catch {
        return null;
      }
    },
    async saveChat(rawJson: string) {
      try {
        window.localStorage.setItem(CHAT_STORAGE_KEY, rawJson);
        return true;
      } catch {
        return false;
      }
    },
    async requestMicPermission() {
      // Browsers / iOS Safari prompt directly inside getUserMedia on user gesture
      return true;
    },
    async log(tag: string, message: string) {
      const line = `[${new Date().toISOString()}] [${tag}] ${message}`;
      memoryLogs.push(line);
      if (memoryLogs.length > LOG_BUFFER_LIMIT) {
        memoryLogs.splice(0, memoryLogs.length - LOG_BUFFER_LIMIT);
      }
      return true;
    },
    async getLogPath() {
      return 'browser-session-memory';
    },
    async readRecentLogs(maxLines = 120) {
      return memoryLogs.slice(-maxLines).join('\n');
    },
    async openExternal(url: string) {
      try {
        const parsed = new URL(url);
        if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
          return false;
        }
        window.location.href = parsed.toString();
        return true;
      } catch {
        return false;
      }
    },
  };

  window.openspeak = bridge;

  // Register lightweight PWA service worker for Add to Home Screen support
  if ('serviceWorker' in navigator && window.location.protocol === 'https:') {
    window.addEventListener('load', () => {
      void navigator.serviceWorker.register('/sw.js').catch(() => undefined);
    });
  }
}
