import React, { type ReactNode } from 'react';
import { Platform, SafeAreaView, StyleSheet, View } from 'react-native';
import { theme } from '../theme';

interface ScreenContainerProps {
  children: ReactNode;
}

export function ScreenContainer({ children }: ScreenContainerProps) {
  if (Platform.OS === 'ios') {
    return <SafeAreaView style={styles.root}>{children}</SafeAreaView>;
  }
  return <View style={styles.root}>{children}</View>;
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: theme.bg,
  },
});
