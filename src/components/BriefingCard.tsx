import React, { useEffect, useState } from 'react';
import {
  Pressable,
  StyleSheet,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from 'react-native';
import { fonts, theme } from '../theme';
import type { BriefingSegment, ListeningBriefing, PhraseSegment } from '../types';
import {
  ChevronIcon,
  CloseIcon,
  HeadphonesIcon,
  LoadingDotsIcon,
  PauseIcon,
  PlayIcon,
  SpeakIcon,
  StopIcon,
} from './Icons';

export interface BriefingCardProps {
  briefing: ListeningBriefing;
  audioPlaying?: boolean;
  audioLoading?: boolean;
  audioError?: string | null;
  audioPositionMs?: number;
  audioDurationMs?: number;
  audioSpeed?: 0.85 | 1.0;
  canPlayAudio?: boolean;
  onTogglePlay?: () => void;
  onToggleSpeed?: () => void;
  onSeekMs?: (positionMs: number) => void;
  speakingMessageId?: string | null;
  loadingAudioMessageId?: string | null;
  onSpeakPhrase?: (key: string, text: string, language: string) => void;
  onPhraseHold?: (segmentText: string, phrase: PhraseSegment) => void;
  onDiscuss: (briefing: ListeningBriefing) => void;
  defaultCollapsed?: boolean;
}

interface ActiveBriefingPhrase {
  segmentId: string;
  phraseIndex: number;
  phrase: PhraseSegment;
  segmentTranslation: string;
}

function formatClock(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

function resolveActiveSegmentIndex(
  segments: BriefingSegment[],
  positionMs: number,
  effectiveDurationMs: number,
  nominalDurationMs: number,
  isPlaying: boolean,
): number {
  if (segments.length === 0) {
    return -1;
  }
  if (positionMs <= 0 && !isPlaying) {
    return 0;
  }
  const scale =
    effectiveDurationMs > 0 && nominalDurationMs > 0
      ? effectiveDurationMs / nominalDurationMs
      : 1;

  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (!seg) {
      continue;
    }
    const start = seg.startMs * scale;
    const end = seg.endMs * scale;
    if (positionMs >= start && (positionMs < end || i === segments.length - 1)) {
      return i;
    }
  }
  return segments.length - 1;
}

export function BriefingCard({
  briefing,
  audioPlaying = false,
  audioLoading = false,
  audioError = null,
  audioPositionMs = 0,
  audioDurationMs,
  audioSpeed = 1.0,
  canPlayAudio = false,
  onTogglePlay,
  onToggleSpeed,
  onSeekMs,
  speakingMessageId = null,
  loadingAudioMessageId = null,
  onSpeakPhrase,
  onPhraseHold,
  onDiscuss,
  defaultCollapsed = false,
}: BriefingCardProps) {
  const [selectedPhrase, setSelectedPhrase] = useState<ActiveBriefingPhrase | null>(null);
  const [barWidth, setBarWidth] = useState(0);
  const [isCollapsed, setIsCollapsed] = useState(defaultCollapsed);

  useEffect(() => {
    setSelectedPhrase(null);
  }, [briefing.id]);

  const effectiveDurationMs =
    audioDurationMs && audioDurationMs > 0 ? audioDurationMs : briefing.audioDurationMs;

  const progressRatio =
    effectiveDurationMs > 0
      ? Math.max(0, Math.min(1, audioPositionMs / effectiveDurationMs))
      : 0;

  const activeSegmentIndex = resolveActiveSegmentIndex(
    briefing.segments,
    audioPositionMs,
    effectiveDurationMs,
    briefing.audioDurationMs,
    audioPlaying,
  );

  const handleProgressBarLayout = (e: LayoutChangeEvent) => {
    const width = e.nativeEvent.layout.width;
    if (width > 0) {
      setBarWidth(width);
    }
  };

  const handleProgressBarPress = (e: GestureResponderEvent) => {
    if (!onSeekMs || barWidth <= 0 || effectiveDurationMs <= 0) {
      return;
    }
    const ratio = Math.max(0, Math.min(1, e.nativeEvent.locationX / barWidth));
    onSeekMs(Math.round(ratio * effectiveDurationMs));
  };

  const handleHoldPhrase = (
    segment: BriefingSegment,
    phraseIndex: number,
    phrase: PhraseSegment,
  ) => {
    if (!phrase.translation.trim()) {
      return;
    }
    setSelectedPhrase({
      segmentId: segment.id,
      phraseIndex,
      phrase,
      segmentTranslation: segment.translation,
    });
    onPhraseHold?.(segment.text, phrase);
  };

  const handleHoldFallbackSegment = (segment: BriefingSegment) => {
    if (!segment.translation.trim()) {
      return;
    }
    const fallbackPhrase: PhraseSegment = {
      text: segment.text,
      translation: segment.translation,
    };
    setSelectedPhrase({
      segmentId: segment.id,
      phraseIndex: 0,
      phrase: fallbackPhrase,
      segmentTranslation: segment.translation,
    });
    onPhraseHold?.(segment.text, fallbackPhrase);
  };

  return (
    <View style={styles.outer}>
      <View style={styles.card}>
        <Pressable
          onPress={() => setIsCollapsed(prev => !prev)}
          style={[styles.header, isCollapsed && styles.headerCollapsed]}
        >
          <View style={styles.headerLeft}>
            <View style={styles.titlePill}>
              <HeadphonesIcon size={13} color={theme.ink} />
              <Text numberOfLines={1} style={styles.title}>
                {briefing.title}
              </Text>
            </View>
            <View style={styles.cefrPill}>
              <Text style={styles.cefrText}>{briefing.targetCefr}+</Text>
            </View>
          </View>
          <View style={styles.collapseBtn}>
            <ChevronIcon size={12} color={theme.ink} direction={isCollapsed ? 'down' : 'up'} />
          </View>
        </Pressable>

        {!isCollapsed ? (
          <>
            <View style={styles.controlsBar}>
              <Pressable
                disabled={!canPlayAudio || audioLoading || !onTogglePlay}
                onPress={() => onTogglePlay?.()}
                style={({ pressed }) => [
                  styles.playBtn,
                  (!canPlayAudio || audioLoading || !onTogglePlay) && styles.btnDisabled,
                  pressed && styles.btnPressed,
                ]}
              >
                {audioLoading ? (
                  <LoadingDotsIcon size={14} color="#FFFFFF" />
                ) : audioPlaying ? (
                  <PauseIcon size={13} color="#FFFFFF" />
                ) : (
                  <PlayIcon size={13} color="#FFFFFF" />
                )}
              </Pressable>

          {onToggleSpeed ? (
            <Pressable
              disabled={!canPlayAudio || audioLoading}
              onPress={onToggleSpeed}
              style={({ pressed }) => [
                styles.speedPill,
                audioSpeed < 1 && styles.speedPillSlow,
                (!canPlayAudio || audioLoading) && styles.btnDisabled,
                pressed && styles.btnPressed,
              ]}
            >
              <Text style={styles.speedPillText}>
                {audioSpeed === 0.85 ? '0.85x' : '1.0x'}
              </Text>
            </Pressable>
          ) : null}

          <View style={styles.progressCol}>
            <Pressable
              onLayout={handleProgressBarLayout}
              onPress={handleProgressBarPress}
              disabled={!onSeekMs || !canPlayAudio}
              style={styles.progressTrack}
              hitSlop={{ top: 8, bottom: 8 }}
            >
              <View
                style={[
                  styles.progressFill,
                  { width: `${Math.round(progressRatio * 100)}%` },
                ]}
              />
            </Pressable>
            <View style={styles.timeRow}>
              <Text style={styles.timeText}>{formatClock(audioPositionMs)}</Text>
              <Text style={styles.timeText}>{formatClock(effectiveDurationMs)}</Text>
            </View>
          </View>

          <Pressable
            onPress={() => onDiscuss(briefing)}
            style={({ pressed }) => [styles.discussBtn, pressed && styles.btnPressed]}
          >
            <Text style={styles.discussBtnText}>Talk about it</Text>
          </Pressable>
        </View>

        {audioError ? (
          <View style={styles.audioNoticeBar}>
            <Text numberOfLines={2} style={styles.audioNoticeText}>
              {audioError}
            </Text>
          </View>
        ) : null}

        <View style={styles.transcriptContent}>
          {briefing.segments.map((segment, segIdx) => {
            const isActive = segIdx === activeSegmentIndex;
            const isSelectedSegment = selectedPhrase?.segmentId === segment.id;
            return (
              <View
                key={segment.id}
                style={[styles.segmentBlock, isActive && styles.segmentBlockActive]}
              >
                {segment.phrases && segment.phrases.length > 0 ? (
                  <Text style={styles.segmentText}>
                    {segment.phrases.map((phrase, pIdx) => {
                      const isPhraseSelected =
                        isSelectedSegment && selectedPhrase?.phraseIndex === pIdx;
                      return (
                        <Text
                          key={`${segment.id}-p-${pIdx}`}
                          onLongPress={() => handleHoldPhrase(segment, pIdx, phrase)}
                          onPress={() => {
                            if (isPhraseSelected) {
                              setSelectedPhrase(null);
                            } else if (phrase.translation.trim().length > 0) {
                              handleHoldPhrase(segment, pIdx, phrase);
                            } else if (selectedPhrase) {
                              setSelectedPhrase(null);
                            }
                          }}
                          style={isPhraseSelected ? styles.highlightedPhrase : undefined}
                        >
                          {phrase.text}
                        </Text>
                      );
                    })}
                  </Text>
                ) : (
                  <Text
                    onLongPress={() => handleHoldFallbackSegment(segment)}
                    onPress={() => {
                      if (selectedPhrase) {
                        setSelectedPhrase(null);
                      } else if (onSeekMs && canPlayAudio) {
                        onSeekMs(segment.startMs);
                      }
                    }}
                    style={styles.segmentText}
                  >
                    {segment.text}
                  </Text>
                )}

                {isSelectedSegment && selectedPhrase ? (() => {
                  const phraseSpeakKey = `briefing-phrase:${briefing.id}:${selectedPhrase.segmentId}:${selectedPhrase.phraseIndex}`;
                  const phraseSpeakText = selectedPhrase.phrase.text.trim();
                  const isSpeakingPhrase = speakingMessageId === phraseSpeakKey;
                  const isLoadingPhrase = loadingAudioMessageId === phraseSpeakKey;
                  return (
                    <Pressable
                      onPress={() => setSelectedPhrase(null)}
                      style={styles.tooltipCard}
                    >
                      <View style={styles.tooltipTop}>
                        <View style={styles.tooltipSourceWrap}>
                          {onSpeakPhrase && phraseSpeakText ? (
                            <Pressable
                              disabled={isLoadingPhrase}
                              onPress={e => {
                                e.stopPropagation();
                                onSpeakPhrase(phraseSpeakKey, phraseSpeakText, briefing.language);
                              }}
                              hitSlop={6}
                              style={({ pressed }) => [
                                styles.tooltipSpeakBtn,
                                isSpeakingPhrase && styles.tooltipSpeakBtnPlaying,
                                pressed && styles.btnPressed,
                              ]}
                            >
                              {isLoadingPhrase ? (
                                <LoadingDotsIcon size={12} color={theme.ink} />
                              ) : isSpeakingPhrase ? (
                                <StopIcon size={11} color="#FFFFFF" />
                              ) : (
                                <SpeakIcon size={13} color={theme.ink} />
                              )}
                            </Pressable>
                          ) : null}
                          <Text style={styles.tooltipSource}>{phraseSpeakText}</Text>
                        </View>
                        <View style={styles.tooltipTopRight}>
                          {onPhraseHold ? (
                            <View style={styles.practicingPill}>
                              <Text style={styles.practicingPillText}>Practicing</Text>
                            </View>
                          ) : null}
                          <CloseIcon size={10} color={theme.inkMuted} />
                        </View>
                      </View>
                      <Text style={styles.tooltipTranslation}>
                        {selectedPhrase.phrase.translation}
                      </Text>
                      {selectedPhrase.phrase.literal ? (
                        <Text style={styles.tooltipLiteral}>
                          ({selectedPhrase.phrase.literal})
                        </Text>
                      ) : null}
                      {selectedPhrase.segmentTranslation &&
                      selectedPhrase.segmentTranslation.trim() !==
                        selectedPhrase.phrase.translation.trim() ? (
                        <Text style={styles.tooltipFull}>
                          {selectedPhrase.segmentTranslation}
                        </Text>
                      ) : null}
                    </Pressable>
                  );
                })() : null}
              </View>
            );
          })}
          <Text style={styles.hintText}>
            Tap or hold any phrase to translate & practice
          </Text>
        </View>
          </>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    width: '100%',
    alignItems: 'center',
  },
  card: {
    width: '100%',
    maxWidth: 660,
    borderRadius: 22,
    borderWidth: 2.5,
    borderBottomWidth: 5,
    borderColor: theme.ink,
    backgroundColor: theme.surface,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderBottomWidth: 2,
    borderBottomColor: theme.ink,
    backgroundColor: theme.sunSoft,
  },
  headerCollapsed: {
    borderBottomWidth: 0,
  },
  collapseBtn: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: theme.surface,
    borderWidth: 1.5,
    borderBottomWidth: 2.5,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flex: 1,
    minWidth: 0,
  },
  titlePill: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 5,
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: theme.surface,
    borderWidth: 1.5,
    borderColor: theme.ink,
    flexShrink: 1,
  },
  title: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '800',
    color: theme.ink,
  },
  cefrPill: {
    paddingHorizontal: 8,
    paddingVertical: 2.5,
    borderRadius: 999,
    backgroundColor: theme.mintSoft,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  cefrText: {
    fontFamily: fonts.display,
    fontSize: 10.5,
    fontWeight: '800',
    color: theme.ink,
  },
  closeBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: theme.surface,
    borderWidth: 1.5,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: {
    fontSize: 11,
    fontWeight: '800',
    color: theme.ink,
  },
  controlsBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderBottomWidth: 2,
    borderBottomColor: theme.ink,
    backgroundColor: theme.surfaceTint,
  },
  playBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: theme.coral,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  playBtnText: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  speedPill: {
    height: 30,
    paddingHorizontal: 8,
    borderRadius: 999,
    backgroundColor: theme.surface,
    borderWidth: 1.5,
    borderBottomWidth: 3,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  speedPillSlow: {
    backgroundColor: theme.sun,
  },
  speedPillText: {
    fontFamily: fonts.mono,
    fontSize: 10.5,
    fontWeight: '700',
    color: theme.ink,
  },
  progressCol: {
    flex: 1,
    gap: 3,
  },
  progressTrack: {
    height: 10,
    borderRadius: 999,
    backgroundColor: theme.surface,
    borderWidth: 1.5,
    borderColor: theme.ink,
    overflow: 'hidden',
  },
  progressFill: {
    height: '100%',
    backgroundColor: theme.cobalt,
  },
  timeRow: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  timeText: {
    fontFamily: fonts.mono,
    fontSize: 9.5,
    color: theme.inkSoft,
  },
  discussBtn: {
    height: 32,
    paddingHorizontal: 11,
    borderRadius: 999,
    backgroundColor: theme.mintSoft,
    borderWidth: 1.5,
    borderBottomWidth: 3,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  discussBtnText: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '800',
    color: theme.ink,
  },
  btnPressed: {
    borderBottomWidth: 1.5,
    transform: [{ translateY: 1.5 }],
  },
  btnDisabled: {
    opacity: 0.45,
  },
  audioNoticeBar: {
    paddingHorizontal: 14,
    paddingVertical: 5,
    backgroundColor: theme.dangerSoft,
    borderBottomWidth: 1.5,
    borderBottomColor: theme.ink,
  },
  audioNoticeText: {
    fontFamily: fonts.body,
    fontSize: 11,
    fontWeight: '600',
    color: theme.danger,
  },
  transcriptScroll: {
    maxHeight: 152,
    backgroundColor: theme.surface,
  },
  transcriptContent: {
    paddingHorizontal: 12,
    paddingVertical: 10,
    gap: 6,
  },
  segmentBlock: {
    paddingHorizontal: 10,
    paddingVertical: 7,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: 'transparent',
    gap: 6,
  },
  segmentBlockActive: {
    backgroundColor: theme.sunSoft,
    borderColor: theme.ink,
  },
  segmentText: {
    fontFamily: fonts.body,
    fontSize: 14,
    lineHeight: 21,
    color: theme.ink,
  },
  highlightedPhrase: {
    backgroundColor: theme.sun,
    color: theme.ink,
    fontWeight: '700',
  },
  tooltipCard: {
    backgroundColor: theme.surface,
    borderRadius: 12,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
    paddingHorizontal: 11,
    paddingVertical: 8,
    gap: 2.5,
  },
  tooltipTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  tooltipSourceWrap: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 7,
    flexShrink: 1,
  },
  tooltipSpeakBtn: {
    width: 26,
    height: 26,
    borderRadius: 13,
    backgroundColor: theme.surface,
    borderWidth: 1.5,
    borderBottomWidth: 2.5,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  tooltipSpeakBtnPlaying: {
    backgroundColor: theme.coral,
  },
  tooltipSpeakBtnText: {
    fontSize: 12.5,
    color: theme.ink,
  },
  tooltipTopRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
  },
  tooltipSource: {
    fontFamily: fonts.display,
    fontSize: 11.5,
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
    fontSize: 14,
    fontWeight: '800',
    color: theme.ink,
  },
  tooltipLiteral: {
    fontFamily: fonts.mono,
    fontSize: 11,
    color: theme.cobalt,
  },
  tooltipFull: {
    marginTop: 3,
    paddingTop: 4,
    borderTopWidth: 1,
    borderTopColor: 'rgba(28, 25, 23, 0.14)',
    fontFamily: fonts.body,
    fontSize: 11.5,
    color: theme.inkSoft,
  },
  hintText: {
    fontFamily: fonts.body,
    fontSize: 10.5,
    color: theme.inkMuted,
    textAlign: 'center',
    paddingTop: 2,
  },
});
