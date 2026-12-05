import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { fonts, theme } from '../theme';
import type { ConnectionState, SessionMode, VoiceInputMode } from '../types';
import { HeadphonesIcon, LoadingDotsIcon, MicIcon, MicOffIcon } from './Icons';

interface VoiceBarProps {
  connectionState: ConnectionState;
  sessionMode: SessionMode;
  hasCredentials?: boolean;
  isMuted: boolean;
  micLevel: number;
  speakerLevel: number;
  isAssistantSpeaking: boolean;
  isAskingAmbient?: boolean;
  hasAmbientHistory?: boolean;
  voiceInputMode?: VoiceInputMode;
  isPttPressed?: boolean;
  canGenerateStory?: boolean;
  hasActiveBriefing?: boolean;
  isGeneratingBriefing?: boolean;
  onGenerateBriefing?: () => void;
  onPttStart?: () => void;
  onPttStop?: () => void;
  onToggleTalk: () => void;
  onToggleAmbient: () => void;
  onToggleMute: () => void;
  onSendText: (text: string) => void;
}

const BARS = [
  { weight: 0.35, color: theme.coral },
  { weight: 0.7, color: theme.sun },
  { weight: 1.0, color: theme.mint },
  { weight: 0.75, color: theme.cobalt },
  { weight: 0.4, color: theme.blush },
] as const;

export function VoiceBar({
  connectionState,
  sessionMode,
  hasCredentials = true,
  isMuted,
  micLevel,
  speakerLevel,
  isAssistantSpeaking,
  isAskingAmbient = false,
  hasAmbientHistory = false,
  voiceInputMode = 'ptt',
  isPttPressed = false,
  canGenerateStory = false,
  hasActiveBriefing = false,
  isGeneratingBriefing = false,
  onGenerateBriefing,
  onPttStart,
  onPttStop,
  onToggleTalk,
  onToggleAmbient,
  onToggleMute,
  onSendText,
}: VoiceBarProps) {
  const [draft, setDraft] = useState('');
  const isConnected = connectionState === 'connected';
  const isConnecting = connectionState === 'connecting';
  const isAmbient = sessionMode === 'ambient';

  const activeLevel = isAssistantSpeaking ? speakerLevel : isMuted ? 0 : micLevel;
  const showMeterStrip = isConnected || isConnecting || isAmbient;
  const showAmbientAskRow = isAmbient || hasAmbientHistory;

  const meterLabel = isAmbient
    ? 'Ambient listening (silent mode · 1h auto-reset)'
    : isConnecting
      ? 'Connecting tutor…'
      : isAssistantSpeaking
        ? 'Tutor speaking…'
        : voiceInputMode === 'ptt'
          ? isPttPressed
            ? 'Listening… release to send'
            : 'Ready · Hold to Talk'
          : isMuted
            ? 'Mic muted'
            : 'Listening…';

  const handleSubmit = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      return;
    }
    if (!isConnected && !showAmbientAskRow) {
      return;
    }
    onSendText(trimmed);
    setDraft('');
  };

  return (
    <View style={styles.outer}>
      {showAmbientAskRow ? (
        <View style={styles.askRow}>
          <TextInput
            value={draft}
            onChangeText={setDraft}
            onSubmitEditing={handleSubmit}
            placeholder={
              isAskingAmbient
                ? 'Checking what we heard…'
                : isAmbient
                  ? 'Ask about what’s playing…'
                  : 'Ask about overheard TV show…'
            }
            placeholderTextColor={theme.inkMuted}
            returnKeyType="send"
            style={styles.askInput}
          />
          <Pressable
            disabled={!draft.trim() || isAskingAmbient}
            onPress={handleSubmit}
            style={({ pressed }) => [
              styles.askBtn,
              (!draft.trim() || isAskingAmbient) && styles.btnDisabled,
              pressed && styles.buttonPressed,
            ]}
          >
            <Text style={styles.askBtnText}>{isAskingAmbient ? '…' : 'Ask'}</Text>
          </Pressable>
        </View>
      ) : null}

      {showMeterStrip ? (
        <View style={styles.meterStrip}>
          <Text numberOfLines={1} style={styles.meterLabel}>
            {meterLabel}
          </Text>
          <View style={styles.meterBars}>
            {BARS.map((bar, idx) => (
              <View
                key={idx}
                style={[
                  styles.bar,
                  {
                    height: Math.max(4, Math.round(4 + activeLevel * 12 * bar.weight)),
                    backgroundColor: isAmbient ? theme.mint : bar.color,
                  },
                ]}
              />
            ))}
          </View>
        </View>
      ) : null}

      <View style={styles.controlsRow}>
        {voiceInputMode === 'ptt' && !isAmbient ? (
          <Pressable
            disabled={isConnecting}
            onPressIn={() => {
              if (onPttStart) {
                onPttStart();
              } else {
                onToggleTalk();
              }
            }}
            onPressOut={() => {
              if (isPttPressed) {
                onPttStop?.();
              }
            }}
            style={({ pressed }) => [
              styles.primaryBtn,
              isConnected && !isPttPressed && styles.primaryPttReady,
              isPttPressed && styles.primaryPttActive,
              isConnecting && styles.primaryConnecting,
              (pressed || isPttPressed) && styles.buttonPressed,
            ]}
          >
            <View style={[styles.primaryDot, isPttPressed && styles.primaryDotLive]} />
            <Text style={[styles.primaryText, isPttPressed && styles.primaryTextDark]}>
              {isConnecting
                ? 'Connecting…'
                : isConnected
                  ? isPttPressed
                    ? 'Release to Send'
                    : 'Hold to Talk'
                  : hasCredentials
                    ? 'Hold to Talk'
                    : 'Sign In to Talk'}
            </Text>
          </Pressable>
        ) : (
          <Pressable
            disabled={isConnecting}
            onPress={onToggleTalk}
            style={({ pressed }) => [
              styles.primaryBtn,
              isConnected && styles.primaryLive,
              isConnecting && styles.primaryConnecting,
              pressed && styles.buttonPressed,
            ]}
          >
            <View style={[styles.primaryDot, isConnected && styles.primaryDotLive]} />
            <Text style={[styles.primaryText, isConnected && styles.primaryTextDark]}>
              {isConnected ? 'Stop Talking' : isConnecting ? 'Connecting…' : 'Start Talking'}
            </Text>
          </Pressable>
        )}

        {canGenerateStory && onGenerateBriefing ? (
          <Pressable
            disabled={isGeneratingBriefing}
            onPress={onGenerateBriefing}
            style={({ pressed }) => [
              styles.storyBtn,
              hasActiveBriefing && styles.storyBtnActive,
              isGeneratingBriefing && styles.btnDisabled,
              pressed && styles.buttonPressed,
            ]}
          >
            {isGeneratingBriefing ? (
              <LoadingDotsIcon size={14} color={theme.ink} />
            ) : (
              <>
                <HeadphonesIcon size={14} color={theme.ink} />
                <Text style={styles.storyBtnText}>Story</Text>
              </>
            )}
          </Pressable>
        ) : null}

        {voiceInputMode === 'vad' && isConnected ? (
          <Pressable
            onPress={onToggleMute}
            style={({ pressed }) => [
              styles.muteBtn,
              isMuted && styles.muteBtnActive,
              pressed && styles.buttonPressed,
            ]}
          >
            {isMuted ? (
              <MicOffIcon size={16} color={theme.danger} />
            ) : (
              <MicIcon size={16} color={theme.ink} />
            )}
          </Pressable>
        ) : (
          <Pressable
            disabled={isConnecting}
            onPress={onToggleAmbient}
            style={({ pressed }) => [
              styles.secondaryBtn,
              isAmbient && styles.secondaryBtnActive,
              pressed && styles.buttonPressed,
            ]}
          >
            <Text style={styles.secondaryText}>{isAmbient ? 'Stop Listen' : 'Listen'}</Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    paddingHorizontal: 14,
    paddingTop: 9,
    paddingBottom: 14,
    backgroundColor: theme.surface,
    borderTopWidth: 2,
    borderTopColor: theme.ink,
    gap: 8,
  },
  askRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  askInput: {
    flex: 1,
    borderRadius: 12,
    borderWidth: 2,
    borderColor: theme.ink,
    backgroundColor: theme.bg,
    paddingHorizontal: 12,
    paddingVertical: 8,
    fontFamily: fonts.body,
    fontSize: 13.5,
    color: theme.ink,
  },
  askBtn: {
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: theme.sun,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
  },
  askBtnText: {
    fontFamily: fonts.display,
    fontSize: 13,
    fontWeight: '800',
    color: theme.ink,
  },
  meterStrip: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 2,
  },
  meterLabel: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '700',
    color: theme.inkSoft,
    flex: 1,
    marginRight: 8,
  },
  meterBars: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3,
    height: 16,
  },
  bar: {
    width: 4,
    borderRadius: 999,
  },
  controlsRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  primaryBtn: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
    paddingVertical: 13,
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: theme.coral,
    borderWidth: 2.5,
    borderBottomWidth: 4.5,
    borderColor: theme.ink,
  },
  primaryPttReady: {
    backgroundColor: theme.coral,
  },
  primaryPttActive: {
    backgroundColor: theme.mint,
  },
  primaryLive: {
    backgroundColor: theme.sun,
  },
  primaryConnecting: {
    backgroundColor: theme.sun,
  },
  primaryDot: {
    width: 8,
    height: 8,
    borderRadius: 999,
    backgroundColor: theme.sun,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  primaryDotLive: {
    backgroundColor: theme.coral,
  },
  primaryText: {
    fontFamily: fonts.display,
    fontSize: 15,
    fontWeight: '800',
    color: '#FFFFFF',
    letterSpacing: -0.2,
  },
  primaryTextDark: {
    color: theme.ink,
  },
  storyBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 5,
    paddingVertical: 13,
    paddingHorizontal: 13,
    borderRadius: 999,
    backgroundColor: theme.cobaltSoft,
    borderWidth: 2.5,
    borderBottomWidth: 4.5,
    borderColor: theme.ink,
  },
  storyBtnActive: {
    backgroundColor: theme.sun,
  },
  storyBtnText: {
    fontFamily: fonts.display,
    fontSize: 13.5,
    fontWeight: '800',
    color: theme.ink,
  },
  secondaryBtn: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 13,
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: theme.mintSoft,
    borderWidth: 2.5,
    borderBottomWidth: 4.5,
    borderColor: theme.ink,
  },
  secondaryBtnActive: {
    backgroundColor: theme.mint,
  },
  secondaryText: {
    fontFamily: fonts.display,
    fontSize: 13.5,
    fontWeight: '800',
    color: theme.ink,
  },
  muteBtn: {
    width: 48,
    height: 48,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: 999,
    backgroundColor: theme.surfaceTint,
    borderWidth: 2.5,
    borderBottomWidth: 4.5,
    borderColor: theme.ink,
  },
  muteBtnActive: {
    backgroundColor: theme.dangerSoft,
  },
  buttonPressed: {
    transform: [{ translateY: 1.5 }],
  },
  btnDisabled: {
    opacity: 0.55,
  },
});
