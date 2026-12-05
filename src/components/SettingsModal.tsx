import React, { useEffect, useState } from 'react';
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
import { ENV, normalizeLanguageKey, resolveVoiceForLanguage } from '../config/env';
import { getActiveProficiency } from '../pedagogy/proficiency';
import {
  addInvite,
  listInvites,
  pollBouncerDeviceLogin,
  removeInvite,
  requestMagicLink,
  startBouncerDeviceLogin,
  verifyMagicCode,
  type AuthUser,
  type BouncerDeviceStartResult,
  type InviteRecord,
} from '../sync/doClient';
import { fonts, theme } from '../theme';
import {
  EMPTY_LEARNER_PROFILE,
  type CefrLevel,
  type ChatState,
  type CorrectionStyle,
  type LearnerProfilePatch,
  type VoiceInputMode,
} from '../types';

const QUICK_CEFR_LEVELS: readonly CefrLevel[] = ['A1', 'A2', 'B1', 'B2', 'C1'];

const CORRECTION_OPTIONS: ReadonlyArray<{ value: CorrectionStyle; label: string }> = [
  { value: 'gentle_recast', label: 'Gentle' },
  { value: 'explicit_brief', label: 'Direct' },
  { value: 'flow_first', label: 'Flow' },
];

const SUB_SKILL_ROWS = [
  { key: 'speakingFluency', label: 'Fluency', color: theme.coral },
  { key: 'lexicalRange', label: 'Vocab', color: theme.sun },
  { key: 'grammarAccuracy', label: 'Grammar', color: theme.cobalt },
  { key: 'listeningComprehension', label: 'Listening', color: theme.mint },
  { key: 'pragmatics', label: 'Pragmatics', color: theme.blush },
] as const;

interface SettingsModalProps {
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
  apiKey,
  chat,
  isCompressing,
  authUser,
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

  // Learner profile draft state
  const profile = chat.profile ?? EMPTY_LEARNER_PROFILE;
  const activeLangKey = normalizeLanguageKey(chat.learningLanguage);
  const activeProficiency = getActiveProficiency(chat);
  const [occupationDraft, setOccupationDraft] = useState(profile.occupation);
  const [interestsDraft, setInterestsDraft] = useState<string[]>(profile.interests);
  const [interestInput, setInterestInput] = useState('');
  const [goalDraft, setGoalDraft] = useState(
    activeLangKey ? (profile.goalsByLanguage[activeLangKey] ?? '') : '',
  );
  const [correctionStyleDraft, setCorrectionStyleDraft] = useState<CorrectionStyle>(
    profile.correctionStyle,
  );
  const [selectedCefrDraft, setSelectedCefrDraft] = useState<CefrLevel | null>(
    activeProficiency?.selfReportedCefr ?? null,
  );
  const [profileDirty, setProfileDirty] = useState(false);
  const [profileSavedNote, setProfileSavedNote] = useState<string | null>(null);

  // Magic-link / 6-digit code sign-in state
  const [emailInput, setEmailInput] = useState('');
  const [codeInput, setCodeInput] = useState('');
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [bouncerSession, setBouncerSession] = useState<BouncerDeviceStartResult | null>(null);
  const [bouncerBusy, setBouncerBusy] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authStatus, setAuthStatus] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  // Admin invite allowlist state
  const [invites, setInvites] = useState<InviteRecord[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);

  const hasServerUrl = ENV.tokenServerUrl.trim().length > 0;
  const hasEnvKey = ENV.apiKey.length > 0;
  const isNativeSheet = Platform.OS === 'ios' || Platform.OS === 'android';
  const activeVoice = chat.activeVoice || resolveVoiceForLanguage(chat.learningLanguage, ENV);

  const allProficiencies = Object.values(chat.proficiencyByLanguage ?? {});
  const otherProficiencies = allProficiencies.filter(p => p.languageKey !== activeLangKey);

  const now = Date.now();
  const scopedLexical = (chat.lexicalItems ?? []).filter(item =>
    activeLangKey ? normalizeLanguageKey(item.languageKey) === activeLangKey : true,
  );
  const dueLexicalCount = scopedLexical.filter(
    item => item.state !== 'mastered' && item.dueAt <= now,
  ).length;

  useEffect(() => {
    setOccupationDraft(profile.occupation);
    setInterestsDraft(profile.interests);
    setGoalDraft(activeLangKey ? (profile.goalsByLanguage[activeLangKey] ?? '') : '');
    setCorrectionStyleDraft(profile.correctionStyle);
    setSelectedCefrDraft(activeProficiency?.selfReportedCefr ?? null);
    setProfileDirty(false);
  }, [
    activeLangKey,
    activeProficiency?.selfReportedCefr,
    profile.correctionStyle,
    profile.goalsByLanguage,
    profile.interests,
    profile.occupation,
    profile.updatedAt,
  ]);

  useEffect(() => {
    if (!hasServerUrl || authUser?.role !== 'admin') {
      return;
    }
    let cancelled = false;
    void listInvites(ENV).then(rows => {
      if (!cancelled) {
        setInvites(rows);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [authUser?.role, hasServerUrl]);

  useEffect(() => {
    if (!bouncerSession || authUser) {
      return;
    }
    let cancelled = false;
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let intervalMs = Math.max(2, bouncerSession.interval) * 1000;

    const pollOnce = async () => {
      if (cancelled) {
        return;
      }
      try {
        const res = await pollBouncerDeviceLogin(ENV, {
          deviceCode: bouncerSession.deviceCode,
        });
        if (cancelled) {
          return;
        }
        if (res.status === 'approved') {
          setBouncerSession(null);
          setAuthStatus(`Signed in via Bouncer as ${res.user.email}`);
          onSignedIn?.(res.token, res.user);
          return;
        }
        intervalMs = Math.max(2, res.interval) * 1000;
        timerId = setTimeout(() => {
          void pollOnce();
        }, intervalMs);
      } catch (err) {
        if (!cancelled) {
          setBouncerSession(null);
          setAuthError(err instanceof Error ? err.message : 'Bouncer login failed.');
        }
      }
    };

    timerId = setTimeout(() => {
      void pollOnce();
    }, intervalMs);

    return () => {
      cancelled = true;
      if (timerId !== null) {
        clearTimeout(timerId);
      }
    };
  }, [authUser, bouncerSession, onSignedIn]);

  const handleStartBouncerLogin = async () => {
    setBouncerBusy(true);
    setAuthError(null);
    setAuthStatus(null);
    try {
      const started = await startBouncerDeviceLogin(ENV);
      setBouncerSession(started);
      setAuthStatus(`Approve code ${started.userCode} in your browser to finish signing in.`);
      void Linking.openURL(started.verificationUriComplete);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not start Bouncer login.');
    } finally {
      setBouncerBusy(false);
    }
  };

  const handleSendMagicLink = async () => {
    const cleanEmail = emailInput.trim().toLowerCase();
    if (!cleanEmail) {
      setAuthError('Enter your invited email address first.');
      return;
    }
    setAuthBusy(true);
    setAuthError(null);
    setAuthStatus(null);
    try {
      await requestMagicLink(ENV, cleanEmail, authRedirectUri);
      setCodeSentTo(cleanEmail);
      setAuthStatus(`Sent a magic link & 6-digit code to ${cleanEmail}`);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not send sign-in email.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleVerifyCode = async () => {
    const cleanEmail = (codeSentTo || emailInput).trim().toLowerCase();
    const cleanCode = codeInput.replace(/\s+/g, '');
    if (!cleanEmail || !cleanCode) {
      setAuthError('Enter the 6-digit code from your email.');
      return;
    }
    setAuthBusy(true);
    setAuthError(null);
    try {
      const result = await verifyMagicCode(ENV, cleanEmail, cleanCode);
      setCodeInput('');
      setCodeSentTo(null);
      setAuthStatus(`Signed in as ${result.user.email}`);
      onSignedIn?.(result.token, result.user);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Code verification failed.');
    } finally {
      setAuthBusy(false);
    }
  };

  const handleAddInvite = async () => {
    const clean = inviteEmail.trim().toLowerCase();
    if (!clean) {
      return;
    }
    setInviteBusy(true);
    setAuthError(null);
    try {
      await addInvite(ENV, clean, 'member');
      setInviteEmail('');
      setInvites(await listInvites(ENV));
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Failed to invite email.');
    } finally {
      setInviteBusy(false);
    }
  };

  const handleRemoveInvite = async (targetEmail: string) => {
    setInviteBusy(true);
    setAuthError(null);
    try {
      await removeInvite(ENV, targetEmail);
      setInvites(await listInvites(ENV));
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Failed to remove invite.');
    } finally {
      setInviteBusy(false);
    }
  };

  const buildProfilePatch = (): LearnerProfilePatch => {
    const cleanInterests = interestsDraft
      .map(v => v.trim())
      .filter(Boolean)
      .slice(0, 20);
    return {
      occupation: occupationDraft.trim(),
      replaceInterests: cleanInterests,
      correctionStyle: correctionStyleDraft,
      ...(activeLangKey
        ? {
            languageKey: activeLangKey,
            languageGoal: goalDraft.trim(),
            ...(selectedCefrDraft ? { selfReportedCefr: selectedCefrDraft } : {}),
          }
        : {}),
    };
  };

  const handleAddInterest = () => {
    const clean = interestInput.trim();
    if (!clean) {
      return;
    }
    const exists = interestsDraft.some(i => i.toLowerCase() === clean.toLowerCase());
    if (!exists && interestsDraft.length < 20) {
      setInterestsDraft(prev => [...prev, clean]);
      setProfileDirty(true);
    }
    setInterestInput('');
  };

  const handleRemoveInterest = (target: string) => {
    setInterestsDraft(prev => prev.filter(item => item !== target));
    setProfileDirty(true);
  };

  const handleSaveProfileClick = () => {
    if (!onSaveProfile) {
      return;
    }
    Keyboard.dismiss();
    const patch = buildProfilePatch();
    void onSaveProfile(patch);
    setProfileDirty(false);
    setProfileSavedNote('Saved!');
    setTimeout(() => setProfileSavedNote(null), 2000);
  };

  const handleSave = () => {
    Keyboard.dismiss();
    if (profileDirty && onSaveProfile) {
      void onSaveProfile(buildProfilePatch());
      setProfileDirty(false);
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
        setTimeout(() => setPasteNote(null), 2000);
      } else {
        setPasteNote('Clipboard is empty');
        setTimeout(() => setPasteNote(null), 2000);
      }
    } catch {
      setPasteNote('Could not read clipboard');
      setTimeout(() => setPasteNote(null), 2000);
    }
  };

  const innerContent = (
    <View style={isNativeSheet ? styles.sheetRoot : styles.card}>
      <View style={styles.header}>
        <Text style={styles.title}>Account & Settings</Text>
        <Pressable onPress={onClose} style={styles.closeBtn} hitSlop={10}>
          <Text style={styles.closeText}>✕</Text>
        </Pressable>
      </View>

      <KeyboardAvoidingView
        style={isNativeSheet ? styles.flex : undefined}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 60 : 0}
      >
        <ScrollView
          style={isNativeSheet ? styles.flex : styles.macScroll}
          contentContainerStyle={styles.body}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="interactive"
        >
          {hasServerUrl ? (
            <View style={styles.authCard}>
              <View style={styles.cardHeaderRow}>
                <Text style={styles.envCardTitle}>Account</Text>
                <View style={styles.envBadge}>
                  <Text style={styles.envBadgeText}>
                    {authUser
                      ? authUser.provider === 'bouncer'
                        ? `Bouncer · ${authUser.role}`
                        : authUser.role
                      : 'Bouncer Login'}
                  </Text>
                </View>
              </View>

              {authUser ? (
                <>
                  <View style={styles.accountHeroRow}>
                    <View style={styles.accountAvatar}>
                      <Text style={styles.accountAvatarText}>
                        {(authUser.email.startsWith('usr_')
                          ? 'B'
                          : authUser.email.trim()[0] || 'U'
                        ).toUpperCase()}
                      </Text>
                    </View>
                    <View style={styles.flex}>
                      <Text style={styles.accountHeroTitle} numberOfLines={1}>
                        {authUser.email.startsWith('usr_') ? 'Bouncer Account' : authUser.email}
                      </Text>
                      <Text style={styles.accountHeroMeta}>
                        {authUser.provider === 'bouncer' ? 'Signed in with Bouncer' : 'Signed in'}
                        {' · '}
                        {authUser.role}
                      </Text>
                    </View>
                    <Pressable
                      onPress={() => onSignOut?.()}
                      style={({ pressed }) => [styles.actionBtn, pressed && styles.btnPressed]}
                    >
                      <Text style={styles.actionBtnText}>Sign Out</Text>
                    </Pressable>
                  </View>

                  {authUser.role === 'admin' ? (
                    <View style={styles.inviteBlock}>
                      <Text style={styles.inviteHeading}>
                        Invite Allowlist ({invites.length})
                      </Text>
                      <View style={styles.inviteInputRow}>
                        <TextInput
                          value={inviteEmail}
                          onChangeText={setInviteEmail}
                          placeholder="friend@example.com"
                          placeholderTextColor={theme.inkMuted}
                          autoCapitalize="none"
                          autoCorrect={false}
                          keyboardType="email-address"
                          style={[styles.input, styles.flex]}
                        />
                        <Pressable
                          disabled={inviteBusy || !inviteEmail.trim()}
                          onPress={() => {
                            void handleAddInvite();
                          }}
                          style={({ pressed }) => [
                            styles.miniBtn,
                            (inviteBusy || !inviteEmail.trim()) && styles.miniBtnDisabled,
                            pressed && styles.btnPressed,
                          ]}
                        >
                          <Text style={styles.miniBtnText}>Invite</Text>
                        </Pressable>
                      </View>
                      {invites.map(inv => (
                        <View key={inv.email} style={styles.inviteRow}>
                          <Text style={styles.inviteEmailText} numberOfLines={1}>
                            {inv.email} ({inv.role})
                          </Text>
                          {inv.email !== authUser.email ? (
                            <Pressable
                              disabled={inviteBusy}
                              onPress={() => {
                                void handleRemoveInvite(inv.email);
                              }}
                              style={styles.removeBtn}
                            >
                              <Text style={styles.removeBtnText}>Revoke</Text>
                            </Pressable>
                          ) : null}
                        </View>
                      ))}
                    </View>
                  ) : null}
                </>
              ) : (
                <>
                  {bouncerSession ? (
                    <View style={styles.bouncerBox}>
                      <Text style={styles.envKey}>Confirm this code on Bouncer</Text>
                      <Text style={styles.bouncerCodeText}>{bouncerSession.userCode}</Text>
                      <View style={styles.actionRow}>
                        <Pressable
                          onPress={() => {
                            void Linking.openURL(bouncerSession.verificationUriComplete);
                          }}
                          style={({ pressed }) => [
                            styles.actionBtn,
                            styles.pasteBtn,
                            pressed && styles.btnPressed,
                          ]}
                        >
                          <Text style={styles.actionBtnText}>Open Bouncer</Text>
                        </Pressable>
                        <Pressable
                          onPress={() => {
                            setBouncerSession(null);
                            setAuthStatus(null);
                          }}
                          style={({ pressed }) => [styles.actionBtn, pressed && styles.btnPressed]}
                        >
                          <Text style={styles.actionBtnText}>Cancel</Text>
                        </Pressable>
                      </View>
                    </View>
                  ) : (
                    <View style={styles.actionRow}>
                      <Pressable
                        disabled={bouncerBusy}
                        onPress={() => {
                          void handleStartBouncerLogin();
                        }}
                        style={({ pressed }) => [
                          styles.actionBtn,
                          styles.bouncerBtn,
                          bouncerBusy && styles.miniBtnDisabled,
                          pressed && styles.btnPressed,
                        ]}
                      >
                        <Text style={styles.bouncerBtnText}>
                          {bouncerBusy ? 'Starting Bouncer…' : 'Sign in with Bouncer'}
                        </Text>
                      </Pressable>
                    </View>
                  )}

                  <Text style={styles.orLabel}>Or sign in with email code</Text>
                  <TextInput
                    value={emailInput}
                    onChangeText={setEmailInput}
                    placeholder="you@example.com"
                    placeholderTextColor={theme.inkMuted}
                    autoCapitalize="none"
                    autoCorrect={false}
                    keyboardType="email-address"
                    returnKeyType="send"
                    onSubmitEditing={() => {
                      void handleSendMagicLink();
                    }}
                    style={styles.input}
                  />

                  <View style={styles.actionRow}>
                    <Pressable
                      disabled={authBusy}
                      onPress={() => {
                        void handleSendMagicLink();
                      }}
                      style={({ pressed }) => [
                        styles.actionBtn,
                        styles.pasteBtn,
                        authBusy && styles.miniBtnDisabled,
                        pressed && styles.btnPressed,
                      ]}
                    >
                      <Text style={styles.actionBtnText}>
                        {authBusy ? 'Sending…' : codeSentTo ? 'Resend Link & Code' : 'Send Magic Link'}
                      </Text>
                    </Pressable>
                  </View>

                  {codeSentTo ? (
                    <>
                      <TextInput
                        value={codeInput}
                        onChangeText={setCodeInput}
                        placeholder="6-digit code from email"
                        placeholderTextColor={theme.inkMuted}
                        keyboardType="number-pad"
                        maxLength={6}
                        returnKeyType="done"
                        onSubmitEditing={() => {
                          void handleVerifyCode();
                        }}
                        style={styles.input}
                      />
                      <Pressable
                        disabled={authBusy || codeInput.trim().length < 6}
                        onPress={() => {
                          void handleVerifyCode();
                        }}
                        style={({ pressed }) => [
                          styles.saveBtn,
                          (authBusy || codeInput.trim().length < 6) && styles.miniBtnDisabled,
                          pressed && styles.btnPressed,
                        ]}
                      >
                        <Text style={styles.saveText}>
                          {authBusy ? 'Verifying…' : 'Verify Code & Sign In'}
                        </Text>
                      </Pressable>
                    </>
                  ) : null}
                </>
              )}

              {authStatus ? <Text style={styles.authSuccess}>{authStatus}</Text> : null}
              {authError ? <Text style={styles.authError}>{authError}</Text> : null}
            </View>
          ) : null}

          <View style={styles.profileCard}>
            <View style={styles.cardHeaderRow}>
              <Text style={styles.envCardTitle}>My Learning & Profile</Text>
              <View style={styles.profileBadgesRow}>
                {chat.learningLanguage ? (
                  <View style={styles.cefrBadge}>
                    <Text style={styles.cefrBadgeText}>
                      {chat.learningLanguage}
                      {activeProficiency ? ` · ${activeProficiency.cefr}` : ''}
                    </Text>
                  </View>
                ) : null}
                {activeProficiency ? (
                  <View style={styles.confBadge}>
                    <Text style={styles.confBadgeText}>
                      {Math.round(activeProficiency.confidence * 100)}% conf
                    </Text>
                  </View>
                ) : null}
              </View>
            </View>

            {activeProficiency ? (
              <View style={styles.subSkillsList}>
                {SUB_SKILL_ROWS.map(skill => {
                  const val = activeProficiency.subSkills[skill.key];
                  const pct = Math.max(4, Math.min(100, Math.round((val / 6) * 100)));
                  return (
                    <View key={skill.key} style={styles.subSkillRow}>
                      <Text style={styles.subSkillLabel}>{skill.label}</Text>
                      <View style={styles.subSkillTrack}>
                        <View
                          style={[
                            styles.subSkillFill,
                            { width: `${pct}%`, backgroundColor: skill.color },
                          ]}
                        />
                      </View>
                      <Text style={styles.subSkillVal}>{val.toFixed(1)}</Text>
                    </View>
                  );
                })}
              </View>
            ) : null}

            {activeProficiency && activeProficiency.milestones.length > 0 ? (
              <View style={styles.chipWrap}>
                {activeProficiency.milestones.slice(0, 3).map(milestone => (
                  <View key={milestone.id} style={styles.milestoneChip}>
                    <Text numberOfLines={1} style={styles.milestoneChipText}>
                      {milestone.level} · {milestone.statement}
                    </Text>
                  </View>
                ))}
              </View>
            ) : null}

            <View style={styles.envRow}>
              <Text style={styles.envKey}>Stealth Practice</Text>
              <Text style={styles.envVal}>
                {scopedLexical.length} {scopedLexical.length === 1 ? 'phrase' : 'phrases'} ·{' '}
                {dueLexicalCount} due
              </Text>
            </View>

            {activeLangKey ? (
              <View style={styles.profileField}>
                <Text style={styles.profileSubLabel}>Initial Level</Text>
                <View style={styles.pillRow}>
                  {QUICK_CEFR_LEVELS.map(level => {
                    const activeLevel =
                      selectedCefrDraft ?? activeProficiency?.cefr ?? null;
                    const isSelected = activeLevel === level;
                    return (
                      <Pressable
                        key={level}
                        onPress={() => {
                          setSelectedCefrDraft(level);
                          setProfileDirty(true);
                        }}
                        style={({ pressed }) => [
                          styles.choicePill,
                          isSelected && styles.choicePillSelected,
                          pressed && styles.btnPressed,
                        ]}
                      >
                        <Text style={styles.choicePillText}>{level}</Text>
                      </Pressable>
                    );
                  })}
                </View>
              </View>
            ) : null}

            <View style={styles.profileField}>
              <Text style={styles.profileSubLabel}>Occupation</Text>
              <TextInput
                value={occupationDraft}
                onChangeText={val => {
                  setOccupationDraft(val);
                  setProfileDirty(true);
                }}
                placeholder="e.g. Systems engineer, barista, student"
                placeholderTextColor={theme.inkMuted}
                returnKeyType="done"
                style={styles.profileInput}
              />
            </View>

            <View style={styles.profileField}>
              <Text style={styles.profileSubLabel}>Interests</Text>
              {interestsDraft.length > 0 ? (
                <View style={styles.chipWrap}>
                  {interestsDraft.map(tag => (
                    <Pressable
                      key={tag}
                      onPress={() => handleRemoveInterest(tag)}
                      style={styles.interestChip}
                    >
                      <Text style={styles.interestChipText}>{tag} ×</Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}
              <View style={styles.inviteInputRow}>
                <TextInput
                  value={interestInput}
                  onChangeText={setInterestInput}
                  placeholder="Add an interest (coffee, cycling…)"
                  placeholderTextColor={theme.inkMuted}
                  returnKeyType="done"
                  onSubmitEditing={handleAddInterest}
                  style={[styles.profileInput, styles.flex]}
                />
                <Pressable
                  disabled={!interestInput.trim()}
                  onPress={handleAddInterest}
                  style={({ pressed }) => [
                    styles.miniBtn,
                    !interestInput.trim() && styles.miniBtnDisabled,
                    pressed && styles.btnPressed,
                  ]}
                >
                  <Text style={styles.miniBtnText}>+ Add</Text>
                </Pressable>
              </View>
            </View>

            {activeLangKey && chat.learningLanguage ? (
              <View style={styles.profileField}>
                <Text style={styles.profileSubLabel}>
                  Goal for {chat.learningLanguage}
                </Text>
                <TextInput
                  value={goalDraft}
                  onChangeText={val => {
                    setGoalDraft(val);
                    setProfileDirty(true);
                  }}
                  placeholder={`e.g. Chat comfortably on a trip in ${chat.learningLanguage}`}
                  placeholderTextColor={theme.inkMuted}
                  returnKeyType="done"
                  style={styles.profileInput}
                />
              </View>
            ) : null}

            <View style={styles.profileField}>
              <Text style={styles.profileSubLabel}>Correction Style</Text>
              <View style={styles.pillRow}>
                {CORRECTION_OPTIONS.map(opt => {
                  const isSelected = correctionStyleDraft === opt.value;
                  return (
                    <Pressable
                      key={opt.value}
                      onPress={() => {
                        setCorrectionStyleDraft(opt.value);
                        setProfileDirty(true);
                      }}
                      style={({ pressed }) => [
                        styles.choicePill,
                        isSelected && styles.choicePillSelected,
                        pressed && styles.btnPressed,
                      ]}
                    >
                      <Text style={styles.choicePillText}>{opt.label}</Text>
                    </Pressable>
                  );
                })}
              </View>
            </View>

            {onSaveProfile ? (
              <View style={styles.actionRow}>
                <Pressable
                  disabled={!profileDirty}
                  onPress={handleSaveProfileClick}
                  style={({ pressed }) => [
                    styles.actionBtn,
                    profileDirty && styles.pasteBtn,
                    !profileDirty && styles.miniBtnDisabled,
                    pressed && styles.btnPressed,
                  ]}
                >
                  <Text style={styles.actionBtnText}>Save Profile</Text>
                </Pressable>
                {profileSavedNote ? (
                  <Text style={styles.pasteNote}>{profileSavedNote}</Text>
                ) : null}
              </View>
            ) : null}

            {otherProficiencies.length > 0 ? (
              <View style={styles.otherLangsBlock}>
                <Text style={styles.profileSubLabel}>Other Practiced Languages</Text>
                <View style={styles.chipWrap}>
                  {otherProficiencies.map(prof => (
                    <View key={prof.languageKey} style={styles.otherLangBadge}>
                      <Text style={styles.otherLangBadgeText}>
                        {prof.displayName} · {prof.cefr}
                      </Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}
          </View>

          {onChangeVoiceInputMode ? (
            <View style={styles.envCard}>
              <View style={styles.cardHeaderRow}>
                <Text style={styles.envCardTitle}>Voice Input</Text>
                <View style={styles.envBadge}>
                  <Text style={styles.envBadgeText}>
                    {voiceInputMode === 'ptt' ? 'Hold to Talk' : 'Hands-Free'}
                  </Text>
                </View>
              </View>
              <View style={styles.pillRow}>
                <Pressable
                  onPress={() => onChangeVoiceInputMode('ptt')}
                  style={({ pressed }) => [
                    styles.choicePill,
                    voiceInputMode === 'ptt' && styles.choicePillSelected,
                    pressed && styles.btnPressed,
                  ]}
                >
                  <Text style={styles.choicePillText}>Hold to Talk</Text>
                </Pressable>
                <Pressable
                  onPress={() => onChangeVoiceInputMode('vad')}
                  style={({ pressed }) => [
                    styles.choicePill,
                    voiceInputMode === 'vad' && styles.choicePillSelected,
                    pressed && styles.btnPressed,
                  ]}
                >
                  <Text style={styles.choicePillText}>Hands-Free</Text>
                </Pressable>
              </View>
            </View>
          ) : null}

          <Pressable
            onPress={() => setShowAdvanced(prev => !prev)}
            style={({ pressed }) => [styles.advancedToggle, pressed && styles.btnPressed]}
          >
            <Text style={styles.advancedToggleText}>
              {showAdvanced ? 'Hide Advanced & Diagnostics ▲' : 'Advanced & Diagnostics ▼'}
            </Text>
          </Pressable>

          {showAdvanced ? (
            <>
              <View style={styles.section}>
            <View style={styles.labelRow}>
              <Text style={styles.label}>OpenAI API Key</Text>
              {hasEnvKey ? (
                <View style={styles.envBadge}>
                  <Text style={styles.envBadgeText}>Loaded from .env</Text>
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
              autoComplete="off"
              spellCheck={false}
              textContentType="none"
              importantForAutofill="no"
              clearButtonMode="while-editing"
              returnKeyType="done"
              onSubmitEditing={handleSave}
              style={styles.input}
            />

            <View style={styles.actionRow}>
              {onPasteFromClipboard ? (
                <Pressable
                  style={({ pressed }) => [
                    styles.actionBtn,
                    styles.pasteBtn,
                    pressed && styles.btnPressed,
                  ]}
                  onPress={() => {
                    void handlePaste();
                  }}
                >
                  <Text style={styles.actionBtnText}>Paste Key</Text>
                </Pressable>
              ) : null}

              <Pressable
                style={({ pressed }) => [styles.actionBtn, pressed && styles.btnPressed]}
                onPress={() => setShowKey(v => !v)}
              >
                <Text style={styles.actionBtnText}>{showKey ? 'Hide Key' : 'Show Key'}</Text>
              </Pressable>

              {pasteNote ? <Text style={styles.pasteNote}>{pasteNote}</Text> : null}
            </View>
          </View>

          <View style={styles.envCard}>
            <View style={styles.cardHeaderRow}>
              <Text style={styles.envCardTitle}>Durable Context Harness</Text>
              <Pressable
                disabled={isCompressing || chat.messages.length < 4}
                onPress={onCompressNow}
                style={({ pressed }) => [
                  styles.miniBtn,
                  (isCompressing || chat.messages.length < 4) && styles.miniBtnDisabled,
                  pressed && styles.btnPressed,
                ]}
              >
                <Text style={styles.miniBtnText}>
                  {isCompressing ? 'Compressing…' : 'Compress Now'}
                </Text>
              </Pressable>
            </View>
            <View style={styles.envRow}>
              <Text style={styles.envKey}>Stored Turns</Text>
              <Text style={styles.envVal}>{chat.messages.length}</Text>
            </View>
            <View style={styles.envRow}>
              <Text style={styles.envKey}>Compressed Turns</Text>
              <Text style={styles.envVal}>
                {chat.memory.compressedUpToIndex} ({chat.memory.compressionCount}x)
              </Text>
            </View>
            <View style={styles.envRow}>
              <Text style={styles.envKey}>Ambient Context</Text>
              <Text style={styles.envVal}>{chat.ambient.utterances.length} lines</Text>
            </View>
            {chat.memory.summary ? (
              <Text numberOfLines={3} style={styles.memoryPreview}>
                {chat.memory.summary}
              </Text>
            ) : null}
          </View>

          <View style={styles.envCard}>
            <Text style={styles.envCardTitle}>Model Config (.env)</Text>
            <View style={styles.envRow}>
              <Text style={styles.envKey}>Realtime</Text>
              <Text style={styles.envVal}>{ENV.realtimeModel}</Text>
            </View>
            <View style={styles.envRow}>
              <Text style={styles.envKey}>Active Voice</Text>
              <Text style={styles.envVal}>{activeVoice}</Text>
            </View>
            <View style={styles.envRow}>
              <Text style={styles.envKey}>Sub-Agents</Text>
              <Text style={styles.envVal}>{ENV.sceneDesignerModel}</Text>
            </View>
            <View style={styles.envRow}>
              <Text style={styles.envKey}>Transcription</Text>
              <Text style={styles.envVal}>{ENV.transcriptionModel}</Text>
            </View>
                <View style={styles.envRow}>
                  <Text style={styles.envKey}>Noise / VAD</Text>
                  <Text style={styles.envVal}>
                    {ENV.noiseReduction} · {ENV.turnDetection} ({ENV.vadThreshold})
                  </Text>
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
            <Text style={styles.saveText}>Save & Done</Text>
          </Pressable>
        </View>
      </KeyboardAvoidingView>
    </View>
  );

  if (isNativeSheet) {
    return (
      <Modal
        visible
        animationType="slide"
        presentationStyle="pageSheet"
        onRequestClose={onClose}
      >
        {innerContent}
      </Modal>
    );
  }

  return (
    <View style={styles.backdrop}>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
      {innerContent}
    </View>
  );
}

const styles = StyleSheet.create({
  flex: {
    flex: 1,
  },
  accountHeroRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
  },
  accountAvatar: {
    width: 38,
    height: 38,
    borderRadius: 999,
    backgroundColor: theme.sun,
    borderWidth: 2,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  accountAvatarText: {
    fontFamily: fonts.display,
    fontSize: 16,
    fontWeight: '800',
    color: theme.ink,
  },
  accountHeroTitle: {
    fontFamily: fonts.display,
    fontSize: 14,
    fontWeight: '800',
    color: theme.ink,
  },
  accountHeroMeta: {
    fontFamily: fonts.body,
    fontSize: 11.5,
    color: theme.inkSoft,
  },
  advancedToggle: {
    paddingVertical: 11,
    paddingHorizontal: 14,
    borderRadius: 14,
    backgroundColor: theme.surfaceTint,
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
  sheetRoot: {
    flex: 1,
    backgroundColor: theme.surface,
  },
  backdrop: {
    ...StyleSheet.absoluteFillObject,
    backgroundColor: 'rgba(28, 25, 23, 0.45)',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 20,
    zIndex: 50,
  },
  card: {
    width: '100%',
    maxWidth: 440,
    maxHeight: '88%',
    backgroundColor: theme.surface,
    borderRadius: 22,
    borderWidth: 2.5,
    borderBottomWidth: 5,
    borderColor: theme.ink,
    overflow: 'hidden',
  },
  macScroll: {
    flexGrow: 0,
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 15,
    borderBottomWidth: 2,
    borderBottomColor: theme.ink,
    backgroundColor: theme.sunSoft,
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
    borderRadius: 15,
    backgroundColor: theme.surface,
    borderWidth: 2,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: {
    fontSize: 13,
    fontWeight: '800',
    color: theme.ink,
  },
  body: {
    padding: 18,
    gap: 16,
  },
  section: {
    gap: 9,
  },
  labelRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  label: {
    fontFamily: fonts.display,
    fontSize: 14,
    fontWeight: '700',
    color: theme.ink,
  },
  envBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: theme.mintSoft,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  envBadgeText: {
    fontFamily: fonts.display,
    fontSize: 10,
    fontWeight: '700',
    color: theme.ink,
  },
  input: {
    height: 46,
    paddingHorizontal: 13,
    borderRadius: 14,
    backgroundColor: theme.bg,
    borderWidth: 2,
    borderColor: theme.ink,
    fontFamily: fonts.mono,
    color: theme.ink,
    fontSize: 14,
  },
  actionRow: {
    flexDirection: 'row',
    alignItems: 'center',
    flexWrap: 'wrap',
    gap: 8,
  },
  actionBtn: {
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
  pasteBtn: {
    backgroundColor: theme.sun,
  },
  btnPressed: {
    borderBottomWidth: 2,
    transform: [{ translateY: 1.5 }],
  },
  actionBtnText: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '800',
    color: theme.ink,
  },
  pasteNote: {
    fontFamily: fonts.body,
    fontSize: 12,
    fontWeight: '600',
    color: theme.mint,
  },
  envCard: {
    borderRadius: 16,
    backgroundColor: theme.bg,
    borderWidth: 2,
    borderColor: theme.ink,
    padding: 14,
    gap: 7,
  },
  authCard: {
    borderRadius: 16,
    backgroundColor: theme.sunSoft,
    borderWidth: 2,
    borderColor: theme.ink,
    padding: 14,
    gap: 10,
  },
  bouncerBox: {
    backgroundColor: theme.surface,
    borderRadius: 14,
    borderWidth: 2,
    borderColor: theme.ink,
    padding: 11,
    alignItems: 'center',
    gap: 8,
  },
  bouncerCodeText: {
    fontFamily: fonts.mono,
    fontSize: 22,
    fontWeight: '800',
    letterSpacing: 3,
    color: theme.ink,
  },
  bouncerBtn: {
    backgroundColor: theme.coral,
  },
  bouncerBtnText: {
    fontFamily: fonts.display,
    fontSize: 13,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  orLabel: {
    fontFamily: fonts.body,
    fontSize: 11.5,
    fontWeight: '600',
    color: theme.inkSoft,
    marginTop: 2,
  },
  profileCard: {
    borderRadius: 16,
    backgroundColor: theme.bg,
    borderWidth: 2,
    borderBottomWidth: 3.5,
    borderColor: theme.ink,
    padding: 14,
    gap: 10,
  },
  profileBadgesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    flexShrink: 1,
  },
  cefrBadge: {
    paddingHorizontal: 8,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: theme.sun,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  cefrBadgeText: {
    fontFamily: fonts.display,
    fontSize: 10,
    fontWeight: '800',
    color: theme.ink,
  },
  confBadge: {
    paddingHorizontal: 7,
    paddingVertical: 2,
    borderRadius: 999,
    backgroundColor: theme.mintSoft,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  confBadgeText: {
    fontFamily: fonts.mono,
    fontSize: 9.5,
    fontWeight: '700',
    color: theme.ink,
  },
  subSkillsList: {
    gap: 5,
  },
  subSkillRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  subSkillLabel: {
    width: 66,
    fontFamily: fonts.body,
    fontSize: 11.5,
    fontWeight: '600',
    color: theme.inkSoft,
  },
  subSkillTrack: {
    flex: 1,
    height: 8,
    borderRadius: 999,
    backgroundColor: theme.surface,
    borderWidth: 1.5,
    borderColor: theme.ink,
    overflow: 'hidden',
  },
  subSkillFill: {
    height: '100%',
  },
  subSkillVal: {
    width: 24,
    textAlign: 'right',
    fontFamily: fonts.mono,
    fontSize: 10.5,
    color: theme.ink,
  },
  chipWrap: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  milestoneChip: {
    maxWidth: '100%',
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: theme.mintSoft,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  milestoneChipText: {
    fontFamily: fonts.body,
    fontSize: 11,
    fontWeight: '700',
    color: theme.ink,
  },
  profileField: {
    gap: 5,
  },
  profileSubLabel: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '700',
    color: theme.inkSoft,
  },
  profileInput: {
    height: 38,
    paddingHorizontal: 11,
    borderRadius: 12,
    backgroundColor: theme.surface,
    borderWidth: 2,
    borderColor: theme.ink,
    fontFamily: fonts.body,
    color: theme.ink,
    fontSize: 13,
  },
  interestChip: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: theme.cobaltSoft,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  interestChipText: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '700',
    color: theme.ink,
  },
  pillRow: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    gap: 6,
  },
  choicePill: {
    paddingHorizontal: 11,
    paddingVertical: 5,
    borderRadius: 999,
    backgroundColor: theme.surface,
    borderWidth: 1.5,
    borderBottomWidth: 3,
    borderColor: theme.ink,
  },
  choicePillSelected: {
    backgroundColor: theme.sun,
  },
  choicePillText: {
    fontFamily: fonts.display,
    fontSize: 11.5,
    fontWeight: '800',
    color: theme.ink,
  },
  otherLangsBlock: {
    paddingTop: 8,
    borderTopWidth: 1,
    borderTopColor: 'rgba(28, 25, 23, 0.14)',
    gap: 6,
  },
  otherLangBadge: {
    paddingHorizontal: 9,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: theme.surfaceTint,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  otherLangBadgeText: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '700',
    color: theme.ink,
  },
  authSuccess: {
    fontFamily: fonts.body,
    fontSize: 12,
    fontWeight: '700',
    color: theme.mint,
  },
  authError: {
    fontFamily: fonts.body,
    fontSize: 12,
    fontWeight: '700',
    color: theme.danger,
  },
  inviteBlock: {
    marginTop: 4,
    paddingTop: 10,
    borderTopWidth: 1.5,
    borderTopColor: theme.ink,
    gap: 8,
  },
  inviteHeading: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '800',
    letterSpacing: 0.6,
    textTransform: 'uppercase',
    color: theme.inkSoft,
  },
  inviteInputRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  inviteRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 8,
  },
  inviteEmailText: {
    flex: 1,
    fontFamily: fonts.mono,
    fontSize: 12,
    color: theme.ink,
  },
  removeBtn: {
    paddingHorizontal: 9,
    paddingVertical: 4,
    borderRadius: 999,
    borderWidth: 1.5,
    borderColor: theme.ink,
    backgroundColor: theme.dangerSoft,
  },
  removeBtnText: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '800',
    color: theme.danger,
  },
  cardHeaderRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: 2,
  },
  envCardTitle: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '800',
    color: theme.inkSoft,
    textTransform: 'uppercase',
    letterSpacing: 0.5,
  },
  miniBtn: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 999,
    backgroundColor: theme.cobaltSoft,
    borderWidth: 1.5,
    borderBottomWidth: 2.5,
    borderColor: theme.ink,
  },
  miniBtnDisabled: {
    opacity: 0.45,
  },
  miniBtnText: {
    fontFamily: fonts.display,
    fontSize: 11,
    fontWeight: '800',
    color: theme.ink,
  },
  envRow: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  envKey: {
    fontFamily: fonts.body,
    fontSize: 13,
    fontWeight: '600',
    color: theme.inkSoft,
  },
  envVal: {
    fontFamily: fonts.mono,
    fontSize: 11,
    color: theme.ink,
  },
  memoryPreview: {
    marginTop: 4,
    paddingTop: 6,
    borderTopWidth: 1,
    borderTopColor: 'rgba(28, 25, 23, 0.12)',
    fontFamily: fonts.body,
    fontSize: 12,
    lineHeight: 17,
    color: theme.inkSoft,
  },
  footer: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 18,
    paddingVertical: 14,
    paddingBottom: Platform.OS === 'ios' ? 24 : 14,
    borderTopWidth: 2,
    borderTopColor: theme.ink,
    backgroundColor: theme.bg,
  },
  clearBtn: {
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderRadius: 999,
    borderWidth: 2,
    borderColor: theme.ink,
    backgroundColor: theme.dangerSoft,
  },
  clearText: {
    fontFamily: fonts.display,
    fontSize: 13,
    fontWeight: '700',
    color: theme.danger,
  },
  saveBtn: {
    height: 42,
    paddingHorizontal: 22,
    borderRadius: 999,
    backgroundColor: theme.coral,
    borderWidth: 2,
    borderBottomWidth: 4,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  saveText: {
    fontFamily: fonts.display,
    fontSize: 14,
    fontWeight: '800',
    color: '#FFFFFF',
  },
});
