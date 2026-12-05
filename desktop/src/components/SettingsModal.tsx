import { useEffect, useMemo, useState } from 'react';
import { isWebRuntime } from '../platform/webBridge';
import { ChevronIcon, CloseIcon } from './Icons';
import {
  addInvite,
  EMPTY_LEARNER_PROFILE,
  getActiveProficiency,
  listInvites,
  normalizeLanguageKey,
  pollBouncerDeviceLogin,
  removeInvite,
  requestMagicLink,
  resolveVoiceForLanguage,
  startBouncerDeviceLogin,
  verifyMagicCode,
  type AuthUser,
  type BouncerDeviceStartResult,
  type CefrLevel,
  type ChatState,
  type CorrectionStyle,
  type InviteRecord,
  type LearnerProfilePatch,
  type ModelEnvConfig,
  type VoiceInputMode,
} from '@openspeak/core';

const SELF_REPORT_CEFR_OPTIONS: readonly CefrLevel[] = ['A1', 'A2', 'B1', 'B2', 'C1'];

const CORRECTION_STYLE_OPTIONS: ReadonlyArray<{
  value: CorrectionStyle;
  label: string;
}> = [
  { value: 'gentle_recast', label: 'Gentle' },
  { value: 'explicit_brief', label: 'Direct' },
  { value: 'flow_first', label: 'Flow' },
];

function formatConfidenceLabel(confidence: number, assessedTurns: number): string {
  if (assessedTurns === 0) {
    return 'Initial estimate';
  }
  if (confidence < 0.35) {
    return `Early · ${assessedTurns} turns`;
  }
  if (confidence < 0.65) {
    return `Calibrating · ${assessedTurns} turns`;
  }
  return `Confident · ${assessedTurns} turns`;
}

interface SettingsModalProps {
  config: ModelEnvConfig;
  apiKey: string;
  chat: ChatState;
  isCompressing: boolean;
  authUser: AuthUser | null;
  voiceInputMode?: VoiceInputMode;
  onChangeVoiceInputMode?: (mode: VoiceInputMode) => void;
  onSignedIn: (token: string, user: AuthUser) => void;
  onSignOut: () => void;
  onSaveApiKey: (nextApiKey: string) => void;
  onSaveProfile: (patch: LearnerProfilePatch) => Promise<void> | void;
  onCompressNow: () => void;
  onClearChat: () => void;
  onClose: () => void;
}

export function SettingsModal({
  config,
  apiKey,
  chat,
  isCompressing,
  authUser,
  voiceInputMode = 'ptt',
  onChangeVoiceInputMode,
  onSignedIn,
  onSignOut,
  onSaveApiKey,
  onSaveProfile,
  onCompressNow,
  onClearChat,
  onClose,
}: SettingsModalProps) {
  const profile = chat.profile ?? EMPTY_LEARNER_PROFILE;
  const activeLangKey = normalizeLanguageKey(chat.learningLanguage);
  const activeProficiency = getActiveProficiency(chat);
  const allProficiencies = useMemo(
    () => Object.values(chat.proficiencyByLanguage ?? {}),
    [chat.proficiencyByLanguage],
  );
  const otherProficiencies = useMemo(
    () => allProficiencies.filter(p => p.languageKey !== activeLangKey),
    [activeLangKey, allProficiencies],
  );

  const srsStats = useMemo(() => {
    const items = chat.lexicalItems ?? [];
    const scoped = activeLangKey
      ? items.filter(i => normalizeLanguageKey(i.languageKey) === activeLangKey)
      : items;
    const now = Date.now();
    const due = scoped.filter(i => i.state !== 'mastered' && i.dueAt <= now).length;
    return { total: scoped.length, due };
  }, [activeLangKey, chat.lexicalItems]);

  const [draftKey, setDraftKey] = useState(apiKey);
  const [occupation, setOccupation] = useState(profile.occupation);
  const [interests, setInterests] = useState<string[]>(profile.interests);
  const [interestInput, setInterestInput] = useState('');
  const [languageGoal, setLanguageGoal] = useState(
    activeLangKey ? profile.goalsByLanguage[activeLangKey] ?? '' : '',
  );
  const [correctionStyle, setCorrectionStyle] = useState<CorrectionStyle>(
    profile.correctionStyle,
  );
  const [selectedCefr, setSelectedCefr] = useState<CefrLevel | null>(
    activeProficiency?.selfReportedCefr ?? activeProficiency?.cefr ?? null,
  );
  const [cefrChanged, setCefrChanged] = useState(false);
  const [profileDirty, setProfileDirty] = useState(false);
  const [profileSaving, setProfileSaving] = useState(false);
  const [profileSavedMsg, setProfileSavedMsg] = useState<string | null>(null);

  const [emailInput, setEmailInput] = useState('');
  const [codeInput, setCodeInput] = useState('');
  const [codeSentTo, setCodeSentTo] = useState<string | null>(null);
  const [bouncerSession, setBouncerSession] = useState<BouncerDeviceStartResult | null>(null);
  const [bouncerBusy, setBouncerBusy] = useState(false);
  const [authBusy, setAuthBusy] = useState(false);
  const [authStatus, setAuthStatus] = useState<string | null>(null);
  const [authError, setAuthError] = useState<string | null>(null);

  const [invites, setInvites] = useState<InviteRecord[]>([]);
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteBusy, setInviteBusy] = useState(false);

  const [logPath, setLogPath] = useState('');
  const [recentLogs, setRecentLogs] = useState('');
  const [showLogs, setShowLogs] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const hasServerUrl = config.tokenServerUrl.trim().length > 0;
  const activeVoice = chat.activeVoice || resolveVoiceForLanguage(chat.learningLanguage, config);
  const isRawUserId = Boolean(authUser?.email.startsWith('usr_'));
  const displayAccountTitle = authUser
    ? isRawUserId
      ? 'Bouncer Account'
      : authUser.email
    : '';
  const displayInitial = authUser
    ? (isRawUserId ? 'B' : authUser.email.trim()[0] || 'U').toUpperCase()
    : '?';

  useEffect(() => {
    void window.openspeak.getLogPath().then(setLogPath);
  }, []);

  useEffect(() => {
    if (!showLogs) {
      return;
    }
    void window.openspeak.readRecentLogs(80).then(setRecentLogs);
  }, [showLogs]);

  useEffect(() => {
    if (!hasServerUrl || authUser?.role !== 'admin') {
      return;
    }
    let cancelled = false;
    void listInvites(config).then(rows => {
      if (!cancelled) {
        setInvites(rows);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [authUser?.role, config, hasServerUrl]);

  // Poll Bouncer device login while a device session is active
  useEffect(() => {
    if (!bouncerSession || authUser) {
      return;
    }
    let cancelled = false;
    let timerId: number | null = null;
    let intervalMs = Math.max(2, bouncerSession.interval) * 1000;

    const pollOnce = async () => {
      if (cancelled) {
        return;
      }
      try {
        const res = await pollBouncerDeviceLogin(config, {
          deviceCode: bouncerSession.deviceCode,
          configId: bouncerSession.configId,
        });
        if (cancelled) {
          return;
        }
        if (res.status === 'approved') {
          setBouncerSession(null);
          setAuthStatus(`Signed in via Bouncer as ${res.user.email}`);
          onSignedIn(res.token, res.user);
          return;
        }
        intervalMs = Math.max(2, res.interval) * 1000;
        timerId = window.setTimeout(() => {
          void pollOnce();
        }, intervalMs);
      } catch (err) {
        if (!cancelled) {
          setBouncerSession(null);
          setAuthError(err instanceof Error ? err.message : 'Bouncer login failed.');
        }
      }
    };

    timerId = window.setTimeout(() => {
      void pollOnce();
    }, intervalMs);

    return () => {
      cancelled = true;
      if (timerId !== null) {
        window.clearTimeout(timerId);
      }
    };
  }, [authUser, bouncerSession, config, onSignedIn]);

  const handleStartBouncerLogin = async () => {
    if (isWebRuntime()) {
      window.location.href = '/auth/bouncer/login';
      return;
    }
    setBouncerBusy(true);
    setAuthError(null);
    setAuthStatus(null);
    try {
      const started = await startBouncerDeviceLogin(config);
      setBouncerSession(started);
      setAuthStatus(`Approve code ${started.userCode} in your browser to finish signing in.`);
      void window.openspeak.openExternal(started.verificationUriComplete);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Could not start Bouncer login.');
    } finally {
      setBouncerBusy(false);
    }
  };

  const handleSendMagicLink = async () => {
    const clean = emailInput.trim().toLowerCase();
    if (!clean) {
      setAuthError('Enter your invited email address first.');
      return;
    }
    setAuthBusy(true);
    setAuthError(null);
    setAuthStatus(null);
    try {
      await requestMagicLink(config, clean);
      setCodeSentTo(clean);
      setAuthStatus(`Sent a magic link & 6-digit code to ${clean}`);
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
      const result = await verifyMagicCode(config, cleanEmail, cleanCode);
      setCodeInput('');
      setCodeSentTo(null);
      setAuthStatus(`Signed in as ${result.user.email}`);
      onSignedIn(result.token, result.user);
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Verification failed.');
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
      await addInvite(config, clean, 'member');
      setInviteEmail('');
      setInvites(await listInvites(config));
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Failed to invite email.');
    } finally {
      setInviteBusy(false);
    }
  };

  const handleRemoveInvite = async (email: string) => {
    setInviteBusy(true);
    setAuthError(null);
    try {
      await removeInvite(config, email);
      setInvites(await listInvites(config));
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Failed to revoke invite.');
    } finally {
      setInviteBusy(false);
    }
  };

  const handleAddInterest = () => {
    const clean = interestInput.trim();
    if (!clean) {
      return;
    }
    const lower = clean.toLowerCase();
    if (interests.some(i => i.toLowerCase() === lower) || interests.length >= 20) {
      setInterestInput('');
      return;
    }
    setInterests(prev => [...prev, clean]);
    setInterestInput('');
    setProfileDirty(true);
    setProfileSavedMsg(null);
  };

  const handleRemoveInterest = (tag: string) => {
    setInterests(prev => prev.filter(i => i !== tag));
    setProfileDirty(true);
    setProfileSavedMsg(null);
  };

  const buildProfilePatch = (): LearnerProfilePatch => {
    const trimmedInterest = interestInput.trim();
    const finalInterests =
      trimmedInterest &&
      interests.length < 20 &&
      !interests.some(i => i.toLowerCase() === trimmedInterest.toLowerCase())
        ? [...interests, trimmedInterest]
        : interests;

    const patch: LearnerProfilePatch = {
      occupation: occupation.trim(),
      replaceInterests: finalInterests,
      correctionStyle,
    };
    if (activeLangKey) {
      patch.languageKey = activeLangKey;
      patch.languageGoal = languageGoal.trim();
      if (cefrChanged && selectedCefr) {
        patch.selfReportedCefr = selectedCefr;
      }
    }
    return patch;
  };

  const handleSaveProfileClick = async () => {
    setProfileSaving(true);
    setProfileSavedMsg(null);
    try {
      const patch = buildProfilePatch();
      if (interestInput.trim()) {
        setInterests(patch.replaceInterests ?? interests);
        setInterestInput('');
      }
      await onSaveProfile(patch);
      setProfileDirty(false);
      setCefrChanged(false);
      setProfileSavedMsg('Saved!');
    } finally {
      setProfileSaving(false);
    }
  };

  const subSkillRows = activeProficiency
    ? [
        { label: 'Fluency', score: activeProficiency.subSkills.speakingFluency },
        { label: 'Vocab', score: activeProficiency.subSkills.lexicalRange },
        { label: 'Grammar', score: activeProficiency.subSkills.grammarAccuracy },
        { label: 'Listening', score: activeProficiency.subSkills.listeningComprehension },
        { label: 'Pragmatics', score: activeProficiency.subSkills.pragmatics },
      ]
    : [];

  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" onClick={e => e.stopPropagation()}>
        <div className="sheet-grabber-wrap" aria-hidden="true">
          <div className="sheet-grabber" />
        </div>
        <div className="sheet-header">
          <span className="sheet-title">Account &amp; Settings</span>
          <button
            type="button"
            className="sheet-close-btn"
            onClick={onClose}
            aria-label="Close settings"
          >
            <CloseIcon size={12} />
          </button>
        </div>

        <div className="sheet-body">
          {hasServerUrl ? (
            <div className="card account-hero-card">
              {authUser ? (
                <div className="account-hero-row">
                  <div className="account-avatar" aria-hidden="true">
                    {displayInitial}
                  </div>
                  <div className="account-identity">
                    <div className="account-name-row">
                      <span className="account-name" title={authUser.email}>
                        {displayAccountTitle}
                      </span>
                      <span className="badge">{authUser.role}</span>
                    </div>
                    <span className="account-sub">
                      {isRawUserId
                        ? `ID ${authUser.email.slice(0, 14)}…`
                        : authUser.provider === 'bouncer'
                          ? 'Signed in via Bouncer'
                          : 'Signed in'}
                    </span>
                  </div>
                  <button type="button" className="btn-pill account-signout-btn" onClick={onSignOut}>
                    Sign Out
                  </button>
                </div>
              ) : (
                <>
                  <div className="card-title-row">
                    <span className="card-title">Account</span>
                    <span className="badge">Bouncer</span>
                  </div>
                  {bouncerSession ? (
                    <div className="bouncer-code-box">
                      <span className="kv-k">Confirm this code on Bouncer</span>
                      <div className="bouncer-code-val">{bouncerSession.userCode}</div>
                      <div className="btn-row" style={{ justifyContent: 'center' }}>
                        <button
                          type="button"
                          className="btn-pill sun"
                          onClick={() =>
                            void window.openspeak.openExternal(
                              bouncerSession.verificationUriComplete,
                            )
                          }
                        >
                          Open Bouncer
                        </button>
                        <button
                          type="button"
                          className="btn-pill"
                          onClick={() => {
                            setBouncerSession(null);
                            setAuthStatus(null);
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    </div>
                  ) : (
                    <div className="btn-row">
                      <button
                        type="button"
                        className="btn-pill coral"
                        style={{ width: '100%', height: 40, fontSize: 13.5 }}
                        disabled={bouncerBusy}
                        onClick={() => void handleStartBouncerLogin()}
                      >
                        {bouncerBusy ? 'Starting Bouncer…' : 'Sign in with Bouncer'}
                      </button>
                    </div>
                  )}

                  {!isWebRuntime() ? (
                    <div className="email-fallback-box">
                      <span className="kv-k">Or sign in with email code</span>
                      <input
                        className="field field-compact"
                        type="email"
                        placeholder="you@example.com"
                        value={emailInput}
                        onChange={e => setEmailInput(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') {
                            void handleSendMagicLink();
                          }
                        }}
                      />
                      <div className="btn-row">
                        <button
                          type="button"
                          className="btn-pill sun"
                          disabled={authBusy}
                          onClick={() => void handleSendMagicLink()}
                        >
                          {authBusy ? 'Sending…' : codeSentTo ? 'Resend Link & Code' : 'Send Magic Link'}
                        </button>
                      </div>
                      {codeSentTo ? (
                        <>
                          <input
                            className="field field-compact"
                            inputMode="numeric"
                            maxLength={6}
                            placeholder="6-digit code from email"
                            value={codeInput}
                            onChange={e => setCodeInput(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') {
                                void handleVerifyCode();
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="btn-pill coral"
                            disabled={authBusy || codeInput.trim().length < 6}
                            onClick={() => void handleVerifyCode()}
                          >
                            {authBusy ? 'Verifying…' : 'Verify Code & Sign In'}
                          </button>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </>
              )}

              {authStatus ? (
                <div style={{ fontSize: 12, fontWeight: 700, color: '#1FB881' }}>{authStatus}</div>
              ) : null}
              {authError ? (
                <div style={{ fontSize: 12, fontWeight: 700, color: '#E11D48' }}>{authError}</div>
              ) : null}
            </div>
          ) : null}

          <div className="card learning-card">
            <div className="card-title-row">
              <span className="card-title">Learning &amp; Voice</span>
              <span className="cefr-sticker">
                {chat.learningLanguage
                  ? `${chat.learningLanguage}${activeProficiency ? ` · ${activeProficiency.cefr}` : ''}`
                  : 'No language yet'}
              </span>
            </div>

            {activeProficiency || chat.learningLanguage ? (
              <div className="learning-meta-row">
                <span className="learning-meta-text">
                  {activeProficiency
                    ? formatConfidenceLabel(
                        activeProficiency.confidence,
                        activeProficiency.assessedUserTurns,
                      )
                    : 'Start talking to calibrate'}
                </span>
                <span className="srs-pill">
                  {srsStats.total} phrases · {srsStats.due} due
                </span>
              </div>
            ) : null}

            {activeProficiency && activeProficiency.assessedUserTurns > 0 ? (
              <div className="subskills-list">
                {subSkillRows.map(row => {
                  const pct = Math.max(4, Math.min(100, Math.round((row.score / 6) * 100)));
                  return (
                    <div key={row.label} className="subskill-row">
                      <span className="subskill-label">{row.label}</span>
                      <div className="subskill-track">
                        <div className="subskill-fill" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="subskill-val">{row.score.toFixed(1)}</span>
                    </div>
                  );
                })}
              </div>
            ) : null}

            {activeProficiency && activeProficiency.milestones.length > 0 ? (
              <div className="milestone-row">
                {activeProficiency.milestones.slice(0, 3).map(m => (
                  <span key={m.id} className="milestone-chip" title={m.statement}>
                    ✓ {m.level} {m.statement}
                  </span>
                ))}
              </div>
            ) : null}

            {chat.learningLanguage ? (
              <div className="profile-group">
                <span className="profile-label">Level</span>
                <div className="cefr-picker-row">
                  {SELF_REPORT_CEFR_OPTIONS.map(level => {
                    const isSelected = selectedCefr === level;
                    return (
                      <button
                        key={level}
                        type="button"
                        className={`cefr-pick-btn ${isSelected ? 'active' : ''}`}
                        onClick={() => {
                          setSelectedCefr(level);
                          setCefrChanged(true);
                          setProfileDirty(true);
                          setProfileSavedMsg(null);
                        }}
                      >
                        {level}
                      </button>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {onChangeVoiceInputMode ? (
              <div className="profile-group">
                <span className="profile-label">Voice Input</span>
                <div className="style-pills-row">
                  <button
                    type="button"
                    className={`style-pill-btn ${voiceInputMode === 'ptt' ? 'active' : ''}`}
                    onClick={() => onChangeVoiceInputMode('ptt')}
                  >
                    Push-to-Talk
                  </button>
                  <button
                    type="button"
                    className={`style-pill-btn ${voiceInputMode === 'vad' ? 'active' : ''}`}
                    onClick={() => onChangeVoiceInputMode('vad')}
                  >
                    Hands-Free
                  </button>
                </div>
              </div>
            ) : null}

            <div className="profile-group">
              <span className="profile-label">Correction Style</span>
              <div className="style-pills-row">
                {CORRECTION_STYLE_OPTIONS.map(opt => (
                  <button
                    key={opt.value}
                    type="button"
                    className={`style-pill-btn ${correctionStyle === opt.value ? 'active' : ''}`}
                    onClick={() => {
                      setCorrectionStyle(opt.value);
                      setProfileDirty(true);
                      setProfileSavedMsg(null);
                    }}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="profile-divider" />
            <span className="card-title">About You</span>

            <div className="profile-group">
              <span className="profile-label">Occupation</span>
              <input
                className="field field-compact"
                placeholder="e.g. Systems engineer, designer, student…"
                value={occupation}
                onChange={e => {
                  setOccupation(e.target.value);
                  setProfileDirty(true);
                  setProfileSavedMsg(null);
                }}
              />
            </div>

            <div className="profile-group">
              <span className="profile-label">Interests</span>
              {interests.length > 0 ? (
                <div className="chips-wrap">
                  {interests.map(tag => (
                    <span key={tag} className="interest-chip">
                      <span>{tag}</span>
                      <button
                        type="button"
                        className="chip-remove"
                        onClick={() => handleRemoveInterest(tag)}
                        aria-label={`Remove ${tag}`}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : null}
              <div className="btn-row" style={{ flexWrap: 'nowrap' }}>
                <input
                  className="field field-compact"
                  style={{ flex: 1 }}
                  placeholder="Add interest (e.g. coffee, cycling…)"
                  value={interestInput}
                  onChange={e => setInterestInput(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      handleAddInterest();
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn-pill sun"
                  style={{ height: 36, padding: '0 14px', flexShrink: 0 }}
                  disabled={!interestInput.trim() || interests.length >= 20}
                  onClick={handleAddInterest}
                >
                  Add
                </button>
              </div>
            </div>

            {chat.learningLanguage ? (
              <div className="profile-group">
                <span className="profile-label">Goal for {chat.learningLanguage}</span>
                <input
                  className="field field-compact"
                  placeholder={`e.g. Chat naturally with locals in ${chat.learningLanguage}`}
                  value={languageGoal}
                  onChange={e => {
                    setLanguageGoal(e.target.value);
                    setProfileDirty(true);
                    setProfileSavedMsg(null);
                  }}
                />
              </div>
            ) : null}

            {profileDirty || interestInput.trim() || profileSavedMsg ? (
              <div className="profile-save-row">
                <button
                  type="button"
                  className="btn-pill mint"
                  style={{ height: 32, fontSize: 12 }}
                  disabled={profileSaving || (!profileDirty && !interestInput.trim())}
                  onClick={() => void handleSaveProfileClick()}
                >
                  {profileSaving ? 'Saving…' : 'Save Profile'}
                </button>
                {profileSavedMsg ? (
                  <span className="profile-saved-note">{profileSavedMsg}</span>
                ) : null}
              </div>
            ) : null}

            {otherProficiencies.length > 0 ? (
              <div className="other-langs-row">
                <span className="profile-label">Other languages</span>
                <div className="chips-wrap">
                  {otherProficiencies.map(p => (
                    <span key={p.languageKey} className="other-lang-badge">
                      {p.displayName} · {p.cefr}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
          </div>

          {!hasServerUrl ? (
            <div className="card">
              <span className="card-title">OpenAI API Key (Direct Mode)</span>
              <input
                className="field"
                type="password"
                placeholder="sk-..."
                value={draftKey}
                onChange={e => setDraftKey(e.target.value)}
              />
            </div>
          ) : null}

          <div className="advanced-accordion">
            <button
              type="button"
              className="advanced-toggle-btn"
              onClick={() => setShowAdvanced(prev => !prev)}
              aria-expanded={showAdvanced}
            >
              <span>Advanced &amp; Diagnostics</span>
              <ChevronIcon size={14} direction={showAdvanced ? 'up' : 'down'} />
            </button>

            {showAdvanced ? (
              <div className="advanced-body">
                {hasServerUrl && authUser?.role === 'admin' ? (
                  <div className="card">
                    <span className="card-title">Email Invite Allowlist ({invites.length})</span>
                    <div className="btn-row" style={{ flexWrap: 'nowrap' }}>
                      <input
                        className="field field-compact"
                        style={{ flex: 1 }}
                        placeholder="friend@example.com"
                        value={inviteEmail}
                        onChange={e => setInviteEmail(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') {
                            void handleAddInvite();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn-pill sun"
                        style={{ height: 34, flexShrink: 0 }}
                        disabled={inviteBusy || !inviteEmail.trim()}
                        onClick={() => void handleAddInvite()}
                      >
                        Invite
                      </button>
                    </div>
                    {invites.map(inv => (
                      <div key={inv.email} className="kv-row">
                        <span className="kv-v" style={{ textAlign: 'left' }}>
                          {inv.email} ({inv.role})
                        </span>
                        {inv.email !== authUser.email ? (
                          <button
                            type="button"
                            className="btn-pill danger"
                            style={{ height: 26, fontSize: 11, flexShrink: 0 }}
                            disabled={inviteBusy}
                            onClick={() => void handleRemoveInvite(inv.email)}
                          >
                            Revoke
                          </button>
                        ) : null}
                      </div>
                    ))}
                  </div>
                ) : null}

                <div className="card">
                  <div className="card-title-row">
                    <span className="card-title">Memory &amp; Context</span>
                    <button
                      type="button"
                      className="btn-pill"
                      style={{ height: 26, fontSize: 11 }}
                      disabled={isCompressing || chat.messages.length < 4}
                      onClick={onCompressNow}
                    >
                      {isCompressing ? 'Compressing…' : 'Compress Now'}
                    </button>
                  </div>
                  <div className="kv-row">
                    <span className="kv-k">Stored Turns</span>
                    <span className="kv-v">{chat.messages.length}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-k">Compressed Turns</span>
                    <span className="kv-v">
                      {chat.memory.compressedUpToIndex} ({chat.memory.compressionCount}x)
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-k">Ambient Lines</span>
                    <span className="kv-v">{chat.ambient.utterances.length}</span>
                  </div>
                </div>

                <div className="card">
                  <span className="card-title">Runtime &amp; Models</span>
                  <div className="kv-row">
                    <span className="kv-k">Server</span>
                    <span className="kv-v">
                      {hasServerUrl
                        ? config.tokenServerUrl.replace(/^https?:\/\//, '')
                        : 'Direct OpenAI'}
                    </span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-k">Realtime</span>
                    <span className="kv-v">{config.realtimeModel}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-k">Voice</span>
                    <span className="kv-v">{activeVoice}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-k">Subagents</span>
                    <span className="kv-v">{config.sceneDesignerModel}</span>
                  </div>
                  <div className="kv-row">
                    <span className="kv-k">Transcription</span>
                    <span className="kv-v">{config.transcriptionModel}</span>
                  </div>
                </div>

                <div className="card">
                  <div className="card-title-row">
                    <span className="card-title">Diagnostic Logs</span>
                    <button
                      type="button"
                      className="btn-pill"
                      style={{ height: 26, fontSize: 11 }}
                      onClick={() => {
                        if (showLogs) {
                          void window.openspeak.readRecentLogs(80).then(setRecentLogs);
                        } else {
                          setShowLogs(true);
                        }
                      }}
                    >
                      {showLogs ? 'Refresh' : 'View Logs'}
                    </button>
                  </div>
                  {logPath ? <div className="log-path-text">{logPath}</div> : null}
                  {showLogs ? <div className="log-box">{recentLogs || '(no log lines yet)'}</div> : null}
                </div>
              </div>
            ) : null}
          </div>
        </div>

        <div className="sheet-footer">
          <button
            type="button"
            className="btn-pill danger"
            onClick={() => {
              onClearChat();
              onClose();
            }}
          >
            Clear Chat
          </button>
          <button
            type="button"
            className="btn-pill coral"
            onClick={() => {
              onSaveApiKey(draftKey);
              if (profileDirty || interestInput.trim()) {
                void onSaveProfile(buildProfilePatch());
              }
              onClose();
            }}
          >
            {profileDirty || interestInput.trim() ? 'Save & Done' : 'Done'}
          </button>
        </div>
      </div>
    </div>
  );
}
