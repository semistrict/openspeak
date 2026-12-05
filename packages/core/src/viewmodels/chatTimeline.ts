import {
  DEFAULT_FRESH_SESSION_GAP_MS,
  findCurrentSessionStartIndex,
  formatSessionDividerLabel,
} from '../harness/contextHarness';
import type { ChatMessage } from '../types';

export type ChatTimelineEntry =
  | { kind: 'message'; key: string; createdAt: number; order: number; message: ChatMessage }
  | { kind: 'briefing'; key: string; createdAt: number; order: number; briefingId: string }
  | { kind: 'scene'; key: string; createdAt: number; order: number; sceneId: string };

export interface BuildChatTimelineInput {
  messages: ChatMessage[];
  briefingId?: string | null;
  briefingCreatedAt?: number | null;
  hasBriefingNode?: boolean;
  sceneId?: string | null;
  sceneCreatedAt?: number | null;
  hasSceneNode?: boolean;
  now?: number;
  freshSessionGapMs?: number;
}

export interface ChatTimelinePartition {
  allItems: ChatTimelineEntry[];
  earlierItems: ChatTimelineEntry[];
  currentItems: ChatTimelineEntry[];
  freshDividerLabel: string | null;
}

export function isHiddenControlCue(message: ChatMessage): boolean {
  if (message.role !== 'user') {
    return false;
  }
  const t = message.text.trim();
  return (
    t.startsWith('[Scene ') ||
    t.startsWith('[Tapped scene ') ||
    t.startsWith('[Briefing ') ||
    t.startsWith('[Onboarding ')
  );
}

/**
 * Builds the chronological chat timeline shared by Web/Electron and React Native,
 * filtering hidden system cues, interleaving the active briefing and scene cards,
 * and partitioning earlier history from the current fresh session.
 */
export function buildChatTimeline(input: BuildChatTimelineInput): ChatTimelinePartition {
  const effectiveNow = input.now ?? Date.now();
  const gapMs = input.freshSessionGapMs ?? DEFAULT_FRESH_SESSION_GAP_MS;

  const visibleMessages = input.messages.filter(m => !isHiddenControlCue(m));
  const items: ChatTimelineEntry[] = visibleMessages.map((message, idx) => ({
    kind: 'message',
    key: `msg-${message.id}`,
    createdAt: message.createdAt,
    order: idx,
    message,
  }));

  if (input.hasBriefingNode && input.briefingId) {
    items.push({
      kind: 'briefing',
      key: `briefing-${input.briefingId}`,
      createdAt: input.briefingCreatedAt ?? effectiveNow,
      order: input.messages.length + 1,
      briefingId: input.briefingId,
    });
  }

  if (input.hasSceneNode && input.sceneId) {
    items.push({
      kind: 'scene',
      key: `scene-${input.sceneId}`,
      createdAt: input.sceneCreatedAt ?? effectiveNow,
      order: input.messages.length + 2,
      sceneId: input.sceneId,
    });
  }

  items.sort((a, b) => a.createdAt - b.createdAt || a.order - b.order);

  const startIdx = findCurrentSessionStartIndex(items, effectiveNow, gapMs);
  const earlierItems = items.slice(0, startIdx);
  const currentItems = items.slice(startIdx);
  const lastEarlier = earlierItems[earlierItems.length - 1] ?? null;
  const firstCurrent = currentItems[0] ?? null;

  const freshDividerLabel =
    earlierItems.length > 0
      ? formatSessionDividerLabel(
          firstCurrent ? firstCurrent.createdAt : effectiveNow,
          lastEarlier ? lastEarlier.createdAt : null,
          effectiveNow,
        )
      : null;

  return {
    allItems: items,
    earlierItems,
    currentItems,
    freshDividerLabel,
  };
}
