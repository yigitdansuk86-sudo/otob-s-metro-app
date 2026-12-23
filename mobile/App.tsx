import { Ionicons } from '@expo/vector-icons';
import { StatusBar } from 'expo-status-bar';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import {
  SafeAreaProvider,
  useSafeAreaInsets,
} from 'react-native-safe-area-context';

import { LocateMeButton } from './src/components/LocateMeButton';
import { SearchBarOverlay } from './src/components/SearchBarOverlay';
import { TransitMap, TransitMapHandle } from './src/components/TransitMap';
import { USER_LOCATION_ZOOM } from './src/constants/map';
import { useUserLocation } from './src/hooks/useUserLocation';
import {
  fetchAppConfig,
  fetchMultiRouteBuses,
  fetchStopArrivals,
  normalizeRouteInput,
} from './src/services/transitApi';
import {
  PriorityRouteInfo,
  PriorityStopHub,
  StopArrivalItem,
  StopArrivalsResponse,
  StopPinMarker,
} from './src/types/map';

function MapScreen() {
  const insets = useSafeAreaInsets();
  const mapRef = useRef<TransitMapHandle>(null);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const { location, permissionStatus, isLocating, locateUser } =
    useUserLocation();

  const [priorityRoutes, setPriorityRoutes] = useState<PriorityRouteInfo[]>([]);
  const [customRoutes, setCustomRoutes] = useState<PriorityRouteInfo[]>([]);
  const [priorityStops, setPriorityStops] = useState<PriorityStopHub[]>([]);
  const [allMode, setAllMode] = useState(true);
  const [selectedRoutes, setSelectedRoutes] = useState<string[]>([]);
  const [busCount, setBusCount] = useState<number | null>(null);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [cooldownSec, setCooldownSec] = useState(0);
  const [lastFetchedTime, setLastFetchedTime] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [activeHub, setActiveHub] = useState<PriorityStopHub | null>(null);
  const [activeDurakKodu, setActiveDurakKodu] = useState<string | null>(null);
  const [arrivals, setArrivals] = useState<StopArrivalsResponse | null>(null);
  const [loadingArrivals, setLoadingArrivals] = useState(false);
  const [showPassed, setShowPassed] = useState(false);

  const showNotice = useCallback((message: string) => {
    setNotice(message);
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => setNotice(null), 3200);
  }, []);

  useEffect(() => {
    return () => {
      if (toastTimerRef.current) {
        clearTimeout(toastTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (location) {
      mapRef.current?.setUserLocation(location);
    }
  }, [location]);

  const activeRouteCodes = useMemo(() => {
    const allCodes = [
      ...priorityRoutes.map((r) => r.hatKodu),
      ...customRoutes.map((r) => r.hatKodu),
    ];
    if (allMode || selectedRoutes.length === 0) {
      return allCodes;
    }
    return allCodes.filter((code) => selectedRoutes.includes(code));
  }, [allMode, customRoutes, priorityRoutes, selectedRoutes]);

  const loadConfig = useCallback(async () => {
    try {
      const cfg = await fetchAppConfig();
      setPriorityRoutes(cfg.oncelikliHatlar);
      setPriorityStops(cfg.oncelikliDuraklar);

      const pins: StopPinMarker[] = [];
      cfg.oncelikliDuraklar.forEach((hub) => {
        hub.yonler.forEach((dir, idx) => {
          pins.push({
            hubId: hub.id,
            kisaAd: hub.kisaAd,
            durakKodu: dir.durakKodu,
            yonEtiketi: dir.yonEtiketi,
            enlem: dir.enlem,
            boylam: dir.boylam,
            offsetIndex: idx,
          });
        });
      });
      mapRef.current?.setStopMarkers(pins, true);
    } catch {
      showNotice('Sunucuya bağlanılamadı. Tünel bağlantısını kontrol edin.');
    }
  }, [showNotice]);

  useEffect(() => {
    void loadConfig();
  }, [loadConfig]);

  const loadArrivals = useCallback(
    async (durakKodu: string, silent = false) => {
      if (!silent) {
        setLoadingArrivals(true);
      }
      try {
        const extra = customRoutes.map((r) => r.hatKodu);
        const data = await fetchStopArrivals(durakKodu, extra);
        setArrivals(data);
      } catch {
        if (!silent) {
          showNotice('Durak varış süresi hesaplanamadı.');
        }
      } finally {
        if (!silent) {
          setLoadingArrivals(false);
        }
      }
    },
    [customRoutes, showNotice]
  );

  const loadBuses = useCallback(
    async (forceRefresh = false, fitBounds = false) => {
      if (activeRouteCodes.length === 0) {
        return;
      }
      setIsRefreshing(true);
      try {
        const res = await fetchMultiRouteBuses(activeRouteCodes, forceRefresh);
        setBusCount(res.toplam);
        const now = new Date();
        const hh = String(now.getHours()).padStart(2, '0');
        const mm = String(now.getMinutes()).padStart(2, '0');
        setLastFetchedTime(`${hh}:${mm}`);
        mapRef.current?.setBusMarkers(res.otobusler, fitBounds);
        if (activeDurakKodu) {
          void loadArrivals(activeDurakKodu, true);
        }
      } catch {
        showNotice('Otobüs verisi alınamadı.');
      } finally {
        setIsRefreshing(false);
        if (forceRefresh) {
          setCooldownSec(3);
        }
      }
    },
    [activeDurakKodu, activeRouteCodes, loadArrivals, showNotice]
  );

  useEffect(() => {
    if (cooldownSec <= 0) {
      return;
    }
    const timer = setTimeout(() => setCooldownSec((v) => Math.max(0, v - 1)), 1000);
    return () => clearTimeout(timer);
  }, [cooldownSec]);

  useEffect(() => {
    if (activeRouteCodes.length === 0) {
      return;
    }
    // Yalnızca açılışta ve hat filtresi değiştiğinde tek seferlik çekim (otomatik döngü yok!)
    void loadBuses(false, false);
  }, [activeRouteCodes]);

  const handleToggleRoute = (code: string) => {
    if (allMode) {
      setAllMode(false);
      setSelectedRoutes([code]);
      return;
    }
    if (selectedRoutes.includes(code)) {
      const next = selectedRoutes.filter((c) => c !== code);
      if (next.length === 0) {
        setAllMode(true);
      }
      setSelectedRoutes(next);
    } else {
      setSelectedRoutes([...selectedRoutes, code]);
    }
  };

  const handleAddCustomRoute = (raw: string) => {
    const code = normalizeRouteInput(raw);
    if (!code) {
      return;
    }
    const exists =
      priorityRoutes.some((r) => r.hatKodu === code) ||
      customRoutes.some((r) => r.hatKodu === code);
    if (!exists) {
      setCustomRoutes((prev) => [
        ...prev,
        { hatKodu: code, ad: code, renk: '#0284c7' },
      ]);
    }
    setAllMode(false);
    setSelectedRoutes([code]);
    showNotice(`${code} hattı filtrelendi.`);
  };

  const openStop = useCallback(
    (hub: PriorityStopHub, durakKodu: string) => {
      setActiveHub(hub);
      setActiveDurakKodu(durakKodu);
      setShowPassed(false);
      const dir = hub.yonler.find((d) => d.durakKodu === durakKodu);
      if (dir) {
        mapRef.current?.centerOn(dir.enlem, dir.boylam, 14, true);
      }
      void loadArrivals(durakKodu, false);
    },
    [loadArrivals]
  );

  const handleStopMarkerPress = useCallback(
    (hubId: string, durakKodu: string) => {
      const hub = priorityStops.find((h) => h.id === hubId);
      if (hub) {
        openStop(hub, durakKodu);
      }
    },
    [openStop, priorityStops]
  );

  const handleLocateMe = useCallback(async () => {
    if (location && permissionStatus === 'granted') {
      mapRef.current?.setUserLocation(location);
      mapRef.current?.centerOn(location.lat, location.lng, USER_LOCATION_ZOOM, true);
      return;
    }
    const resolved = await locateUser();
    if (resolved) {
      mapRef.current?.setUserLocation(resolved);
      mapRef.current?.centerOn(resolved.lat, resolved.lng, USER_LOCATION_ZOOM, true);
    } else if (permissionStatus === 'denied') {
      showNotice('Konum izni gerekli. Ayarlardan açabilirsiniz.');
    }
  }, [locateUser, location, permissionStatus, showNotice]);

  const renderArrivalRow = (item: StopArrivalItem, isPassed: boolean) => (
    <Pressable
      key={`${item.hatKodu}-${item.kapiNo}-${isPassed ? 'p' : 'a'}`}
      onPress={() => mapRef.current?.centerOn(item.enlem, item.boylam, 15, true)}
      style={[styles.arrivalCard, isPassed && styles.arrivalCardPassed]}
    >
      <View style={[styles.routeBadge, { backgroundColor: item.renk }]}>
        <Text style={styles.routeBadgeText}>{item.hatKodu}</Text>
      </View>
      <View style={styles.arrivalMid}>
        <Text style={styles.arrivalYon} numberOfLines={1}>
          {item.yon || '-'}
        </Text>
        <Text style={styles.arrivalMeta} numberOfLines={1}>
          {!isPassed && item.kalanDurakSayisi !== null
            ? `${item.kalanDurakSayisi} durak • `
            : ''}
          Kapı {item.kapiNo} • {item.guncellemeMetni}
        </Text>
      </View>
      <View style={styles.arrivalRight}>
        <Text style={[styles.arrivalEta, !isPassed && (item.tahminiDakika ?? 99) <= 2 && styles.arrivalSoon]}>
          {item.tahminiSureMetni}
        </Text>
        <Text style={styles.arrivalDist}>{item.kalanMesafeMetni}</Text>
      </View>
    </Pressable>
  );

  return (
    <View style={styles.root}>
      <StatusBar style="dark" />

      <TransitMap
        ref={mapRef}
        onStopMarkerPress={handleStopMarkerPress}
        onMapError={showNotice}
      />

      <View
        pointerEvents="box-none"
        style={[styles.topOverlay, { top: insets.top + 10 }]}
      >
        <SearchBarOverlay
          onSubmitRoute={handleAddCustomRoute}
          liveCountText={
            busCount === null
              ? 'Bekliyor'
              : `${busCount} araç${lastFetchedTime ? ` • ${lastFetchedTime}` : ''}`
          }
        />

        {/* Hat hızlı filtre butonları */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipRow}
        >
          <Pressable
            onPress={() => {
              setAllMode(true);
              setSelectedRoutes([]);
            }}
            style={[styles.chip, allMode && styles.chipAllActive]}
          >
            <Text style={[styles.chipText, allMode && styles.chipTextActive]}>
              Hepsi
            </Text>
          </Pressable>

          {[...priorityRoutes, ...customRoutes].map((route) => {
            const isSelected = !allMode && selectedRoutes.includes(route.hatKodu);
            return (
              <Pressable
                key={route.hatKodu}
                onPress={() => handleToggleRoute(route.hatKodu)}
                style={[
                  styles.chip,
                  isSelected && {
                    backgroundColor: route.renk,
                    borderColor: route.renk,
                  },
                ]}
              >
                <View
                  style={[
                    styles.chipDot,
                    { backgroundColor: isSelected ? '#ffffff' : route.renk },
                  ]}
                />
                <Text
                  style={[styles.chipText, isSelected && styles.chipTextActive]}
                >
                  {route.hatKodu}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

        {/* Öncelikli 3 durak hızlı geçiş butonları */}
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.chipRow}
        >
          {priorityStops.map((hub) => {
            const isActive = activeHub?.id === hub.id;
            return (
              <Pressable
                key={hub.id}
                onPress={() => {
                  const first = hub.yonler[0];
                  if (first) {
                    openStop(hub, first.durakKodu);
                  }
                }}
                style={[styles.stopChip, isActive && styles.stopChipActive]}
              >
                <Ionicons
                  name="location"
                  size={14}
                  color={isActive ? '#f59e0b' : '#b45309'}
                />
                <Text
                  style={[
                    styles.stopChipText,
                    isActive && styles.stopChipTextActive,
                  ]}
                >
                  {hub.ad}
                </Text>
              </Pressable>
            );
          })}
        </ScrollView>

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

        {notice && (
          <View style={styles.noticePill}>
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        )}
      </View>

      {!activeHub && (
        <View
          pointerEvents="box-none"
          style={[styles.bottomRightOverlay, { bottom: insets.bottom + 24 }]}
        >
          <LocateMeButton
            onPress={() => void handleLocateMe()}
            isLoading={isLocating}
            hasLocation={Boolean(location)}
          />
          <Pressable
            onPress={() => void loadBuses(true, false)}
            disabled={isRefreshing || cooldownSec > 0}
            style={[
              styles.refreshFab,
              (isRefreshing || cooldownSec > 0) && styles.refreshFabDisabled,
            ]}
          >
            {isRefreshing ? (
              <ActivityIndicator size="small" color="#ffffff" />
            ) : (
              <Ionicons name="refresh" size={20} color="#ffffff" />
            )}
            <Text style={styles.refreshFabText}>
              {isRefreshing
                ? 'Yenileniyor...'
                : cooldownSec > 0
                  ? `Yenile (${cooldownSec})`
                  : 'Yenile'}
            </Text>
          </Pressable>
        </View>
      )}

      {/* Durak Alt Bilgi Kartı (Bottom Sheet) */}
      {activeHub && (
        <View
          style={[styles.bottomSheet, { paddingBottom: insets.bottom + 14 }]}
        >
          <View style={styles.sheetHeader}>
            <View>
              <Text style={styles.sheetEyebrow}>DURAK VARIŞ SÜRELERİ</Text>
              <Text style={styles.sheetTitle}>{activeHub.ad}</Text>
            </View>
            <Pressable
              onPress={() => {
                setActiveHub(null);
                setActiveDurakKodu(null);
                setArrivals(null);
              }}
              style={styles.closeBtn}
            >
              <Ionicons name="close" size={20} color="#334155" />
            </Pressable>
          </View>

          <View style={styles.dirTabs}>
            {activeHub.yonler.map((dir) => {
              const selected = dir.durakKodu === activeDurakKodu;
              return (
                <Pressable
                  key={dir.durakKodu}
                  onPress={() => openStop(activeHub, dir.durakKodu)}
                  style={[styles.dirTab, selected && styles.dirTabActive]}
                >
                  <Text
                    style={[
                      styles.dirTabText,
                      selected && styles.dirTabTextActive,
                    ]}
                    numberOfLines={2}
                  >
                    {dir.yonEtiketi}
                  </Text>
                </Pressable>
              );
            })}
          </View>

          <ScrollView style={styles.sheetBody} contentContainerStyle={styles.sheetList}>
            {loadingArrivals ? (
              <View style={styles.centerBox}>
                <ActivityIndicator size="small" color="#2563eb" />
                <Text style={styles.emptyText}>Yaklaşan otobüsler hesaplanıyor...</Text>
              </View>
            ) : !arrivals || arrivals.yaklasanlar.length === 0 ? (
              <Text style={styles.emptyText}>
                Bu yöne şu an yaklaşmakta olan öncelikli otobüs görünmüyor.
              </Text>
            ) : (
              arrivals.yaklasanlar.map((item) => renderArrivalRow(item, false))
            )}

            {arrivals && arrivals.gecenler.length > 0 && (
              <View style={styles.passedSection}>
                <Pressable
                  onPress={() => setShowPassed((v) => !v)}
                  style={styles.passedToggle}
                >
                  <Text style={styles.passedToggleText}>
                    Durağı Geçti ({arrivals.gecenler.length})
                  </Text>
                  <Text style={styles.passedToggleText}>
                    {showPassed ? 'Gizle' : 'Göster'}
                  </Text>
                </Pressable>
                {showPassed &&
                  arrivals.gecenler.map((item) => renderArrivalRow(item, true))}
              </View>
            )}
          </ScrollView>
        </View>
      )}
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
  root: { flex: 1, backgroundColor: '#eef2f6' },
  topOverlay: {
    position: 'absolute',
    left: 12,
    right: 12,
    gap: 8,
  },
  chipRow: {
    gap: 7,
    paddingVertical: 2,
  },
  chip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.95)',
    borderRadius: 999,
    paddingHorizontal: 12,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: 'rgba(15,23,42,0.09)',
    gap: 6,
    elevation: 4,
  },
  chipAllActive: {
    backgroundColor: '#0f172a',
    borderColor: '#0f172a',
  },
  chipDot: {
    width: 8,
    height: 8,
    borderRadius: 4,
  },
  chipText: {
    fontSize: 13,
    fontWeight: '700',
    color: '#0f172a',
  },
  chipTextActive: {
    color: '#ffffff',
  },
  stopChip: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: 'rgba(255,255,255,0.95)',
    borderRadius: 12,
    paddingHorizontal: 11,
    paddingVertical: 7,
    borderWidth: 1,
    borderColor: 'rgba(15,23,42,0.12)',
    gap: 5,
    elevation: 4,
  },
  stopChipActive: {
    backgroundColor: '#0f172a',
    borderColor: '#0f172a',
  },
  stopChipText: {
    fontSize: 12.5,
    fontWeight: '700',
    color: '#1e293b',
  },
  stopChipTextActive: {
    color: '#ffffff',
  },
  permissionBanner: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#fffbeb',
    borderRadius: 12,
    paddingHorizontal: 12,
    paddingVertical: 9,
    borderWidth: 1,
    borderColor: '#fde68a',
    gap: 8,
  },
  permissionText: { flex: 1, fontSize: 12, fontWeight: '500', color: '#92400e' },
  settingsLink: {
    paddingHorizontal: 10,
    paddingVertical: 4,
    borderRadius: 8,
    backgroundColor: '#fef3c7',
  },
  settingsLinkText: { fontSize: 12, fontWeight: '700', color: '#92400e' },
  noticePill: {
    alignSelf: 'center',
    backgroundColor: 'rgba(15,23,42,0.9)',
    borderRadius: 999,
    paddingHorizontal: 14,
    paddingVertical: 8,
  },
  noticeText: { fontSize: 12.5, fontWeight: '600', color: '#f8fafc' },
  bottomRightOverlay: { position: 'absolute', right: 16, alignItems: 'flex-end', gap: 10 },
  refreshFab: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#2563eb',
    borderRadius: 999,
    paddingHorizontal: 18,
    paddingVertical: 13,
    gap: 8,
    elevation: 8,
  },
  refreshFabDisabled: { backgroundColor: '#64748b' },
  refreshFabText: { color: '#ffffff', fontSize: 15, fontWeight: '800' },
  bottomSheet: {
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    maxHeight: '55%',
    backgroundColor: '#ffffff',
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 14,
    elevation: 14,
    shadowColor: '#0f172a',
    shadowOffset: { width: 0, height: -6 },
    shadowOpacity: 0.18,
    shadowRadius: 16,
  },
  sheetHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 10,
  },
  sheetEyebrow: {
    fontSize: 10.5,
    fontWeight: '800',
    letterSpacing: 0.8,
    color: '#64748b',
  },
  sheetTitle: { fontSize: 18, fontWeight: '800', color: '#0f172a' },
  closeBtn: {
    width: 34,
    height: 34,
    borderRadius: 17,
    backgroundColor: '#f1f5f9',
    alignItems: 'center',
    justifyContent: 'center',
  },
  dirTabs: { flexDirection: 'row', gap: 8, marginBottom: 10 },
  dirTab: {
    flex: 1,
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 12,
    backgroundColor: '#f8fafc',
    borderWidth: 1,
    borderColor: '#e2e8f0',
    alignItems: 'center',
  },
  dirTabActive: { backgroundColor: '#0f172a', borderColor: '#0f172a' },
  dirTabText: { fontSize: 12, fontWeight: '700', color: '#475569', textAlign: 'center' },
  dirTabTextActive: { color: '#ffffff' },
  sheetBody: { flexGrow: 0 },
  sheetList: { gap: 8, paddingBottom: 8 },
  centerBox: { alignItems: 'center', paddingVertical: 16, gap: 8 },
  emptyText: {
    textAlign: 'center',
    color: '#64748b',
    fontSize: 13,
    paddingVertical: 14,
  },
  arrivalCard: {
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#f8fafc',
    borderRadius: 14,
    padding: 11,
    borderWidth: 1,
    borderColor: '#e2e8f0',
    gap: 10,
  },
  arrivalCardPassed: { opacity: 0.62, backgroundColor: '#f1f5f9' },
  routeBadge: {
    minWidth: 48,
    paddingVertical: 6,
    paddingHorizontal: 8,
    borderRadius: 10,
    alignItems: 'center',
  },
  routeBadgeText: { color: '#ffffff', fontSize: 13, fontWeight: '800' },
  arrivalMid: { flex: 1 },
  arrivalYon: { fontSize: 13.5, fontWeight: '700', color: '#0f172a' },
  arrivalMeta: { fontSize: 11.5, color: '#64748b', marginTop: 2 },
  arrivalRight: { alignItems: 'flex-end' },
  arrivalEta: { fontSize: 14, fontWeight: '800', color: '#0f172a' },
  arrivalSoon: { color: '#059669' },
  arrivalDist: { fontSize: 11.5, fontWeight: '600', color: '#64748b', marginTop: 2 },
  passedSection: {
    marginTop: 6,
    borderTopWidth: 1,
    borderTopColor: '#e2e8f0',
    paddingTop: 8,
    gap: 6,
  },
  passedToggle: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    paddingVertical: 4,
  },
  passedToggleText: { fontSize: 12, fontWeight: '700', color: '#64748b' },
});
