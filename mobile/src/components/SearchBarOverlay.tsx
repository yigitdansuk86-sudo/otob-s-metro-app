import { Ionicons } from '@expo/vector-icons';
import React, { useState } from 'react';
import {
  Keyboard,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';

interface SearchBarOverlayProps {
  onSubmitRoute: (routeCode: string) => void;
  liveCountText: string;
}

export function SearchBarOverlay({
  onSubmitRoute,
  liveCountText,
}: SearchBarOverlayProps) {
  const [query, setQuery] = useState('');

  const handleSubmit = () => {
    const trimmed = query.trim();
    if (!trimmed) {
      return;
    }
    Keyboard.dismiss();
    onSubmitRoute(trimmed);
    setQuery('');
  };

  return (
    <View style={styles.row}>
      <View style={styles.searchBox}>
        <Ionicons
          name="search"
          size={18}
          color="#2563eb"
          style={styles.searchIcon}
        />
        <TextInput
          value={query}
          onChangeText={setQuery}
          onSubmitEditing={handleSubmit}
          placeholder="Başka hat ara (15B, 500T)..."
          placeholderTextColor="#94a3b8"
          returnKeyType="search"
          autoCapitalize="characters"
          autoCorrect={false}
          maxLength={16}
          style={styles.input}
        />
        <Pressable onPress={handleSubmit} style={styles.addBtn}>
          <Text style={styles.addBtnText}>Ekle</Text>
        </Pressable>
      </View>

      <View style={styles.liveBadge}>
        <View style={styles.liveDot} />
        <Text style={styles.liveText}>{liveCountText}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  searchBox: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#ffffff',
    borderRadius: 14,
    paddingLeft: 12,
    paddingRight: 6,
    paddingVertical: 5,
    borderWidth: 1,
    borderColor: 'rgba(15, 23, 42, 0.08)',
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.12,
    shadowRadius: 12,
    elevation: 6,
  },
  searchIcon: {
    marginRight: 8,
  },
  input: {
    flex: 1,
    fontSize: 14,
    fontWeight: '500',
    color: '#0f172a',
    paddingVertical: 6,
  },
  addBtn: {
    backgroundColor: '#0f172a',
    borderRadius: 10,
    paddingHorizontal: 11,
    paddingVertical: 7,
  },
  addBtnText: {
    color: '#ffffff',
    fontSize: 12,
    fontWeight: '700',
  },
  liveBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.92)',
    borderRadius: 14,
    paddingHorizontal: 10,
    paddingVertical: 11,
    gap: 6,
    elevation: 6,
  },
  liveDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
    backgroundColor: '#22c55e',
  },
  liveText: {
    color: '#f8fafc',
    fontSize: 11.5,
    fontWeight: '700',
  },
});
