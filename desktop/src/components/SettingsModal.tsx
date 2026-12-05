import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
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
import { isWebRuntime } from '../platform/webBridge';
import { ChevronIcon, CloseIcon } from './Icons';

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
  const [draftKey, setDraftKey] = useState(apiKey);
  const [logPath, setLogPath] = useState('');
  const [recentLogs, setRecentLogs] = useState('');
  const [showLogs, setShowLogs] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);

  const vm = useMemo(
    () =>
      new SettingsModalController({
        config,
        chat,
        authUser,
        openExternalUrl: url => window.openspeak.openExternal(url),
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
      openExternalUrl: url => window.openspeak.openExternal(url),
      onSignedIn,
      onSaveProfile,
    });
  }, [authUser, chat, config, onSaveProfile, onSignedIn, vm]);

  useEffect(() => () => vm.dispose(), [vm]);

  const s = useSyncExternalStore(vm.subscribe, vm.getSnapshot);

  useEffect(() => {
    void window.openspeak.getLogPath().then(setLogPath);
  }, []);

  useEffect(() => {
    if (showLogs) {
      void window.openspeak.readRecentLogs(80).then(setRecentLogs);
    }
  }, [showLogs]);

  const handleStartBouncer = () => {
    if (isWebRuntime()) {
      window.location.href = '/auth/bouncer/login';
      return;
    }
    void vm.startBouncerDeviceFlow();
  };

  const isRawUserId = Boolean(authUser?.email.startsWith('usr_'));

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
          {s.hasServerUrl ? (
            <div className="card account-hero-card">
              {authUser ? (
                <div className="account-hero-row">
                  <div className="account-avatar" aria-hidden="true">
                    {s.accountDisplay.initial}
                  </div>
                  <div className="account-identity">
                    <div className="account-name-row">
                      <span className="account-name" title={authUser.email}>
                        {s.accountDisplay.title}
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
                  {s.bouncerSession ? (
                    <div className="bouncer-code-box">
                      <span className="kv-k">Confirm this code on Bouncer</span>
                      <div className="bouncer-code-val">{s.bouncerSession.userCode}</div>
                      <div className="btn-row" style={{ justifyContent: 'center' }}>
                        <button
                          type="button"
                          className="btn-pill sun"
                          onClick={() =>
                            void window.openspeak.openExternal(
                              s.bouncerSession!.verificationUriComplete,
                            )
                          }
                        >
                          Open Bouncer
                        </button>
                        <button
                          type="button"
                          className="btn-pill"
                          onClick={() => vm.cancelBouncerDeviceFlow()}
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
                        disabled={s.bouncerBusy}
                        onClick={handleStartBouncer}
                      >
                        {s.bouncerBusy ? 'Starting Bouncer…' : 'Sign in with Bouncer'}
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
                        value={s.emailInput}
                        onChange={e => vm.setEmailInput(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') {
                            void vm.sendMagicLink();
                          }
                        }}
                      />
                      <div className="btn-row">
                        <button
                          type="button"
                          className="btn-pill sun"
                          disabled={s.authBusy}
                          onClick={() => void vm.sendMagicLink()}
                        >
                          {s.authBusy
                            ? 'Sending…'
                            : s.codeSentTo
                              ? 'Resend Link & Code'
                              : 'Send Magic Link'}
                        </button>
                      </div>
                      {s.codeSentTo ? (
                        <>
                          <input
                            className="field field-compact"
                            inputMode="numeric"
                            maxLength={6}
                            placeholder="6-digit code from email"
                            value={s.codeInput}
                            onChange={e => vm.setCodeInput(e.target.value)}
                            onKeyDown={e => {
                              if (e.key === 'Enter') {
                                void vm.verifyCode();
                              }
                            }}
                          />
                          <button
                            type="button"
                            className="btn-pill coral"
                            disabled={s.authBusy || s.codeInput.trim().length < 6}
                            onClick={() => void vm.verifyCode()}
                          >
                            {s.authBusy ? 'Verifying…' : 'Verify Code & Sign In'}
                          </button>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                </>
              )}

              {s.authStatus ? (
                <div style={{ fontSize: 12, fontWeight: 700, color: '#1FB881' }}>
                  {s.authStatus}
                </div>
              ) : null}
              {s.authError ? (
                <div style={{ fontSize: 12, fontWeight: 700, color: '#E11D48' }}>
                  {s.authError}
                </div>
              ) : null}
            </div>
          ) : null}

          <div className="card learning-card">
            <div className="card-title-row">
              <span className="card-title">Learning &amp; Voice</span>
              <span className="cefr-sticker">
                {chat.learningLanguage
                  ? `${chat.learningLanguage}${s.activeProficiency ? ` · ${s.activeProficiency.cefr}` : ''}`
                  : 'No language yet'}
              </span>
            </div>

            {s.activeProficiency || chat.learningLanguage ? (
              <div className="learning-meta-row">
                <span className="learning-meta-text">
                  {s.activeProficiency
                    ? formatConfidenceLabel(
                        s.activeProficiency.confidence,
                        s.activeProficiency.assessedUserTurns,
                      )
                    : 'Start talking to calibrate'}
                </span>
                <span className="srs-pill">
                  {s.srsStats.total} phrases · {s.srsStats.due} due
                </span>
              </div>
            ) : null}

            {s.activeProficiency && s.activeProficiency.assessedUserTurns > 0 ? (
              <div className="subskills-list">
                {SUB_SKILL_KEYS.map(row => {
                  const score = s.activeProficiency!.subSkills[row.key];
                  const pct = Math.max(4, Math.min(100, Math.round((score / 6) * 100)));
                  return (
                    <div key={row.key} className="subskill-row">
                      <span className="subskill-label">{row.label}</span>
                      <div className="subskill-track">
                        <div className="subskill-fill" style={{ width: `${pct}%` }} />
                      </div>
                      <span className="subskill-val">{score.toFixed(1)}</span>
                    </div>
                  );
                })}
              </div>
            ) : null}

            {s.activeProficiency && s.activeProficiency.milestones.length > 0 ? (
              <div className="milestone-row">
                {s.activeProficiency.milestones.slice(0, 3).map(m => (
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
                  {SELF_REPORT_CEFR_OPTIONS.map(level => (
                    <button
                      key={level}
                      type="button"
                      className={`cefr-pick-btn ${s.selectedCefr === level ? 'active' : ''}`}
                      onClick={() => vm.setSelectedCefr(level)}
                    >
                      {level}
                    </button>
                  ))}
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
                    className={`style-pill-btn ${s.correctionStyle === opt.value ? 'active' : ''}`}
                    onClick={() => vm.setCorrectionStyle(opt.value)}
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
                value={s.occupation}
                onChange={e => vm.setOccupation(e.target.value)}
              />
            </div>

            <div className="profile-group">
              <span className="profile-label">Interests</span>
              {s.interests.length > 0 ? (
                <div className="chips-wrap">
                  {s.interests.map(tag => (
                    <span key={tag} className="interest-chip">
                      <span>{tag}</span>
                      <button
                        type="button"
                        className="chip-remove"
                        onClick={() => vm.removeInterest(tag)}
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
                  value={s.interestInput}
                  onChange={e => vm.setInterestInput(e.target.value)}
                  onKeyDown={e => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      vm.addInterest();
                    }
                  }}
                />
                <button
                  type="button"
                  className="btn-pill sun"
                  style={{ height: 36, padding: '0 14px', flexShrink: 0 }}
                  disabled={!s.interestInput.trim() || s.interests.length >= 20}
                  onClick={() => vm.addInterest()}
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
                  value={s.languageGoal}
                  onChange={e => vm.setLanguageGoal(e.target.value)}
                />
              </div>
            ) : null}

            {s.profileDirty || s.interestInput.trim() || s.profileSavedMsg ? (
              <div className="profile-save-row">
                <button
                  type="button"
                  className="btn-pill mint"
                  style={{ height: 32, fontSize: 12 }}
                  disabled={s.profileSaving || (!s.profileDirty && !s.interestInput.trim())}
                  onClick={() => void vm.saveProfile()}
                >
                  {s.profileSaving ? 'Saving…' : 'Save Profile'}
                </button>
                {s.profileSavedMsg ? (
                  <span className="profile-saved-note">{s.profileSavedMsg}</span>
                ) : null}
              </div>
            ) : null}

            {s.otherProficiencies.length > 0 ? (
              <div className="other-langs-row">
                <span className="profile-label">Other languages</span>
                <div className="chips-wrap">
                  {s.otherProficiencies.map(p => (
                    <span key={p.languageKey} className="other-lang-badge">
                      {p.displayName} · {p.cefr}
                    </span>
                  ))}
                </div>
              </div>
            ) : null}
          </div>

          {!s.hasServerUrl ? (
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
                {s.hasServerUrl && authUser?.role === 'admin' ? (
                  <div className="card">
                    <span className="card-title">Email Invite Allowlist ({s.invites.length})</span>
                    <div className="btn-row" style={{ flexWrap: 'nowrap' }}>
                      <input
                        className="field field-compact"
                        style={{ flex: 1 }}
                        placeholder="friend@example.com"
                        value={s.inviteEmail}
                        onChange={e => vm.setInviteEmail(e.target.value)}
                        onKeyDown={e => {
                          if (e.key === 'Enter') {
                            void vm.addInviteEmail();
                          }
                        }}
                      />
                      <button
                        type="button"
                        className="btn-pill sun"
                        style={{ height: 34, flexShrink: 0 }}
                        disabled={s.inviteBusy || !s.inviteEmail.trim()}
                        onClick={() => void vm.addInviteEmail()}
                      >
                        Invite
                      </button>
                    </div>
                    {s.invites.map(inv => (
                      <div key={inv.email} className="kv-row">
                        <span className="kv-v" style={{ textAlign: 'left' }}>
                          {inv.email} ({inv.role})
                        </span>
                        {inv.email !== authUser.email ? (
                          <button
                            type="button"
                            className="btn-pill danger"
                            style={{ height: 26, fontSize: 11, flexShrink: 0 }}
                            disabled={s.inviteBusy}
                            onClick={() => void vm.removeInviteEmail(inv.email)}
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
                      {s.hasServerUrl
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
                    <span className="kv-v">{s.activeVoice}</span>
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
              if (s.profileDirty || s.interestInput.trim()) {
                void vm.saveProfile();
              }
              onClose();
            }}
          >
            {s.profileDirty || s.interestInput.trim() ? 'Save & Done' : 'Done'}
          </button>
        </div>
      </div>
    </div>
  );
}
