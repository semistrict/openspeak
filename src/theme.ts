import { Platform } from 'react-native';

export const fonts = {
  display: Platform.select({ ios: 'Avenir Next', macos: 'Avenir Next', default: 'System' }),
  body: Platform.select({ ios: 'Avenir Next', macos: 'Avenir Next', default: 'System' }),
  mono: Platform.select({ ios: 'Menlo', macos: 'Menlo', default: 'monospace' }),
} as const;

export const theme = {
  // Warm Risograph / Storybook Paper studio palette
  bg: '#FAF4E8',
  bgPatternDot: '#E8DEC8',
  surface: '#FFFDF8',
  surfaceTint: '#F4ECDC',
  ink: '#1C1917',
  inkSoft: '#57534E',
  inkMuted: '#8C857B',

  // Playful high-contrast toy accents
  coral: '#FF5E3A',
  coralDark: '#D94321',
  sun: '#FFD23F',
  sunSoft: '#FFF3C4',
  mint: '#1FB881',
  mintSoft: '#D7F7EA',
  cobalt: '#2B59FF',
  cobaltSoft: '#E3EBFF',
  blush: '#FF8FB1',
  blushSoft: '#FFE3EC',

  // Bubbles
  userBubble: '#2B59FF',
  userText: '#FFFFFF',
  assistantBubble: '#FFFFFF',
  assistantText: '#1C1917',

  danger: '#E11D48',
  dangerSoft: '#FFE4E8',
} as const;
