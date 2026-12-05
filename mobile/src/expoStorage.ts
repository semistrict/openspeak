import * as SecureStore from 'expo-secure-store';

const API_KEY_SECRET = 'openspeak_openai_api_key';
const AUTH_TOKEN_SECRET = 'openspeak_server_auth_token';

/**
 * Secrets-only mobile storage. Conversation transcripts and learner pedagogy
 * live canonically in the per-user pi-durable Durable Object over Cap'n Web.
 */
export const expoStorage = {
  async getApiKey(): Promise<string> {
    try {
      const value = await SecureStore.getItemAsync(API_KEY_SECRET);
      return value ?? '';
    } catch {
      return '';
    }
  },

  async setApiKey(apiKey: string): Promise<void> {
    const trimmed = apiKey.trim();
    try {
      if (!trimmed) {
        await SecureStore.deleteItemAsync(API_KEY_SECRET);
        return;
      }
      await SecureStore.setItemAsync(API_KEY_SECRET, trimmed);
    } catch {
      // Ignore secure store errors in unsupported environments
    }
  },

  async getAuthToken(): Promise<string> {
    try {
      const value = await SecureStore.getItemAsync(AUTH_TOKEN_SECRET);
      return value ?? '';
    } catch {
      return '';
    }
  },

  async setAuthToken(token: string): Promise<void> {
    const trimmed = token.trim();
    try {
      if (!trimmed) {
        await SecureStore.deleteItemAsync(AUTH_TOKEN_SECRET);
        return;
      }
      await SecureStore.setItemAsync(AUTH_TOKEN_SECRET, trimmed);
    } catch {
      // Ignore secure store errors
    }
  },
};
