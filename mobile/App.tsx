import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View } from 'react-native';
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';

import { LocateMeButton } from './src/components/LocateMeButton';
import { SearchBarOverlay } from './src/components/SearchBarOverlay';
import { TransitMap, TransitMapHandle } from './src/components/TransitMap';
import { USER_LOCATION_ZOOM } from './src/constants/map';
import { useUserLocation } from './src/hooks/useUserLocation';

function MapScreen() {
  const insets = useSafeAreaInsets();
  const mapRef = useRef<TransitMapHandle>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { location, permissionStatus, isLocating, error, locateUser } =
    useUserLocation();
  const [notice, setNotice] = useState<string | null>(null);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setNotice(null);
    }, 3000);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  // Kullanıcının anlık GPS konumu güncellendikçe WebView haritasındaki mavi noktayı güncelle
  useEffect(() => {
    if (location) {
      mapRef.current?.setUserLocation(location);
    }
  }, [location]);

  const handleMapReady = useCallback(() => {
    if (location) {
      mapRef.current?.setUserLocation(location);
    }
  }, [location]);

  const handleSearchPress = useCallback(() => {
    showNotice('Hat ve durak araması bir sonraki aşamada aktif edilecek.');
  }, [showNotice]);

  const handleLocateMe = useCallback(async () => {
    if (location && permissionStatus === 'granted') {
      mapRef.current?.setUserLocation(location);
      mapRef.current?.centerOn(location.lat, location.lng, USER_LOCATION_ZOOM, true);
      // Arka planda güncel konumu da yenile
      const fresh = await locateUser();
      if (fresh) {
        mapRef.current?.setUserLocation(fresh);
      }
      return;
    }

    const resolved = await locateUser();
    if (resolved) {
      mapRef.current?.setUserLocation(resolved);
      mapRef.current?.centerOn(resolved.lat, resolved.lng, USER_LOCATION_ZOOM, true);
    } else if (permissionStatus === 'denied') {
      showNotice('Konum izni gerekli. Ayarlardan konum iznini açabilirsiniz.');
    }
  }, [locateUser, location, permissionStatus, showNotice]);

  return (
    <View style={styles.root}>
      <StatusBar style="dark" />

      <TransitMap
        ref={mapRef}
        onMapReady={handleMapReady}
        onMapError={showNotice}
      />

      {/* Üst yüzen arama çubuğu taslağı ve durum bildirimi */}
      <View
        pointerEvents="box-none"
        style={[styles.topOverlay, { top: insets.top + 12 }]}
      >
        <SearchBarOverlay onPress={handleSearchPress} />

        {permissionStatus === 'denied' && (
          <View style={styles.permissionBanner}>
            <Ionicons name="location-outline" size={16} color="#b45309" />
            <Text style={styles.permissionText}>
              Konumunuzu görmek için konum iznine izin verin.
            </Text>
            <Pressable
              onPress={() => void Linking.openSettings()}
              style={styles.settingsLink}
            >
              <Text style={styles.settingsLinkText}>Ayarlar</Text>
            </Pressable>
          </View>
        )}

        {(notice || (error && permissionStatus === 'granted')) && (
          <View style={styles.noticePill}>
            <Text style={styles.noticeText}>{notice ?? error}</Text>
          </View>
        )}
      </View>

      {/* Sağ altta "Konumuma Git" butonu */}
      <View
        pointerEvents="box-none"
        style={[styles.bottomRightOverlay, { bottom: insets.bottom + 24 }]}
      >
        <LocateMeButton
          onPress={() => void handleLocateMe()}
          isLoading={isLocating}
          hasLocation={Boolean(location)}
        />
      </View>
    </View>
  );
}

export default function App() {
  return (
    <SafeAreaProvider>
      <MapScreen />
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: '#eef2f6',
  },
  topOverlay: {
    position: 'absolute',
    left: 16,
    right: 16,
    gap: 10,
  },
  permissionBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fffbeb',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 10,
    borderWidth: 1,
    borderColor: '#fde68a',
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.08,
    shadowRadius: 8,
    elevation: 4,
    gap: 8,
  },
  permissionText: {
    flex: 1,
    fontSize: 12.5,
    fontWeight: '500',
    color: '#92400e',
  },
  settingsLink: {
    paddingHorizontal: 10,
    paddingVertical: 5,
    borderRadius: 8,
    backgroundColor: '#fef3c7',
  },
  settingsLinkText: {
    fontSize: 12,
    fontWeight: '700',
    color: '#92400e',
  },
  noticePill: {
    alignSelf: 'center',
    backgroundColor: 'rgba(15, 23, 42, 0.88)',
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: 4 },
    shadowOpacity: 0.18,
    shadowRadius: 8,
    elevation: 5,
  },
  noticeText: {
    fontSize: 12.5,
    fontWeight: '500',
    color: '#f8fafc',
  },
  bottomRightOverlay: {
    position: 'absolute',
    right: 16,
  },
});
