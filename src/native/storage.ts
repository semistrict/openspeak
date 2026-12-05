import { NativeModules } from 'react-native';

interface NativeOpenSpeakStorageSpec {
  getSecret(key: string): Promise<string | null>;
  setSecret(key: string, value: string): Promise<boolean>;
  deleteSecret(key: string): Promise<boolean>;
}

const nativeStorage = NativeModules.OpenSpeakStorage as NativeOpenSpeakStorageSpec | undefined;

const API_KEY_SECRET = 'openai_api_key';
const AUTH_TOKEN_SECRET = 'openspeak_server_auth_token';

/**
 * Secrets-only native mobile storage. Conversation state lives canonically
 * in the per-user pi-durable Durable Object over Cap'n Web.
 */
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
};
