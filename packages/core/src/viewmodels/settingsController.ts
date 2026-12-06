import { normalizeLanguageKey, resolveVoiceForLanguage, type ModelEnvConfig } from '../config/env';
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
import {
  EMPTY_LEARNER_PROFILE,
  type CefrLevel,
  type ChatState,
  type CorrectionStyle,
  type LanguageProficiency,
  type LearnerProfilePatch,
} from '../types';
import { computeSrsStats, formatAccountDisplay } from './catalogs';

export interface SettingsControllerHost {
  config: ModelEnvConfig;
  chat: ChatState;
  authUser: AuthUser | null;
  authRedirectUri?: string;
  openExternalUrl: (url: string) => Promise<unknown> | void;
  onSignedIn?: (token: string, user: AuthUser) => void;
  onSaveProfile?: (patch: LearnerProfilePatch) => Promise<void> | void;
}

export interface SettingsViewState {
  // Derived
  hasServerUrl: boolean;
  activeLangKey: string | null;
  activeProficiency: LanguageProficiency | null;
  otherProficiencies: LanguageProficiency[];
  activeVoice: string;
  srsStats: { total: number; due: number };
  accountDisplay: { title: string; initial: string; subtitle: string };

  // Profile form draft
  occupation: string;
  interests: string[];
  interestInput: string;
  languageGoal: string;
  correctionStyle: CorrectionStyle;
  selectedCefr: CefrLevel | null;
  cefrChanged: boolean;
  profileDirty: boolean;
  profileSaving: boolean;
  profileSavedMsg: string | null;

  // Auth / Bouncer / Magic-link
  emailInput: string;
  codeInput: string;
  codeSentTo: string | null;
  bouncerSession: BouncerDeviceStartResult | null;
  bouncerBusy: boolean;
  authBusy: boolean;
  authStatus: string | null;
  authError: string | null;

  // Admin invites
  invites: InviteRecord[];
  inviteEmail: string;
  inviteBusy: boolean;
}

/**
 * Shared headless controller for the Account & Settings modal across Web, Electron,
 * and React Native mobile. Owns Bouncer device-flow polling, email code auth, admin
 * invite allowlist CRUD, and learner profile draft/save state.
 */
export class SettingsModalController {
  private host: SettingsControllerHost;
  private listeners = new Set<() => void>();
  private state: SettingsViewState;
  private pollTimer: ReturnType<typeof setTimeout> | null = null;
  private savedMsgTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;
  private invitesLoadedForUser: string | null = null;

  constructor(host: SettingsControllerHost) {
    this.host = host;
    const derived = this.computeDerived(host);
    const profile = host.chat.profile ?? EMPTY_LEARNER_PROFILE;
    this.state = {
      ...derived,
      occupation: profile.occupation,
      interests: [...profile.interests],
      interestInput: '',
      languageGoal: derived.activeLangKey ? (profile.goalsByLanguage[derived.activeLangKey] ?? '') : '',
      correctionStyle: profile.correctionStyle,
      selectedCefr: derived.activeProficiency?.selfReportedCefr ?? derived.activeProficiency?.cefr ?? null,
      cefrChanged: false,
      profileDirty: false,
      profileSaving: false,
      profileSavedMsg: null,
      emailInput: '',
      codeInput: '',
      codeSentTo: null,
      bouncerSession: null,
      bouncerBusy: false,
      authBusy: false,
      authStatus: null,
      authError: null,
      invites: [],
      inviteEmail: '',
      inviteBusy: false,
    };
  }

  private computeDerived(host: SettingsControllerHost) {
    const activeLangKey = normalizeLanguageKey(host.chat.learningLanguage);
    const activeProficiency = getActiveProficiency(host.chat);
    const allProficiencies = Object.values(host.chat.proficiencyByLanguage ?? {});
    const otherProficiencies = allProficiencies.filter(p => p.languageKey !== activeLangKey);
    const activeVoice =
      host.chat.activeVoice || resolveVoiceForLanguage(host.chat.learningLanguage, host.config);
    return {
      hasServerUrl: host.config.tokenServerUrl.trim().length > 0,
      activeLangKey,
      activeProficiency,
      otherProficiencies,
      activeVoice,
      srsStats: computeSrsStats(host.chat.lexicalItems, activeLangKey),
      accountDisplay: formatAccountDisplay(host.authUser),
    };
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): SettingsViewState => this.state;

  private emit(patch: Partial<SettingsViewState>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) {
      listener();
    }
  }

  syncHost(nextHost: SettingsControllerHost): void {
    const prevLang = this.state.activeLangKey;
    const prevProfileUpdated = this.host.chat.profile?.updatedAt ?? 0;
    const nextProfileUpdated = nextHost.chat.profile?.updatedAt ?? 0;
    this.host = nextHost;

    const derived = this.computeDerived(nextHost);
    const patch: Partial<SettingsViewState> = { ...derived };

    if (
      !this.state.profileDirty &&
      (derived.activeLangKey !== prevLang || nextProfileUpdated !== prevProfileUpdated)
    ) {
      const profile = nextHost.chat.profile ?? EMPTY_LEARNER_PROFILE;
      patch.occupation = profile.occupation;
      patch.interests = [...profile.interests];
      patch.languageGoal = derived.activeLangKey
        ? (profile.goalsByLanguage[derived.activeLangKey] ?? '')
        : '';
      patch.correctionStyle = profile.correctionStyle;
      patch.selectedCefr =
        derived.activeProficiency?.selfReportedCefr ?? derived.activeProficiency?.cefr ?? null;
      patch.cefrChanged = false;
    }

    if (nextHost.authUser && this.state.bouncerSession) {
      this.stopPolling();
      patch.bouncerSession = null;
    }

    this.emit(patch);

    if (
      derived.hasServerUrl &&
      nextHost.authUser?.role === 'admin' &&
      this.invitesLoadedForUser !== nextHost.authUser.id
    ) {
      this.invitesLoadedForUser = nextHost.authUser.id;
      void this.refreshInvites();
    } else if (!nextHost.authUser) {
      this.invitesLoadedForUser = null;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.stopPolling();
    if (this.savedMsgTimer) {
      clearTimeout(this.savedMsgTimer);
      this.savedMsgTimer = null;
    }
    this.listeners.clear();
  }

  // ---- Profile Draft ----

  setOccupation(value: string): void {
    this.emit({ occupation: value, profileDirty: true, profileSavedMsg: null });
  }

  setInterestInput(value: string): void {
    this.emit({ interestInput: value });
  }

  addInterest(): void {
    const clean = this.state.interestInput.trim();
    if (!clean) {
      return;
    }
    const lower = clean.toLowerCase();
    if (
      this.state.interests.some(i => i.toLowerCase() === lower) ||
      this.state.interests.length >= 20
    ) {
      this.emit({ interestInput: '' });
      return;
    }
    this.emit({
      interests: [...this.state.interests, clean],
      interestInput: '',
      profileDirty: true,
      profileSavedMsg: null,
    });
  }

  removeInterest(tag: string): void {
    this.emit({
      interests: this.state.interests.filter(i => i !== tag),
      profileDirty: true,
      profileSavedMsg: null,
    });
  }

  setLanguageGoal(value: string): void {
    this.emit({ languageGoal: value, profileDirty: true, profileSavedMsg: null });
  }

  setCorrectionStyle(value: CorrectionStyle): void {
    this.emit({ correctionStyle: value, profileDirty: true, profileSavedMsg: null });
  }

  setSelectedCefr(cefr: CefrLevel): void {
    this.emit({
      selectedCefr: cefr,
      cefrChanged: true,
      profileDirty: true,
      profileSavedMsg: null,
    });
  }

  buildProfilePatch(): LearnerProfilePatch {
    const trimmedInterest = this.state.interestInput.trim();
    const finalInterests =
      trimmedInterest &&
      this.state.interests.length < 20 &&
      !this.state.interests.some(i => i.toLowerCase() === trimmedInterest.toLowerCase())
        ? [...this.state.interests, trimmedInterest]
        : this.state.interests;

    const patch: LearnerProfilePatch = {
      occupation: this.state.occupation.trim(),
      replaceInterests: finalInterests,
      correctionStyle: this.state.correctionStyle,
    };
    if (this.state.activeLangKey) {
      patch.languageKey = this.state.activeLangKey;
      patch.languageGoal = this.state.languageGoal.trim();
      if (this.state.cefrChanged && this.state.selectedCefr) {
        patch.selfReportedCefr = this.state.selectedCefr;
      }
    }
    return patch;
  }

  async saveProfile(): Promise<void> {
    if (!this.host.onSaveProfile) {
      return;
    }
    const patch = this.buildProfilePatch();
    this.emit({
      interests: patch.replaceInterests ?? this.state.interests,
      interestInput: '',
      profileSaving: true,
      profileSavedMsg: null,
    });
    try {
      await this.host.onSaveProfile(patch);
      if (!this.disposed) {
        this.emit({
          profileDirty: false,
          cefrChanged: false,
          profileSavedMsg: 'Saved!',
        });
        if (this.savedMsgTimer) {
          clearTimeout(this.savedMsgTimer);
        }
        this.savedMsgTimer = setTimeout(() => {
          if (!this.disposed) {
            this.emit({ profileSavedMsg: null });
          }
        }, 2000);
      }
    } finally {
      if (!this.disposed) {
        this.emit({ profileSaving: false });
      }
    }
  }

  // ---- Bouncer & Magic-Link Auth ----

  setEmailInput(value: string): void {
    this.emit({ emailInput: value });
  }

  setCodeInput(value: string): void {
    this.emit({ codeInput: value });
  }

  private stopPolling(): void {
    if (this.pollTimer) {
      clearTimeout(this.pollTimer);
      this.pollTimer = null;
    }
  }

  private scheduleBouncerPoll(session: BouncerDeviceStartResult, intervalSec: number): void {
    this.stopPolling();
    const intervalMs = Math.max(2, intervalSec) * 1000;
    this.pollTimer = setTimeout(() => {
      void this.pollBouncerOnce(session, intervalSec);
    }, intervalMs);
  }

  private async pollBouncerOnce(session: BouncerDeviceStartResult, intervalSec: number): Promise<void> {
    if (this.disposed || this.host.authUser || this.state.bouncerSession?.deviceToken !== session.deviceToken) {
      return;
    }
    try {
      const res = await pollBouncerDeviceLogin(this.host.config, {
        deviceToken: session.deviceToken,
        interval: intervalSec,
      });
      if (this.disposed) {
        return;
      }
      if (res.status === 'approved') {
        this.stopPolling();
        this.emit({
          bouncerSession: null,
          authStatus: `Signed in via Bouncer as ${res.user.email}`,
          authError: null,
        });
        this.host.onSignedIn?.(res.token, res.user);
        return;
      }
      this.scheduleBouncerPoll(session, res.interval);
    } catch (err) {
      if (!this.disposed) {
        this.stopPolling();
        this.emit({
          bouncerSession: null,
          authError: err instanceof Error ? err.message : 'Bouncer login failed.',
        });
      }
    }
  }

  async startBouncerDeviceFlow(): Promise<void> {
    this.emit({ bouncerBusy: true, authError: null, authStatus: null });
    try {
      const started = await startBouncerDeviceLogin(this.host.config);
      if (this.disposed) {
        return;
      }
      this.emit({
        bouncerSession: started,
        authStatus: `Approve code ${started.userCode} in your browser to finish signing in.`,
      });
      void this.host.openExternalUrl(started.verificationUriComplete);
      this.scheduleBouncerPoll(started, started.interval);
    } catch (err) {
      if (!this.disposed) {
        this.emit({
          authError: err instanceof Error ? err.message : 'Could not start Bouncer login.',
        });
      }
    } finally {
      if (!this.disposed) {
        this.emit({ bouncerBusy: false });
      }
    }
  }

  cancelBouncerDeviceFlow(): void {
    this.stopPolling();
    this.emit({ bouncerSession: null, authStatus: null });
  }

  async sendMagicLink(): Promise<void> {
    const clean = this.state.emailInput.trim().toLowerCase();
    if (!clean) {
      this.emit({ authError: 'Enter your invited email address first.' });
      return;
    }
    this.emit({ authBusy: true, authError: null, authStatus: null });
    try {
      await requestMagicLink(this.host.config, clean, this.host.authRedirectUri);
      if (!this.disposed) {
        this.emit({
          codeSentTo: clean,
          authStatus: `Sent a magic link & 6-digit code to ${clean}`,
        });
      }
    } catch (err) {
      if (!this.disposed) {
        this.emit({
          authError: err instanceof Error ? err.message : 'Could not send sign-in email.',
        });
      }
    } finally {
      if (!this.disposed) {
        this.emit({ authBusy: false });
      }
    }
  }

  async verifyCode(): Promise<void> {
    const cleanEmail = (this.state.codeSentTo || this.state.emailInput).trim().toLowerCase();
    const cleanCode = this.state.codeInput.replace(/\s+/g, '');
    if (!cleanEmail || !cleanCode) {
      this.emit({ authError: 'Enter the 6-digit code from your email.' });
      return;
    }
    this.emit({ authBusy: true, authError: null });
    try {
      const result = await verifyMagicCode(this.host.config, cleanEmail, cleanCode);
      if (!this.disposed) {
        this.emit({
          codeInput: '',
          codeSentTo: null,
          authStatus: `Signed in as ${result.user.email}`,
        });
        this.host.onSignedIn?.(result.token, result.user);
      }
    } catch (err) {
      if (!this.disposed) {
        this.emit({
          authError: err instanceof Error ? err.message : 'Verification failed.',
        });
      }
    } finally {
      if (!this.disposed) {
        this.emit({ authBusy: false });
      }
    }
  }

  // ---- Admin Invites ----

  setInviteEmail(value: string): void {
    this.emit({ inviteEmail: value });
  }

  async refreshInvites(): Promise<void> {
    if (!this.state.hasServerUrl || this.host.authUser?.role !== 'admin') {
      return;
    }
    try {
      const rows = await listInvites(this.host.config);
      if (!this.disposed) {
        this.emit({ invites: rows });
      }
    } catch {
      // Ignore transient invite load errors
    }
  }

  async addInviteEmail(): Promise<void> {
    const clean = this.state.inviteEmail.trim().toLowerCase();
    if (!clean) {
      return;
    }
    this.emit({ inviteBusy: true, authError: null });
    try {
      await addInvite(this.host.config, clean, 'member');
      const rows = await listInvites(this.host.config);
      if (!this.disposed) {
        this.emit({ inviteEmail: '', invites: rows });
      }
    } catch (err) {
      if (!this.disposed) {
        this.emit({
          authError: err instanceof Error ? err.message : 'Failed to invite email.',
        });
      }
    } finally {
      if (!this.disposed) {
        this.emit({ inviteBusy: false });
      }
    }
  }

  async removeInviteEmail(email: string): Promise<void> {
    this.emit({ inviteBusy: true, authError: null });
    try {
      await removeInvite(this.host.config, email);
      const rows = await listInvites(this.host.config);
      if (!this.disposed) {
        this.emit({ invites: rows });
      }
    } catch (err) {
      if (!this.disposed) {
        this.emit({
          authError: err instanceof Error ? err.message : 'Failed to revoke invite.',
        });
      }
    } finally {
      if (!this.disposed) {
        this.emit({ inviteBusy: false });
      }
    }
  }
}
