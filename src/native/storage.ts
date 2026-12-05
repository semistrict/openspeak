import { NativeModules } from 'react-native';
import {
  createEmptyAmbientContext,
  EMPTY_CHAT_STATE,
  EMPTY_MEMORY,
  type ChatState,
} from '../types';

interface NativeOpenSpeakStorageSpec {
  getSecret(key: string): Promise<string | null>;
  setSecret(key: string, value: string): Promise<boolean>;
  deleteSecret(key: string): Promise<boolean>;
  readJson(filename: string): Promise<string | null>;
  writeJson(filename: string, content: string): Promise<boolean>;
}

const nativeStorage = NativeModules.OpenSpeakStorage as NativeOpenSpeakStorageSpec | undefined;

const API_KEY_SECRET = 'openai_api_key';
const AUTH_TOKEN_SECRET = 'openspeak_server_auth_token';
const CHAT_FILE = 'chat.json';

export const storageBridge = {
  async getApiKey(): Promise<string> {
    if (!nativeStorage) {
      return '';
    }
    const value = await nativeStorage.getSecret(API_KEY_SECRET);
    return value ?? '';
  },

  async setApiKey(apiKey: string): Promise<void> {
    if (!nativeStorage) {
      return;
    }
    const trimmed = apiKey.trim();
    if (!trimmed) {
      await nativeStorage.deleteSecret(API_KEY_SECRET);
      return;
    }
    await nativeStorage.setSecret(API_KEY_SECRET, trimmed);
  },

  async getAuthToken(): Promise<string> {
    if (!nativeStorage) {
      return '';
    }
    const value = await nativeStorage.getSecret(AUTH_TOKEN_SECRET);
    return value ?? '';
  },

  async setAuthToken(token: string): Promise<void> {
    if (!nativeStorage) {
      return;
    }
    const trimmed = token.trim();
    if (!trimmed) {
      await nativeStorage.deleteSecret(AUTH_TOKEN_SECRET);
      return;
    }
    await nativeStorage.setSecret(AUTH_TOKEN_SECRET, trimmed);
  },

  async loadChat(): Promise<ChatState> {
    if (!nativeStorage) {
      return EMPTY_CHAT_STATE;
    }
    try {
      const raw = await nativeStorage.readJson(CHAT_FILE);
      if (!raw) {
        return EMPTY_CHAT_STATE;
      }
      const parsed = JSON.parse(raw) as Partial<ChatState>;
      return {
        learningLanguage:
          typeof parsed.learningLanguage === 'string' ? parsed.learningLanguage : null,
        activeVoice: typeof parsed.activeVoice === 'string' ? parsed.activeVoice : null,
        messages: Array.isArray(parsed.messages) ? parsed.messages : [],
        memory: { ...EMPTY_MEMORY, ...(parsed.memory ?? {}) },
        ambient: { ...createEmptyAmbientContext(0), ...(parsed.ambient ?? {}) },
        scene: parsed.scene ?? null,
      };
    } catch {
      return EMPTY_CHAT_STATE;
    }
  },

  async saveChat(chat: ChatState): Promise<void> {
    if (!nativeStorage) {
      return;
    }
    await nativeStorage.writeJson(CHAT_FILE, JSON.stringify(chat, null, 2));
  },
};
