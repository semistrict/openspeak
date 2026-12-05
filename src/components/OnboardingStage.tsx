import React, { useState } from 'react';
import {
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import type { CefrLevel } from '@openspeak/core';
import { fonts, theme } from '../theme';
import { VoiceBuddy, type BuddyMood } from './VoiceBuddy';

interface LanguageOption {
  value: string;
  native: string;
  label: string;
}

const LANGUAGES: readonly LanguageOption[] = [
  { value: 'Spanish', native: 'Español', label: 'Spanish' },
  { value: 'Japanese', native: '日本語', label: 'Japanese' },
  { value: 'French', native: 'Français', label: 'French' },
  { value: 'German', native: 'Deutsch', label: 'German' },
  { value: 'Italian', native: 'Italiano', label: 'Italian' },
  { value: 'Korean', native: '한국어', label: 'Korean' },
  { value: 'Portuguese', native: 'Português', label: 'Portuguese' },
  { value: 'Chinese', native: '中文', label: 'Chinese' },
];

interface LevelOption {
  cefr: CefrLevel;
  title: string;
  sub: string;
}

const LEVELS: readonly LevelOption[] = [
  { cefr: 'A0', title: 'Brand new', sub: 'Start from zero' },
  { cefr: 'A2', title: 'Some basics', sub: 'Simple chats' },
  { cefr: 'B2', title: 'Conversational', sub: 'Natural flow' },
];

interface OnboardingStageProps {
  buddyMood: BuddyMood;
  activeLevel: number;
  busy?: boolean;
  onComplete: (language: string, cefr: CefrLevel) => void;
}

export function OnboardingStage({
  buddyMood,
  activeLevel,
  busy = false,
  onComplete,
}: OnboardingStageProps) {
  const [selectedLang, setSelectedLang] = useState<string>('Spanish');
  const [customLang, setCustomLang] = useState<string>('');
  const [selectedCefr, setSelectedCefr] = useState<CefrLevel>('A2');

  const effectiveLanguage = customLang.trim() || selectedLang;
  const matchedOption = LANGUAGES.find(
    l => l.value.toLowerCase() === effectiveLanguage.toLowerCase(),
  );
  const ctaLabel = matchedOption ? matchedOption.native : effectiveLanguage;

  const handleStart = () => {
    const clean = effectiveLanguage.trim();
    if (!clean || busy) {
      return;
    }
    onComplete(clean, selectedCefr);
  };

  return (
    <ScrollView
      style={styles.scroll}
      contentContainerStyle={styles.content}
      keyboardShouldPersistTaps="handled"
    >
      <View style={styles.stage}>
        <View style={styles.hero}>
          <VoiceBuddy mood={buddyMood} level={activeLevel} size={74} />
          <Text style={styles.title}>What language shall we speak?</Text>
          <Text style={styles.sub}>
            Pick a language and level — your tutor will greet you live right away.
          </Text>
        </View>

        <View style={styles.langGrid}>
          {LANGUAGES.map(lang => {
            const isSelected = !customLang.trim() && selectedLang === lang.value;
            return (
              <Pressable
                key={lang.value}
                onPress={() => {
                  setCustomLang('');
                  setSelectedLang(lang.value);
                }}
                style={({ pressed }) => [
                  styles.langCard,
                  isSelected && styles.langCardActive,
                  pressed && styles.pressed,
                ]}
              >
                <Text style={styles.langNative}>{lang.native}</Text>
                <Text style={styles.langLabel}>{lang.label}</Text>
              </Pressable>
            );
          })}
        </View>

        <TextInput
          value={customLang}
          onChangeText={setCustomLang}
          placeholder="Or type any other language (Arabic, Thai, Dutch…)"
          placeholderTextColor={theme.inkMuted}
          returnKeyType="done"
          onSubmitEditing={handleStart}
          style={styles.customInput}
        />

        <View style={styles.levelSection}>
          <Text style={styles.sectionLabel}>YOUR LEVEL</Text>
          <View style={styles.levelRow}>
            {LEVELS.map(lvl => {
              const isSelected = selectedCefr === lvl.cefr;
              return (
                <Pressable
                  key={lvl.cefr}
                  onPress={() => setSelectedCefr(lvl.cefr)}
                  style={({ pressed }) => [
                    styles.levelPill,
                    isSelected && styles.levelPillActive,
                    pressed && styles.pressed,
                  ]}
                >
                  <Text style={styles.levelTitle}>{lvl.title}</Text>
                  <Text style={styles.levelSub}>{lvl.sub}</Text>
                </Pressable>
              );
            })}
          </View>
        </View>

        <Pressable
          disabled={!effectiveLanguage.trim() || busy}
          onPress={handleStart}
          style={({ pressed }) => [
            styles.startBtn,
            (!effectiveLanguage.trim() || busy) && styles.startBtnDisabled,
            pressed && styles.pressed,
          ]}
        >
          <Text style={styles.startBtnText}>
            {busy ? 'Connecting tutor…' : `Start speaking ${ctaLabel}`}
          </Text>
        </Pressable>
      </View>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  scroll: {
    flex: 1,
  },
  content: {
    flexGrow: 1,
    justifyContent: 'center',
    paddingHorizontal: 18,
    paddingVertical: 20,
    alignItems: 'center',
  },
  stage: {
    width: '100%',
    maxWidth: 420,
    gap: 14,
  },
  hero: {
    alignItems: 'center',
    gap: 6,
  },
  title: {
    fontFamily: fonts.display,
    fontSize: 22,
    fontWeight: '800',
    color: theme.ink,
    textAlign: 'center',
    letterSpacing: -0.4,
    marginTop: 4,
  },
  sub: {
    fontFamily: fonts.body,
    fontSize: 13.5,
    color: theme.inkSoft,
    textAlign: 'center',
    lineHeight: 19,
    maxWidth: 320,
  },
  langGrid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 8,
  },
  langCard: {
    width: '48.5%',
    paddingVertical: 11,
    paddingHorizontal: 12,
    borderRadius: 16,
    backgroundColor: theme.surface,
    borderWidth: 2,
    borderBottomWidth: 4,
    borderColor: theme.ink,
    alignItems: 'center',
    gap: 2,
  },
  langCardActive: {
    backgroundColor: theme.sun,
  },
  langNative: {
    fontFamily: fonts.display,
    fontSize: 15,
    fontWeight: '800',
    color: theme.ink,
  },
  langLabel: {
    fontFamily: fonts.body,
    fontSize: 11.5,
    fontWeight: '600',
    color: theme.inkSoft,
  },
  customInput: {
    borderRadius: 14,
    borderWidth: 2,
    borderColor: theme.ink,
    backgroundColor: theme.surface,
    paddingHorizontal: 13,
    paddingVertical: 10,
    fontFamily: fonts.body,
    fontSize: 13.5,
    color: theme.ink,
  },
  levelSection: {
    gap: 7,
  },
  sectionLabel: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.7,
    color: theme.inkMuted,
  },
  levelRow: {
    flexDirection: 'row',
    gap: 8,
  },
  levelPill: {
    flex: 1,
    paddingVertical: 10,
    paddingHorizontal: 8,
    borderRadius: 14,
    backgroundColor: theme.surface,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
    alignItems: 'center',
    gap: 2,
  },
  levelPillActive: {
    backgroundColor: theme.cobaltSoft,
  },
  levelTitle: {
    fontFamily: fonts.display,
    fontSize: 12.5,
    fontWeight: '800',
    color: theme.ink,
    textAlign: 'center',
  },
  levelSub: {
    fontFamily: fonts.body,
    fontSize: 10.5,
    color: theme.inkSoft,
    textAlign: 'center',
  },
  startBtn: {
    marginTop: 4,
    paddingVertical: 15,
    paddingHorizontal: 20,
    borderRadius: 999,
    backgroundColor: theme.coral,
    borderWidth: 2.5,
    borderBottomWidth: 5,
    borderColor: theme.ink,
    alignItems: 'center',
  },
  startBtnDisabled: {
    opacity: 0.55,
  },
  startBtnText: {
    fontFamily: fonts.display,
    fontSize: 16,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  pressed: {
    transform: [{ translateY: 1.5 }],
  },
});
