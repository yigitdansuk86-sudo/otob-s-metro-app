import { Ionicons } from '@expo/vector-icons';
import React from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';

interface SearchBarOverlayProps {
  onPress?: () => void;
}

export function SearchBarOverlay({ onPress }: SearchBarOverlayProps) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel="Hat veya durak ara"
      style={({ pressed }) => [
        styles.container,
        pressed && styles.containerPressed,
      ]}
    >
      <View style={styles.iconWrapper}>
        <Ionicons name="search" size={20} color="#2563eb" />
      </View>

      <Text style={styles.placeholder} numberOfLines={1}>
        Hat veya durak ara...
      </Text>

      <View style={styles.badge}>
        <Ionicons name="bus-outline" size={16} color="#475569" />
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 16,
    paddingHorizontal: 14,
    paddingVertical: 13,
    borderWidth: 1,
    borderColor: 'rgba(15, 23, 42, 0.08)',
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.12,
    shadowRadius: 14,
    elevation: 6,
  },
  containerPressed: {
    backgroundColor: '#f8fafc',
    transform: [{ scale: 0.99 }],
  },
  iconWrapper: {
    width: 30,
    height: 30,
    borderRadius: 10,
    backgroundColor: '#eff6ff',
    alignItems: 'center',
    justifyContent: 'center',
    marginRight: 12,
  },
  placeholder: {
    flex: 1,
    fontSize: 15,
    fontWeight: '500',
    color: '#64748b',
  },
  badge: {
    width: 32,
    height: 32,
    borderRadius: 10,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 8,
  },
});
