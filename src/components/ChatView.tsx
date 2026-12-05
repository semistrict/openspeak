import React, { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { Animated, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import {
  DEFAULT_FRESH_SESSION_GAP_MS,
  findCurrentSessionStartIndex,
  formatSessionDividerLabel,
} from '../harness/contextHarness';
import { fonts, theme } from '../theme';
import type {
  ChatMessage,
  ConnectionState,
  PhraseSegment,
  SessionMode,
  VoiceInputMode,
} from '../types';
import { VoiceBuddy, type BuddyMood } from './VoiceBuddy';
import { CloseIcon, LoadingDotsIcon, SpeakIcon, StopIcon } from './Icons';

interface ChatViewProps {
  messages: ChatMessage[];
  connectionState: ConnectionState;
  sessionMode: SessionMode;
  learningLanguage: string | null;
  hasCredentials: boolean;
  buddyMood: BuddyMood;
  activeLevel: number;
  freshSessionGapMs?: number;
  sessionNow?: number;
  voiceInputMode?: VoiceInputMode;
  isPttPressed?: boolean;
  speakingMessageId?: string | null;
  loadingAudioMessageId?: string | null;
  briefingNode?: React.ReactNode;
  briefingId?: string | null;
  briefingCreatedAt?: number | null;
  sceneNode?: React.ReactNode;
  sceneId?: string | null;
  sceneCreatedAt?: number | null;
  statusBanner?: string | null;
  onSpeakTranslation?: (messageId: string, text: string, language: string) => void;
  onRequestPhraseMap?: (message: ChatMessage) => void;
  onPhraseHold?: (message: ChatMessage, segment: PhraseSegment) => void;
}

type TimelineItem =
  | { kind: 'message'; key: string; createdAt: number; order: number; message: ChatMessage }
  | { kind: 'briefing'; key: string; createdAt: number; order: number; node: React.ReactNode }
  | { kind: 'scene'; key: string; createdAt: number; order: number; node: React.ReactNode };

interface ActivePhraseSelection {
  messageId: string;
  phraseIndex: number;
  phrase: PhraseSegment;
  fullTranslation?: string;
}

function ChatBubble({
  message,
  activeSelection,
  showPracticingPill,
  learningLanguage,
  speakingMessageId,
  loadingAudioMessageId,
  onSpeakTranslation,
  onSelectPhrase,
  onLongPressUnmapped,
  onDismissSelection,
}: {
  message: ChatMessage;
  activeSelection: ActivePhraseSelection | null;
  showPracticingPill: boolean;
  learningLanguage: string | null;
  speakingMessageId: string | null;
  loadingAudioMessageId: string | null;
  onSpeakTranslation?: (messageId: string, text: string, language: string) => void;
  onSelectPhrase: (message: ChatMessage, selection: ActivePhraseSelection) => void;
  onLongPressUnmapped: (message: ChatMessage) => void;
  onDismissSelection: () => void;
}) {
  const pop = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    Animated.spring(pop, {
      toValue: 1,
      friction: 7,
      tension: 160,
      useNativeDriver: true,
    }).start();
  }, [pop]);

  const isUser = message.role === 'user';
  const isAmbient = message.role === 'ambient';
  const isThisSelected = activeSelection?.messageId === message.id;
  const isSpeakingTranslation = speakingMessageId === message.id;
  const isLoadingTranslationAudio = loadingAudioMessageId === message.id;

  const text =
    message.text.trim().length > 0
      ? message.text
      : message.status === 'transcribing'
        ? 'Listening…'
        : '…';

  const translateY = pop.interpolate({
    inputRange: [0, 1],
    outputRange: [12, 0],
  });
  const scale = pop.interpolate({
    inputRange: [0, 1],
    outputRange: [0.95, 1],
  });

  const renderMessageContent = (textStyle: object, placeholderStyle: object) => {
    if (message.text.trim().length === 0) {
      return <Text style={[textStyle, placeholderStyle]}>{text}</Text>;
    }

    if (message.phrases && message.phrases.length > 0) {
      return (
        <Text style={textStyle}>
          {message.phrases.map((phrase, idx) => {
            const highlighted = isThisSelected && activeSelection?.phraseIndex === idx;
            return (
              <Text
                key={`${message.id}-p-${idx}`}
                onLongPress={() => {
                  if (phrase.translation.trim().length > 0) {
                    onSelectPhrase(message, {
                      messageId: message.id,
                      phraseIndex: idx,
                      phrase,
                      fullTranslation: message.fullTranslation,
                    });
                  }
                }}
                onPress={() => {
                  if (highlighted) {
                    onDismissSelection();
                  } else if (phrase.translation.trim().length > 0) {
                    onSelectPhrase(message, {
                      messageId: message.id,
                      phraseIndex: idx,
                      phrase,
                      fullTranslation: message.fullTranslation,
                    });
                  } else if (isThisSelected) {
                    onDismissSelection();
                  }
                }}
                style={
                  highlighted
                    ? isUser
                      ? styles.highlightedUserPhrase
                      : styles.highlightedPhrase
                    : undefined
                }
              >
                {phrase.text}
              </Text>
            );
          })}
        </Text>
      );
    }

    return (
      <Text
        onLongPress={() => onLongPressUnmapped(message)}
        style={textStyle}
      >
        {text}
      </Text>
    );
  };

  const phraseSpeakKey =
    isThisSelected && activeSelection
      ? `phrase:${message.id}:${activeSelection.phraseIndex}`
      : null;
  const phraseSpeakText =
    isThisSelected && activeSelection
      ? (isUser && message.contextualTranslation?.needsTranslation
          ? activeSelection.phrase.translation
          : activeSelection.phrase.text
        ).trim()
      : '';
  const isSpeakingPhrase = Boolean(phraseSpeakKey && speakingMessageId === phraseSpeakKey);
  const isLoadingPhrase = Boolean(phraseSpeakKey && loadingAudioMessageId === phraseSpeakKey);

  const tooltip =
    isThisSelected && activeSelection ? (
      <Pressable onPress={onDismissSelection} style={styles.tooltipCard}>
        <View style={styles.tooltipTop}>
          <View style={styles.tooltipSourceWrap}>
            {onSpeakTranslation && phraseSpeakKey && phraseSpeakText ? (
              <Pressable
                disabled={isLoadingPhrase}
                onPress={e => {
                  e.stopPropagation();
                  onSpeakTranslation(phraseSpeakKey, phraseSpeakText, learningLanguage || '');
                }}
                hitSlop={6}
                style={({ pressed }) => [
                  styles.tooltipSpeakBtn,
                  isSpeakingPhrase && styles.speakBtnPlaying,
                  pressed && styles.speakBtnPressed,
                ]}
              >
                <View>
                  {isLoadingPhrase ? (
                    <LoadingDotsIcon size={13} color={theme.ink} />
                  ) : isSpeakingPhrase ? (
                    <StopIcon size={11} color="#FFFFFF" />
                  ) : (
                    <SpeakIcon size={14} color={theme.ink} />
                  )}
                </View>
              </Pressable>
            ) : null}
            <Text style={styles.tooltipSource}>{activeSelection.phrase.text.trim()}</Text>
          </View>
          <View style={styles.tooltipTopRight}>
            {showPracticingPill ? (
              <View style={styles.practicingPill}>
                <Text style={styles.practicingPillText}>Practicing</Text>
              </View>
            ) : null}
            <CloseIcon size={10} color={theme.inkMuted} />
          </View>
        </View>
        <Text style={styles.tooltipTranslation}>{activeSelection.phrase.translation}</Text>
        {activeSelection.phrase.literal ? (
          <Text style={styles.tooltipLiteral}>({activeSelection.phrase.literal})</Text>
        ) : null}
        {activeSelection.fullTranslation &&
        activeSelection.fullTranslation.trim() !== activeSelection.phrase.translation.trim() ? (
          <Text style={styles.tooltipFull}>{activeSelection.fullTranslation}</Text>
        ) : null}
      </Pressable>
    ) : null;

  if (isUser) {
    const ct = message.contextualTranslation;
    const showTranslation = Boolean(ct?.needsTranslation && ct.translation.trim().length > 0);
    return (
      <Animated.View
        style={[
          styles.bubbleBlockRight,
          { opacity: pop, transform: [{ translateY }, { scale }] },
        ]}
      >
        <View style={styles.userBubble}>
          {renderMessageContent(styles.userText, styles.userPlaceholder)}
        </View>
        {showTranslation && ct ? (
          <View style={styles.userTranslationCard}>
            <View style={styles.userTranslationCopy}>
              <Text style={styles.userTranslationText}>{ct.translation}</Text>
              {ct.naturalNote ? (
                <Text style={styles.userTranslationNote}>{ct.naturalNote}</Text>
              ) : null}
            </View>
            {onSpeakTranslation ? (
              <Pressable
                disabled={isLoadingTranslationAudio}
                onPress={() =>
                  onSpeakTranslation(
                    message.id,
                    ct.translation,
                    ct.targetLanguage || learningLanguage || '',
                  )
                }
                style={({ pressed }) => [
                  styles.speakBtn,
                  isSpeakingTranslation && styles.speakBtnPlaying,
                  pressed && styles.speakBtnPressed,
                ]}
              >
                {isLoadingTranslationAudio ? (
                  <LoadingDotsIcon size={14} color={theme.ink} />
                ) : isSpeakingTranslation ? (
                  <StopIcon size={12} color="#FFFFFF" />
                ) : (
                  <SpeakIcon size={15} color={theme.ink} />
                )}
              </Pressable>
            ) : null}
          </View>
        ) : null}
        {tooltip}
      </Animated.View>
    );
  }

  if (isAmbient) {
    return (
      <Animated.View
        style={[
          styles.bubbleBlockLeft,
          { opacity: pop, transform: [{ translateY }, { scale }] },
        ]}
      >
        <View style={styles.ambientBubble}>
          <View style={styles.ambientHeader}>
            <View style={styles.ambientDot} />
            <Text style={styles.ambientTag}>Heard</Text>
          </View>
          {renderMessageContent(styles.assistantText, styles.assistantPlaceholder)}
        </View>
        {tooltip}
      </Animated.View>
    );
  }

  const assistantSpeakKey = `assistant:${message.id}`;
  const isSpeakingAssistant = speakingMessageId === assistantSpeakKey;
  const isLoadingAssistant = loadingAudioMessageId === assistantSpeakKey;
  const showAssistantSpeak =
    message.status === 'final' && message.text.trim().length > 0 && Boolean(onSpeakTranslation);

  return (
    <Animated.View
      style={[
        styles.bubbleBlockLeft,
        { opacity: pop, transform: [{ translateY }, { scale }] },
      ]}
    >
      <View style={styles.assistantBubbleRow}>
        <View style={styles.assistantBubble}>
          <View style={styles.assistantDot} />
          <View style={styles.flexShrink}>
            {renderMessageContent(styles.assistantText, styles.assistantPlaceholder)}
          </View>
        </View>
        {showAssistantSpeak ? (
          <Pressable
            disabled={isLoadingAssistant}
            onPress={() =>
              onSpeakTranslation?.(assistantSpeakKey, message.text, learningLanguage || '')
            }
            hitSlop={6}
            style={({ pressed }) => [
              styles.assistantSpeakBtn,
              isSpeakingAssistant && styles.speakBtnPlaying,
              pressed && styles.speakBtnPressed,
            ]}
          >
            {isLoadingAssistant ? (
              <LoadingDotsIcon size={13} color={theme.ink} />
            ) : isSpeakingAssistant ? (
              <StopIcon size={11} color="#FFFFFF" />
            ) : (
              <SpeakIcon size={13} color={theme.inkSoft} />
            )}
          </Pressable>
        ) : null}
      </View>
      {tooltip}
    </Animated.View>
  );
}

export function ChatView({
  messages,
  connectionState,
  sessionMode,
  learningLanguage,
  hasCredentials,
  buddyMood,
  activeLevel,
  freshSessionGapMs = DEFAULT_FRESH_SESSION_GAP_MS,
  sessionNow,
  voiceInputMode = 'ptt',
  isPttPressed = false,
  speakingMessageId = null,
  loadingAudioMessageId = null,
  briefingNode = null,
  briefingId = null,
  briefingCreatedAt = null,
  sceneNode = null,
  sceneId = null,
  sceneCreatedAt = null,
  statusBanner = null,
  onSpeakTranslation,
  onRequestPhraseMap,
  onPhraseHold,
}: ChatViewProps) {
  const scrollRef = useRef<ScrollView>(null);
  const freshPageYRef = useRef(0);
  const freshPageHeightRef = useRef(0);
  const [viewportHeight, setViewportHeight] = useState(0);
  const [activeSelection, setActiveSelection] = useState<ActivePhraseSelection | null>(null);
  const [mappingNoticeId, setMappingNoticeId] = useState<string | null>(null);

  const onPhraseHoldRef = useRef(onPhraseHold);
  onPhraseHoldRef.current = onPhraseHold;

  const effectiveNow = sessionNow ?? Date.now();
  const timelineItems = useMemo<TimelineItem[]>(() => {
    const visibleMessages = messages.filter(m => {
      if (m.role !== 'user') {
        return true;
      }
      const t = m.text.trim();
      return (
        !t.startsWith('[Scene ') &&
        !t.startsWith('[Tapped scene ') &&
        !t.startsWith('[Briefing ')
      );
    });
    const items: TimelineItem[] = visibleMessages.map((message, idx) => ({
      kind: 'message',
      key: `msg-${message.id}`,
      createdAt: message.createdAt,
      order: idx,
      message,
    }));
    if (briefingNode && briefingId) {
      items.push({
        kind: 'briefing',
        key: `briefing-${briefingId}`,
        createdAt: briefingCreatedAt ?? effectiveNow,
        order: messages.length + 1,
        node: briefingNode,
      });
    }
    if (sceneNode && sceneId) {
      items.push({
        kind: 'scene',
        key: `scene-${sceneId}`,
        createdAt: sceneCreatedAt ?? effectiveNow,
        order: messages.length + 2,
        node: sceneNode,
      });
    }
    items.sort((a, b) => a.createdAt - b.createdAt || a.order - b.order);
    return items;
  }, [
    briefingCreatedAt,
    briefingId,
    briefingNode,
    effectiveNow,
    messages,
    sceneCreatedAt,
    sceneId,
    sceneNode,
  ]);

  const { earlierItems, currentItems, freshDividerLabel } = useMemo(() => {
    const startIdx = findCurrentSessionStartIndex(timelineItems, effectiveNow, freshSessionGapMs);
    const earlier = timelineItems.slice(0, startIdx);
    const current = timelineItems.slice(startIdx);
    const lastEarlier = earlier[earlier.length - 1] ?? null;
    const firstCurrent = current[0] ?? null;
    const divider =
      earlier.length > 0
        ? formatSessionDividerLabel(
            firstCurrent ? firstCurrent.createdAt : effectiveNow,
            lastEarlier ? lastEarlier.createdAt : null,
            effectiveNow,
          )
        : '';
    return { earlierItems: earlier, currentItems: current, freshDividerLabel: divider };
  }, [effectiveNow, freshSessionGapMs, timelineItems]);

  const hasEarlierHistory = earlierItems.length > 0;
  const lastTimelineKey = timelineItems[timelineItems.length - 1]?.key ?? '';

  useEffect(() => {
    const timer = setTimeout(() => {
      if (hasEarlierHistory && freshPageYRef.current > 0) {
        if (
          (currentItems.length === 0 && !statusBanner) ||
          freshPageHeightRef.current <= viewportHeight + 4
        ) {
          scrollRef.current?.scrollTo({ y: freshPageYRef.current, animated: false });
          return;
        }
      }
      scrollRef.current?.scrollToEnd({ animated: true });
    }, 30);
    return () => clearTimeout(timer);
  }, [
    hasEarlierHistory,
    currentItems.length,
    timelineItems.length,
    messages[messages.length - 1]?.text,
    lastTimelineKey,
    statusBanner,
    viewportHeight,
  ]);

  // If the user long-pressed an unmapped message and its phrases just arrived, pop the first phrase!
  useEffect(() => {
    if (!mappingNoticeId) {
      return;
    }
    const target = messages.find(m => m.id === mappingNoticeId);
    if (target?.phrases && target.phrases.length > 0) {
      const firstWithTranslation = target.phrases.findIndex(p => p.translation.trim().length > 0);
      const idx = firstWithTranslation >= 0 ? firstWithTranslation : 0;
      const phrase = target.phrases[idx];
      if (phrase) {
        setActiveSelection({
          messageId: target.id,
          phraseIndex: idx,
          phrase,
          fullTranslation: target.fullTranslation,
        });
        if (phrase.translation.trim().length > 0) {
          onPhraseHoldRef.current?.(target, phrase);
        }
      }
      setMappingNoticeId(null);
    }
  }, [mappingNoticeId, messages]);

  const handleSelectPhrase = (message: ChatMessage, selection: ActivePhraseSelection) => {
    setActiveSelection(selection);
    onPhraseHoldRef.current?.(message, selection.phrase);
  };

  const handleLongPressUnmapped = (message: ChatMessage) => {
    if (message.text.trim().length === 0) {
      return;
    }
    setMappingNoticeId(message.id);
    onRequestPhraseMap?.(message);
  };

  const renderTimelineItem = (item: TimelineItem) => {
    if (item.kind === 'message') {
      const message = item.message;
      return (
        <ChatBubble
          key={item.key}
          message={message}
          activeSelection={activeSelection}
          showPracticingPill={Boolean(learningLanguage && onPhraseHold)}
          learningLanguage={learningLanguage}
          speakingMessageId={speakingMessageId}
          loadingAudioMessageId={loadingAudioMessageId}
          onSpeakTranslation={onSpeakTranslation}
          onSelectPhrase={handleSelectPhrase}
          onLongPressUnmapped={handleLongPressUnmapped}
          onDismissSelection={() => setActiveSelection(null)}
        />
      );
    }
    return <Fragment key={item.key}>{item.node}</Fragment>;
  };

  if (timelineItems.length === 0) {
    return (
      <View style={styles.emptyContainer}>
        <View style={styles.stickerCluster}>
          <View style={[styles.decoSticker, styles.decoLeft]}>
            <Text style={styles.decoText}>¡Hola!</Text>
          </View>
          <VoiceBuddy mood={buddyMood} level={activeLevel} size={88} />
          <View style={[styles.decoSticker, styles.decoRight]}>
            <Text style={styles.decoText}>こんにちは</Text>
          </View>
        </View>

        <Text style={styles.emptyTitle}>
          {sessionMode === 'ambient'
            ? 'Listening to the room…'
            : learningLanguage
              ? `Ready for ${learningLanguage}!`
              : 'Say hi in any language'}
        </Text>
        <Text style={styles.emptySubtitle}>
          {!hasCredentials
            ? 'Drop your OpenAI API key into .env or Settings to start playing.'
            : sessionMode === 'ambient'
              ? 'Ambient mode transcribes nearby conversation quietly without speaking back. Press & hold any phrase to translate.'
              : connectionState === 'connected'
                ? buddyMood === 'speaking'
                  ? 'Speaking…'
                  : 'Listening — tell me what language you want to learn, or ask for a mini scene!'
                : learningLanguage
                  ? 'Tap Start Talking to practice, or Listen to transcribe ambient conversation.'
                  : 'Tap Start Talking and say “Hey, I want to learn Spanish” — or tap Listen for ambient captions.'}
        </Text>
      </View>
    );
  }

  const talkHint =
    voiceInputMode === 'ptt'
      ? isPttPressed
        ? 'Listening… release to send'
        : 'Hold to Talk whenever you’re ready'
      : 'Just start speaking — hands-free mic is live';

  return (
    <ScrollView
      ref={scrollRef}
      style={styles.scroll}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
      onLayout={e => setViewportHeight(e.nativeEvent.layout.height)}
    >
      <View style={styles.column}>
        {hasEarlierHistory ? (
          <>
            <View style={styles.earlierSection}>
              {earlierItems.map((item, idx) => {
                const prev = idx > 0 ? earlierItems[idx - 1] : null;
                const showDivider =
                  idx === 0 || (prev && item.createdAt - prev.createdAt >= freshSessionGapMs);
                return (
                  <Fragment key={item.key}>
                    {showDivider ? (
                      <View style={styles.sessionDividerRow}>
                        <View style={styles.sessionDividerLine} />
                        <Text style={styles.sessionDividerText}>
                          {formatSessionDividerLabel(
                            item.createdAt,
                            prev ? prev.createdAt : null,
                            effectiveNow,
                          )}
                        </Text>
                        <View style={styles.sessionDividerLine} />
                      </View>
                    ) : null}
                    {renderTimelineItem(item)}
                  </Fragment>
                );
              })}
            </View>

            <View
              style={[
                styles.freshSessionPage,
                viewportHeight > 0 ? { minHeight: Math.max(240, viewportHeight - 24) } : null,
              ]}
              onLayout={e => {
                const { y, height } = e.nativeEvent.layout;
                freshPageYRef.current = y;
                freshPageHeightRef.current = height;
                if (currentItems.length === 0 && !statusBanner && y > 0) {
                  scrollRef.current?.scrollTo({ y, animated: false });
                }
              }}
            >
              <View style={styles.sessionDividerRow}>
                <View style={styles.sessionDividerLine} />
                <View style={styles.sessionDividerFreshPill}>
                  <Text style={styles.sessionDividerFreshText}>✦ {freshDividerLabel}</Text>
                </View>
                <View style={styles.sessionDividerLine} />
              </View>

              {currentItems.length === 0 && !statusBanner ? (
                <View style={styles.freshEmptyContainer}>
                  <VoiceBuddy mood={buddyMood} level={activeLevel} size={82} />
                  <Text style={styles.emptyTitle}>
                    {sessionMode === 'ambient'
                      ? 'Listening to the room…'
                      : learningLanguage
                        ? `Fresh ${learningLanguage} session`
                        : 'Welcome back!'}
                  </Text>
                  <Text style={styles.emptySubtitle}>
                    {sessionMode === 'ambient'
                      ? 'Ambient mode active — ask anything below.'
                      : `${talkHint}. I still remember everything we’ve practiced.`}
                  </Text>
                  <View style={styles.scrollUpHintPill}>
                    <Text style={styles.scrollUpHintText}>↑ Scroll up for earlier chat</Text>
                  </View>
                </View>
              ) : (
                <View style={styles.freshMessagesList}>
                  {currentItems.map(item => renderTimelineItem(item))}
                  {statusBanner ? (
                    <View style={styles.mappingPill}>
                      <Text style={styles.mappingPillText}>{statusBanner}</Text>
                    </View>
                  ) : null}
                </View>
              )}
            </View>
          </>
        ) : (
          <>
            {timelineItems.map(item => renderTimelineItem(item))}
            {statusBanner ? (
              <View style={styles.mappingPill}>
                <Text style={styles.mappingPillText}>{statusBanner}</Text>
              </View>
            ) : null}
          </>
        )}
        {mappingNoticeId ? (
          <View style={styles.mappingPill}>
            <Text style={styles.mappingPillText}>Mapping phrases…</Text>
          </View>
        ) : null}
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: {
    flex: 1,
  },
  content: {
    paddingHorizontal: 20,
    paddingTop: 14,
    paddingBottom: 24,
    alignItems: 'center',
  },
  column: {
    width: '100%',
    maxWidth: 660,
    gap: 14,
  },
  flexShrink: {
    flexShrink: 1,
  },
  emptyContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 30,
    gap: 10,
  },
  stickerCluster: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 16,
    marginBottom: 8,
  },
  decoSticker: {
    paddingHorizontal: 12,
    paddingVertical: 6,
    borderRadius: 999,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
  },
  decoLeft: {
    backgroundColor: theme.blushSoft,
    transform: [{ rotate: '-6deg' }],
  },
  decoRight: {
    backgroundColor: theme.mintSoft,
    transform: [{ rotate: '6deg' }],
  },
  decoText: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '700',
    color: theme.ink,
  },
  emptyTitle: {
    fontFamily: fonts.display,
    fontSize: 23,
    fontWeight: '800',
    color: theme.ink,
    letterSpacing: -0.4,
    textAlign: 'center',
  },
  emptySubtitle: {
    fontFamily: fonts.body,
    maxWidth: 380,
    fontSize: 14,
    lineHeight: 21,
    color: theme.inkSoft,
    textAlign: 'center',
  },
  bubbleBlockRight: {
    alignItems: 'flex-end',
    gap: 6,
  },
  bubbleBlockLeft: {
    alignItems: 'flex-start',
    gap: 6,
  },
  userBubble: {
    maxWidth: '80%',
    backgroundColor: theme.userBubble,
    borderRadius: 20,
    borderBottomRightRadius: 6,
    borderWidth: 2,
    borderBottomWidth: 4,
    borderColor: theme.ink,
    paddingHorizontal: 16,
    paddingVertical: 11,
  },
  userText: {
    fontFamily: fonts.body,
    fontSize: 15,
    fontWeight: '500',
    lineHeight: 22,
    color: theme.userText,
  },
  userPlaceholder: {
    color: 'rgba(255,255,255,0.72)',
    fontStyle: 'italic',
  },
  assistantBubbleRow: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    gap: 6,
    maxWidth: '94%',
  },
  assistantSpeakBtn: {
    width: 28,
    height: 28,
    marginBottom: 4,
    borderRadius: 14,
    backgroundColor: 'rgba(255, 253, 248, 0.9)',
    borderWidth: 1.5,
    borderColor: 'rgba(28, 25, 23, 0.28)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  assistantBubble: {
    maxWidth: '86%',
    backgroundColor: theme.assistantBubble,
    borderRadius: 20,
    borderBottomLeftRadius: 6,
    borderWidth: 2,
    borderBottomWidth: 4,
    borderColor: theme.ink,
    paddingHorizontal: 16,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
  },
  assistantDot: {
    width: 9,
    height: 9,
    borderRadius: 5,
    backgroundColor: theme.sun,
    borderWidth: 1.5,
    borderColor: theme.ink,
    marginTop: 7,
  },
  ambientBubble: {
    maxWidth: '86%',
    backgroundColor: theme.mintSoft,
    borderRadius: 18,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
    paddingHorizontal: 15,
    paddingVertical: 10,
    gap: 4,
  },
  ambientHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  ambientDot: {
    width: 7,
    height: 7,
    borderRadius: 4,
    backgroundColor: theme.mint,
    borderWidth: 1,
    borderColor: theme.ink,
  },
  ambientTag: {
    fontFamily: fonts.display,
    fontSize: 10,
    fontWeight: '800',
    color: theme.inkSoft,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  assistantText: {
    fontFamily: fonts.body,
    fontSize: 15,
    lineHeight: 23,
    color: theme.assistantText,
  },
  assistantPlaceholder: {
    color: theme.inkMuted,
    fontStyle: 'italic',
  },
  highlightedPhrase: {
    backgroundColor: theme.sun,
    color: theme.ink,
    fontWeight: '700',
  },
  highlightedUserPhrase: {
    backgroundColor: theme.sun,
    color: theme.ink,
    fontWeight: '700',
  },
  tooltipCard: {
    maxWidth: '86%',
    backgroundColor: theme.sunSoft,
    borderRadius: 14,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
    paddingHorizontal: 13,
    paddingVertical: 9,
    gap: 3,
  },
  tooltipTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
  },
  tooltipSourceWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flexShrink: 1,
  },
  tooltipSpeakBtn: {
    width: 28,
    height: 28,
    borderRadius: 14,
    backgroundColor: theme.surface,
    borderWidth: 1.5,
    borderBottomWidth: 2.5,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tooltipSpeakBtnText: {
    fontSize: 13,
    color: theme.ink,
  },
  tooltipTopRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  tooltipSource: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '800',
    color: theme.inkSoft,
    flexShrink: 1,
  },
  practicingPill: {
    paddingHorizontal: 7,
    paddingVertical: 1.5,
    borderRadius: 999,
    backgroundColor: theme.mintSoft,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  practicingPillText: {
    fontFamily: fonts.display,
    fontSize: 9.5,
    fontWeight: '800',
    color: theme.ink,
  },
  tooltipClose: {
    fontSize: 11,
    fontWeight: '800',
    color: theme.inkMuted,
  },
  tooltipTranslation: {
    fontFamily: fonts.display,
    fontSize: 15,
    fontWeight: '800',
    color: theme.ink,
  },
  tooltipLiteral: {
    fontFamily: fonts.mono,
    fontSize: 11,
    color: theme.cobalt,
  },
  tooltipFull: {
    marginTop: 4,
    paddingTop: 5,
    borderTopWidth: 1,
    borderTopColor: 'rgba(28, 25, 23, 0.16)',
    fontFamily: fonts.body,
    fontSize: 12,
    color: theme.inkSoft,
  },
  mappingPill: {
    alignSelf: 'center',
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: theme.sunSoft,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  mappingPillText: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '700',
    color: theme.ink,
  },
  earlierSection: {
    gap: 14,
    paddingBottom: 16,
    opacity: 0.92,
  },
  freshSessionPage: {
    gap: 14,
  },
  freshMessagesList: {
    gap: 14,
  },
  freshEmptyContainer: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 28,
    paddingHorizontal: 20,
    gap: 10,
  },
  sessionDividerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginVertical: 4,
  },
  sessionDividerLine: {
    flex: 1,
    height: 1.5,
    backgroundColor: 'rgba(28, 25, 23, 0.14)',
  },
  sessionDividerText: {
    fontFamily: fonts.mono,
    fontSize: 10.5,
    fontWeight: '700',
    color: theme.inkSoft,
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: theme.ink,
    backgroundColor: theme.surface,
    overflow: 'hidden',
  },
  sessionDividerFreshPill: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: theme.ink,
    backgroundColor: theme.sunSoft,
  },
  sessionDividerFreshText: {
    fontFamily: fonts.mono,
    fontSize: 10.5,
    fontWeight: '800',
    color: theme.ink,
  },
  scrollUpHintPill: {
    marginTop: 4,
    paddingHorizontal: 12,
    paddingVertical: 5,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: theme.inkMuted,
    backgroundColor: theme.surfaceTint,
  },
  scrollUpHintText: {
    fontFamily: fonts.mono,
    fontSize: 11,
    fontWeight: '700',
    color: theme.inkSoft,
  },
  userTranslationCard: {
    marginTop: 5,
    maxWidth: '90%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingVertical: 6,
    paddingLeft: 11,
    paddingRight: 8,
    borderRadius: 14,
    borderWidth: 1.5,
    borderBottomWidth: 3,
    borderColor: theme.ink,
    backgroundColor: theme.sunSoft,
  },
  userTranslationCopy: {
    flexShrink: 1,
    gap: 2,
  },
  userTranslationText: {
    fontFamily: fonts.body,
    fontSize: 13.5,
    fontWeight: '700',
    lineHeight: 18,
    color: theme.ink,
  },
  userTranslationNote: {
    fontFamily: fonts.body,
    fontSize: 11,
    fontWeight: '600',
    color: theme.inkSoft,
  },
  speakBtn: {
    width: 30,
    height: 30,
    borderRadius: 15,
    borderWidth: 1.5,
    borderBottomWidth: 2.5,
    borderColor: theme.ink,
    backgroundColor: theme.surface,
    alignItems: 'center',
    justifyContent: 'center',
  },
  speakBtnPlaying: {
    backgroundColor: theme.mint,
  },
  speakBtnPressed: {
    transform: [{ translateY: 1 }],
  },
  speakBtnText: {
    fontSize: 13,
    color: theme.ink,
  },
});
