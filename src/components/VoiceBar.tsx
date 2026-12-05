import React, { useState } from 'react';
import { Pressable, StyleSheet, Text, TextInput, View } from 'react-native';
import { fonts, theme } from '../theme';
import type { ConnectionState, SessionMode, VoiceInputMode } from '../types';

interface VoiceBarProps {
  connectionState: ConnectionState;
  sessionMode: SessionMode;
  isMuted: boolean;
  micLevel: number;
  speakerLevel: number;
  isAssistantSpeaking: boolean;
  isAskingAmbient?: boolean;
  voiceInputMode?: VoiceInputMode;
  isPttPressed?: boolean;
  onPttStart?: () => void;
  onPttStop?: () => void;
  onToggleTalk: () => void;
  onToggleAmbient: () => void;
  onToggleMute: () => void;
  onSendText: (text: string) => void;
}

const BARS = [
  { weight: 0.5, color: theme.coral },
  { weight: 0.85, color: theme.sun },
  { weight: 1.0, color: theme.mint },
  { weight: 0.8, color: theme.cobalt },
  { weight: 0.5, color: theme.blush },
] as const;

export function VoiceBar({
  connectionState,
  sessionMode,
  isMuted,
  micLevel,
  speakerLevel,
  isAssistantSpeaking,
  isAskingAmbient = false,
  voiceInputMode = 'vad',
  isPttPressed = false,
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

  const handleSubmit = () => {
    const trimmed = draft.trim();
    if (!trimmed) {
      return;
    }
    if (!isConnected && !isAmbient) {
      return;
    }
    onSendText(trimmed);
    setDraft('');
  };

  if (isAmbient) {
    return (
      <View style={styles.outer}>
        <View style={[styles.liveDock, styles.ambientDock]}>
          <View style={styles.meter}>
            {BARS.map((bar, idx) => (
              <View
                key={idx}
                style={[
                  styles.bar,
                  {
                    height: Math.max(6, Math.round(6 + micLevel * bar.weight * 20)),
                    backgroundColor: theme.mint,
                  },
                ]}
              />
            ))}
          </View>

          <TextInput
            value={draft}
            onChangeText={setDraft}
            onSubmitEditing={handleSubmit}
            placeholder={
              isAskingAmbient ? 'Checking what we heard…' : 'Ask about what you’re hearing…'
            }
            placeholderTextColor={theme.inkMuted}
            returnKeyType="send"
            style={styles.input}
          />

          <Pressable
            onPress={onToggleAmbient}
            style={({ pressed }) => [styles.endButton, pressed && styles.chipPressed]}
          >
            <Text style={styles.endText}>Stop</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (voiceInputMode === 'ptt') {
    return (
      <View style={styles.outer}>
        <View style={styles.idleRow}>
          <Pressable
            disabled={isConnecting}
            onPressIn={() => {
              if (isConnected) {
                onPttStart?.();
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
              styles.talkButton,
              (pressed || isPttPressed) && styles.buttonPressed,
              isConnecting && styles.talkConnecting,
              isPttPressed && styles.talkPttActive,
            ]}
          >
            <View style={[styles.talkBadge, isPttPressed && styles.talkBadgeLive]} />
            <Text style={[styles.talkText, isPttPressed && styles.talkTextDark]}>
              {isConnecting
                ? 'Connecting…'
                : isConnected
                  ? isPttPressed
                    ? 'Release to Send'
                    : isAssistantSpeaking
                      ? 'Hold to Interrupt'
                      : 'Hold to Talk'
                  : 'Reconnect'}
            </Text>
          </Pressable>

          <Pressable
            disabled={isConnecting}
            onPress={onToggleAmbient}
            style={({ pressed }) => [styles.listenButton, pressed && styles.buttonPressed]}
          >
            <View style={styles.listenBadge} />
            <Text style={styles.listenText}>Listen</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  if (!isConnected) {
    return (
      <View style={styles.outer}>
        <View style={styles.idleRow}>
          <Pressable
            disabled={isConnecting}
            onPress={onToggleTalk}
            style={({ pressed }) => [
              styles.talkButton,
              pressed && styles.buttonPressed,
              isConnecting && styles.talkConnecting,
            ]}
          >
            <View style={styles.talkBadge} />
            <Text style={styles.talkText}>
              {isConnecting ? 'Connecting…' : 'Start Talking'}
            </Text>
          </Pressable>

          <Pressable
            disabled={isConnecting}
            onPress={onToggleAmbient}
            style={({ pressed }) => [styles.listenButton, pressed && styles.buttonPressed]}
          >
            <View style={styles.listenBadge} />
            <Text style={styles.listenText}>Listen</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.outer}>
      <View style={styles.liveDock}>
        <View style={styles.meter}>
          {BARS.map((bar, idx) => (
            <View
              key={idx}
              style={[
                styles.bar,
                {
                  height: Math.max(6, Math.round(6 + activeLevel * bar.weight * 20)),
                  backgroundColor: bar.color,
                },
              ]}
            />
          ))}
        </View>

        <TextInput
          value={draft}
          onChangeText={setDraft}
          onSubmitEditing={handleSubmit}
          placeholder={isAssistantSpeaking ? 'Speaking…' : 'Listening… or type here'}
          placeholderTextColor={theme.inkMuted}
          returnKeyType="send"
          style={styles.input}
        />

        <Pressable
          onPress={onToggleMute}
          style={({ pressed }) => [
            styles.chipButton,
            isMuted && styles.mutedChip,
            pressed && styles.chipPressed,
          ]}
        >
          <Text style={[styles.chipText, isMuted && styles.mutedChipText]}>
            {isMuted ? 'Unmute' : 'Mute'}
          </Text>
        </Pressable>

        <Pressable
          onPress={onToggleTalk}
          style={({ pressed }) => [styles.endButton, pressed && styles.chipPressed]}
        >
          <Text style={styles.endText}>End</Text>
        </Pressable>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    paddingHorizontal: 20,
    paddingTop: 10,
    paddingBottom: 18,
    alignItems: 'center',
  },
  idleRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 10,
  },
  talkButton: {
    height: 52,
    paddingHorizontal: 26,
    borderRadius: 999,
    backgroundColor: theme.coral,
    borderWidth: 2.5,
    borderBottomWidth: 5,
    borderColor: theme.ink,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 9,
  },
  listenButton: {
    height: 52,
    paddingHorizontal: 22,
    borderRadius: 999,
    backgroundColor: theme.mintSoft,
    borderWidth: 2.5,
    borderBottomWidth: 5,
    borderColor: theme.ink,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 8,
  },
  buttonPressed: {
    borderBottomWidth: 2.5,
    transform: [{ translateY: 2 }],
  },
  talkConnecting: {
    backgroundColor: theme.sun,
  },
  talkPttActive: {
    backgroundColor: theme.mint,
  },
  talkBadgeLive: {
    backgroundColor: theme.coral,
  },
  talkTextDark: {
    color: theme.ink,
  },
  talkBadge: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: theme.sun,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  listenBadge: {
    width: 10,
    height: 10,
    borderRadius: 5,
    backgroundColor: theme.mint,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  talkText: {
    fontFamily: fonts.display,
    fontSize: 15,
    fontWeight: '800',
    color: '#FFFFFF',
    letterSpacing: -0.2,
  },
  listenText: {
    fontFamily: fonts.display,
    fontSize: 15,
    fontWeight: '800',
    color: theme.ink,
    letterSpacing: -0.2,
  },
  liveDock: {
    width: '100%',
    maxWidth: 660,
    minHeight: 56,
    borderRadius: 999,
    backgroundColor: theme.surface,
    borderWidth: 2.5,
    borderBottomWidth: 5,
    borderColor: theme.ink,
    paddingHorizontal: 10,
    paddingVertical: 6,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  ambientDock: {
    backgroundColor: theme.mintSoft,
  },
  meter: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 3.5,
    paddingLeft: 8,
    paddingRight: 2,
    height: 28,
  },
  bar: {
    width: 4,
    borderRadius: 3,
    borderWidth: 1,
    borderColor: theme.ink,
  },
  input: {
    flex: 1,
    height: 38,
    paddingHorizontal: 8,
    fontFamily: fonts.body,
    fontSize: 14,
    fontWeight: '500',
    color: theme.ink,
  },
  chipButton: {
    height: 36,
    paddingHorizontal: 14,
    borderRadius: 999,
    backgroundColor: theme.surfaceTint,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  chipPressed: {
    borderBottomWidth: 2,
    transform: [{ translateY: 1.5 }],
  },
  chipText: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '700',
    color: theme.ink,
  },
  mutedChip: {
    backgroundColor: theme.sun,
  },
  mutedChipText: {
    color: theme.ink,
  },
  endButton: {
    height: 36,
    paddingHorizontal: 16,
    borderRadius: 999,
    backgroundColor: theme.dangerSoft,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  endText: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '800',
    color: theme.danger,
  },
});
