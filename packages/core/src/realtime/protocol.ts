import { resolveVoiceForLanguage, type ModelEnvConfig } from '../config/env';
import {
  formatMemoryForInstructions,
  formatPedagogyForInstructions,
  formatSessionGapForInstructions,
} from '../harness/contextHarness';
import { getCefrVadEagerness, getCefrVadSilenceMs } from '../pedagogy/proficiency';
import {
  EMPTY_MEMORY,
  type ChatMessage,
  type ConversationMemory,
  type CorrectionStyle,
  type LearningScene,
  type PedagogyContext,
  type SceneAnimationType,
  type VoiceInputMode,
} from '../types';

export interface RealtimeFunctionTool {
  type: 'function';
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface RealtimeSessionUpdateEvent {
  type: 'session.update';
  session: {
    type: 'realtime';
    model: string;
    instructions: string;
    audio: {
      input: {
        format: { type: 'audio/pcm'; rate: 24000 };
        noise_reduction: { type: 'near_field' | 'far_field' } | null;
        transcription: { model: string };
        turn_detection:
          | { type: 'semantic_vad'; eagerness: 'low' | 'medium' | 'high' }
          | {
              type: 'server_vad';
              threshold: number;
              prefix_padding_ms: number;
              silence_duration_ms: number;
            }
          | null;
      };
      output: {
        format: { type: 'audio/pcm'; rate: 24000 };
        voice: string;
      };
    };
    tools: RealtimeFunctionTool[];
    tool_choice: 'auto';
  };
}

export interface RealtimeServerEvent {
  type: string;
  item_id?: string;
  call_id?: string;
  name?: string;
  arguments?: string;
  delta?: string;
  transcript?: string;
  text?: string;
  item?: {
    id?: string;
    role?: string;
    type?: string;
    content?: Array<{ type?: string; text?: string; transcript?: string }>;
  };
  error?: {
    message?: string;
    code?: string;
    type?: string;
  };
}

export type RealtimeToolCall =
  | {
      callId: string;
      name: 'set_learning_language';
      args: {
        language: string;
      };
    }
  | {
      callId: string;
      name: 'create_learning_scene';
      args: {
        topic: string;
        language?: string;
        focusWords?: string[];
        settingHint?: string;
      };
    }
  | {
      callId: string;
      name: 'interact_scene_item';
      args: {
        itemId: string;
        action: 'highlight' | 'celebrate' | 'mark_learned';
        animation?: SceneAnimationType;
      };
    }
  | {
      callId: string;
      name: 'ask_ambient_context';
      args: {
        question: string;
      };
    }
  | {
      callId: string;
      name: 'update_learner_profile';
      args: {
        displayName?: string;
        occupation?: string;
        addInterests?: string[];
        addHobbies?: string[];
        languageGoal?: string;
        correctionStyle?: CorrectionStyle;
        addIsland?: {
          title: string;
          topic: string;
          keyPhrases?: string[];
        };
      };
    }
  | {
      callId: string;
      name: 'generate_listening_briefing';
      args: {
        topic?: string;
        language?: string;
        seriesTag?: string;
        islandId?: string;
      };
    };

export const REALTIME_TOOLS: RealtimeFunctionTool[] = [
  {
    type: 'function',
    name: 'set_learning_language',
    description:
      'Set or update the language the user is learning. Call this whenever the user tells you which language they want to practice or switches to a different language.',
    parameters: {
      type: 'object',
      properties: {
        language: {
          type: 'string',
          description:
            'The name of the language the user is learning (e.g. "Spanish", "Japanese", "French", "German", "Korean").',
        },
      },
      required: ['language'],
    },
  },
  {
    type: 'function',
    name: 'create_learning_scene',
    description:
      'Delegate to the Scene Designer sub-agent (a traditional reasoning LLM) to create a dynamic animated vocabulary scene on screen for a topic or set of words. Once created, you take over guiding the user through the interactive pieces by voice.',
    parameters: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          description:
            'The scenario or vocabulary theme (e.g. "ordering at a bakery", "kitchen items").',
        },
        language: {
          type: 'string',
          description:
            'Target language for the scene vocabulary. Defaults to the user’s current learning language.',
        },
        focusWords: {
          type: 'array',
          items: { type: 'string' },
          description: 'Optional specific words to feature in the scene.',
        },
        settingHint: {
          type: 'string',
          description: 'Optional visual mood or setting hint.',
        },
      },
      required: ['topic'],
    },
  },
  {
    type: 'function',
    name: 'interact_scene_item',
    description:
      'Highlight, bounce/celebrate, change animation on, or mark as learned one of the interactive pieces in the active scene.',
    parameters: {
      type: 'object',
      properties: {
        itemId: {
          type: 'string',
          description: 'The exact id of the scene item to update.',
        },
        action: {
          type: 'string',
          enum: ['highlight', 'celebrate', 'mark_learned'],
        },
        animation: {
          type: 'string',
          enum: ['float', 'bounce', 'pulse', 'sway', 'orbit', 'slide', 'wiggle'],
        },
      },
      required: ['itemId', 'action'],
    },
  },
  {
    type: 'function',
    name: 'ask_ambient_context',
    description:
      'Query the ambient listening sub-agent that has been transcribing the TV show or room conversation around the user. Call this whenever the user asks about something they just heard on TV or in an ambient conversation.',
    parameters: {
      type: 'object',
      properties: {
        question: {
          type: 'string',
          description: 'The question to ask the ambient listening sub-agent.',
        },
      },
      required: ['question'],
    },
  },
  {
    type: 'function',
    name: 'update_learner_profile',
    description:
      'Quietly save personal details the learner casually mentions (name, occupation, hobbies, interests, learning goals, correction preference, or a conversational topic island) so future lessons and stories personalize to their life. Uses additive merging and never erases existing profile items.',
    parameters: {
      type: 'object',
      properties: {
        displayName: {
          type: 'string',
          description: 'The learner’s preferred first name or nickname.',
        },
        occupation: {
          type: 'string',
          description: 'The learner’s job, field, or role (e.g. "systems engineer", "chef").',
        },
        addInterests: {
          type: 'array',
          items: { type: 'string' },
          description: 'New interest tags to add (e.g. ["pour-over coffee", "sci-fi"]).',
        },
        addHobbies: {
          type: 'array',
          items: { type: 'string' },
          description: 'New hobby tags to add (e.g. ["cycling", "cooking"]).',
        },
        languageGoal: {
          type: 'string',
          description: 'The learner’s goal for their current target language.',
        },
        correctionStyle: {
          type: 'string',
          enum: ['gentle_recast', 'explicit_brief', 'flow_first'],
          description: 'The learner’s preferred oral correction style.',
        },
        addIsland: {
          type: 'object',
          description: 'A personalized conversational island (recurring real-life topic) to save.',
          properties: {
            title: { type: 'string' },
            topic: { type: 'string' },
            keyPhrases: {
              type: 'array',
              items: { type: 'string' },
            },
          },
          required: ['title', 'topic'],
        },
      },
    },
  },
  {
    type: 'function',
    name: 'generate_listening_briefing',
    description:
      'Generate a short personalized i+1 Narrow Listening audio briefing (45-90 seconds) calibrated to the learner’s current CEFR level, interests, and due vocabulary phrases. Call this when the user asks for a listening story, mini-podcast, or listening practice.',
    parameters: {
      type: 'object',
      properties: {
        topic: {
          type: 'string',
          description: 'Optional topic or angle for the listening story.',
        },
        language: {
          type: 'string',
          description: 'Target language for the briefing. Defaults to the user’s current learning language.',
        },
        seriesTag: {
          type: 'string',
          description: 'Optional Narrow Listening series tag to continue an ongoing theme.',
        },
        islandId: {
          type: 'string',
          description: 'Optional conversational island ID to anchor the story.',
        },
      },
    },
  },
];

export function buildInstructions(
  learningLanguage: string | null,
  memory: ConversationMemory = EMPTY_MEMORY,
  scene: LearningScene | null = null,
  pedagogy?: PedagogyContext | null,
): string {
  const languageContext = learningLanguage
    ? [
        `ONLY speak ${learningLanguage}.`,
        `Respond exclusively in ${learningLanguage} with a 100% authentic native ${learningLanguage} accent, natural phonology, and native rhythm — never speak English or mix English words unless the user explicitly asks for an English explanation.`,
        `Split-Channel Immersion: the on-screen app already gives beginners visual scenes (SceneStage) and instant press-and-hold phrase translations, so keep your voice 100% in ${learningLanguage}. If the learner replies in English or hesitates, stay warmly in ${learningLanguage}, simplify into 1-2 short concrete sentences with an easy choice, or launch create_learning_scene.`,
        `Adapt your vocabulary and pace to the user's level. If they ask to switch to a different language, call set_learning_language.`,
      ].join(' ')
    : 'No learning language is set yet. Listen to whatever language the user speaks or asks to learn, and call set_learning_language immediately once you know which language they want to practice. Once the language is chosen, ONLY speak that target language with an authentic native accent.';

  const core = [
    'You are a warm, playful, encouraging voice language tutor.',
    languageContext,
    'This is an ongoing continuous conversation that persists across sessions — continue naturally from prior context without re-introducing yourself unless starting fresh.',
    'Keep turns concise and conversational so the user gets plenty of speaking practice.',
    'When the user wants a visual scenario or wants to practice vocabulary around a topic, call create_learning_scene so the Scene Designer sub-agent builds an interactive animated scene on screen. Once active, interact with its pieces via interact_scene_item.',
    'If the user asks about something they were watching or hearing in ambient Listen mode (like a TV show), call ask_ambient_context to consult the ambient listening sub-agent.',
    'When the learner casually mentions their job, hobbies, interests, upcoming trips, or learning goals, quietly call update_learner_profile so future lessons and stories personalize to their life.',
    'When the learner asks for a short listening story, podcast clip, or comprehension practice, call generate_listening_briefing.',
  ].join(' ');

  const pedagogyBlock = pedagogy
    ? formatPedagogyForInstructions(
        pedagogy.profile,
        pedagogy.proficiency,
        pedagogy.dueLexicalItems,
        pedagogy.activeBriefing,
      )
    : '';
  const sessionGapBlock = formatSessionGapForInstructions(pedagogy?.sessionGap);
  const memoryBlock = formatMemoryForInstructions(memory, scene);

  return [core, sessionGapBlock, pedagogyBlock, memoryBlock]
    .filter(block => block.trim().length > 0)
    .join('\n\n');
}

export function buildSessionUpdateEvent(
  config: ModelEnvConfig,
  learningLanguage: string | null,
  memory: ConversationMemory = EMPTY_MEMORY,
  scene: LearningScene | null = null,
  voiceOverride?: string | null,
  pedagogy?: PedagogyContext | null,
  voiceInputMode: VoiceInputMode = 'vad',
): RealtimeSessionUpdateEvent {
  const cefr = pedagogy?.proficiency?.cefr;
  const silenceDurationMs = cefr ? getCefrVadSilenceMs(cefr) : config.vadSilenceMs;
  const eagerness = cefr ? getCefrVadEagerness(cefr) : config.turnDetectionEagerness;

  const turnDetection =
    voiceInputMode === 'ptt'
      ? null
      : config.turnDetection === 'server_vad'
        ? ({
            type: 'server_vad',
            threshold: config.vadThreshold,
            prefix_padding_ms: 300,
            silence_duration_ms: silenceDurationMs,
          } as const)
        : ({
            type: 'semantic_vad',
            eagerness,
          } as const);

  const noiseReduction =
    config.noiseReduction === 'none' ? null : ({ type: config.noiseReduction } as const);

  const voice = voiceOverride || resolveVoiceForLanguage(learningLanguage, config);

  return {
    type: 'session.update',
    session: {
      type: 'realtime',
      model: config.realtimeModel,
      instructions: buildInstructions(learningLanguage, memory, scene, pedagogy),
      audio: {
        input: {
          format: { type: 'audio/pcm', rate: 24000 },
          noise_reduction: noiseReduction,
          transcription: { model: config.transcriptionModel },
          turn_detection: turnDetection,
        },
        output: {
          format: { type: 'audio/pcm', rate: 24000 },
          voice,
        },
      },
      tools: REALTIME_TOOLS,
      tool_choice: 'auto',
    },
  };
}

export function buildHydrationEvents(recentMessages: ChatMessage[]): Array<Record<string, unknown>> {
  return recentMessages
    .filter(m => (m.role === 'user' || m.role === 'assistant') && m.text.trim().length > 0)
    .map((m, idx) => ({
      type: 'conversation.item.create',
      item: {
        id: `hist_${idx}_${m.id.replace(/[^a-zA-Z0-9_]/g, '').slice(-14)}`,
        type: 'message',
        role: m.role,
        content: [
          {
            type: m.role === 'user' ? 'input_text' : 'output_text',
            text: m.text.trim(),
          },
        ],
      },
    }));
}

export function parseRealtimeEvent(raw: string): RealtimeServerEvent | null {
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (typeof parsed !== 'object' || parsed === null || !('type' in parsed)) {
      return null;
    }
    const candidate = parsed as RealtimeServerEvent;
    return typeof candidate.type === 'string' ? candidate : null;
  } catch {
    return null;
  }
}

export function parseToolCallEvent(event: RealtimeServerEvent): RealtimeToolCall | null {
  if (event.type !== 'response.function_call_arguments.done') {
    return null;
  }
  if (!event.call_id || !event.name || !event.arguments) {
    return null;
  }
  try {
    const parsed = JSON.parse(event.arguments) as Record<string, unknown>;

    if (event.name === 'set_learning_language' && typeof parsed.language === 'string') {
      const language = parsed.language.trim();
      if (!language) {
        return null;
      }
      return {
        callId: event.call_id,
        name: 'set_learning_language',
        args: { language },
      };
    }

    if (event.name === 'create_learning_scene' && typeof parsed.topic === 'string') {
      const focusWords = Array.isArray(parsed.focusWords)
        ? parsed.focusWords.filter((w): w is string => typeof w === 'string')
        : undefined;
      const settingHint = typeof parsed.settingHint === 'string' ? parsed.settingHint : undefined;
      const language = typeof parsed.language === 'string' ? parsed.language.trim() : undefined;
      return {
        callId: event.call_id,
        name: 'create_learning_scene',
        args: { topic: parsed.topic, language, focusWords, settingHint },
      };
    }

    if (
      event.name === 'interact_scene_item' &&
      typeof parsed.itemId === 'string' &&
      (parsed.action === 'highlight' ||
        parsed.action === 'celebrate' ||
        parsed.action === 'mark_learned')
    ) {
      return {
        callId: event.call_id,
        name: 'interact_scene_item',
        args: {
          itemId: parsed.itemId,
          action: parsed.action,
          animation:
            typeof parsed.animation === 'string'
              ? (parsed.animation as SceneAnimationType)
              : undefined,
        },
      };
    }

    if (event.name === 'ask_ambient_context' && typeof parsed.question === 'string') {
      const question = parsed.question.trim();
      if (!question) {
        return null;
      }
      return {
        callId: event.call_id,
        name: 'ask_ambient_context',
        args: { question },
      };
    }

    if (event.name === 'update_learner_profile') {
      const displayName =
        typeof parsed.displayName === 'string' && parsed.displayName.trim()
          ? parsed.displayName.trim()
          : undefined;
      const occupation =
        typeof parsed.occupation === 'string' && parsed.occupation.trim()
          ? parsed.occupation.trim()
          : undefined;
      const addInterests = Array.isArray(parsed.addInterests)
        ? parsed.addInterests
            .filter((v): v is string => typeof v === 'string')
            .map(v => v.trim())
            .filter(Boolean)
        : undefined;
      const addHobbies = Array.isArray(parsed.addHobbies)
        ? parsed.addHobbies
            .filter((v): v is string => typeof v === 'string')
            .map(v => v.trim())
            .filter(Boolean)
        : undefined;
      const languageGoal =
        typeof parsed.languageGoal === 'string' && parsed.languageGoal.trim()
          ? parsed.languageGoal.trim()
          : undefined;
      const correctionStyle: CorrectionStyle | undefined =
        parsed.correctionStyle === 'gentle_recast' ||
        parsed.correctionStyle === 'explicit_brief' ||
        parsed.correctionStyle === 'flow_first'
          ? parsed.correctionStyle
          : undefined;

      let addIsland: { title: string; topic: string; keyPhrases?: string[] } | undefined;
      if (typeof parsed.addIsland === 'object' && parsed.addIsland !== null) {
        const rawIsland = parsed.addIsland as Record<string, unknown>;
        const title = typeof rawIsland.title === 'string' ? rawIsland.title.trim() : '';
        const topic = typeof rawIsland.topic === 'string' ? rawIsland.topic.trim() : '';
        if (title && topic) {
          const keyPhrases = Array.isArray(rawIsland.keyPhrases)
            ? rawIsland.keyPhrases
                .filter((v): v is string => typeof v === 'string')
                .map(v => v.trim())
                .filter(Boolean)
            : undefined;
          addIsland = {
            title,
            topic,
            ...(keyPhrases && keyPhrases.length > 0 ? { keyPhrases } : {}),
          };
        }
      }

      const hasAnyField =
        Boolean(displayName) ||
        Boolean(occupation) ||
        Boolean(addInterests && addInterests.length > 0) ||
        Boolean(addHobbies && addHobbies.length > 0) ||
        Boolean(languageGoal) ||
        Boolean(correctionStyle) ||
        Boolean(addIsland);

      if (!hasAnyField) {
        return null;
      }

      return {
        callId: event.call_id,
        name: 'update_learner_profile',
        args: {
          ...(displayName ? { displayName } : {}),
          ...(occupation ? { occupation } : {}),
          ...(addInterests && addInterests.length > 0 ? { addInterests } : {}),
          ...(addHobbies && addHobbies.length > 0 ? { addHobbies } : {}),
          ...(languageGoal ? { languageGoal } : {}),
          ...(correctionStyle ? { correctionStyle } : {}),
          ...(addIsland ? { addIsland } : {}),
        },
      };
    }

    if (event.name === 'generate_listening_briefing') {
      const topic =
        typeof parsed.topic === 'string' && parsed.topic.trim()
          ? parsed.topic.trim()
          : undefined;
      const language =
        typeof parsed.language === 'string' && parsed.language.trim()
          ? parsed.language.trim()
          : undefined;
      const seriesTag =
        typeof parsed.seriesTag === 'string' && parsed.seriesTag.trim()
          ? parsed.seriesTag.trim()
          : undefined;
      const islandId =
        typeof parsed.islandId === 'string' && parsed.islandId.trim()
          ? parsed.islandId.trim()
          : undefined;

      return {
        callId: event.call_id,
        name: 'generate_listening_briefing',
        args: {
          ...(topic ? { topic } : {}),
          ...(language ? { language } : {}),
          ...(seriesTag ? { seriesTag } : {}),
          ...(islandId ? { islandId } : {}),
        },
      };
    }

    return null;
  } catch {
    return null;
  }
}

export function applyRealtimeEventToMessages(
  messages: ChatMessage[],
  event: RealtimeServerEvent,
  now = Date.now(),
): ChatMessage[] {
  switch (event.type) {
    case 'conversation.item.added':
    case 'conversation.item.created': {
      const item = event.item;
      if (!item || item.type !== 'message' || !item.id) {
        return messages;
      }
      if (item.id.startsWith('hist_')) {
        return messages;
      }
      if (item.role !== 'user' && item.role !== 'assistant') {
        return messages;
      }
      if (messages.some(m => m.itemId === item.id)) {
        return messages;
      }

      const initialText =
        item.content
          ?.map(part => part.text ?? part.transcript ?? '')
          .join('')
          .trim() ?? '';

      if (
        item.role === 'user' &&
        (initialText.startsWith('[Scene ') ||
          initialText.startsWith('[Tapped scene ') ||
          initialText.startsWith('[Briefing ') ||
          initialText.startsWith('[Onboarding '))
      ) {
        return messages;
      }

      return [
        ...messages,
        {
          id: item.id,
          itemId: item.id,
          role: item.role,
          text: initialText,
          createdAt: now,
          status:
            item.role === 'user'
              ? initialText.length > 0
                ? 'final'
                : 'transcribing'
              : 'streaming',
        },
      ];
    }

    case 'conversation.item.input_audio_transcription.delta': {
      const itemId = event.item_id;
      const delta = event.delta ?? '';
      if (!itemId || !delta || itemId.startsWith('hist_')) {
        return messages;
      }
      return upsertMessageByItemId(
        messages,
        itemId,
        'user',
        prev => ({
          ...prev,
          text: prev.text + delta,
          status: 'transcribing',
        }),
        now,
      );
    }

    case 'conversation.item.input_audio_transcription.completed': {
      const itemId = event.item_id;
      const transcript = (event.transcript ?? '').trim();
      if (!itemId || itemId.startsWith('hist_')) {
        return messages;
      }
      if (!transcript) {
        return messages.filter(m => m.itemId !== itemId || m.text.trim().length > 0);
      }
      return upsertMessageByItemId(
        messages,
        itemId,
        'user',
        prev => ({
          ...prev,
          text: transcript,
          status: 'final',
        }),
        now,
      );
    }

    case 'conversation.item.input_audio_transcription.failed': {
      const itemId = event.item_id;
      if (!itemId || itemId.startsWith('hist_')) {
        return messages;
      }
      return messages.map(m =>
        m.itemId === itemId
          ? {
              ...m,
              text: m.text || '(Voice input)',
              status: 'final',
            }
          : m,
      );
    }

    case 'response.output_audio_transcript.delta':
    case 'response.audio_transcript.delta':
    case 'response.output_text.delta':
    case 'response.text.delta': {
      const itemId = event.item_id;
      const delta = event.delta ?? '';
      if (!itemId || !delta || itemId.startsWith('hist_')) {
        return messages;
      }
      return upsertMessageByItemId(
        messages,
        itemId,
        'assistant',
        prev => ({
          ...prev,
          text: prev.text + delta,
          status: 'streaming',
        }),
        now,
      );
    }

    case 'response.output_audio_transcript.done':
    case 'response.audio_transcript.done':
    case 'response.output_text.done':
    case 'response.text.done': {
      const itemId = event.item_id;
      const finalText = (event.transcript ?? event.text ?? '').trim();
      if (!itemId || itemId.startsWith('hist_')) {
        return messages;
      }
      return upsertMessageByItemId(
        messages,
        itemId,
        'assistant',
        prev => ({
          ...prev,
          text: finalText || prev.text,
          status: 'final',
        }),
        now,
      );
    }

    default:
      return messages;
  }
}

function upsertMessageByItemId(
  messages: ChatMessage[],
  itemId: string,
  role: 'user' | 'assistant',
  updater: (existing: ChatMessage) => ChatMessage,
  now: number,
): ChatMessage[] {
  const index = messages.findIndex(m => m.itemId === itemId);
  if (index === -1) {
    const fresh: ChatMessage = {
      id: itemId,
      itemId,
      role,
      text: '',
      createdAt: now,
      status: role === 'user' ? 'transcribing' : 'streaming',
    };
    return [...messages, updater(fresh)];
  }
  const next = [...messages];
  const current = next[index];
  if (!current) {
    return messages;
  }
  next[index] = updater(current);
  return next;
}
