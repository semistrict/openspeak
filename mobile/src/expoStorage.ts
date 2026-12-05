import { File, Paths } from 'expo-file-system';
import * as SecureStore from 'expo-secure-store';
import {
  createEmptyAmbientContext,
  EMPTY_CHAT_STATE,
  EMPTY_LEARNER_PROFILE,
  EMPTY_MEMORY,
  type ChatState,
} from '../../src/types';

const API_KEY_SECRET = 'openspeak_openai_api_key';
const AUTH_TOKEN_SECRET = 'openspeak_server_auth_token';
const CHAT_FILENAME = 'openspeak-chat.json';

function getChatFile(): File {
  return new File(Paths.document, CHAT_FILENAME);
}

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

  async loadChat(): Promise<ChatState> {
    try {
      const file = getChatFile();
      if (!file.exists) {
        return EMPTY_CHAT_STATE;
      }
      const raw = await file.text();
      if (!raw) {
        return EMPTY_CHAT_STATE;
      }
      const parsed = JSON.parse(raw) as Partial<ChatState>;
      const rawProfile = parsed.profile;
      return {
        learningLanguage:
          typeof parsed.learningLanguage === 'string' ? parsed.learningLanguage : null,
        activeVoice: typeof parsed.activeVoice === 'string' ? parsed.activeVoice : null,
        messages: Array.isArray(parsed.messages) ? parsed.messages : [],
        memory: { ...EMPTY_MEMORY, ...(parsed.memory ?? {}) },
        ambient: { ...createEmptyAmbientContext(0), ...(parsed.ambient ?? {}) },
        scene: parsed.scene ?? null,
        profile: {
          ...EMPTY_LEARNER_PROFILE,
          ...(rawProfile ?? {}),
          interests: Array.isArray(rawProfile?.interests) ? rawProfile.interests : [],
          hobbies: Array.isArray(rawProfile?.hobbies) ? rawProfile.hobbies : [],
          goalsByLanguage:
            rawProfile?.goalsByLanguage && typeof rawProfile.goalsByLanguage === 'object'
              ? rawProfile.goalsByLanguage
              : {},
          islands: Array.isArray(rawProfile?.islands) ? rawProfile.islands : [],
        },
        proficiencyByLanguage:
          parsed.proficiencyByLanguage && typeof parsed.proficiencyByLanguage === 'object'
            ? parsed.proficiencyByLanguage
            : {},
        lexicalItems: Array.isArray(parsed.lexicalItems) ? parsed.lexicalItems : [],
        activeBriefing: parsed.activeBriefing ?? null,
        pedagogyVersion: typeof parsed.pedagogyVersion === 'number' ? parsed.pedagogyVersion : 0,
      };
    } catch {
      return EMPTY_CHAT_STATE;
    }
  },

  async saveChat(chat: ChatState): Promise<void> {
    try {
      const file = getChatFile();
      if (!file.exists) {
        file.create({ intermediates: true, overwrite: true });
      }
      file.write(JSON.stringify(chat, null, 2));
    } catch {
      // Ignore write failures
    }
  },
};
