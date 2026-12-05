export type BuddyMood = 'idle' | 'connecting' | 'listening' | 'speaking' | 'ambient' | 'error';

interface VoiceBuddyProps {
  mood: BuddyMood;
  level: number;
  size?: number;
}

export function VoiceBuddy({ mood, level, size = 96 }: VoiceBuddyProps) {
  const clamped = Math.max(0, Math.min(1, level));
  const scale = 1 + clamped * 0.1;

  const bodyFill =
    mood === 'speaking'
      ? '#FF5E3A'
      : mood === 'listening'
        ? '#1FB881'
        : mood === 'ambient'
          ? '#2B59FF'
          : mood === 'connecting'
            ? '#FFD23F'
            : mood === 'error'
              ? '#E11D48'
              : '#FFD23F';

  const mouthOpen = mood === 'speaking' ? 6 + clamped * 12 : mood === 'listening' ? 4 + clamped * 6 : 2;

  return (
    <div
      style={{
        width: size,
        height: size,
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        transform: `scale(${scale.toFixed(3)})`,
        transition: 'transform 0.08s ease',
      }}
    >
      <svg width={size} height={size} viewBox="0 0 120 120" fill="none">
        {mood === 'listening' || mood === 'speaking' || mood === 'ambient' ? (
          <circle
            cx="60"
            cy="62"
            r={44 + clamped * 10}
            fill={bodyFill}
            fillOpacity="0.18"
          />
        ) : null}
        {/* Cute chunky drop-shadow */}
        <rect x="20" y="26" width="80" height="74" rx="34" fill="#1C1917" />
        {/* Main body */}
        <rect
          x="20"
          y="21"
          width="80"
          height="74"
          rx="34"
          fill={bodyFill}
          stroke="#1C1917"
          strokeWidth="4"
        />
        {/* Antenna / sprout */}
        <path d="M60 21V11" stroke="#1C1917" strokeWidth="4" strokeLinecap="round" />
        <circle cx="60" cy="9" r="5" fill="#FFFDF8" stroke="#1C1917" strokeWidth="3.5" />
        {/* Rosy cheeks */}
        <circle cx="37" cy="63" r="5.5" fill="#FF8FB1" fillOpacity="0.8" />
        <circle cx="83" cy="63" r="5.5" fill="#FF8FB1" fillOpacity="0.8" />
        {/* Eyes */}
        <circle cx="44" cy="52" r="5.5" fill="#1C1917" />
        <circle cx="76" cy="52" r="5.5" fill="#1C1917" />
        <circle cx="46" cy="50" r="1.8" fill="#FFFDF8" />
        <circle cx="78" cy="50" r="1.8" fill="#FFFDF8" />
        {/* Reactive mouth */}
        {mood === 'speaking' || mood === 'listening' ? (
          <ellipse
            cx="60"
            cy="68"
            rx={7 + clamped * 4}
            ry={mouthOpen / 2}
            fill="#1C1917"
          />
        ) : (
          <path
            d="M50 67Q60 75 70 67"
            stroke="#1C1917"
            strokeWidth="4"
            strokeLinecap="round"
          />
        )}
      </svg>
    </div>
  );
}
