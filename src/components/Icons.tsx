import React from 'react';
import { StyleSheet, View } from 'react-native';

interface IconProps {
  size?: number;
  color?: string;
}

/**
 * Hand-crafted geometric storybook-ink icons drawn with pure React Native views
 * so Mobile matches Desktop's bold charcoal Risograph aesthetic with zero emoji chrome.
 */
export function SpeakIcon({ size = 16, color = '#1C1917' }: IconProps) {
  const s = size / 16;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          position: 'absolute',
          left: 1.5 * s,
          width: 4 * s,
          height: 5.5 * s,
          borderRadius: 1.5 * s,
          backgroundColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          left: 3 * s,
          width: 0,
          height: 0,
          borderTopWidth: 5.5 * s,
          borderBottomWidth: 5.5 * s,
          borderRightWidth: 6.5 * s,
          borderTopColor: 'transparent',
          borderBottomColor: 'transparent',
          borderRightColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          right: 3.4 * s,
          width: 4 * s,
          height: 6.5 * s,
          borderTopRightRadius: 4 * s,
          borderBottomRightRadius: 4 * s,
          borderRightWidth: Math.max(1.8, 1.9 * s),
          borderTopWidth: Math.max(1.4, 1.4 * s),
          borderBottomWidth: Math.max(1.4, 1.4 * s),
          borderColor: color,
          borderLeftWidth: 0,
        }}
      />
      <View
        style={{
          position: 'absolute',
          right: 0.8 * s,
          width: 5 * s,
          height: 10.5 * s,
          borderTopRightRadius: 6 * s,
          borderBottomRightRadius: 6 * s,
          borderRightWidth: Math.max(1.8, 1.9 * s),
          borderTopWidth: Math.max(1.4, 1.4 * s),
          borderBottomWidth: Math.max(1.4, 1.4 * s),
          borderColor: color,
          borderLeftWidth: 0,
        }}
      />
    </View>
  );
}

export function StopIcon({ size = 12, color = '#FFFFFF' }: IconProps) {
  const dim = Math.round(size * 0.78);
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          width: dim,
          height: dim,
          borderRadius: Math.max(2, Math.round(dim * 0.24)),
          backgroundColor: color,
        }}
      />
    </View>
  );
}

export function PlayIcon({ size = 14, color = '#FFFFFF' }: IconProps) {
  const half = Math.round(size * 0.44);
  const w = Math.round(size * 0.66);
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          marginLeft: 2,
          width: 0,
          height: 0,
          borderTopWidth: half,
          borderBottomWidth: half,
          borderLeftWidth: w,
          borderTopColor: 'transparent',
          borderBottomColor: 'transparent',
          borderLeftColor: color,
        }}
      />
    </View>
  );
}

export function PauseIcon({ size = 14, color = '#FFFFFF' }: IconProps) {
  const barW = Math.max(3, Math.round(size * 0.24));
  const barH = Math.round(size * 0.78);
  return (
    <View
      style={{
        width: size,
        height: size,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: Math.max(2.5, Math.round(size * 0.18)),
      }}
    >
      <View style={{ width: barW, height: barH, borderRadius: 1.5, backgroundColor: color }} />
      <View style={{ width: barW, height: barH, borderRadius: 1.5, backgroundColor: color }} />
    </View>
  );
}

export function LoadingDotsIcon({ size = 14, color = '#1C1917' }: IconProps) {
  const d = Math.max(3, Math.round(size * 0.22));
  return (
    <View
      style={{
        width: size,
        height: size,
        flexDirection: 'row',
        alignItems: 'center',
        justifyContent: 'center',
        gap: 2.5,
      }}
    >
      <View style={{ width: d, height: d, borderRadius: d / 2, backgroundColor: color, opacity: 0.45 }} />
      <View style={{ width: d, height: d, borderRadius: d / 2, backgroundColor: color, opacity: 0.75 }} />
      <View style={{ width: d, height: d, borderRadius: d / 2, backgroundColor: color }} />
    </View>
  );
}

export function HeadphonesIcon({ size = 15, color = '#1C1917' }: IconProps) {
  const s = size / 16;
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          position: 'absolute',
          top: 2 * s,
          width: 12 * s,
          height: 8.5 * s,
          borderTopLeftRadius: 6 * s,
          borderTopRightRadius: 6 * s,
          borderTopWidth: Math.max(1.8, 2 * s),
          borderLeftWidth: Math.max(1.8, 2 * s),
          borderRightWidth: Math.max(1.8, 2 * s),
          borderBottomWidth: 0,
          borderColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          bottom: 2 * s,
          left: 1.4 * s,
          width: 3.4 * s,
          height: 5.5 * s,
          borderRadius: 1.8 * s,
          backgroundColor: color,
        }}
      />
      <View
        style={{
          position: 'absolute',
          bottom: 2 * s,
          right: 1.4 * s,
          width: 3.4 * s,
          height: 5.5 * s,
          borderRadius: 1.8 * s,
          backgroundColor: color,
        }}
      />
    </View>
  );
}

export function ChevronIcon({
  size = 13,
  color = '#1C1917',
  direction = 'up',
}: IconProps & { direction?: 'up' | 'down' }) {
  const arm = Math.round(size * 0.56);
  const stroke = Math.max(2, Math.round(size * 0.16));
  return (
    <View style={{ width: size, height: size, alignItems: 'center', justifyContent: 'center' }}>
      <View
        style={{
          width: arm,
          height: arm,
          borderTopWidth: stroke,
          borderLeftWidth: stroke,
          borderColor: color,
          borderRadius: 1,
          transform: [
            { translateY: direction === 'up' ? arm * 0.2 : -arm * 0.2 },
            { rotate: direction === 'up' ? '45deg' : '225deg' },
          ],
        }}
      />
    </View>
  );
}

export function CloseIcon({ size = 11, color = '#1C1917' }: IconProps) {
  const stroke = Math.max(2, Math.round(size * 0.18));
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          position: 'absolute',
          width: size,
          height: stroke,
          borderRadius: stroke / 2,
          backgroundColor: color,
          transform: [{ rotate: '45deg' }],
        }}
      />
      <View
        style={{
          position: 'absolute',
          width: size,
          height: stroke,
          borderRadius: stroke / 2,
          backgroundColor: color,
          transform: [{ rotate: '-45deg' }],
        }}
      />
    </View>
  );
}

export function MicIcon({ size = 16, color = '#1C1917' }: IconProps) {
  const stroke = Math.max(1.8, Math.round(size * 0.12));
  const capsuleW = Math.round(size * 0.36);
  const capsuleH = Math.round(size * 0.52);
  const cupW = Math.round(size * 0.66);
  const cupH = Math.round(size * 0.38);
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <View
        style={{
          width: capsuleW,
          height: capsuleH,
          borderRadius: capsuleW / 2,
          backgroundColor: color,
          marginBottom: -Math.round(size * 0.14),
        }}
      />
      <View
        style={{
          width: cupW,
          height: cupH,
          borderBottomLeftRadius: cupW / 2,
          borderBottomRightRadius: cupW / 2,
          borderWidth: stroke,
          borderTopWidth: 0,
          borderColor: color,
        }}
      />
      <View
        style={{
          width: stroke,
          height: Math.round(size * 0.16),
          backgroundColor: color,
        }}
      />
    </View>
  );
}

export function MicOffIcon({ size = 16, color = '#1C1917' }: IconProps) {
  const stroke = Math.max(2, Math.round(size * 0.13));
  return (
    <View style={[styles.center, { width: size, height: size }]}>
      <MicIcon size={size} color={color} />
      <View
        style={{
          position: 'absolute',
          width: size * 1.05,
          height: stroke,
          borderRadius: stroke / 2,
          backgroundColor: color,
          transform: [{ rotate: '-45deg' }],
        }}
      />
    </View>
  );
}

const styles = StyleSheet.create({
  center: {
    alignItems: 'center',
    justifyContent: 'center',
  },
});
