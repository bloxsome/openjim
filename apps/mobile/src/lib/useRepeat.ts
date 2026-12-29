import { useFocusEffect } from 'expo-router';
import { useCallback } from 'react';
import { AppState } from 'react-native';

/** Reload every `ms` while the screen is open and the app in front. */
export function useRepeat(reload: () => Promise<void>, ms: number): void {
  useFocusEffect(
    useCallback(() => {
      const timer = setInterval(() => {
        if (AppState.currentState === 'active') void reload();
      }, ms);
      return () => clearInterval(timer);
    }, [reload, ms]),
  );
}
