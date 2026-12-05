import React, { useEffect, useRef, useState } from 'react';
import {
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  View,
  type LayoutChangeEvent,
} from 'react-native';
import type {
  LearningScene,
  SceneAmbientProp,
  SceneAnimationSpeed,
  SceneAnimationType,
  SceneItem,
} from '@openspeak/core';
import { fonts, theme } from '../theme';

import { ChevronIcon } from './Icons';

interface SceneStageProps {
  scene: LearningScene;
  onSelectItem: (item: SceneItem) => void;
  defaultCollapsed?: boolean;
}

function durationForSpeed(speed: SceneAnimationSpeed): number {
  switch (speed) {
    case 'slow':
      return 3200;
    case 'lively':
      return 1350;
    case 'normal':
    default:
      return 2200;
  }
}

function useLoopProgress(speed: SceneAnimationSpeed, delayMs: number): Animated.Value {
  const progress = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const halfDuration = Math.round(durationForSpeed(speed) / 2);
    const animation = Animated.sequence([
      Animated.delay(delayMs),
      Animated.loop(
        Animated.sequence([
          Animated.timing(progress, {
            toValue: 1,
            duration: halfDuration,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
          Animated.timing(progress, {
            toValue: 0,
            duration: halfDuration,
            easing: Easing.inOut(Easing.sin),
            useNativeDriver: true,
          }),
        ]),
      ),
    ]);

    animation.start();
    return () => animation.stop();
  }, [delayMs, progress, speed]);

  return progress;
}

function buildMotionTransform(
  animation: SceneAnimationType,
  progress: Animated.Value,
  amplitude = 1,
) {
  switch (animation) {
    case 'bounce':
      return [
        {
          translateY: progress.interpolate({
            inputRange: [0, 0.5, 1],
            outputRange: [0, -13 * amplitude, 0],
          }),
        },
        {
          scale: progress.interpolate({
            inputRange: [0, 0.5, 1],
            outputRange: [1, 1.07, 1],
          }),
        },
      ];
    case 'pulse':
      return [
        {
          scale: progress.interpolate({
            inputRange: [0, 1],
            outputRange: [0.95, 1.09],
          }),
        },
      ];
    case 'sway':
      return [
        {
          rotate: progress.interpolate({
            inputRange: [0, 1],
            outputRange: ['-7deg', '7deg'],
          }),
        },
      ];
    case 'orbit':
      return [
        {
          translateX: progress.interpolate({
            inputRange: [0, 0.5, 1],
            outputRange: [-10 * amplitude, 10 * amplitude, -10 * amplitude],
          }),
        },
        {
          translateY: progress.interpolate({
            inputRange: [0, 0.5, 1],
            outputRange: [-5 * amplitude, 5 * amplitude, -5 * amplitude],
          }),
        },
      ];
    case 'slide':
      return [
        {
          translateX: progress.interpolate({
            inputRange: [0, 1],
            outputRange: [-13 * amplitude, 13 * amplitude],
          }),
        },
      ];
    case 'wiggle':
      return [
        {
          rotate: progress.interpolate({
            inputRange: [0, 0.25, 0.5, 0.75, 1],
            outputRange: ['0deg', '-9deg', '0deg', '9deg', '0deg'],
          }),
        },
      ];
    case 'float':
    default:
      return [
        {
          translateY: progress.interpolate({
            inputRange: [0, 1],
            outputRange: [4 * amplitude, -6 * amplitude],
          }),
        },
      ];
  }
}

function AmbientPropNode({
  prop,
  stageWidth,
  stageHeight,
  index,
}: {
  prop: SceneAmbientProp;
  stageWidth: number;
  stageHeight: number;
  index: number;
}) {
  const progress = useLoopProgress(prop.speed, (index * 290) % 1100);
  const left = prop.x * stageWidth - 16;
  const top = prop.y * stageHeight - 16;

  return (
    <Animated.View
      pointerEvents="none"
      style={[
        styles.ambientNode,
        {
          left,
          top,
          transform: [
            ...buildMotionTransform(prop.animation, progress, 1.15),
            { scale: prop.scale },
          ],
        },
      ]}
    >
      <Text style={styles.ambientEmoji}>{prop.emoji}</Text>
    </Animated.View>
  );
}

function SceneItemNode({
  item,
  stageWidth,
  stageHeight,
  index,
  isSelected,
  onPress,
}: {
  item: SceneItem;
  stageWidth: number;
  stageHeight: number;
  index: number;
  isSelected: boolean;
  onPress: () => void;
}) {
  const progress = useLoopProgress(item.speed, (index * 240) % 1000);
  const popScale = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (item.state === 'highlighted' || item.state === 'learned') {
      Animated.sequence([
        Animated.spring(popScale, {
          toValue: 1.18,
          friction: 4,
          tension: 190,
          useNativeDriver: true,
        }),
        Animated.spring(popScale, {
          toValue: 1,
          friction: 5,
          tension: 120,
          useNativeDriver: true,
        }),
      ]).start();
    }
  }, [item.state, popScale]);

  const handlePress = () => {
    Animated.sequence([
      Animated.timing(popScale, {
        toValue: 0.88,
        duration: 70,
        useNativeDriver: true,
      }),
      Animated.spring(popScale, {
        toValue: 1,
        friction: 4,
        tension: 170,
        useNativeDriver: true,
      }),
    ]).start();
    onPress();
  };

  const pillWidth = 114;
  const left = Math.max(8, Math.min(stageWidth - pillWidth - 8, item.x * stageWidth - pillWidth / 2));
  const top = Math.max(8, Math.min(stageHeight - 62, item.y * stageHeight - 28));

  const isHighlighted = item.state === 'highlighted' || isSelected;
  const isLearned = item.state === 'learned';
  const tilt = isHighlighted ? '0deg' : index % 2 === 0 ? '-2.5deg' : '2.5deg';

  return (
    <Animated.View
      style={[
        styles.itemAnchor,
        {
          left,
          top,
          width: pillWidth,
          transform: [
            ...buildMotionTransform(item.animation, progress, 0.85),
            { rotate: tilt },
            { scale: popScale },
          ],
        },
      ]}
    >
      <Pressable
        onPress={handlePress}
        style={[
          styles.itemSticker,
          isHighlighted && styles.itemStickerActive,
          isLearned && !isHighlighted && styles.itemStickerLearned,
        ]}
      >
        <View style={styles.itemTopRow}>
          <Text style={styles.itemEmoji}>{item.emoji}</Text>
          {isLearned ? (
            <View style={styles.learnedBadge}>
              <Text style={styles.learnedMark}>✓</Text>
            </View>
          ) : null}
        </View>
        <Text numberOfLines={1} style={styles.itemWord}>
          {item.targetWord}
        </Text>
      </Pressable>
    </Animated.View>
  );
}

export function SceneStage({ scene, onSelectItem, defaultCollapsed = false }: SceneStageProps) {
  const [stageSize, setStageSize] = useState({ width: 620, height: 204 });
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isCollapsed, setIsCollapsed] = useState(defaultCollapsed);

  const focusedItem =
    scene.items.find(i => i.id === selectedId) ??
    scene.items.find(i => i.state === 'highlighted') ??
    null;

  const handleLayout = (event: LayoutChangeEvent) => {
    const { width, height } = event.nativeEvent.layout;
    if (width > 0 && height > 0) {
      setStageSize({ width, height });
    }
  };

  return (
    <View style={styles.outer}>
      <View style={styles.card}>
        <Pressable
          onPress={() => setIsCollapsed(prev => !prev)}
          style={[styles.header, isCollapsed && styles.headerCollapsed]}
        >
          <View style={styles.headerLeft}>
            <View style={styles.titlePill}>
              <Text numberOfLines={1} style={styles.title}>
                {scene.title}
              </Text>
            </View>
            <Text style={styles.subLabel}>
              {isCollapsed ? `${scene.items.length} words` : 'tap a sticker to practice'}
            </Text>
          </View>
          <View style={styles.closeBtn}>
            <ChevronIcon size={12} color={theme.ink} direction={isCollapsed ? 'down' : 'up'} />
          </View>
        </Pressable>

        {!isCollapsed ? (
          <>
            <View
              onLayout={handleLayout}
              style={[styles.stage, { backgroundColor: scene.palette.skyTop }]}
            >
          <View
            pointerEvents="none"
            style={[styles.skyLowerBand, { backgroundColor: scene.palette.skyBottom }]}
          />
          <View
            pointerEvents="none"
            style={[styles.groundBand, { backgroundColor: scene.palette.groundColor }]}
          />

          {scene.ambientProps.map((prop, index) => (
            <AmbientPropNode
              key={prop.id}
              prop={prop}
              stageWidth={stageSize.width}
              stageHeight={stageSize.height}
              index={index}
            />
          ))}

          {scene.items.map((item, index) => (
            <SceneItemNode
              key={item.id}
              item={item}
              stageWidth={stageSize.width}
              stageHeight={stageSize.height}
              index={index}
              isSelected={focusedItem?.id === item.id}
              onPress={() => {
                setSelectedId(item.id);
                onSelectItem(item);
              }}
            />
          ))}
        </View>

        {focusedItem ? (
          <View style={styles.captionBar}>
            <Text style={styles.captionEmoji}>{focusedItem.emoji}</Text>
            <Text numberOfLines={1} style={styles.captionWord}>
              {focusedItem.targetWord}
            </Text>
            {focusedItem.phonetic ? (
              <Text numberOfLines={1} style={styles.captionPhonetic}>
                /{focusedItem.phonetic}/
              </Text>
            ) : null}
            <Text numberOfLines={1} style={styles.captionTranslation}>
              {focusedItem.translation}
            </Text>
          </View>
        ) : null}
          </>
        ) : null}
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  outer: {
    width: '100%',
    alignItems: 'center',
  },
  card: {
    width: '100%',
    maxWidth: 660,
    borderRadius: 22,
    borderWidth: 2.5,
    borderBottomWidth: 5,
    borderColor: theme.ink,
    backgroundColor: theme.surface,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderBottomWidth: 2,
    borderBottomColor: theme.ink,
    backgroundColor: theme.sunSoft,
  },
  headerCollapsed: {
    borderBottomWidth: 0,
  },
  headerLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  titlePill: {
    paddingHorizontal: 10,
    paddingVertical: 3,
    borderRadius: 999,
    backgroundColor: theme.surface,
    borderWidth: 1.5,
    borderColor: theme.ink,
  },
  title: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '800',
    color: theme.ink,
  },
  subLabel: {
    fontFamily: fonts.body,
    fontSize: 11,
    fontWeight: '600',
    color: theme.inkSoft,
  },
  closeBtn: {
    width: 24,
    height: 24,
    borderRadius: 12,
    backgroundColor: theme.surface,
    borderWidth: 1.5,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  closeText: {
    fontSize: 11,
    fontWeight: '800',
    color: theme.ink,
  },
  stage: {
    height: 204,
    width: '100%',
    position: 'relative',
    overflow: 'hidden',
  },
  skyLowerBand: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: '38%',
    bottom: '28%',
    opacity: 0.72,
  },
  groundBand: {
    position: 'absolute',
    left: 0,
    right: 0,
    top: '72%',
    bottom: 0,
    borderTopWidth: 2,
    borderTopColor: 'rgba(28, 25, 23, 0.25)',
  },
  ambientNode: {
    position: 'absolute',
    opacity: 0.85,
  },
  ambientEmoji: {
    fontSize: 24,
  },
  itemAnchor: {
    position: 'absolute',
    alignItems: 'center',
  },
  itemSticker: {
    width: '100%',
    borderRadius: 14,
    borderWidth: 2,
    borderBottomWidth: 4,
    borderColor: theme.ink,
    paddingHorizontal: 8,
    paddingVertical: 6,
    alignItems: 'center',
    gap: 2,
    backgroundColor: theme.surface,
  },
  itemStickerActive: {
    backgroundColor: theme.sun,
  },
  itemStickerLearned: {
    backgroundColor: theme.mintSoft,
  },
  itemTopRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
  },
  itemEmoji: {
    fontSize: 21,
  },
  learnedBadge: {
    width: 16,
    height: 16,
    borderRadius: 8,
    backgroundColor: theme.mint,
    borderWidth: 1.5,
    borderColor: theme.ink,
    alignItems: 'center',
    justifyContent: 'center',
  },
  learnedMark: {
    fontSize: 10,
    fontWeight: '800',
    color: '#FFFFFF',
  },
  itemWord: {
    fontFamily: fonts.display,
    fontSize: 12,
    fontWeight: '700',
    color: theme.ink,
  },
  captionBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 14,
    paddingVertical: 9,
    borderTopWidth: 2,
    borderTopColor: theme.ink,
    backgroundColor: theme.surface,
  },
  captionEmoji: {
    fontSize: 16,
  },
  captionWord: {
    fontFamily: fonts.display,
    fontSize: 14,
    fontWeight: '800',
    color: theme.ink,
  },
  captionPhonetic: {
    fontFamily: fonts.mono,
    fontSize: 11,
    color: theme.cobalt,
  },
  captionTranslation: {
    fontFamily: fonts.body,
    fontSize: 13,
    fontWeight: '500',
    color: theme.inkSoft,
    flex: 1,
  },
});
