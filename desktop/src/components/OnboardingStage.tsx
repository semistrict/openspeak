import { useState } from 'react';
import { ONBOARDING_LANGUAGES, ONBOARDING_LEVELS, type CefrLevel } from '@openspeak/core';
import { VoiceBuddy, type BuddyMood } from './VoiceBuddy';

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
  const matchedOption = ONBOARDING_LANGUAGES.find(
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
    <div className="onboarding-scroll">
      <div className="onboarding-stage">
        <div className="onboarding-hero">
          <VoiceBuddy mood={buddyMood} level={activeLevel} size={76} />
          <h2 className="onboarding-title">What language shall we speak?</h2>
          <p className="onboarding-sub">
            Pick a language and level — your tutor will greet you live right away.
          </p>
        </div>

        <div className="onboarding-lang-grid">
          {ONBOARDING_LANGUAGES.map(lang => {
            const isSelected = !customLang.trim() && selectedLang === lang.value;
            return (
              <button
                key={lang.value}
                type="button"
                className={`onboarding-lang-card ${isSelected ? 'active' : ''}`}
                onClick={() => {
                  setCustomLang('');
                  setSelectedLang(lang.value);
                }}
              >
                <span className="onboarding-lang-native">{lang.native}</span>
                <span className="onboarding-lang-en">{lang.label}</span>
              </button>
            );
          })}
        </div>

        <input
          className="onboarding-custom-input"
          type="text"
          placeholder="Or type any other language (Arabic, Thai, Dutch…)"
          value={customLang}
          onChange={e => setCustomLang(e.target.value)}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              handleStart();
            }
          }}
        />

        <div className="onboarding-level-section">
          <div className="onboarding-section-label">Your level</div>
          <div className="onboarding-level-row">
            {ONBOARDING_LEVELS.map(lvl => (
              <button
                key={lvl.cefr}
                type="button"
                className={`onboarding-level-pill ${selectedCefr === lvl.cefr ? 'active' : ''}`}
                onClick={() => setSelectedCefr(lvl.cefr)}
              >
                <span className="onboarding-level-title">{lvl.title}</span>
                <span className="onboarding-level-sub">{lvl.sub}</span>
              </button>
            ))}
          </div>
        </div>

        <button
          type="button"
          className="btn-primary onboarding-start-btn"
          disabled={!effectiveLanguage.trim() || busy}
          onClick={handleStart}
        >
          {busy ? 'Connecting tutor…' : `Start speaking ${ctaLabel}`}
        </button>
      </div>
    </div>
  );
}
