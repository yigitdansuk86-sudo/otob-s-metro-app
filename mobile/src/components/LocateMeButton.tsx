import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

interface LocateMeButtonProps {
  onPress: () => void;
  isLoading?: boolean;
  hasLocation?: boolean;
}

export function LocateMeButton({
  onPress,
  isLoading = false,
  hasLocation = false,
}: LocateMeButtonProps) {
  return (
    <Pressable
      onPress={onPress}
      disabled={isLoading}
      accessibilityRole="button"
      accessibilityLabel="Konumuma Git"
      style={({ pressed }) => [
        styles.button,
        pressed && styles.buttonPressed,
      ]}
    >
      <View style={styles.iconContainer}>
        {isLoading ? (
          <ActivityIndicator size="small" color="#2563eb" />
        ) : (
          <Ionicons
            name={hasLocation ? 'locate' : 'navigate-outline'}
            size={20}
            color="#2563eb"
          />
        )}
      </View>
      <Text style={styles.label}>Konumuma Git</Text>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  button: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 999,
    paddingVertical: 12,
    paddingLeft: 14,
    paddingRight: 18,
    borderWidth: 1,
    borderColor: 'rgba(15, 23, 42, 0.08)',
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.16,
    shadowRadius: 12,
    elevation: 7,
  },
  buttonPressed: {
    backgroundColor: '#f8fafc',
    transform: [{ scale: 0.96 }],
  },
  iconContainer: {
    width: 24,
    height: 24,
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 8,
  },
  label: {
    fontSize: 14,
    fontWeight: '700',
    color: '#0f172a',
  },
});
