import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import { theme } from '../theme';

export type BuddyMood = 'idle' | 'listening' | 'speaking' | 'thinking';

interface VoiceBuddyProps {
  mood: BuddyMood;
  level?: number;
  size?: number;
}

export function VoiceBuddy({ mood, level = 0, size = 40 }: VoiceBuddyProps) {
  const floatAnim = useRef(new Animated.Value(0)).current;
  const blinkAnim = useRef(new Animated.Value(1)).current;
  const levelAnim = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(floatAnim, {
          toValue: 1,
          duration: mood === 'thinking' ? 520 : 1500,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(floatAnim, {
          toValue: 0,
          duration: mood === 'thinking' ? 520 : 1500,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
      ]),
    );
    loop.start();
    return () => loop.stop();
  }, [floatAnim, mood]);

  useEffect(() => {
    const blinkLoop = Animated.loop(
      Animated.sequence([
        Animated.delay(2800),
        Animated.timing(blinkAnim, {
          toValue: 0.12,
          duration: 90,
          useNativeDriver: true,
        }),
        Animated.timing(blinkAnim, {
          toValue: 1,
          duration: 110,
          useNativeDriver: true,
        }),
      ]),
    );
    blinkLoop.start();
    return () => blinkLoop.stop();
  }, [blinkAnim]);

  useEffect(() => {
    Animated.spring(levelAnim, {
      toValue: Math.min(1, Math.max(0, level)),
      friction: 6,
      tension: 180,
      useNativeDriver: true,
    }).start();
  }, [level, levelAnim]);

  const faceBg =
    mood === 'speaking'
      ? theme.coral
      : mood === 'listening'
        ? theme.mint
        : mood === 'thinking'
          ? theme.cobalt
          : theme.sun;

  const isDarkFace = mood === 'thinking' || mood === 'speaking';
  const featureColor = isDarkFace ? '#FFFFFF' : theme.ink;
  const cheekColor =
    mood === 'speaking' ? '#FFD23F' : mood === 'listening' ? '#FFF3C4' : theme.blush;

  const eyeSize = Math.max(4, Math.round(size * 0.13));
  const mouthWidth = Math.max(8, Math.round(size * 0.28));
  const mouthHeight = Math.max(4, Math.round(size * 0.14));
  const borderWidth = size >= 64 ? 3 : 2;

  const translateY = floatAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0, size >= 64 ? -6 : -2.5],
  });

  const rotate = floatAnim.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: mood === 'thinking' ? ['-8deg', '8deg', '-8deg'] : ['-2deg', '2deg', '-2deg'],
  });

  const haloScale = levelAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.32],
  });

  const mouthScaleY = levelAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [0.65, 2.0],
  });

  const bodyScale = levelAnim.interpolate({
    inputRange: [0, 1],
    outputRange: [1, 1.07],
  });

  return (
    <View style={[styles.wrap, { width: size, height: size }]}>
      {mood === 'listening' || mood === 'speaking' ? (
        <Animated.View
          pointerEvents="none"
          style={[
            styles.halo,
            {
              width: size,
              height: size,
              borderRadius: size / 2,
              backgroundColor: mood === 'speaking' ? theme.coral : theme.mint,
              transform: [{ scale: haloScale }],
            },
          ]}
        />
      ) : null}

      <Animated.View
        style={[
          styles.face,
          {
            width: size,
            height: size,
            borderRadius: size / 2,
            borderWidth,
            borderBottomWidth: borderWidth + (size >= 64 ? 3 : 1.5),
            backgroundColor: faceBg,
            transform: [{ translateY }, { rotate }, { scale: bodyScale }],
          },
        ]}
      >
        <View style={[styles.eyesRow, { gap: Math.round(size * 0.22) }]}>
          <Animated.View
            style={[
              styles.eye,
              {
                width: eyeSize,
                height: eyeSize,
                borderRadius: eyeSize / 2,
                backgroundColor: featureColor,
                transform: [{ scaleY: blinkAnim }],
              },
            ]}
          />
          <Animated.View
            style={[
              styles.eye,
              {
                width: eyeSize,
                height: eyeSize,
                borderRadius: eyeSize / 2,
                backgroundColor: featureColor,
                transform: [{ scaleY: blinkAnim }],
              },
            ]}
          />
        </View>

        <View style={[styles.cheeksRow, { width: Math.round(size * 0.68) }]}>
          <View
            style={[
              styles.cheek,
              {
                width: Math.round(size * 0.14),
                height: Math.round(size * 0.08),
                borderRadius: 99,
                backgroundColor: cheekColor,
              },
            ]}
          />
          <View
            style={[
              styles.cheek,
              {
                width: Math.round(size * 0.14),
                height: Math.round(size * 0.08),
                borderRadius: 99,
                backgroundColor: cheekColor,
              },
            ]}
          />
        </View>

        <Animated.View
          style={[
            styles.mouth,
            {
              width: mouthWidth,
              height: mouthHeight,
              borderBottomLeftRadius: mouthWidth,
              borderBottomRightRadius: mouthWidth,
              borderTopLeftRadius: mood === 'speaking' ? mouthWidth : 3,
              borderTopRightRadius: mood === 'speaking' ? mouthWidth : 3,
              backgroundColor: featureColor,
              transform: [{ scaleY: mood === 'speaking' ? mouthScaleY : 1 }],
            },
          ]}
        />
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: {
    alignItems: 'center',
    justifyContent: 'center',
  },
  halo: {
    position: 'absolute',
    opacity: 0.24,
  },
  face: {
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  eyesRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginTop: 2,
  },
  eye: {},
  cheeksRow: {
    position: 'absolute',
    flexDirection: 'row',
    justifyContent: 'space-between',
    top: '54%',
  },
  cheek: {
    opacity: 0.78,
  },
  mouth: {
    marginTop: 4,
  },
});
