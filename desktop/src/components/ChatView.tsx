import { Fragment, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  DEFAULT_FRESH_SESSION_GAP_MS,
  findCurrentSessionStartIndex,
  formatSessionDividerLabel,
  type ChatMessage,
  type ConnectionState,
  type PhraseSegment,
  type SessionMode,
  type VoiceInputMode,
} from '@openspeak/core';
import { VoiceBuddy, type BuddyMood } from './VoiceBuddy';
import {
  CloseIcon,
  LoadingDotsIcon,
  SparkleIcon,
  SpeakIcon,
  StopIcon,
} from './Icons';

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
  briefingNode?: ReactNode;
  briefingId?: string | null;
  briefingCreatedAt?: number | null;
  sceneNode?: ReactNode;
  sceneId?: string | null;
  sceneCreatedAt?: number | null;
  statusBanner?: string | null;
  onSpeakTranslation?: (messageId: string, text: string, language: string) => void;
  onRequestPhraseMap: (message: ChatMessage) => void;
  onPhraseHold?: (message: ChatMessage, segment: PhraseSegment) => void;
}

interface ActivePhrase {
  messageId: string;
  role: ChatMessage['role'];
  isSourceLanguageUserMessage: boolean;
  segmentIndex: number;
  segment: PhraseSegment;
  fullTranslation?: string;
}

type TimelineItem =
  | { kind: 'message'; key: string; createdAt: number; order: number; message: ChatMessage }
  | { kind: 'briefing'; key: string; createdAt: number; order: number; node: ReactNode }
  | { kind: 'scene'; key: string; createdAt: number; order: number; node: ReactNode };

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
  const scrollRef = useRef<HTMLDivElement>(null);
  const freshPageRef = useRef<HTMLDivElement>(null);
  const popoverRef = useRef<HTMLDivElement>(null);
  const onPhraseHoldRef = useRef(onPhraseHold);
  onPhraseHoldRef.current = onPhraseHold;

  const [activePhrase, setActivePhrase] = useState<ActivePhrase | null>(null);
  const [pendingMapMessageId, setPendingMapMessageId] = useState<string | null>(null);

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
        !t.startsWith('[Briefing ') &&
        !t.startsWith('[Onboarding ')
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
    return {
      earlierItems: earlier,
      currentItems: current,
      freshDividerLabel: divider,
    };
  }, [effectiveNow, freshSessionGapMs, timelineItems]);

  const hasEarlierHistory = earlierItems.length > 0;
  const lastMessageText = messages[messages.length - 1]?.text;
  const lastTimelineKey = timelineItems[timelineItems.length - 1]?.key ?? '';

  useEffect(() => {
    const el = scrollRef.current;
    if (!el) {
      return;
    }
    const raf = window.requestAnimationFrame(() => {
      const freshEl = freshPageRef.current;
      if (hasEarlierHistory && freshEl) {
        // Keep older sessions tucked above the fold until the new session exceeds viewport height
        const freshTop = freshEl.offsetTop;
        const freshHeight = freshEl.scrollHeight;
        if (currentItems.length === 0 && !statusBanner) {
          el.scrollTop = freshTop;
        } else if (freshHeight <= el.clientHeight + 2) {
          el.scrollTop = freshTop;
        } else {
          el.scrollTop = el.scrollHeight;
        }
      } else {
        el.scrollTop = el.scrollHeight;
      }
    });
    return () => window.cancelAnimationFrame(raf);
  }, [
    hasEarlierHistory,
    currentItems.length,
    timelineItems.length,
    lastMessageText,
    lastTimelineKey,
    statusBanner,
  ]);

  // Dismiss phrase popover on outside click or Escape
  useEffect(() => {
    if (!activePhrase && !pendingMapMessageId) {
      return;
    }
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) {
        return;
      }
      if (popoverRef.current?.contains(target)) {
        return;
      }
      if (target.closest('.phrase-span')) {
        return;
      }
      setActivePhrase(null);
      setPendingMapMessageId(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActivePhrase(null);
        setPendingMapMessageId(null);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [activePhrase, pendingMapMessageId]);

  // Auto-open phrase popover once an on-demand phrase map arrives for a clicked unmapped bubble
  useEffect(() => {
    if (!pendingMapMessageId) {
      return;
    }
    const target = messages.find(m => m.id === pendingMapMessageId);
    if (target?.phrases && target.phrases.length > 0) {
      const firstTranslatedIdx = target.phrases.findIndex(p => p.translation.trim().length > 0);
      const idx = firstTranslatedIdx >= 0 ? firstTranslatedIdx : 0;
      const seg = target.phrases[idx];
      if (seg) {
        setActivePhrase({
          messageId: target.id,
          role: target.role,
          isSourceLanguageUserMessage: Boolean(
            target.role === 'user' && target.contextualTranslation?.needsTranslation,
          ),
          segmentIndex: idx,
          segment: seg,
          fullTranslation: target.fullTranslation,
        });
        if (seg.translation.trim().length > 0) {
          onPhraseHoldRef.current?.(target, seg);
        }
      }
      setPendingMapMessageId(null);
      return;
    }
    // Safety timeout so the loading popover can never stay hung indefinitely on transient network errors
    const timer = window.setTimeout(() => {
      setPendingMapMessageId(curr => (curr === pendingMapMessageId ? null : curr));
    }, 14_000);
    return () => window.clearTimeout(timer);
  }, [messages, pendingMapMessageId]);

  const handleClickPhrase = (
    message: ChatMessage,
    segmentIndex: number,
    segment: PhraseSegment,
  ) => {
    setPendingMapMessageId(null);
    setActivePhrase(prev => {
      if (prev && prev.messageId === message.id && prev.segmentIndex === segmentIndex) {
        return null;
      }
      if (segment.translation.trim().length > 0) {
        onPhraseHoldRef.current?.(message, segment);
      }
      return {
        messageId: message.id,
        role: message.role,
        isSourceLanguageUserMessage: Boolean(
          message.role === 'user' && message.contextualTranslation?.needsTranslation,
        ),
        segmentIndex,
        segment,
        fullTranslation: message.fullTranslation,
      };
    });
  };

  const handleClickUnmappedBubble = (message: ChatMessage) => {
    if (message.status !== 'final' || !message.text.trim()) {
      return;
    }
    if (message.phrases && message.phrases.length > 0) {
      return;
    }
    setActivePhrase(null);
    setPendingMapMessageId(message.id);
    onRequestPhraseMap(message);
  };

  const renderBubble = (msg: ChatMessage) => {
    const ct = msg.contextualTranslation;
    const showTranslation =
      msg.role === 'user' && Boolean(ct?.needsTranslation && ct.translation.trim().length > 0);
    const isSpeakingThis = speakingMessageId === msg.id;
    const isLoadingThis = loadingAudioMessageId === msg.id;
    const assistantSpeakKey = `assistant:${msg.id}`;
    const isSpeakingAssistant = speakingMessageId === assistantSpeakKey;
    const isLoadingAssistant = loadingAudioMessageId === assistantSpeakKey;
    const showAssistantSpeak =
      msg.role === 'assistant' &&
      msg.status === 'final' &&
      msg.text.trim().length > 0 &&
      Boolean(onSpeakTranslation);
    const hasPhrases = Boolean(msg.phrases && msg.phrases.length > 0);
    const isUnmappedClickable = !hasPhrases && msg.status === 'final' && msg.text.trim().length > 0;

    const bubbleEl = (
      <div
        className={`bubble ${msg.role} ${isUnmappedClickable ? 'clickable-unmapped' : ''}`}
        onClick={() => handleClickUnmappedBubble(msg)}
      >
        {msg.role === 'ambient' ? <div className="ambient-badge">Heard</div> : null}
        <div>
          {msg.phrases && msg.phrases.length > 0 ? (
            msg.phrases.map((seg, idx) => {
              const isSelected =
                activePhrase?.messageId === msg.id && activePhrase.segmentIndex === idx;
              const canTranslate = seg.translation.trim().length > 0;
              if (!canTranslate) {
                return <Fragment key={`${msg.id}-${idx}`}>{seg.text}</Fragment>;
              }
              return (
                <span
                  key={`${msg.id}-${idx}`}
                  role="button"
                  tabIndex={0}
                  className={`phrase-span ${isSelected ? 'active' : ''}`}
                  onClick={e => {
                    e.stopPropagation();
                    handleClickPhrase(msg, idx, seg);
                  }}
                  onKeyDown={e => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      e.stopPropagation();
                      handleClickPhrase(msg, idx, seg);
                    }
                  }}
                >
                  {seg.text}
                </span>
              );
            })
          ) : (
            <span>{msg.text || (msg.status === 'transcribing' ? '…' : '')}</span>
          )}
        </div>
      </div>
    );

    return (
      <div key={msg.id} className={`msg-row ${msg.role}`}>
        {showAssistantSpeak ? (
          <div className="assistant-bubble-row">
            {bubbleEl}
            <button
              type="button"
              className={`assistant-speak-btn ${isSpeakingAssistant ? 'playing' : ''}`}
              disabled={isLoadingAssistant}
              onClick={() =>
                onSpeakTranslation?.(assistantSpeakKey, msg.text, learningLanguage || '')
              }
              title={isSpeakingAssistant ? 'Stop playback' : 'Speak aloud'}
              aria-label={isSpeakingAssistant ? 'Stop playback' : 'Speak aloud'}
            >
              {isLoadingAssistant ? (
                <LoadingDotsIcon size={14} />
              ) : isSpeakingAssistant ? (
                <StopIcon size={12} />
              ) : (
                <SpeakIcon size={14} />
              )}
            </button>
          </div>
        ) : (
          bubbleEl
        )}
        {showTranslation && ct ? (
          <div className="user-translation-card">
            <div className="user-translation-copy">
              <div className="user-translation-text">{ct.translation}</div>
              {ct.naturalNote ? (
                <div className="user-translation-note">{ct.naturalNote}</div>
              ) : null}
            </div>
            {onSpeakTranslation ? (
              <button
                type="button"
                className={`speak-btn ${isSpeakingThis ? 'playing' : ''}`}
                disabled={isLoadingThis}
                onClick={() =>
                  onSpeakTranslation(
                    msg.id,
                    ct.translation,
                    ct.targetLanguage || learningLanguage || '',
                  )
                }
                title={isSpeakingThis ? 'Stop playback' : 'Speak translation aloud'}
                aria-label={isSpeakingThis ? 'Stop playback' : 'Speak translation aloud'}
              >
                {isLoadingThis ? (
                  <LoadingDotsIcon size={15} />
                ) : isSpeakingThis ? (
                  <StopIcon size={13} />
                ) : (
                  <SpeakIcon size={16} />
                )}
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const renderTimelineItem = (item: TimelineItem) => {
    if (item.kind === 'message') {
      return renderBubble(item.message);
    }
    return (
      <div key={item.key} className={`inline-card-row ${item.kind}`}>
        {item.node}
      </div>
    );
  };

  const talkHint =
    voiceInputMode === 'ptt'
      ? isPttPressed
        ? 'Listening… release to send'
        : 'Hold to Talk (or hold Space) to speak'
      : 'Just start speaking — hands-free mic is live';

  const pendingMsg = pendingMapMessageId
    ? messages.find(m => m.id === pendingMapMessageId) ?? null
    : null;

  return (
    <>
      <div className="chat-scroll" ref={scrollRef}>
        {timelineItems.length === 0 ? (
          <div className="empty-stage">
            <VoiceBuddy mood={buddyMood} level={activeLevel} size={106} />
            <h2 className="empty-headline">
              {!hasCredentials
                ? 'Sign in to start speaking'
                : sessionMode === 'ambient'
                  ? 'Listening quietly…'
                  : connectionState === 'connected'
                    ? learningLanguage
                      ? `Speak ${learningLanguage}!`
                      : 'Say what language to learn!'
                    : connectionState === 'connecting'
                      ? 'Connecting tutor…'
                      : 'Your playful voice tutor'}
            </h2>
            <p className="empty-sub">
              {!hasCredentials
                ? 'Open Settings to sign in with your invited email magic link.'
                : sessionMode === 'ambient'
                  ? 'Watching your show or room conversation. Ask anything below — resets after 1h of silence.'
                  : `${talkHint} — click any phrase for instant translation.`}
            </p>
            {hasCredentials ? (
              <div className="tip-chip">Click any phrase to translate it</div>
            ) : null}
            {statusBanner ? <div className="inline-status-pill">{statusBanner}</div> : null}
          </div>
        ) : hasEarlierHistory ? (
          <>
            <div className="earlier-history">
              {earlierItems.map((item, idx) => {
                const prev = idx > 0 ? earlierItems[idx - 1] : null;
                const showHistoricalDivider =
                  idx === 0 || (prev && item.createdAt - prev.createdAt >= freshSessionGapMs);
                return (
                  <Fragment key={item.key}>
                    {showHistoricalDivider ? (
                      <div className="session-divider historical">
                        <span>
                          {formatSessionDividerLabel(
                            item.createdAt,
                            prev ? prev.createdAt : null,
                            effectiveNow,
                          )}
                        </span>
                      </div>
                    ) : null}
                    {renderTimelineItem(item)}
                  </Fragment>
                );
              })}
            </div>

            <div className="fresh-session-page" ref={freshPageRef}>
              <div className="session-divider fresh">
                <span>✦ {freshDividerLabel}</span>
              </div>
              {currentItems.length === 0 && !statusBanner ? (
                <div className="fresh-empty-stage">
                  <VoiceBuddy mood={buddyMood} level={activeLevel} size={88} />
                  <h2 className="empty-headline">
                    {sessionMode === 'ambient'
                      ? 'Listening quietly…'
                      : learningLanguage
                        ? `Fresh ${learningLanguage} session`
                        : 'Welcome back!'}
                  </h2>
                  <p className="empty-sub">
                    {sessionMode === 'ambient'
                      ? 'Ambient mode active — ask anything below.'
                      : `${talkHint}. I still remember everything we’ve practiced.`}
                  </p>
                  <div className="tip-chip subtle">↑ Scroll up for earlier conversation</div>
                </div>
              ) : (
                <div className="fresh-messages-list">
                  {currentItems.map(item => renderTimelineItem(item))}
                  {statusBanner ? <div className="inline-status-pill">{statusBanner}</div> : null}
                </div>
              )}
            </div>
          </>
        ) : (
          <>
            {timelineItems.map(item => renderTimelineItem(item))}
            {statusBanner ? <div className="inline-status-pill">{statusBanner}</div> : null}
          </>
        )}
      </div>

      {activePhrase ? (() => {
        const phraseSpeakKey = `phrase:${activePhrase.messageId}:${activePhrase.segmentIndex}`;
        const phraseSpeakText = (
          activePhrase.isSourceLanguageUserMessage
            ? activePhrase.segment.translation
            : activePhrase.segment.text
        ).trim();
        const isSpeakingPhrase = speakingMessageId === phraseSpeakKey;
        const isLoadingPhrase = loadingAudioMessageId === phraseSpeakKey;
        return (
          <div className="phrase-popover" ref={popoverRef} role="dialog" aria-label="Phrase translation">
            <div className="phrase-popover-head">
              <div className="phrase-popover-orig-wrap">
                {onSpeakTranslation && phraseSpeakText ? (
                  <button
                    type="button"
                    className={`phrase-popover-speak ${isSpeakingPhrase ? 'playing' : ''}`}
                    disabled={isLoadingPhrase}
                    onClick={() =>
                      onSpeakTranslation(phraseSpeakKey, phraseSpeakText, learningLanguage || '')
                    }
                    title={isSpeakingPhrase ? 'Stop pronunciation' : 'Hear pronunciation'}
                    aria-label={isSpeakingPhrase ? 'Stop pronunciation' : 'Hear pronunciation'}
                  >
                    {isLoadingPhrase ? (
                      <LoadingDotsIcon size={14} />
                    ) : isSpeakingPhrase ? (
                      <StopIcon size={12} />
                    ) : (
                      <SpeakIcon size={15} />
                    )}
                  </button>
                ) : null}
                <div className="phrase-popover-orig">{activePhrase.segment.text.trim()}</div>
              </div>
              <div className="phrase-popover-actions">
                {onPhraseHold && activePhrase.segment.translation.trim().length > 0 ? (
                  <span className="phrase-popover-pill">
                    <SparkleIcon size={10} />
                    <span>Practicing</span>
                  </span>
                ) : null}
                <button
                  type="button"
                  className="phrase-popover-close"
                  onClick={() => setActivePhrase(null)}
                  aria-label="Close translation"
                >
                  <CloseIcon size={11} />
                </button>
              </div>
            </div>
            <div className="phrase-popover-trans">{activePhrase.segment.translation}</div>
            {activePhrase.segment.literal ? (
              <div className="phrase-popover-literal">{activePhrase.segment.literal}</div>
            ) : null}
            {activePhrase.fullTranslation &&
            activePhrase.fullTranslation.trim() !== activePhrase.segment.translation.trim() ? (
              <div className="phrase-popover-full">{activePhrase.fullTranslation}</div>
            ) : null}
          </div>
        );
      })() : pendingMsg ? (
        <div className="phrase-popover" ref={popoverRef}>
          <div className="phrase-popover-head">
            <div className="phrase-popover-orig">Translating phrases…</div>
            <button
              type="button"
              className="phrase-popover-close"
              onClick={() => setPendingMapMessageId(null)}
              aria-label="Close"
            >
              <CloseIcon size={11} />
            </button>
          </div>
          <div className="phrase-popover-literal">{pendingMsg.text}</div>
        </div>
      ) : null}
    </>
  );
}
