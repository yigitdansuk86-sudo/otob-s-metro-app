(function () {
  "use strict";

  const DEFAULT_CENTER = [41.0885, 29.005];
  const DEFAULT_ZOOM = 12;
  const LAYER_STORAGE_KEY = "otobusum_nerede_tile_layer";
  const PREFS_STORAGE_KEY = "otobusum_nerede_prefs_v4";
  const REFRESH_COOLDOWN_SECONDS = 3;
  const EXTRA_ROUTE_COLORS = [
    "#0284C7",
    "#D97706",
    "#0D9488",
    "#9333EA",
    "#DC2626",
    "#4F46E5",
  ];

  const state = {
    serverDefaultRoutes: [],
    serverDefaultStops: [],
    routes: [], // [{ hatKodu, renk, isCustom }]
    stops: [], // PriorityStopHub[] (varsayılanlar + kullanıcı ekledikleri)
    selectedRoutes: new Set(),
    allMode: true,
    busesByKey: new Map(),
    busMarkers: new Map(),
    markerAnims: new Map(),
    stopMarkers: new Map(),
    activeHubId: null,
    activeDurakKodu: null,
    passedExpanded: false,
    userMarker: null,
    userAccuracy: null,
    toastTimer: null,
    activeLayerKey: "osm",
    topBusZIndex: 800,
    selectedBusKey: null,

    // Tamamen manuel yenileme durumu (sıfır otomatik arka plan isteği!)
    isFetching: false,
    cooldownRemaining: 0,
    cooldownTimer: null,
    lastFetchedDate: null,
    lastBusTotal: 0,
    statusClockTimer: null,

    // Durak arama penceresi
    stopSearchTimer: null,
    stopSearchAbort: null,
  };

  // Harita başlatma — API anahtarsız OpenStreetMap (varsayılan) + Esri World Street Map
  const map = L.map("map", {
    center: DEFAULT_CENTER,
    zoom: DEFAULT_ZOOM,
    zoomControl: false,
    attributionControl: true,
  });

  const tileLayers = {
    osm: {
      label: "OSM",
      fullName: "OpenStreetMap",
      layer: L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: "&copy; OpenStreetMap katkıcıları",
      }),
    },
    esri: {
      label: "Esri",
      fullName: "Esri World Street Map",
      layer: L.tileLayer(
        "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}",
        {
          maxZoom: 19,
          attribution: "Tiles &copy; Esri",
        }
      ),
    },
  };

  // DOM elemanları
  const routeSearchForm = document.getElementById("routeSearchForm");
  const routeSearchInput = document.getElementById("routeSearchInput");
  const statusDot = document.getElementById("statusDot");
  const statusBadgeText = document.getElementById("statusBadgeText");
  const routeChipsEl = document.getElementById("routeChips");
  const stopChipsEl = document.getElementById("stopChips");
  const toastEl = document.getElementById("toast");
  const layerSwitchBtn = document.getElementById("layerSwitchBtn");
  const layerSwitchLabel = document.getElementById("layerSwitchLabel");
  const refreshBtn = document.getElementById("refreshBtn");
  const refreshBtnLabel = document.getElementById("refreshBtnLabel");
  const locateBtn = document.getElementById("locateBtn");
  const stopSheet = document.getElementById("stopSheet");
  const sheetEyebrow = document.getElementById("sheetEyebrow");
  const sheetTitle = document.getElementById("sheetTitle");
  const directionTabs = document.getElementById("directionTabs");
  const sheetBody = document.getElementById("sheetBody");
  const closeSheetBtn = document.getElementById("closeSheetBtn");

  // Durak arama modalı elemanları
  const stopModalBackdrop = document.getElementById("stopModalBackdrop");
  const closeStopModalBtn = document.getElementById("closeStopModalBtn");
  const stopSearchInput = document.getElementById("stopSearchInput");
  const clearStopSearchBtn = document.getElementById("clearStopSearchBtn");
  const stopSearchResults = document.getElementById("stopSearchResults");
  const resetDefaultsBtn = document.getElementById("resetDefaultsBtn");

  function setMapLayer(key, notify) {
    const nextKey = tileLayers[key] ? key : "osm";
    Object.entries(tileLayers).forEach(function ([k, entry]) {
      if (k === nextKey) {
        if (!map.hasLayer(entry.layer)) {
          entry.layer.addTo(map);
        }
      } else if (map.hasLayer(entry.layer)) {
        map.removeLayer(entry.layer);
      }
    });
    state.activeLayerKey = nextKey;
    layerSwitchLabel.textContent = tileLayers[nextKey].label;
    try {
      localStorage.setItem(LAYER_STORAGE_KEY, nextKey);
    } catch (_) {}
    if (notify) {
      showToast("Harita katmanı: " + tileLayers[nextKey].fullName);
    }
  }

  let savedLayer = "osm";
  try {
    const storedLayer = localStorage.getItem(LAYER_STORAGE_KEY);
    if (storedLayer && tileLayers[storedLayer]) {
      savedLayer = storedLayer;
    }
  } catch (_) {}
  setMapLayer(savedLayer, false);

  layerSwitchBtn.addEventListener("click", function () {
    setMapLayer(state.activeLayerKey === "osm" ? "esri" : "osm", true);
  });

  const busLayer = L.layerGroup().addTo(map);
  const stopLayer = L.layerGroup().addTo(map);

  function escapeHtml(text) {
    return String(text == null ? "" : text)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#039;");
  }

  function normalizeRouteInput(raw) {
    return (raw || "")
      .trim()
      .replace(/ş/g, "Ş")
      .replace(/ç/g, "Ç")
      .replace(/ğ/g, "Ğ")
      .replace(/ö/g, "Ö")
      .replace(/ü/g, "Ü")
      .replace(/ı/g, "I")
      .replace(/i/g, "I")
      .toUpperCase();
  }

  function pickCustomColor(code) {
    let sum = 0;
    for (let i = 0; i < code.length; i++) {
      sum += code.charCodeAt(i);
    }
    return EXTRA_ROUTE_COLORS[sum % EXTRA_ROUTE_COLORS.length];
  }

  function showToast(message) {
    toastEl.textContent = message;
    toastEl.classList.remove("hidden");
    if (state.toastTimer) {
      clearTimeout(state.toastTimer);
    }
    state.toastTimer = setTimeout(function () {
      toastEl.classList.add("hidden");
    }, 3200);
  }

  function savePreferences() {
    try {
      const payload = {
        routes: state.routes,
        stops: state.stops,
        allMode: state.allMode,
        selectedRoutes: Array.from(state.selectedRoutes),
      };
      localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(payload));
    } catch (_) {}
  }

  function loadPreferences() {
    try {
      const raw = localStorage.getItem(PREFS_STORAGE_KEY);
      if (!raw) {
        return null;
      }
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? parsed : null;
    } catch (_) {
      return null;
    }
  }

  function getActiveRouteList() {
    const allCodes = state.routes.map((r) => r.hatKodu);
    if (state.allMode || state.selectedRoutes.size === 0) {
      return allCodes;
    }
    return allCodes.filter((code) => state.selectedRoutes.has(code));
  }

  function getRouteColor(code) {
    const found = state.routes.find((r) => r.hatKodu === code);
    return found ? found.renk : pickCustomColor(code);
  }

  function formatTimeHHMM(date) {
    const hh = String(date.getHours()).padStart(2, "0");
    const mm = String(date.getMinutes()).padStart(2, "0");
    return hh + ":" + mm;
  }

  function formatBusTimestampReadable(rawTs, relativeText) {
    const trimmed = (rawTs || "").trim();
    if (!trimmed) {
      return relativeText || "Bilinmiyor";
    }
    // "2026-12-17 11:18:42" -> "11:18:42 (17.12.2026)" veya "11:18:42 • 12 sn önce"
    const parts = trimmed.split(" ");
    const timePart = parts.length === 2 ? parts[1] : trimmed;
    if (relativeText && relativeText !== trimmed && relativeText !== "Bilinmiyor") {
      return timePart + " (" + relativeText + ")";
    }
    return timePart;
  }

  // Üst rozette son çekilen saat ve geçen süre (yalnızca yerel metin günceller, ağ isteği ATMAZ)
  function updateStatusBadge() {
    if (state.isFetching) {
      statusDot.className = "status-dot loading";
      statusBadgeText.textContent = "Konumlar güncelleniyor...";
      return;
    }
    if (!state.lastFetchedDate) {
      statusDot.className = "status-dot warn";
      statusBadgeText.textContent = "Henüz veri çekilmedi";
      return;
    }
    statusDot.className = "status-dot";
    const hhmm = formatTimeHHMM(state.lastFetchedDate);
    const diffSec = Math.max(
      0,
      Math.floor((Date.now() - state.lastFetchedDate.getTime()) / 1000)
    );
    let elapsedPart = "";
    if (diffSec < 60) {
      elapsedPart = diffSec < 10 ? "az önce" : diffSec + " sn önce";
    } else {
      const mins = Math.floor(diffSec / 60);
      elapsedPart = mins + " dk önce";
    }
    statusBadgeText.textContent =
      state.lastBusTotal +
      " araç • " +
      hhmm +
      "'de güncellendi (" +
      elapsedPart +
      ")";
  }

  // Yenile butonu durum ve 3 saniyelik koruma sayacı
  function updateRefreshButtonUI() {
    if (state.isFetching) {
      refreshBtn.disabled = true;
      refreshBtn.classList.add("spinning");
      refreshBtnLabel.textContent = "Yenileniyor...";
      return;
    }
    refreshBtn.classList.remove("spinning");
    if (state.cooldownRemaining > 0) {
      refreshBtn.disabled = true;
      refreshBtnLabel.textContent = "Yenile (" + state.cooldownRemaining + ")";
    } else {
      refreshBtn.disabled = false;
      refreshBtnLabel.textContent = "Yenile";
    }
  }

  function startRefreshCooldown() {
    if (state.cooldownTimer) {
      clearInterval(state.cooldownTimer);
      state.cooldownTimer = null;
    }
    state.cooldownRemaining = REFRESH_COOLDOWN_SECONDS;
    updateRefreshButtonUI();

    state.cooldownTimer = setInterval(function () {
      state.cooldownRemaining -= 1;
      if (state.cooldownRemaining <= 0) {
        state.cooldownRemaining = 0;
        clearInterval(state.cooldownTimer);
        state.cooldownTimer = null;
      }
      updateRefreshButtonUI();
    }, 1000);
  }

  // Yumuşak marker kaydırma animasyonu (sayfayı ve haritayı sıfırlamadan)
  function animateMarkerTo(key, marker, targetLatLng) {
    const prevAnim = state.markerAnims.get(key);
    if (prevAnim) {
      cancelAnimationFrame(prevAnim);
      state.markerAnims.delete(key);
    }

    const start = marker.getLatLng();
    const dLat = targetLatLng[0] - start.lat;
    const dLng = targetLatLng[1] - start.lng;

    if (
      (Math.abs(dLat) < 0.00001 && Math.abs(dLng) < 0.00001) ||
      Math.abs(dLat) > 0.05 ||
      Math.abs(dLng) > 0.05
    ) {
      marker.setLatLng(targetLatLng);
      return;
    }

    const duration = 680;
    const startTime = performance.now();

    function step(now) {
      const progress = Math.min(1, (now - startTime) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      marker.setLatLng([start.lat + dLat * eased, start.lng + dLng * eased]);
      if (progress < 1) {
        const frameId = requestAnimationFrame(step);
        state.markerAnims.set(key, frameId);
      } else {
        state.markerAnims.delete(key);
      }
    }

    const frameId = requestAnimationFrame(step);
    state.markerAnims.set(key, frameId);
  }

  function renderRouteChips() {
    routeChipsEl.innerHTML = "";

    const allBtn = document.createElement("button");
    allBtn.type = "button";
    allBtn.className = "route-chip" + (state.allMode ? " active" : "");
    if (state.allMode) {
      allBtn.style.background = "#0f172a";
    }
    allBtn.innerHTML =
      '<span class="chip-dot" style="background:#0f172a"></span><span>Hepsi</span>';
    allBtn.addEventListener("click", function () {
      state.allMode = true;
      state.selectedRoutes.clear();
      savePreferences();
      renderRouteChips();
      void fetchBuses(false);
    });
    routeChipsEl.appendChild(allBtn);

    state.routes.forEach(function (route) {
      const isSelected = !state.allMode && state.selectedRoutes.has(route.hatKodu);
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "route-chip" + (isSelected ? " active" : "");
      if (isSelected) {
        btn.style.background = route.renk;
      }

      const removeHtml = route.isCustom
        ? '<span class="chip-remove" title="Hattı kaldır">&times;</span>'
        : "";
      btn.innerHTML =
        '<span class="chip-dot" style="background:' +
        escapeHtml(route.renk) +
        '"></span><span>' +
        escapeHtml(route.hatKodu) +
        "</span>" +
        removeHtml;

      btn.addEventListener("click", function (ev) {
        if (ev.target && ev.target.classList.contains("chip-remove")) {
          state.routes = state.routes.filter((r) => r.hatKodu !== route.hatKodu);
          state.selectedRoutes.delete(route.hatKodu);
          if (state.selectedRoutes.size === 0) {
            state.allMode = true;
          }
          savePreferences();
          renderRouteChips();
          void fetchBuses(false);
          return;
        }

        if (state.allMode) {
          state.allMode = false;
          state.selectedRoutes.clear();
          state.selectedRoutes.add(route.hatKodu);
        } else if (state.selectedRoutes.has(route.hatKodu)) {
          state.selectedRoutes.delete(route.hatKodu);
          if (state.selectedRoutes.size === 0) {
            state.allMode = true;
          }
        } else {
          state.selectedRoutes.add(route.hatKodu);
        }
        savePreferences();
        renderRouteChips();
        void fetchBuses(false);
      });
      routeChipsEl.appendChild(btn);
    });
  }

  function renderStopChips() {
    stopChipsEl.innerHTML = "";

    state.stops.forEach(function (hub) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className =
        "stop-chip" + (state.activeHubId === hub.id ? " active" : "");
      btn.innerHTML =
        '<span class="stop-chip-pin">D</span><span>' +
        escapeHtml(hub.ad) +
        '</span><span class="stop-chip-remove" title="Durağı kaldır">&times;</span>';

      btn.addEventListener("click", function (ev) {
        if (ev.target && ev.target.classList.contains("stop-chip-remove")) {
          removeStopHub(hub.id);
          return;
        }
        const firstDir = hub.yonler && hub.yonler[0];
        if (!firstDir) {
          return;
        }
        openStopSheet(hub, firstDir.durakKodu, true);
      });
      stopChipsEl.appendChild(btn);
    });

    const addBtn = document.createElement("button");
    addBtn.type = "button";
    addBtn.className = "add-stop-chip";
    addBtn.innerHTML = "<span>+ Durak Ekle</span>";
    addBtn.addEventListener("click", openStopModal);
    stopChipsEl.appendChild(addBtn);
  }

  function removeStopHub(hubId) {
    state.stops = state.stops.filter((h) => h.id !== hubId);
    if (state.activeHubId === hubId) {
      closeStopSheet();
    }
    savePreferences();
    renderStopChips();
    renderStopMarkers();
  }

  function createCompactStopIcon(label, isActive) {
    return L.divIcon({
      className: "",
      html:
        '<div class="stop-pin">' +
        '<div class="stop-d-badge' +
        (isActive ? " active" : "") +
        '">D</div>' +
        '<div class="stop-mini-name">' +
        escapeHtml(label) +
        "</div>" +
        "</div>",
      iconSize: [108, 44],
      iconAnchor: [54, 13],
    });
  }

  function renderStopMarkers() {
    stopLayer.clearLayers();
    state.stopMarkers.clear();

    const showSplitDirections = map.getZoom() >= 16;

    state.stops.forEach(function (hub) {
      const isHubActive = state.activeHubId === hub.id;
      const dirs = hub.yonler || [];
      if (dirs.length === 0) {
        return;
      }

      if (!showSplitDirections || dirs.length === 1) {
        const firstDir = dirs[0];
        const marker = L.marker([hub.enlem, hub.boylam], {
          icon: createCompactStopIcon(hub.kisaAd || hub.ad, isHubActive),
          zIndexOffset: isHubActive ? 650 : 450,
        });
        marker.on("click", function () {
          openStopSheet(hub, firstDir.durakKodu, true);
        });
        marker.addTo(stopLayer);
        state.stopMarkers.set(hub.id, marker);
        return;
      }

      dirs.forEach(function (dir) {
        const isDirActive = state.activeDurakKodu === dir.durakKodu;
        const shortDir = (dir.yonEtiketi || "").split(" Yönü")[0];
        const marker = L.marker([dir.enlem, dir.boylam], {
          icon: createCompactStopIcon(shortDir || hub.kisaAd, isDirActive),
          zIndexOffset: isDirActive ? 650 : 450,
        });
        marker.on("click", function () {
          openStopSheet(hub, dir.durakKodu, false);
        });
        marker.addTo(stopLayer);
        state.stopMarkers.set(dir.durakKodu, marker);
      });
    });
  }

  map.on("zoomend", function () {
    if (state.stops.length > 0) {
      renderStopMarkers();
    }
  });

  // Otobüs popup'ında gerçek İETT son_konum_zamani okunabilir gösterilir (ham koordinat yok!)
  function buildBusPopupHtml(bus) {
    const color = bus.renk || getRouteColor(bus.hatKodu);
    const tsDisplay = formatBusTimestampReadable(
      bus.sonKonumZamani,
      bus.guncellemeMetni
    );
    return (
      '<div class="bus-popup-head">' +
      '<span class="bus-popup-badge" style="background:' +
      escapeHtml(color) +
      '">' +
      escapeHtml(bus.hatKodu) +
      "</span>" +
      '<span class="bus-popup-kapi">Kapı No: ' +
      escapeHtml(bus.kapiNo || "-") +
      "</span>" +
      "</div>" +
      '<div class="bus-popup-row">' +
      '<span class="bus-popup-key">Yön</span>' +
      '<span class="bus-popup-val">' +
      escapeHtml(bus.yon || "-") +
      "</span>" +
      "</div>" +
      '<div class="bus-popup-row">' +
      '<span class="bus-popup-key">Son Konum</span>' +
      '<span class="bus-popup-val">' +
      escapeHtml(tsDisplay) +
      "</span>" +
      "</div>"
    );
  }

  function createBusIcon(bus, isSelected) {
    const color = bus.renk || getRouteColor(bus.hatKodu);
    return L.divIcon({
      className: "",
      html:
        '<div class="bus-marker' +
        (isSelected ? " selected" : "") +
        '" style="background:' +
        escapeHtml(color) +
        '">' +
        escapeHtml(bus.hatKodu) +
        "</div>",
      iconSize: [38, 28],
      iconAnchor: [19, 28],
      popupAnchor: [0, -26],
    });
  }

  function bringBusToFront(key) {
    const prevKey = state.selectedBusKey;
    state.selectedBusKey = key;

    if (prevKey && prevKey !== key) {
      const prevMarker = state.busMarkers.get(prevKey);
      const prevBus = state.busesByKey.get(prevKey);
      if (prevMarker && prevBus) {
        prevMarker.setIcon(createBusIcon(prevBus, false));
      }
    }

    const marker = state.busMarkers.get(key);
    const bus = state.busesByKey.get(key);
    if (marker && bus) {
      state.topBusZIndex += 10;
      marker.setZIndexOffset(state.topBusZIndex);
      marker.setIcon(createBusIcon(bus, true));
    }
  }

  function computeSpreadPositions(buses) {
    const positions = new Map();
    const clusters = [];

    buses.forEach(function (bus) {
      let matchedCluster = null;
      for (let i = 0; i < clusters.length; i++) {
        const ref = clusters[i][0];
        if (
          Math.abs(bus.enlem - ref.enlem) < 0.00032 &&
          Math.abs(bus.boylam - ref.boylam) < 0.00038
        ) {
          matchedCluster = clusters[i];
          break;
        }
      }
      if (matchedCluster) {
        matchedCluster.push(bus);
      } else {
        clusters.push([bus]);
      }
    });

    clusters.forEach(function (group) {
      if (group.length === 1) {
        const b = group[0];
        positions.set(b.hatKodu + ":" + b.kapiNo, [b.enlem, b.boylam]);
        return;
      }
      const radiusLat = 0.00018;
      const radiusLng = 0.00024;
      group.forEach(function (b, idx) {
        const angle = (2 * Math.PI * idx) / group.length;
        positions.set(b.hatKodu + ":" + b.kapiNo, [
          b.enlem + Math.sin(angle) * radiusLat,
          b.boylam + Math.cos(angle) * radiusLng,
        ]);
      });
    });

    return positions;
  }

  function applyBusSnapshot(data) {
    const buses = data.otobusler || [];
    const activeKeys = new Set();
    const spreadPositions = computeSpreadPositions(buses);

    buses.forEach(function (bus) {
      const key = bus.hatKodu + ":" + bus.kapiNo;
      activeKeys.add(key);
      state.busesByKey.set(key, bus);
      const coords = spreadPositions.get(key) || [bus.enlem, bus.boylam];

      const existing = state.busMarkers.get(key);
      if (existing) {
        animateMarkerTo(key, existing, coords);
        existing.setPopupContent(buildBusPopupHtml(bus));
      } else {
        const isSelected = state.selectedBusKey === key;
        const marker = L.marker(coords, {
          icon: createBusIcon(bus, isSelected),
          zIndexOffset: isSelected ? state.topBusZIndex : 700,
        });
        marker.bindPopup(buildBusPopupHtml(bus));
        marker.on("click", function () {
          bringBusToFront(key);
        });
        marker.on("popupclose", function () {
          if (state.selectedBusKey === key) {
            state.selectedBusKey = null;
            const currentBus = state.busesByKey.get(key);
            if (currentBus) {
              marker.setIcon(createBusIcon(currentBus, false));
            }
          }
        });
        marker.addTo(busLayer);
        state.busMarkers.set(key, marker);
      }
    });

    for (const [key, marker] of state.busMarkers.entries()) {
      if (!activeKeys.has(key)) {
        const anim = state.markerAnims.get(key);
        if (anim) {
          cancelAnimationFrame(anim);
          state.markerAnims.delete(key);
        }
        busLayer.removeLayer(marker);
        state.busMarkers.delete(key);
        state.busesByKey.delete(key);
      }
    }

    state.lastBusTotal = data.toplam || buses.length;
    state.lastFetchedDate = new Date();
  }

  // Tamamen manuel veri çekimi: yalnızca açılışta, yeni hat eklendiğinde veya Yenile butonuna basıldığında!
  async function fetchBuses(forceRefresh) {
    const routeList = getActiveRouteList();
    if (routeList.length === 0) {
      applyBusSnapshot({ otobusler: [], toplam: 0 });
      updateStatusBadge();
      return;
    }
    if (state.isFetching) {
      return;
    }

    state.isFetching = true;
    updateRefreshButtonUI();
    updateStatusBadge();

    try {
      const params =
        "hatlar=" +
        encodeURIComponent(routeList.join(",")) +
        "&force=" +
        (forceRefresh ? "1" : "0") +
        "&_t=" +
        Date.now();
      const resp = await fetch("/api/otobusler?" + params, {
        cache: "no-store",
      });
      if (!resp.ok) {
        throw new Error("Otobüs verisi alınamadı");
      }
      const data = await resp.json();
      applyBusSnapshot(data);

      const errEntries = Object.entries(data.hatalar || {});
      if (errEntries.length > 0) {
        showToast(errEntries[0][1]);
      } else if (forceRefresh) {
        showToast("Konumlar güncellendi (" + (data.toplam || 0) + " araç).");
      }

      // Alt durak kartı açıksa taze konumlara göre varış dakikalarını da güncelle
      if (state.activeDurakKodu) {
        void fetchStopArrivals(state.activeDurakKodu, true);
      }
    } catch (_) {
      showToast("İETT verisi alınırken bağlantı hatası oluştu.");
    } finally {
      state.isFetching = false;
      updateStatusBadge();
      if (forceRefresh) {
        startRefreshCooldown();
      } else {
        updateRefreshButtonUI();
      }
    }
  }

  refreshBtn.addEventListener("click", function () {
    if (state.isFetching || state.cooldownRemaining > 0) {
      return;
    }
    void fetchBuses(true);
  });

  // Alt durak bilgi kartı
  function updateSheetSubtitle(hub, durakKodu) {
    const dir = (hub.yonler || []).find((d) => d.durakKodu === durakKodu);
    if (!dir) {
      sheetEyebrow.textContent = "DURAK VARIŞ SÜRELERİ";
      return;
    }
    const parts = [];
    if (dir.ilce) {
      parts.push(dir.ilce.toUpperCase());
    }
    parts.push("DURAK " + dir.durakKodu);
    if (dir.resmiAd && dir.resmiAd !== hub.ad) {
      parts.push(dir.resmiAd);
    }
    sheetEyebrow.textContent = parts.join(" • ");
  }

  function renderDirectionTabs(hub) {
    directionTabs.innerHTML = "";
    (hub.yonler || []).forEach(function (dir) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.role = "tab";
      btn.className =
        "dir-tab" + (dir.durakKodu === state.activeDurakKodu ? " active" : "");
      btn.textContent = dir.yonEtiketi;
      btn.addEventListener("click", function () {
        if (state.activeDurakKodu === dir.durakKodu) {
          return;
        }
        state.activeDurakKodu = dir.durakKodu;
        state.passedExpanded = false;
        updateSheetSubtitle(hub, dir.durakKodu);
        renderDirectionTabs(hub);
        renderStopMarkers();
        map.flyTo([dir.enlem, dir.boylam], Math.max(map.getZoom(), 14), {
          duration: 0.55,
        });
        void fetchStopArrivals(dir.durakKodu, false);
      });
      directionTabs.appendChild(btn);
    });
  }

  function renderArrivalCard(item, isPassed) {
    const card = document.createElement("div");
    card.className = "arrival-card" + (isPassed ? " passed" : "");

    const isSoon =
      !isPassed && item.tahminiDakika !== null && item.tahminiDakika <= 2;
    const stopCountPart =
      !isPassed && typeof item.kalanDurakSayisi === "number"
        ? item.kalanDurakSayisi === 0
          ? "Durakta • "
          : item.kalanDurakSayisi + " durak kaldı • "
        : "";

    card.innerHTML =
      '<div class="arrival-route-badge" style="background:' +
      escapeHtml(item.renk) +
      '">' +
      escapeHtml(item.hatKodu) +
      "</div>" +
      '<div class="arrival-mid">' +
      '<div class="arrival-direction">' +
      escapeHtml(item.yon || "-") +
      "</div>" +
      '<div class="arrival-meta">' +
      escapeHtml(
        stopCountPart +
          "Kapı " +
          (item.kapiNo || "-") +
          " • " +
          (item.guncellemeMetni || "")
      ) +
      "</div>" +
      "</div>" +
      '<div class="arrival-right">' +
      '<div class="arrival-eta' +
      (isSoon ? " soon" : "") +
      '">' +
      escapeHtml(item.tahminiSureMetni) +
      "</div>" +
      '<div class="arrival-distance">' +
      escapeHtml(item.kalanMesafeMetni) +
      "</div>" +
      "</div>";

    card.addEventListener("click", function () {
      const key = item.hatKodu + ":" + item.kapiNo;
      const marker = state.busMarkers.get(key);
      map.flyTo([item.enlem, item.boylam], Math.max(map.getZoom(), 15), {
        duration: 0.65,
      });
      if (marker) {
        bringBusToFront(key);
        setTimeout(function () {
          marker.openPopup();
        }, 450);
      }
    });

    return card;
  }

  async function fetchStopArrivals(durakKodu, silent) {
    if (!silent) {
      sheetBody.innerHTML =
        '<div class="sheet-loading">Yaklaşan otobüsler hesaplanıyor...</div>';
    }
    try {
      const allTrackedRoutes = state.routes.map((r) => r.hatKodu);
      const query =
        "?hatlar=" +
        encodeURIComponent(allTrackedRoutes.join(",")) +
        "&_t=" +
        Date.now();
      const resp = await fetch(
        "/api/durak/" + encodeURIComponent(durakKodu) + "/yaklasanlar" + query,
        { cache: "no-store" }
      );
      if (!resp.ok) {
        throw new Error("Durak varış bilgisi alınamadı");
      }
      const data = await resp.json();

      if (state.activeDurakKodu !== durakKodu) {
        return;
      }

      sheetBody.innerHTML = "";
      const approaching = data.yaklasanlar || [];
      const passed = data.gecenler || [];

      if (approaching.length === 0) {
        const empty = document.createElement("div");
        empty.className = "sheet-empty";
        empty.textContent =
          "Seçili hatlardan bu durağa yaklaşan otobüs görünmüyor. Tazelemek için sağ alttaki Yenile butonuna basabilir veya farklı hat ekleyebilirsiniz.";
        sheetBody.appendChild(empty);
      } else {
        approaching.forEach(function (item) {
          sheetBody.appendChild(renderArrivalCard(item, false));
        });
      }

      if (passed.length > 0) {
        const passedSection = document.createElement("div");
        passedSection.className = "passed-section";

        const toggleBtn = document.createElement("button");
        toggleBtn.type = "button";
        toggleBtn.className = "passed-toggle";
        toggleBtn.innerHTML =
          "<span>Durağı Geçti (" +
          passed.length +
          ")</span><span>" +
          (state.passedExpanded ? "Gizle" : "Göster") +
          "</span>";

        const passedList = document.createElement("div");
        passedList.className =
          "passed-list" + (state.passedExpanded ? "" : " hidden");
        passed.forEach(function (item) {
          passedList.appendChild(renderArrivalCard(item, true));
        });

        toggleBtn.addEventListener("click", function () {
          state.passedExpanded = !state.passedExpanded;
          passedList.classList.toggle("hidden", !state.passedExpanded);
          toggleBtn.lastChild.textContent = state.passedExpanded
            ? "Gizle"
            : "Göster";
        });

        passedSection.appendChild(toggleBtn);
        passedSection.appendChild(passedList);
        sheetBody.appendChild(passedSection);
      }
    } catch (_) {
      if (!silent) {
        sheetBody.innerHTML =
          '<div class="sheet-empty">Varış süreleri alınırken bağlantı hatası oluştu.</div>';
      }
    }
  }

  function openStopSheet(hub, durakKodu, flyToStop) {
    state.activeHubId = hub.id;
    state.activeDurakKodu = durakKodu;
    state.passedExpanded = false;

    sheetTitle.textContent = hub.ad;
    updateSheetSubtitle(hub, durakKodu);
    renderStopChips();
    renderDirectionTabs(hub);
    renderStopMarkers();

    stopSheet.classList.add("open");
    stopSheet.setAttribute("aria-hidden", "false");

    const dir = (hub.yonler || []).find((d) => d.durakKodu === durakKodu);
    if (flyToStop && dir) {
      map.flyTo([dir.enlem, dir.boylam], Math.max(map.getZoom(), 14), {
        duration: 0.65,
      });
    }

    void fetchStopArrivals(durakKodu, false);
  }

  function closeStopSheet() {
    state.activeHubId = null;
    state.activeDurakKodu = null;
    stopSheet.classList.remove("open");
    stopSheet.setAttribute("aria-hidden", "true");
    renderStopChips();
    renderStopMarkers();
  }

  closeSheetBtn.addEventListener("click", closeStopSheet);
  document.getElementById("sheetHandle").addEventListener("click", closeStopSheet);

  // ==================== DURAK ARAMA VE EKLEME MODALI ====================
  function openStopModal() {
    stopModalBackdrop.classList.remove("hidden");
    stopModalBackdrop.setAttribute("aria-hidden", "false");
    setTimeout(function () {
      stopSearchInput.focus();
    }, 60);
  }

  function closeStopModal() {
    stopModalBackdrop.classList.add("hidden");
    stopModalBackdrop.setAttribute("aria-hidden", "true");
    stopSearchInput.blur();
  }

  closeStopModalBtn.addEventListener("click", closeStopModal);
  stopModalBackdrop.addEventListener("click", function (ev) {
    if (ev.target === stopModalBackdrop) {
      closeStopModal();
    }
  });

  clearStopSearchBtn.addEventListener("click", function () {
    stopSearchInput.value = "";
    clearStopSearchBtn.classList.add("hidden");
    stopSearchResults.innerHTML =
      '<div class="modal-hint">Durak adı, ilçe, yön veya durak kodu yazın (ör. <strong>sisli</strong>, <strong>itu</strong>, <strong>113351</strong>).</div>';
    stopSearchInput.focus();
  });

  function addSearchedStop(st) {
    const existingHub = state.stops.find(function (hub) {
      return (hub.yonler || []).some((d) => d.durakKodu === st.durakKodu);
    });

    if (existingHub) {
      closeStopModal();
      openStopSheet(existingHub, st.durakKodu, true);
      showToast(st.durakAdi + " zaten listenizde.");
      return;
    }

    const yonText = (st.yon || "").trim();
    const yonLabel = yonText ? yonText + " Yönü" : "Ana Yön";
    const shortName =
      st.durakAdi.length > 16 ? st.durakAdi.slice(0, 15) + "…" : st.durakAdi;

    const newHub = {
      id: "stop-" + st.durakKodu,
      ad: st.durakAdi + (yonText ? " (" + yonText + ")" : ""),
      kisaAd: shortName,
      enlem: st.enlem,
      boylam: st.boylam,
      yonler: [
        {
          durakKodu: st.durakKodu,
          resmiAd: st.durakAdi,
          yonEtiketi: yonLabel,
          yonHam: yonText,
          ilce: st.ilce || "",
          enlem: st.enlem,
          boylam: st.boylam,
        },
      ],
    };

    state.stops.push(newHub);
    savePreferences();
    closeStopModal();
    renderStopChips();
    renderStopMarkers();
    openStopSheet(newHub, st.durakKodu, true);
    showToast(st.durakAdi + " durağı eklendi.");
  }

  async function runStopSearch(query) {
    if (state.stopSearchAbort) {
      state.stopSearchAbort.abort();
    }
    const trimmed = query.trim();
    if (!trimmed) {
      stopSearchResults.innerHTML =
        '<div class="modal-hint">Durak adı, ilçe, yön veya durak kodu yazın (ör. <strong>sisli</strong>, <strong>itu</strong>, <strong>113351</strong>).</div>';
      return;
    }

    const controller = new AbortController();
    state.stopSearchAbort = controller;
    stopSearchResults.innerHTML = '<div class="modal-hint">Duraklar aranıyor...</div>';

    try {
      const resp = await fetch(
        "/duraklar/ara?q=" + encodeURIComponent(trimmed) + "&limit=25&_t=" + Date.now(),
        { cache: "no-store", signal: controller.signal }
      );
      if (!resp.ok) {
        throw new Error("Arama hatası");
      }
      const data = await resp.json();
      const items = data.duraklar || [];

      if (items.length === 0) {
        stopSearchResults.innerHTML =
          '<div class="modal-hint">Eşleşen durak bulunamadı. Farklı bir isim veya durak kodu deneyin.</div>';
        return;
      }

      stopSearchResults.innerHTML = "";
      items.forEach(function (st) {
        const btn = document.createElement("button");
        btn.type = "button";
        btn.className = "stop-result-item";
        const yonDisplay = st.yon ? st.yon + " Yönü" : "Ana Yön";
        const metaParts = [];
        if (st.ilce) {
          metaParts.push(st.ilce);
        }
        metaParts.push(st.durakKodu);

        btn.innerHTML =
          '<div class="stop-result-badge">D</div>' +
          '<div class="stop-result-main">' +
          '<div class="stop-result-title">' +
          escapeHtml(st.durakAdi) +
          " — " +
          escapeHtml(yonDisplay) +
          "</div>" +
          '<div class="stop-result-sub">(' +
          escapeHtml(metaParts.join(" • ")) +
          ")</div>" +
          "</div>" +
          '<span class="stop-result-add">+ Ekle</span>';

        btn.addEventListener("click", function () {
          addSearchedStop(st);
        });
        stopSearchResults.appendChild(btn);
      });
    } catch (err) {
      if (err && err.name === "AbortError") {
        return;
      }
      stopSearchResults.innerHTML =
        '<div class="modal-hint">Durak araması sırasında bağlantı hatası oluştu.</div>';
    }
  }

  stopSearchInput.addEventListener("input", function () {
    const val = stopSearchInput.value;
    clearStopSearchBtn.classList.toggle("hidden", !val);
    if (state.stopSearchTimer) {
      clearTimeout(state.stopSearchTimer);
    }
    state.stopSearchTimer = setTimeout(function () {
      void runStopSearch(val);
    }, 150);
  });

  resetDefaultsBtn.addEventListener("click", function () {
    state.routes = state.serverDefaultRoutes.map((r) => ({
      hatKodu: r.hatKodu,
      renk: r.renk,
      isCustom: false,
    }));
    state.stops = state.serverDefaultStops.map((s) => JSON.parse(JSON.stringify(s)));
    state.allMode = true;
    state.selectedRoutes.clear();
    savePreferences();
    closeStopModal();
    renderRouteChips();
    renderStopChips();
    renderStopMarkers();
    void fetchBuses(false);
    showToast("Varsayılan 5 hat ve 3 durak geri yüklendi.");
  });

  // ==================== BAŞKA HAT EKLEME ====================
  routeSearchForm.addEventListener("submit", async function (ev) {
    ev.preventDefault();
    const code = normalizeRouteInput(routeSearchInput.value);
    if (!code) {
      return;
    }
    routeSearchInput.blur();

    const exists = state.routes.some((r) => r.hatKodu === code);
    if (!exists) {
      try {
        const resp = await fetch(
          "/hat/" + encodeURIComponent(code) + "/otobusler?force=1&_t=" + Date.now(),
          { cache: "no-store" }
        );
        if (resp.status === 404) {
          showToast("'" + code + "' hattı İETT sisteminde bulunamadı.");
          return;
        }
        if (!resp.ok) {
          const errJson = await resp.json().catch(() => ({}));
          showToast(errJson.detail || "Hat sorgulanamadı.");
          return;
        }
        const data = await resp.json();
        state.routes.push({
          hatKodu: code,
          renk: pickCustomColor(code),
          isCustom: true,
        });
        showToast(
          (data.toplam || 0) === 0
            ? code + " hattı eklendi (şu an aktif araç yok)."
            : code + " hattı eklendi (" + data.toplam + " aktif araç)."
        );
      } catch (_) {
        showToast("Hat sorgulanırken bağlantı hatası oluştu.");
        return;
      }
    }

    state.allMode = false;
    state.selectedRoutes.clear();
    state.selectedRoutes.add(code);
    routeSearchInput.value = "";
    savePreferences();
    renderRouteChips();
    await fetchBuses(false);

    const matching = [];
    for (const bus of state.busesByKey.values()) {
      if (bus.hatKodu === code) {
        matching.push([bus.enlem, bus.boylam]);
      }
    }
    if (matching.length > 0) {
      map.fitBounds(matching, { padding: [90, 90], maxZoom: 14 });
    }
  });

  // Konumuma Git (Tarayıcı GPS)
  const userIcon = L.divIcon({
    className: "",
    html:
      '<div class="user-loc-wrap">' +
      '<div class="user-loc-pulse"></div>' +
      '<div class="user-loc-dot"></div>' +
      "</div>",
    iconSize: [24, 24],
    iconAnchor: [12, 12],
  });

  function updateUserLocation(lat, lng, accuracy) {
    if (!state.userMarker) {
      state.userMarker = L.marker([lat, lng], {
        icon: userIcon,
        zIndexOffset: 900,
        interactive: false,
      }).addTo(map);
    } else {
      state.userMarker.setLatLng([lat, lng]);
    }
    if (accuracy && accuracy <= 400) {
      if (!state.userAccuracy) {
        state.userAccuracy = L.circle([lat, lng], {
          radius: accuracy,
          color: "#2563eb",
          weight: 1,
          opacity: 0.3,
          fillColor: "#3b82f6",
          fillOpacity: 0.12,
          interactive: false,
        }).addTo(map);
      } else {
        state.userAccuracy.setLatLng([lat, lng]);
        state.userAccuracy.setRadius(accuracy);
      }
    }
  }

  locateBtn.addEventListener("click", function () {
    if (!navigator.geolocation) {
      showToast("Tarayıcınız konum özelliğini desteklemiyor.");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      function (pos) {
        const lat = pos.coords.latitude;
        const lng = pos.coords.longitude;
        updateUserLocation(lat, lng, pos.coords.accuracy);
        map.flyTo([lat, lng], 15, { duration: 0.7 });
      },
      function () {
        showToast("Konum izni alınamadı. Tarayıcı ayarlarından izin verin.");
      },
      { enableHighAccuracy: true, timeout: 10000, maximumAge: 15000 }
    );
  });

  // Sadece başlangıçta tek seferlik yapılandırma + ilk otobüs yüklemesi (otomatik döngü YOK)
  async function bootstrap() {
    // Sadece yerel geçen süre yazısını güncelle (ağ isteği ATMAZ)
    state.statusClockTimer = setInterval(updateStatusBadge, 10000);

    try {
      const resp = await fetch("/api/config?_t=" + Date.now(), {
        cache: "no-store",
      });
      if (!resp.ok) {
        throw new Error("Yapılandırma alınamadı");
      }
      const cfg = await resp.json();
      state.serverDefaultRoutes = cfg.oncelikliHatlar || [];
      state.serverDefaultStops = cfg.oncelikliDuraklar || [];

      const saved = loadPreferences();
      if (saved && Array.isArray(saved.routes) && saved.routes.length > 0) {
        state.routes = saved.routes;
      } else {
        state.routes = state.serverDefaultRoutes.map((r) => ({
          hatKodu: r.hatKodu,
          renk: r.renk,
          isCustom: false,
        }));
      }

      if (saved && Array.isArray(saved.stops)) {
        state.stops = saved.stops;
      } else {
        state.stops = state.serverDefaultStops.map((s) =>
          JSON.parse(JSON.stringify(s))
        );
      }

      if (saved && typeof saved.allMode === "boolean") {
        state.allMode = saved.allMode;
      }
      if (saved && Array.isArray(saved.selectedRoutes)) {
        state.selectedRoutes = new Set(saved.selectedRoutes);
        if (!state.allMode && state.selectedRoutes.size === 0) {
          state.allMode = true;
        }
      }

      renderRouteChips();
      renderStopChips();
      renderStopMarkers();

      if (state.stops.length > 0) {
        const pts = state.stops.map((h) => [h.enlem, h.boylam]);
        map.fitBounds(pts, { padding: [110, 90], maxZoom: 13 });
      }

      // İlk açılışta tek seferlik yükleme
      await fetchBuses(false);
    } catch (_) {
      statusDot.className = "status-dot warn";
      statusBadgeText.textContent = "Bağlantı hatası";
      showToast("Sunucuya bağlanılamadı, tekrar deneyin.");
    }
  }

  void bootstrap();
})();
