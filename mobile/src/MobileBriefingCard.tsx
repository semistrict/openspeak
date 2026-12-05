import { setAudioModeAsync, useAudioPlayer, useAudioPlayerStatus } from 'expo-audio';
import { File, Paths } from 'expo-file-system';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BriefingCard } from '../../src/components/BriefingCard';
import type { ModelEnvConfig } from '../../src/config/env';
import { fetchBriefingAudioArrayBuffer } from '../../src/sync/doClient';
import type { ListeningBriefing, PhraseSegment } from '../../src/types';

export interface MobileBriefingCardProps {
  briefing: ListeningBriefing;
  config: ModelEnvConfig;
  apiKey: string;
  onListened?: (briefing: ListeningBriefing) => void;
  speakingMessageId?: string | null;
  loadingAudioMessageId?: string | null;
  onSpeakPhrase?: (key: string, text: string, language: string) => void;
  onPhraseHold?: (segmentText: string, phrase: PhraseSegment) => void;
  onDiscuss: (briefing: ListeningBriefing) => void;
}

function getBriefingCacheFile(briefingId: string, ext: 'wav' | 'mp3'): File {
  const safeId = briefingId.replace(/[^a-zA-Z0-9_-]/g, '_');
  return new File(Paths.cache, `briefing-${safeId}.${ext}`);
}

export function MobileBriefingCard({
  briefing,
  config,
  apiKey,
  onListened,
  speakingMessageId = null,
  loadingAudioMessageId = null,
  onSpeakPhrase,
  onPhraseHold,
  onDiscuss,
}: MobileBriefingCardProps) {
  const [localUri, setLocalUri] = useState<string | null>(null);
  const [audioLoading, setAudioLoading] = useState(false);
  const [audioError, setAudioError] = useState<string | null>(null);
  const [speed, setSpeed] = useState<0.85 | 1.0>(1.0);

  const listenedNotifiedRef = useRef<string | null>(null);
  const speedRef = useRef<0.85 | 1.0>(speed);
  speedRef.current = speed;
  const onListenedRef = useRef(onListened);
  onListenedRef.current = onListened;
  const configRef = useRef(config);
  configRef.current = config;
  const listenedAtRef = useRef(briefing.listenedAt);
  listenedAtRef.current = briefing.listenedAt;

  const player = useAudioPlayer(null, { updateInterval: 150 });
  const status = useAudioPlayerStatus(player);

  // Download authenticated MP3 into Paths.cache once per briefing id (offline-ready)
  useEffect(() => {
    let cancelled = false;
    try {
      player.pause();
    } catch {
      // Ignore if player has no loaded source yet
    }
    setLocalUri(null);
    setAudioError(null);
    listenedNotifiedRef.current = listenedAtRef.current ? briefing.id : null;

    if (!briefing.hasAudio) {
      setAudioLoading(false);
      return;
    }

    const wavCache = getBriefingCacheFile(briefing.id, 'wav');
    const mp3Cache = getBriefingCacheFile(briefing.id, 'mp3');
    if (wavCache.exists && wavCache.size > 0) {
      setLocalUri(wavCache.uri);
      setAudioLoading(false);
      return;
    }
    if (mp3Cache.exists && mp3Cache.size > 0) {
      setLocalUri(mp3Cache.uri);
      setAudioLoading(false);
      return;
    }

    setAudioLoading(true);
    void (async () => {
      try {
        const { buffer, contentType } = await fetchBriefingAudioArrayBuffer(
          configRef.current,
          briefing.id,
          apiKey,
        );
        if (cancelled) {
          return;
        }
        const targetFile = contentType.includes('wav') ? wavCache : mp3Cache;
        targetFile.create({ intermediates: true, overwrite: true });
        await targetFile.write(new Uint8Array(buffer));
        if (cancelled) {
          return;
        }
        setLocalUri(targetFile.uri);
      } catch (err) {
        if (!cancelled) {
          setAudioError(
            err instanceof Error ? err.message : 'Audio unavailable — transcript is ready below.',
          );
        }
      } finally {
        if (!cancelled) {
          setAudioLoading(false);
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [apiKey, briefing.hasAudio, briefing.id, config.tokenServerUrl, player]);

  // Load cached file URI into expo-audio player
  useEffect(() => {
    if (!localUri) {
      return;
    }
    try {
      player.replace({ uri: localUri });
      player.shouldCorrectPitch = true;
      player.setPlaybackRate(speedRef.current, 'medium');
    } catch (err) {
      setAudioError(err instanceof Error ? err.message : 'Could not load briefing audio.');
    }
  }, [localUri, player]);

  // Notify once when audio finishes playing
  useEffect(() => {
    if (status.didJustFinish && listenedNotifiedRef.current !== briefing.id) {
      listenedNotifiedRef.current = briefing.id;
      onListenedRef.current?.(briefing);
    }
  }, [briefing, status.didJustFinish]);

  // Pause audio cleanly on unmount
  useEffect(() => {
    return () => {
      try {
        player.pause();
      } catch {
        // Player may already be released
      }
    };
  }, [player]);

  const handleTogglePlay = useCallback(() => {
    if (!localUri) {
      return;
    }
    if (status.playing) {
      player.pause();
      return;
    }
    void (async () => {
      try {
        await setAudioModeAsync({ allowsRecording: true, playsInSilentMode: true });
        if (
          status.didJustFinish ||
          (status.duration > 0 && status.currentTime >= status.duration - 0.15)
        ) {
          await player.seekTo(0);
        }
        player.shouldCorrectPitch = true;
        player.setPlaybackRate(speed, 'medium');
        player.play();
      } catch (err) {
        setAudioError(err instanceof Error ? err.message : 'Could not play briefing audio.');
      }
    })();
  }, [localUri, player, speed, status.currentTime, status.didJustFinish, status.duration, status.playing]);

  const handleToggleSpeed = useCallback(() => {
    setSpeed(prev => {
      const next: 0.85 | 1.0 = prev === 1.0 ? 0.85 : 1.0;
      try {
        player.shouldCorrectPitch = true;
        player.setPlaybackRate(next, 'medium');
      } catch {
        // Ignore if player not yet loaded
      }
      return next;
    });
  }, [player]);

  const handleSeekMs = useCallback(
    (positionMs: number) => {
      if (!localUri) {
        return;
      }
      void player.seekTo(Math.max(0, positionMs / 1000)).catch(() => {
        // Ignore seek failures while loading
      });
    },
    [localUri, player],
  );

  const handleDiscuss = useCallback(
    (target: ListeningBriefing) => {
      try {
        player.pause();
      } catch {
        // Ignore
      }
      onDiscuss(target);
    },
    [onDiscuss, player],
  );

  const audioPositionMs = Math.round((status.currentTime || 0) * 1000);
  const audioDurationMs =
    status.duration && status.duration > 0
      ? Math.round(status.duration * 1000)
      : briefing.audioDurationMs;

  return (
    <BriefingCard
      briefing={briefing}
      audioPlaying={status.playing}
      audioLoading={audioLoading || (Boolean(localUri) && status.isBuffering && !status.isLoaded)}
      audioError={audioError ?? status.error}
      audioPositionMs={audioPositionMs}
      audioDurationMs={audioDurationMs}
      audioSpeed={speed}
      canPlayAudio={Boolean(localUri)}
      onTogglePlay={handleTogglePlay}
      onToggleSpeed={handleToggleSpeed}
      onSeekMs={handleSeekMs}
      speakingMessageId={speakingMessageId}
      loadingAudioMessageId={loadingAudioMessageId}
      onSpeakPhrase={(key, text, lang) => {
        try {
          player.pause();
        } catch {
          // Ignore
        }
        onSpeakPhrase?.(key, text, lang);
      }}
      onPhraseHold={onPhraseHold}
      onDiscuss={handleDiscuss}
    />
  );
}
