import { useEffect, useMemo, useRef, useState, type MouseEvent } from 'react';
import {
  fetchBriefingAudioArrayBuffer,
  type BriefingSegment,
  type ListeningBriefing,
  type ModelEnvConfig,
  type PhraseSegment,
} from '@openspeak/core';

import {
  ChevronIcon,
  CloseIcon,
  LoadingDotsIcon,
  PauseIcon,
  PlayIcon,
  SparkleIcon,
  SpeakIcon,
  StopIcon,
} from './Icons';

interface BriefingCardProps {
  briefing: ListeningBriefing;
  config: ModelEnvConfig;
  apiKey: string;
  speakingMessageId?: string | null;
  loadingAudioMessageId?: string | null;
  onSpeakPhrase?: (key: string, text: string, language: string) => void;
  onDiscuss: (briefing: ListeningBriefing) => void;
  onListened?: (briefing: ListeningBriefing) => void;
  onPhraseHold?: (segment: BriefingSegment, phrase: PhraseSegment) => void;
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
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export function BriefingCard({
  briefing,
  config,
  apiKey,
  speakingMessageId = null,
  loadingAudioMessageId = null,
  onSpeakPhrase,
  onDiscuss,
  onListened,
  onPhraseHold,
  defaultCollapsed = false,
}: BriefingCardProps) {
  const audioRef = useRef<HTMLAudioElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const segmentRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const listenedNotifiedRef = useRef<string | null>(null);
  const onPhraseHoldRef = useRef(onPhraseHold);
  onPhraseHoldRef.current = onPhraseHold;
  const onListenedRef = useRef(onListened);
  onListenedRef.current = onListened;

  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [isPlaying, setIsPlaying] = useState(false);
  const [playbackRate, setPlaybackRate] = useState<0.85 | 1.0>(1.0);
  const [currentTimeMs, setCurrentTimeMs] = useState(0);
  const [durationMs, setDurationMs] = useState(briefing.audioDurationMs || 0);
  const [activePhrase, setActivePhrase] = useState<ActiveBriefingPhrase | null>(null);
  const [isCollapsed, setIsCollapsed] = useState(defaultCollapsed);

  // Fetch authenticated audio blob and manage object URL lifecycle
  useEffect(() => {
    let cancelled = false;
    let createdUrl: string | null = null;

    setIsPlaying(false);
    setCurrentTimeMs(0);
    setDurationMs(briefing.audioDurationMs || 0);
    setAudioError(null);
    setAudioUrl(null);
    listenedNotifiedRef.current = briefing.listenedAt ? briefing.id : null;

    if (!briefing.hasAudio) {
      setAudioLoading(false);
      return;
    }

    setAudioLoading(true);
    void (async () => {
      try {
        const { buffer, contentType } = await fetchBriefingAudioArrayBuffer(
          config,
          briefing.id,
          apiKey,
        );
        if (cancelled) {
          return;
        }
        const blob = new Blob([buffer], { type: contentType });
        createdUrl = URL.createObjectURL(blob);
        setAudioUrl(createdUrl);
      } catch (err) {
        if (!cancelled) {
          setAudioError(err instanceof Error ? err.message : 'Audio unavailable.');
        }
      } finally {
        if (!cancelled) {
          setAudioLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
      if (audioRef.current) {
        audioRef.current.pause();
      }
      if (createdUrl) {
        URL.revokeObjectURL(createdUrl);
      }
    };
  }, [apiKey, briefing.audioDurationMs, briefing.hasAudio, briefing.id, briefing.listenedAt, config]);

  // Apply playbackRate whenever toggled or audio loads
  useEffect(() => {
    if (audioRef.current) {
      audioRef.current.playbackRate = playbackRate;
    }
  }, [playbackRate, audioUrl]);

  // Dismiss phrase popover on outside click or Escape
  useEffect(() => {
    if (!activePhrase) {
      return;
    }
    const handlePointerDown = (e: PointerEvent) => {
      const target = e.target as HTMLElement | null;
      if (!target) {
        return;
      }
      if (popoverRef.current?.contains(target) || target.closest('.phrase-span')) {
        return;
      }
      setActivePhrase(null);
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setActivePhrase(null);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [activePhrase]);

  const effectiveDurationMs = useMemo(() => {
    if (durationMs > 0) {
      return durationMs;
    }
    const lastSeg = briefing.segments[briefing.segments.length - 1];
    return lastSeg?.endMs ?? 0;
  }, [briefing.segments, durationMs]);

  const activeSegmentId = useMemo(() => {
    if (!isPlaying && currentTimeMs <= 0) {
      return null;
    }
    const segs = briefing.segments;
    if (segs.length === 0) {
      return null;
    }
    const nominalEnd =
      briefing.audioDurationMs > 0
        ? briefing.audioDurationMs
        : segs[segs.length - 1]?.endMs || 0;
    const scale =
      nominalEnd > 0 && effectiveDurationMs > 0 ? effectiveDurationMs / nominalEnd : 1;

    for (let i = 0; i < segs.length; i += 1) {
      const seg = segs[i];
      if (!seg) {
        continue;
      }
      const start = seg.startMs * scale;
      const end = seg.endMs * scale;
      const isLast = i === segs.length - 1;
      if (currentTimeMs >= start && (currentTimeMs < end || isLast)) {
        return seg.id;
      }
    }
    return segs[0]?.id ?? null;
  }, [briefing.audioDurationMs, briefing.segments, currentTimeMs, effectiveDurationMs, isPlaying]);

  useEffect(() => {
    if (!activeSegmentId || !isPlaying) {
      return;
    }
    const node = segmentRefs.current.get(activeSegmentId);
    if (node) {
      node.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    }
  }, [activeSegmentId, isPlaying]);

  const notifyListenedOnce = () => {
    if (listenedNotifiedRef.current === briefing.id) {
      return;
    }
    listenedNotifiedRef.current = briefing.id;
    onListenedRef.current?.(briefing);
  };

  const handleTogglePlay = async () => {
    const el = audioRef.current;
    if (!el || !audioUrl) {
      return;
    }
    if (isPlaying) {
      el.pause();
      setIsPlaying(false);
    } else {
      try {
        el.playbackRate = playbackRate;
        await el.play();
        setIsPlaying(true);
      } catch (err) {
        setAudioError(err instanceof Error ? err.message : 'Playback blocked.');
      }
    }
  };

  const handleToggleSpeed = () => {
    setPlaybackRate(prev => (prev === 1.0 ? 0.85 : 1.0));
  };

  const handleSeek = (e: MouseEvent<HTMLDivElement>) => {
    const el = audioRef.current;
    if (!el || !audioUrl || effectiveDurationMs <= 0) {
      return;
    }
    const rect = e.currentTarget.getBoundingClientRect();
    const frac = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const targetSec = (frac * effectiveDurationMs) / 1000;
    el.currentTime = targetSec;
    setCurrentTimeMs(targetSec * 1000);
  };

  const handleDiscuss = () => {
    if (audioRef.current && !audioRef.current.paused) {
      audioRef.current.pause();
      setIsPlaying(false);
    }
    notifyListenedOnce();
    onDiscuss(briefing);
  };

  const handleClickPhrase = (
    segment: BriefingSegment,
    phraseIndex: number,
    phrase: PhraseSegment,
  ) => {
    setActivePhrase(prev => {
      if (prev && prev.segmentId === segment.id && prev.phraseIndex === phraseIndex) {
        return null;
      }
      if (phrase.translation.trim().length > 0) {
        onPhraseHoldRef.current?.(segment, phrase);
      }
      return {
        segmentId: segment.id,
        phraseIndex,
        phrase,
        segmentTranslation: segment.translation,
      };
    });
  };

  const progressPct =
    effectiveDurationMs > 0
      ? Math.max(0, Math.min(100, (currentTimeMs / effectiveDurationMs) * 100))
      : 0;

  return (
    <>
      <div className={`briefing-card ${isCollapsed ? 'collapsed' : ''}`}>
        <div
          className="briefing-header clickable"
          onClick={() => setIsCollapsed(prev => !prev)}
        >
          <div className="briefing-title-wrap">
            <span className="cefr-sticker">{briefing.targetCefr}</span>
            <span className="briefing-title" title={briefing.title}>
              {briefing.title}
            </span>
          </div>
          <button
            type="button"
            className="collapse-btn"
            onClick={e => {
              e.stopPropagation();
              setIsCollapsed(prev => !prev);
            }}
            aria-expanded={!isCollapsed}
            title={isCollapsed ? 'Expand story' : 'Collapse story'}
          >
            <span>{isCollapsed ? 'Expand' : 'Collapse'}</span>
            <ChevronIcon size={13} direction={isCollapsed ? 'down' : 'up'} />
          </button>
        </div>

        {briefing.hasAudio && audioUrl ? (
          <audio
            ref={audioRef}
            src={audioUrl}
            preload="metadata"
            onLoadedMetadata={e => {
              const dur = e.currentTarget.duration;
              if (Number.isFinite(dur) && dur > 0) {
                setDurationMs(Math.round(dur * 1000));
              }
              e.currentTarget.playbackRate = playbackRate;
            }}
            onTimeUpdate={e => {
              const curMs = Math.round(e.currentTarget.currentTime * 1000);
              setCurrentTimeMs(curMs);
              if (effectiveDurationMs > 0 && curMs >= effectiveDurationMs * 0.8) {
                notifyListenedOnce();
              }
            }}
            onPlay={() => setIsPlaying(true)}
            onPause={() => setIsPlaying(false)}
            onEnded={() => {
              setIsPlaying(false);
              notifyListenedOnce();
            }}
          />
        ) : null}

        {!isCollapsed ? (
          <>
            <div className="briefing-player">
              {briefing.hasAudio && !audioError ? (
                <>
                  <button
                    type="button"
                    className="briefing-play-btn"
                    disabled={audioLoading || !audioUrl}
                    onClick={() => void handleTogglePlay()}
                    title={isPlaying ? 'Pause' : 'Play'}
                    aria-label={isPlaying ? 'Pause story' : 'Play story'}
                  >
                    {audioLoading ? (
                      <LoadingDotsIcon size={15} />
                    ) : isPlaying ? (
                      <PauseIcon size={14} />
                    ) : (
                      <PlayIcon size={14} />
                    )}
                  </button>
                  <button
                    type="button"
                    className={`briefing-speed-btn ${playbackRate < 1 ? 'slow' : ''}`}
                    onClick={handleToggleSpeed}
                    title="Toggle playback speed"
                  >
                    {playbackRate === 0.85 ? '0.85x' : '1.0x'}
                  </button>
                  <div className="briefing-scrubber-col">
                    <div
                      className="briefing-scrubber"
                      onClick={handleSeek}
                      role="slider"
                      aria-label="Briefing progress"
                      aria-valuemin={0}
                      aria-valuemax={Math.round(effectiveDurationMs / 1000)}
                      aria-valuenow={Math.round(currentTimeMs / 1000)}
                    >
                      <div
                        className="briefing-scrubber-fill"
                        style={{ width: `${progressPct}%` }}
                      />
                    </div>
                    <div className="briefing-time-row">
                      <span>{formatClock(currentTimeMs)}</span>
                      <span>{formatClock(effectiveDurationMs)}</span>
                    </div>
                  </div>
                </>
              ) : (
                <div className="briefing-no-audio">
                  {audioError
                    ? 'Audio unavailable — read along below'
                    : 'Transcript-only story · click any phrase'}
                </div>
              )}

              <button
                type="button"
                className="briefing-discuss-btn"
                onClick={handleDiscuss}
              >
                Talk about it
              </button>
            </div>

            <div className="briefing-transcript">
              {briefing.segments.map(seg => {
                const isActiveSeg = activeSegmentId === seg.id;
                const phrases: PhraseSegment[] =
                  seg.phrases && seg.phrases.length > 0
                    ? seg.phrases
                    : [{ text: seg.text, translation: seg.translation }];

                return (
                  <div
                    key={seg.id}
                    ref={el => {
                      if (el) {
                        segmentRefs.current.set(seg.id, el);
                      } else {
                        segmentRefs.current.delete(seg.id);
                      }
                    }}
                    className={`briefing-segment ${isActiveSeg ? 'active' : ''}`}
                  >
                    {phrases.map((phrase, idx) => {
                      const isSelected =
                        activePhrase?.segmentId === seg.id && activePhrase.phraseIndex === idx;
                      if (!phrase.translation.trim()) {
                        return <span key={`${seg.id}-${idx}`}>{phrase.text}</span>;
                      }
                      return (
                        <span
                          key={`${seg.id}-${idx}`}
                          role="button"
                          tabIndex={0}
                          className={`phrase-span ${isSelected ? 'active' : ''}`}
                          onClick={e => {
                            e.stopPropagation();
                            handleClickPhrase(seg, idx, phrase);
                          }}
                          onKeyDown={e => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              e.stopPropagation();
                              handleClickPhrase(seg, idx, phrase);
                            }
                          }}
                        >
                          {phrase.text}
                        </span>
                      );
                    })}
                  </div>
                );
              })}
            </div>
          </>
        ) : null}
      </div>

      {activePhrase ? (() => {
        const phraseSpeakKey = `briefing-phrase:${briefing.id}:${activePhrase.segmentId}:${activePhrase.phraseIndex}`;
        const phraseSpeakText = activePhrase.phrase.text.trim();
        const isSpeakingPhrase = speakingMessageId === phraseSpeakKey;
        const isLoadingPhrase = loadingAudioMessageId === phraseSpeakKey;
        return (
          <div
            className="phrase-popover"
            ref={popoverRef}
            role="dialog"
            aria-label="Story phrase translation"
          >
            <div className="phrase-popover-head">
              <div className="phrase-popover-orig-wrap">
                {onSpeakPhrase && phraseSpeakText ? (
                  <button
                    type="button"
                    className={`phrase-popover-speak ${isSpeakingPhrase ? 'playing' : ''}`}
                    disabled={isLoadingPhrase}
                    onClick={() => {
                      if (audioRef.current && !audioRef.current.paused) {
                        audioRef.current.pause();
                        setIsPlaying(false);
                      }
                      onSpeakPhrase(phraseSpeakKey, phraseSpeakText, briefing.language);
                    }}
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
                <div className="phrase-popover-orig">{phraseSpeakText}</div>
              </div>
              <div className="phrase-popover-actions">
                {onPhraseHold && activePhrase.phrase.translation.trim().length > 0 ? (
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
            <div className="phrase-popover-trans">{activePhrase.phrase.translation}</div>
            {activePhrase.phrase.literal ? (
              <div className="phrase-popover-literal">{activePhrase.phrase.literal}</div>
            ) : null}
            {activePhrase.segmentTranslation &&
            activePhrase.segmentTranslation.trim() !== activePhrase.phrase.translation.trim() ? (
              <div className="phrase-popover-full">{activePhrase.segmentTranslation}</div>
            ) : null}
          </div>
        );
      })() : null}
    </>
  );
}
