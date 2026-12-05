import React, { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import {
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import {
  CORRECTION_STYLE_OPTIONS,
  formatConfidenceLabel,
  SELF_REPORT_CEFR_OPTIONS,
  SettingsModalController,
  SUB_SKILL_KEYS,
  type AuthUser,
  type ChatState,
  type LearnerProfilePatch,
  type ModelEnvConfig,
  type VoiceInputMode,
} from '@openspeak/core';
import { fonts, theme } from '../theme';

const SUB_SKILL_COLORS = [
  theme.coral,
  theme.sun,
  theme.cobalt,
  theme.mint,
  theme.blush,
] as const;

interface SettingsModalProps {
  config: ModelEnvConfig;
  apiKey: string;
  chat: ChatState;
  isCompressing: boolean;
  authUser?: AuthUser | null;
  authRedirectUri?: string;
  voiceInputMode?: VoiceInputMode;
  onChangeVoiceInputMode?: (mode: VoiceInputMode) => void;
  onSignedIn?: (token: string, user: AuthUser) => void;
  onSignOut?: () => void;
  onSaveApiKey: (nextApiKey: string) => void;
  onSaveProfile?: (patch: LearnerProfilePatch) => void | Promise<void>;
  onCompressNow: () => void;
  onClearChat: () => void;
  onClose: () => void;
  onPasteFromClipboard?: () => Promise<string>;
}

export function SettingsModal({
  config,
  apiKey,
  chat,
  isCompressing,
  authUser = null,
  authRedirectUri,
  voiceInputMode = 'ptt',
  onChangeVoiceInputMode,
  onSignedIn,
  onSignOut,
  onSaveApiKey,
  onSaveProfile,
  onCompressNow,
  onClearChat,
  onClose,
  onPasteFromClipboard,
}: SettingsModalProps) {
  const [draftKey, setDraftKey] = useState(apiKey);
  const [showKey, setShowKey] = useState(apiKey.trim().length === 0);
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [pasteNote, setPasteNote] = useState<string | null>(null);

  const vm = useMemo(
    () =>
      new SettingsModalController({
        config,
        chat,
        authUser,
        authRedirectUri,
        openExternalUrl: url => Linking.openURL(url),
        onSignedIn,
        onSaveProfile,
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  useEffect(() => {
    vm.syncHost({
      config,
      chat,
      authUser,
      authRedirectUri,
      openExternalUrl: url => Linking.openURL(url),
      onSignedIn,
      onSaveProfile,
    });
  }, [authRedirectUri, authUser, chat, config, onSaveProfile, onSignedIn, vm]);

  useEffect(() => () => vm.dispose(), [vm]);

  const s = useSyncExternalStore(vm.subscribe, vm.getSnapshot);
  const hasEnvKey = config.apiKey.length > 0;

  const handleSave = () => {
    Keyboard.dismiss();
    if (s.profileDirty || s.interestInput.trim()) {
      void vm.saveProfile();
    }
    onSaveApiKey(draftKey);
    onClose();
  };

  const handlePaste = async () => {
    if (!onPasteFromClipboard) {
      return;
    }
    try {
      const clip = (await onPasteFromClipboard()).trim();
      if (clip.length > 0) {
        setDraftKey(clip);
        setShowKey(true);
        setPasteNote('Pasted from clipboard');
      } else {
        setPasteNote('Clipboard is empty');
      }
      setTimeout(() => setPasteNote(null), 2000);
    } catch {
      setPasteNote('Could not read clipboard');
      setTimeout(() => setPasteNote(null), 2000);
    }
  };

  return (
    <Modal
      visible
      animationType="slide"
      presentationStyle="pageSheet"
      onRequestClose={onClose}
    >
      <View style={styles.sheetRoot}>
        <View style={styles.header}>
          <Text style={styles.title}>Account & Settings</Text>
          <Pressable onPress={onClose} style={styles.closeBtn} hitSlop={10}>
            <Text style={styles.closeText}>✕</Text>
          </Pressable>
        </View>

        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          keyboardVerticalOffset={Platform.OS === 'ios' ? 60 : 0}
        >
          <ScrollView
            style={styles.flex}
            contentContainerStyle={styles.body}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode="interactive"
          >
            {s.hasServerUrl ? (
              <View style={styles.card}>
                {authUser ? (
                  <>
                    <View style={styles.accountHeroRow}>
                      <View style={styles.accountAvatar}>
                        <Text style={styles.accountAvatarText}>{s.accountDisplay.initial}</Text>
                      </View>
                      <View style={styles.flex}>
                        <Text style={styles.accountHeroTitle} numberOfLines={1}>
                          {s.accountDisplay.title}
                        </Text>
                        <Text style={styles.accountHeroMeta}>{s.accountDisplay.subtitle}</Text>
                      </View>
                      <Pressable
                        onPress={() => onSignOut?.()}
                        style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
                      >
                        <Text style={styles.actionBtnText}>Sign Out</Text>
                      </Pressable>
                    </View>
                  </>
                ) : (
                  <>
                    <View style={styles.cardHeaderRow}>
                      <Text style={styles.cardTitle}>Account</Text>
                      <View style={styles.badge}>
                        <Text style={styles.badgeText}>Bouncer</Text>
                      </View>
                    </View>
                    {s.bouncerSession ? (
                      <View style={styles.bouncerBox}>
                        <Text style={styles.kvKey}>Confirm this code on Bouncer</Text>
                        <Text style={styles.bouncerCode}>{s.bouncerSession.userCode}</Text>
                        <View style={styles.actionRow}>
                          <Pressable
                            onPress={() =>
                              void Linking.openURL(s.bouncerSession!.verificationUriComplete)
                            }
                            style={({ pressed }) => [
                              styles.actionBtn,
                              styles.sunBtn,
                              pressed && styles.pressed,
                            ]}
                          >
                            <Text style={styles.actionBtnText}>Open Bouncer</Text>
                          </Pressable>
                          <Pressable
                            onPress={() => vm.cancelBouncerDeviceFlow()}
                            style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
                          >
                            <Text style={styles.actionBtnText}>Cancel</Text>
                          </Pressable>
                        </View>
                      </View>
                    ) : (
                      <Pressable
                        disabled={s.bouncerBusy}
                        onPress={() => void vm.startBouncerDeviceFlow()}
                        style={({ pressed }) => [
                          styles.bouncerBtn,
                          s.bouncerBusy && styles.disabled,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={styles.bouncerBtnText}>
                          {s.bouncerBusy ? 'Starting Bouncer…' : 'Sign in with Bouncer'}
                        </Text>
                      </Pressable>
                    )}

                    <Text style={styles.subLabel}>Or sign in with email code</Text>
                    <TextInput
                      value={s.emailInput}
                      onChangeText={v => vm.setEmailInput(v)}
                      placeholder="you@example.com"
                      placeholderTextColor={theme.inkMuted}
                      autoCapitalize="none"
                      autoCorrect={false}
                      keyboardType="email-address"
                      returnKeyType="send"
                      onSubmitEditing={() => void vm.sendMagicLink()}
                      style={styles.input}
                    />
                    <Pressable
                      disabled={s.authBusy}
                      onPress={() => void vm.sendMagicLink()}
                      style={({ pressed }) => [
                        styles.actionBtn,
                        styles.sunBtn,
                        s.authBusy && styles.disabled,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.actionBtnText}>
                        {s.authBusy
                          ? 'Sending…'
                          : s.codeSentTo
                            ? 'Resend Link & Code'
                            : 'Send Magic Link'}
                      </Text>
                    </Pressable>

                    {s.codeSentTo ? (
                      <>
                        <TextInput
                          value={s.codeInput}
                          onChangeText={v => vm.setCodeInput(v)}
                          placeholder="6-digit code from email"
                          placeholderTextColor={theme.inkMuted}
                          keyboardType="number-pad"
                          maxLength={6}
                          onSubmitEditing={() => void vm.verifyCode()}
                          style={styles.input}
                        />
                        <Pressable
                          disabled={s.authBusy || s.codeInput.trim().length < 6}
                          onPress={() => void vm.verifyCode()}
                          style={({ pressed }) => [
                            styles.bouncerBtn,
                            (s.authBusy || s.codeInput.trim().length < 6) && styles.disabled,
                            pressed && styles.pressed,
                          ]}
                        >
                          <Text style={styles.bouncerBtnText}>
                            {s.authBusy ? 'Verifying…' : 'Verify Code & Sign In'}
                          </Text>
                        </Pressable>
                      </>
                    ) : null}
                  </>
                )}

                {s.authStatus ? <Text style={styles.statusText}>{s.authStatus}</Text> : null}
                {s.authError ? <Text style={styles.errorText}>{s.authError}</Text> : null}
              </View>
            ) : null}

            <View style={styles.card}>
              <View style={styles.cardHeaderRow}>
                <Text style={styles.cardTitle}>Learning & Voice</Text>
                <View style={styles.cefrSticker}>
                  <Text style={styles.cefrStickerText}>
                    {chat.learningLanguage
                      ? `${chat.learningLanguage}${s.activeProficiency ? ` · ${s.activeProficiency.cefr}` : ''}`
                      : 'No language yet'}
                  </Text>
                </View>
              </View>

              {s.activeProficiency || chat.learningLanguage ? (
                <View style={styles.cardHeaderRow}>
                  <Text style={styles.kvKey}>
                    {s.activeProficiency
                      ? formatConfidenceLabel(
                          s.activeProficiency.confidence,
                          s.activeProficiency.assessedUserTurns,
                        )
                      : 'Start talking to calibrate'}
                  </Text>
                  <View style={styles.badge}>
                    <Text style={styles.badgeText}>
                      {s.srsStats.total} phrases · {s.srsStats.due} due
                    </Text>
                  </View>
                </View>
              ) : null}

              {s.activeProficiency && s.activeProficiency.assessedUserTurns > 0 ? (
                <View style={styles.subSkillList}>
                  {SUB_SKILL_KEYS.map((row, idx) => {
                    const score = s.activeProficiency!.subSkills[row.key];
                    const pct = Math.max(4, Math.min(100, Math.round((score / 6) * 100)));
                    return (
                      <View key={row.key} style={styles.subSkillRow}>
                        <Text style={styles.subSkillLabel}>{row.label}</Text>
                        <View style={styles.subSkillTrack}>
                          <View
                            style={[
                              styles.subSkillFill,
                              {
                                width: `${pct}%`,
                                backgroundColor: SUB_SKILL_COLORS[idx] ?? theme.coral,
                              },
                            ]}
                          />
                        </View>
                        <Text style={styles.subSkillVal}>{score.toFixed(1)}</Text>
                      </View>
                    );
                  })}
                </View>
              ) : null}

              {chat.learningLanguage ? (
                <View style={styles.fieldGroup}>
                  <Text style={styles.subLabel}>Level</Text>
                  <View style={styles.pillRow}>
                    {SELF_REPORT_CEFR_OPTIONS.map(level => (
                      <Pressable
                        key={level}
                        onPress={() => vm.setSelectedCefr(level)}
                        style={({ pressed }) => [
                          styles.choicePill,
                          s.selectedCefr === level && styles.choicePillSelected,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={styles.choicePillText}>{level}</Text>
                      </Pressable>
                    ))}
                  </View>
                </View>
              ) : null}

              {onChangeVoiceInputMode ? (
                <View style={styles.fieldGroup}>
                  <Text style={styles.subLabel}>Voice Input</Text>
                  <View style={styles.pillRow}>
                    <Pressable
                      onPress={() => onChangeVoiceInputMode('ptt')}
                      style={({ pressed }) => [
                        styles.choicePill,
                        voiceInputMode === 'ptt' && styles.choicePillSelected,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.choicePillText}>Hold to Talk</Text>
                    </Pressable>
                    <Pressable
                      onPress={() => onChangeVoiceInputMode('vad')}
                      style={({ pressed }) => [
                        styles.choicePill,
                        voiceInputMode === 'vad' && styles.choicePillSelected,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.choicePillText}>Hands-Free</Text>
                    </Pressable>
                  </View>
                </View>
              ) : null}

              <View style={styles.fieldGroup}>
                <Text style={styles.subLabel}>Correction Style</Text>
                <View style={styles.pillRow}>
                  {CORRECTION_STYLE_OPTIONS.map(opt => (
                    <Pressable
                      key={opt.value}
                      onPress={() => vm.setCorrectionStyle(opt.value)}
                      style={({ pressed }) => [
                        styles.choicePill,
                        s.correctionStyle === opt.value && styles.choicePillSelected,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.choicePillText}>{opt.label}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>

              <View style={styles.divider} />
              <Text style={styles.cardTitle}>About You</Text>

              <View style={styles.fieldGroup}>
                <Text style={styles.subLabel}>Occupation</Text>
                <TextInput
                  value={s.occupation}
                  onChangeText={v => vm.setOccupation(v)}
                  placeholder="e.g. Systems engineer, designer, student…"
                  placeholderTextColor={theme.inkMuted}
                  style={styles.input}
                />
              </View>

              <View style={styles.fieldGroup}>
                <Text style={styles.subLabel}>Interests</Text>
                {s.interests.length > 0 ? (
                  <View style={styles.chipWrap}>
                    {s.interests.map(tag => (
                      <Pressable
                        key={tag}
                        onPress={() => vm.removeInterest(tag)}
                        style={styles.interestChip}
                      >
                        <Text style={styles.interestChipText}>{tag} ×</Text>
                      </Pressable>
                    ))}
                  </View>
                ) : null}
                <View style={styles.inputRow}>
                  <TextInput
                    value={s.interestInput}
                    onChangeText={v => vm.setInterestInput(v)}
                    onSubmitEditing={() => vm.addInterest()}
                    placeholder="Add interest (e.g. coffee, cycling…)"
                    placeholderTextColor={theme.inkMuted}
                    style={[styles.input, styles.flex]}
                  />
                  <Pressable
                    disabled={!s.interestInput.trim()}
                    onPress={() => vm.addInterest()}
                    style={({ pressed }) => [
                      styles.actionBtn,
                      styles.sunBtn,
                      !s.interestInput.trim() && styles.disabled,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.actionBtnText}>Add</Text>
                  </Pressable>
                </View>
              </View>

              {chat.learningLanguage ? (
                <View style={styles.fieldGroup}>
                  <Text style={styles.subLabel}>Goal for {chat.learningLanguage}</Text>
                  <TextInput
                    value={s.languageGoal}
                    onChangeText={v => vm.setLanguageGoal(v)}
                    placeholder={`e.g. Chat naturally in ${chat.learningLanguage}`}
                    placeholderTextColor={theme.inkMuted}
                    style={styles.input}
                  />
                </View>
              ) : null}

              {s.profileDirty || s.interestInput.trim() || s.profileSavedMsg ? (
                <View style={styles.actionRow}>
                  <Pressable
                    disabled={s.profileSaving || (!s.profileDirty && !s.interestInput.trim())}
                    onPress={() => {
                      Keyboard.dismiss();
                      void vm.saveProfile();
                    }}
                    style={({ pressed }) => [
                      styles.actionBtn,
                      styles.mintBtn,
                      (s.profileSaving || (!s.profileDirty && !s.interestInput.trim())) &&
                        styles.disabled,
                      pressed && styles.pressed,
                    ]}
                  >
                    <Text style={styles.actionBtnText}>
                      {s.profileSaving ? 'Saving…' : 'Save Profile'}
                    </Text>
                  </Pressable>
                  {s.profileSavedMsg ? (
                    <Text style={styles.statusText}>{s.profileSavedMsg}</Text>
                  ) : null}
                </View>
              ) : null}

              {s.otherProficiencies.length > 0 ? (
                <View style={styles.fieldGroup}>
                  <Text style={styles.subLabel}>Other Languages</Text>
                  <View style={styles.chipWrap}>
                    {s.otherProficiencies.map(p => (
                      <View key={p.languageKey} style={styles.badge}>
                        <Text style={styles.badgeText}>
                          {p.displayName} · {p.cefr}
                        </Text>
                      </View>
                    ))}
                  </View>
                </View>
              ) : null}
            </View>

            <Pressable
              onPress={() => setShowAdvanced(prev => !prev)}
              style={({ pressed }) => [styles.advancedToggle, pressed && styles.pressed]}
            >
              <Text style={styles.advancedToggleText}>
                {showAdvanced ? 'Hide Advanced & Diagnostics ▲' : 'Advanced & Diagnostics ▼'}
              </Text>
            </Pressable>

            {showAdvanced ? (
              <>
                {s.hasServerUrl && authUser?.role === 'admin' ? (
                  <View style={styles.card}>
                    <Text style={styles.cardTitle}>Invite Allowlist ({s.invites.length})</Text>
                    <View style={styles.inputRow}>
                      <TextInput
                        value={s.inviteEmail}
                        onChangeText={v => vm.setInviteEmail(v)}
                        placeholder="friend@example.com"
                        placeholderTextColor={theme.inkMuted}
                        autoCapitalize="none"
                        autoCorrect={false}
                        keyboardType="email-address"
                        style={[styles.input, styles.flex]}
                      />
                      <Pressable
                        disabled={s.inviteBusy || !s.inviteEmail.trim()}
                        onPress={() => void vm.addInviteEmail()}
                        style={({ pressed }) => [
                          styles.actionBtn,
                          styles.sunBtn,
                          (s.inviteBusy || !s.inviteEmail.trim()) && styles.disabled,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={styles.actionBtnText}>Invite</Text>
                      </Pressable>
                    </View>
                    {s.invites.map(inv => (
                      <View key={inv.email} style={styles.kvRow}>
                        <Text style={styles.kvVal} numberOfLines={1}>
                          {inv.email} ({inv.role})
                        </Text>
                        {inv.email !== authUser.email ? (
                          <Pressable
                            disabled={s.inviteBusy}
                            onPress={() => void vm.removeInviteEmail(inv.email)}
                            style={styles.revokeBtn}
                          >
                            <Text style={styles.revokeText}>Revoke</Text>
                          </Pressable>
                        ) : null}
                      </View>
                    ))}
                  </View>
                ) : null}

                <View style={styles.card}>
                  <View style={styles.cardHeaderRow}>
                    <Text style={styles.cardTitle}>OpenAI API Key</Text>
                    {hasEnvKey ? (
                      <View style={styles.badge}>
                        <Text style={styles.badgeText}>.env</Text>
                      </View>
                    ) : null}
                  </View>
                  <TextInput
                    value={draftKey}
                    onChangeText={setDraftKey}
                    placeholder={hasEnvKey ? 'Using OPENAI_API_KEY from .env' : 'sk-...'}
                    placeholderTextColor={theme.inkMuted}
                    secureTextEntry={!showKey}
                    autoCapitalize="none"
                    autoCorrect={false}
                    style={styles.input}
                  />
                  <View style={styles.actionRow}>
                    {onPasteFromClipboard ? (
                      <Pressable
                        onPress={() => void handlePaste()}
                        style={({ pressed }) => [
                          styles.actionBtn,
                          styles.sunBtn,
                          pressed && styles.pressed,
                        ]}
                      >
                        <Text style={styles.actionBtnText}>Paste Key</Text>
                      </Pressable>
                    ) : null}
                    <Pressable
                      onPress={() => setShowKey(v => !v)}
                      style={({ pressed }) => [styles.actionBtn, pressed && styles.pressed]}
                    >
                      <Text style={styles.actionBtnText}>
                        {showKey ? 'Hide Key' : 'Show Key'}
                      </Text>
                    </Pressable>
                    {pasteNote ? <Text style={styles.statusText}>{pasteNote}</Text> : null}
                  </View>
                </View>

                <View style={styles.card}>
                  <View style={styles.cardHeaderRow}>
                    <Text style={styles.cardTitle}>Memory & Context</Text>
                    <Pressable
                      disabled={isCompressing || chat.messages.length < 4}
                      onPress={onCompressNow}
                      style={({ pressed }) => [
                        styles.actionBtn,
                        (isCompressing || chat.messages.length < 4) && styles.disabled,
                        pressed && styles.pressed,
                      ]}
                    >
                      <Text style={styles.actionBtnText}>
                        {isCompressing ? 'Compressing…' : 'Compress Now'}
                      </Text>
                    </Pressable>
                  </View>
                  <View style={styles.kvRow}>
                    <Text style={styles.kvKey}>Stored Turns</Text>
                    <Text style={styles.kvVal}>{chat.messages.length}</Text>
                  </View>
                  <View style={styles.kvRow}>
                    <Text style={styles.kvKey}>Compressed Turns</Text>
                    <Text style={styles.kvVal}>
                      {chat.memory.compressedUpToIndex} ({chat.memory.compressionCount}x)
                    </Text>
                  </View>
                  <View style={styles.kvRow}>
                    <Text style={styles.kvKey}>Realtime Model</Text>
                    <Text style={styles.kvVal}>{config.realtimeModel}</Text>
                  </View>
                  <View style={styles.kvRow}>
                    <Text style={styles.kvKey}>Active Voice</Text>
                    <Text style={styles.kvVal}>{s.activeVoice}</Text>
                  </View>
                </View>
              </>
            ) : null}
          </ScrollView>

          <View style={styles.footer}>
            <Pressable
              onPress={() => {
                Keyboard.dismiss();
                onClearChat();
                onClose();
              }}
              style={styles.clearBtn}
            >
              <Text style={styles.clearText}>Clear Chat</Text>
            </Pressable>

            <Pressable onPress={handleSave} style={styles.saveBtn}>
              <Text style={styles.saveText}>
                {s.profileDirty || s.interestInput.trim() ? 'Save & Done' : 'Done'}
              </Text>
            </Pressable>
          </View>
        </KeyboardAvoidingView>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  flex: { flex: 1 },
  sheetRoot: { flex: 1, backgroundColor: theme.bg },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    backgroundColor: theme.surface,
    borderBottomWidth: 2,
    borderBottomColor: theme.ink,
  },
  title: {
    fontFamily: fonts.display,
    fontSize: 18,
    fontWeight: '800',
    color: theme.ink,
  },
  closeBtn: {
    width: 30,
    height: 30,
    borderRadius: 999,
    backgroundColor: theme.surfaceTint,
    borderWidth: 2,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: { fontSize: 13, fontWeight: '800', color: theme.ink },
  body: { padding: 16, gap: 12, paddingBottom: 32 },
  card: {
    backgroundColor: theme.surface,
    borderRadius: 18,
    borderWidth: 2,
    borderBottomWidth: 4,
    borderColor: theme.ink,
    padding: 14,
    gap: 10,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  cardTitle: {
    fontFamily: fonts.display,
    fontSize: 15,
    fontWeight: '800',
    color: theme.ink,
  },
  badge: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: theme.surfaceTint,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  badgeText: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '700',
    color: theme.ink,
  },
  cefrSticker: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: theme.sun,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  cefrStickerText: {
    fontFamily: fonts.display,
    fontSize: 11.5,
    fontWeight: '800',
    color: theme.ink,
  },
  accountHeroRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  accountAvatar: {
    width: 40,
    height: 40,
    borderRadius: 999,
    backgroundColor: theme.sun,
    borderWidth: 2,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  accountAvatarText: {
    fontFamily: fonts.display,
    fontSize: 17,
    fontWeight: '800',
    color: theme.ink,
  },
  accountHeroTitle: {
    fontFamily: fonts.display,
    fontSize: 14.5,
    fontWeight: '800',
    color: theme.ink,
  },
  accountHeroMeta: { fontFamily: fonts.body, fontSize: 11.5, color: theme.inkSoft },
  bouncerBox: {
    padding: 12,
    borderRadius: 14,
    backgroundColor: theme.bg,
    borderWidth: 2,
    borderColor: theme.ink,
    alignItems: 'center',
    gap: 8,
  },
  bouncerCode: {
    fontFamily: fonts.mono,
    fontSize: 22,
    fontWeight: '800',
    color: theme.ink,
    letterSpacing: 2,
  },
  bouncerBtn: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 999,
    backgroundColor: theme.coral,
    borderWidth: 2,
    borderBottomWidth: 4,
    borderColor: theme.ink,
    alignItems: 'center',
  },
  bouncerBtnText: {
    fontFamily: fonts.display,
    fontSize: 14,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  fieldGroup: { gap: 6 },
  subLabel: {
    fontFamily: fonts.display,
    fontSize: 11.5,
    fontWeight: '700',
    color: theme.inkSoft,
  },
  input: {
    borderRadius: 12,
    borderWidth: 2,
    borderColor: theme.ink,
    backgroundColor: theme.bg,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontFamily: fonts.body,
    fontSize: 13.5,
    color: theme.ink,
  },
  inputRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  actionRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  actionBtn: {
    paddingHorizontal: 12,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: theme.surfaceTint,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
  },
  actionBtnText: {
    fontFamily: fonts.display,
    fontSize: 12.5,
    fontWeight: '800',
    color: theme.ink,
  },
  sunBtn: { backgroundColor: theme.sun },
  mintBtn: { backgroundColor: theme.mintSoft },
  pillRow: { flexDirection: 'row', gap: 7, flexWrap: 'wrap' },
  choicePill: {
    flex: 1,
    minWidth: 52,
    paddingVertical: 8,
    paddingHorizontal: 8,
    borderRadius: 12,
    backgroundColor: theme.bg,
    borderWidth: 2,
    borderColor: theme.ink,
    alignItems: 'center',
  },
  choicePillSelected: { backgroundColor: theme.sun },
  choicePillText: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '800',
    color: theme.ink,
  },
  chipWrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 6 },
  interestChip: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: theme.cobaltSoft,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  interestChipText: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '700',
    color: theme.ink,
  },
  subSkillList: { gap: 6 },
  subSkillRow: { flexDirection: 'row', alignItems: 'center', gap: 8 },
  subSkillLabel: {
    width: 68,
    fontFamily: fonts.display,
    fontSize: 11.5,
    fontWeight: '700',
    color: theme.inkSoft,
  },
  subSkillTrack: {
    flex: 1,
    height: 8,
    borderRadius: 999,
    backgroundColor: theme.surfaceTint,
    overflow: 'hidden',
  },
  subSkillFill: { height: '100%', borderRadius: 999 },
  subSkillVal: {
    width: 28,
    textAlign: 'right',
    fontFamily: fonts.mono,
    fontSize: 11,
    fontWeight: '700',
    color: theme.ink,
  },
  divider: { height: 1.5, backgroundColor: theme.bgPatternDot, marginVertical: 2 },
  advancedToggle: {
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: theme.surface,
    borderWidth: 2,
    borderColor: theme.ink,
    alignItems: 'center',
  },
  advancedToggleText: {
    fontFamily: fonts.display,
    fontSize: 12.5,
    fontWeight: '800',
    color: theme.ink,
  },
  kvRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  kvKey: { fontFamily: fonts.body, fontSize: 12.5, color: theme.inkSoft },
  kvVal: { fontFamily: fonts.mono, fontSize: 12, fontWeight: '700', color: theme.ink, flexShrink: 1 },
  revokeBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: theme.dangerSoft,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  revokeText: { fontFamily: fonts.display, fontSize: 11, fontWeight: '800', color: theme.danger },
  statusText: { fontFamily: fonts.display, fontSize: 12, fontWeight: '700', color: theme.mint },
  errorText: { fontFamily: fonts.body, fontSize: 12, fontWeight: '700', color: theme.danger },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 10,
    paddingHorizontal: 16,
    paddingVertical: 12,
    backgroundColor: theme.surface,
    borderTopWidth: 2,
    borderTopColor: theme.ink,
  },
  clearBtn: {
    paddingVertical: 11,
    paddingHorizontal: 16,
    borderRadius: 999,
    backgroundColor: theme.dangerSoft,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
  },
  clearText: { fontFamily: fonts.display, fontSize: 13.5, fontWeight: '800', color: theme.danger },
  saveBtn: {
    flex: 1,
    paddingVertical: 11,
    paddingHorizontal: 18,
    borderRadius: 999,
    backgroundColor: theme.coral,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
    alignItems: 'center',
  },
  saveText: { fontFamily: fonts.display, fontSize: 14, fontWeight: '800', color: '#FFFFFF' },
  pressed: { transform: [{ translateY: 1.5 }] },
  disabled: { opacity: 0.5 },
});
