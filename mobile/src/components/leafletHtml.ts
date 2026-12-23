import { DEFAULT_MAP_ZOOM, ISTANBUL_CENTER } from '../constants/map';

export function buildLeafletMapHtml(): string {
  return `<!DOCTYPE html>
<html lang="tr">
<head>
  <meta charset="UTF-8" />
  <meta
    name="viewport"
    content="width=device-width, initial-scale=1.0, maximum-scale=1.0, user-scalable=no"
  />
  <title>İstanbul Toplu Taşıma Haritası</title>
  <link
    rel="stylesheet"
    href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css"
    crossorigin=""
  />
  <style>
    html, body, #map {
      margin: 0;
      padding: 0;
      width: 100%;
      height: 100%;
      overflow: hidden;
      background-color: #eef2f6;
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }

    .leaflet-control-attribution {
      font-size: 9px !important;
      background: rgba(255, 255, 255, 0.78) !important;
      padding: 2px 6px !important;
      border-top-left-radius: 6px;
    }

    .user-location-wrapper {
      position: relative;
      width: 24px;
      height: 24px;
    }

    .user-location-pulse {
      position: absolute;
      top: 50%;
      left: 50%;
      width: 24px;
      height: 24px;
      margin-top: -12px;
      margin-left: -12px;
      border-radius: 50%;
      background: rgba(37, 99, 235, 0.28);
      animation: userPulse 2.2s ease-out infinite;
    }

    .user-location-dot {
      position: absolute;
      top: 50%;
      left: 50%;
      width: 14px;
      height: 14px;
      margin-top: -7px;
      margin-left: -7px;
      border-radius: 50%;
      background: #2563eb;
      border: 2.5px solid #ffffff;
      box-shadow: 0 2px 6px rgba(37, 99, 235, 0.55);
      box-sizing: border-box;
    }

    @keyframes userPulse {
      0% { transform: scale(0.8); opacity: 0.9; }
      70% { transform: scale(2.1); opacity: 0; }
      100% { transform: scale(2.1); opacity: 0; }
    }

    .bus-marker-badge {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-width: 34px;
      height: 23px;
      padding: 0 7px;
      border-radius: 12px;
      color: #ffffff;
      font-size: 11px;
      font-weight: 800;
      border: 2px solid #ffffff;
      box-shadow: 0 2px 7px rgba(15, 23, 42, 0.36);
      white-space: nowrap;
      box-sizing: border-box;
    }

    .stop-pin {
      display: flex;
      flex-direction: column;
      align-items: center;
    }

    .stop-d-badge {
      width: 26px;
      height: 26px;
      border-radius: 50%;
      background: #0f172a;
      color: #fbbf24;
      border: 2.5px solid #ffffff;
      box-shadow: 0 2px 8px rgba(15, 23, 42, 0.38);
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 13px;
      font-weight: 900;
    }

    .stop-mini-name {
      margin-top: 2px;
      background: rgba(255, 255, 255, 0.94);
      color: #0f172a;
      font-size: 10px;
      font-weight: 800;
      padding: 2px 6px;
      border-radius: 6px;
      border: 1px solid rgba(15, 23, 42, 0.16);
      white-space: nowrap;
    }

    .bus-popup-head {
      display: flex;
      align-items: center;
      gap: 8px;
      margin-bottom: 6px;
    }

    .bus-popup-pill {
      color: #ffffff;
      font-size: 12.5px;
      font-weight: 800;
      padding: 2px 8px;
      border-radius: 8px;
    }

    .bus-popup-meta {
      font-size: 12px;
      color: #334155;
      line-height: 1.5;
    }
  </style>
</head>
<body>
  <div id="map"></div>

  <script
    src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"
    crossorigin=""
  ></script>
  <script>
    (function () {
      function postToNative(message) {
        try {
          if (window.ReactNativeWebView && typeof window.ReactNativeWebView.postMessage === 'function') {
            window.ReactNativeWebView.postMessage(JSON.stringify(message));
          }
        } catch (err) {}
      }

      if (typeof L === 'undefined') {
        postToNative({
          type: 'MAP_ERROR',
          payload: { message: 'Leaflet kütüphanesi yüklenemedi. İnternet bağlantınızı kontrol edin.' }
        });
        return;
      }

      var map = L.map('map', {
        center: [${ISTANBUL_CENTER.lat}, ${ISTANBUL_CENTER.lng}],
        zoom: ${DEFAULT_MAP_ZOOM},
        zoomControl: false,
        attributionControl: true
      });

      var osmLayer = L.tileLayer(
        'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
        {
          maxZoom: 19,
          attribution: '&copy; OpenStreetMap katkıcıları'
        }
      );

      var esriLayer = L.tileLayer(
        'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
        {
          maxZoom: 19,
          attribution: 'Tiles &copy; Esri'
        }
      );

      var tileErrorCount = 0;
      var usingEsri = false;
      osmLayer.on('tileerror', function () {
        tileErrorCount += 1;
        if (!usingEsri && tileErrorCount >= 4) {
          usingEsri = true;
          map.removeLayer(osmLayer);
          esriLayer.addTo(map);
        }
      });
      osmLayer.addTo(map);
      var topBusZIndex = 800;

      var userMarker = null;
      var userAccuracyCircle = null;
      var stopLayerGroup = L.layerGroup().addTo(map);
      var busLayerGroup = L.layerGroup().addTo(map);
      var busMarkersById = {};

      var userIcon = L.divIcon({
        className: '',
        html:
          '<div class="user-location-wrapper">' +
            '<div class="user-location-pulse"></div>' +
            '<div class="user-location-dot"></div>' +
          '</div>',
        iconSize: [24, 24],
        iconAnchor: [12, 12]
      });

      function escapeHtml(text) {
        return String(text == null ? '' : text)
          .replace(/&/g, '&amp;')
          .replace(/</g, '&lt;')
          .replace(/>/g, '&gt;')
          .replace(/"/g, '&quot;')
          .replace(/'/g, '&#039;');
      }

      function setUserLocation(payload) {
        if (!payload || typeof payload.lat !== 'number' || typeof payload.lng !== 'number') {
          return;
        }
        var latLng = [payload.lat, payload.lng];
        if (!userMarker) {
          userMarker = L.marker(latLng, {
            icon: userIcon,
            zIndexOffset: 1000,
            interactive: false
          }).addTo(map);
        } else {
          userMarker.setLatLng(latLng);
        }

        var accuracy = typeof payload.accuracy === 'number' ? payload.accuracy : 0;
        if (accuracy > 0 && accuracy <= 500) {
          if (!userAccuracyCircle) {
            userAccuracyCircle = L.circle(latLng, {
              radius: accuracy,
              color: '#2563eb',
              weight: 1,
              opacity: 0.35,
              fillColor: '#3b82f6',
              fillOpacity: 0.12,
              interactive: false
            }).addTo(map);
          } else {
            userAccuracyCircle.setLatLng(latLng);
            userAccuracyCircle.setRadius(accuracy);
          }
        }
      }

      function centerMap(payload) {
        if (!payload || typeof payload.lat !== 'number' || typeof payload.lng !== 'number') {
          return;
        }
        var targetZoom = typeof payload.zoom === 'number' ? payload.zoom : map.getZoom();
        var animate = payload.animate !== false;
        if (animate) {
          map.flyTo([payload.lat, payload.lng], targetZoom, { duration: 0.7 });
        } else {
          map.setView([payload.lat, payload.lng], targetZoom);
        }
      }

      function createBusIcon(bus) {
        var label = escapeHtml(bus.hatKodu || 'İETT');
        var color = escapeHtml(bus.renk || '#dc2626');
        return L.divIcon({
          className: '',
          html: '<div class="bus-marker-badge" style="background:' + color + '">' + label + '</div>',
          iconSize: [44, 28],
          iconAnchor: [22, 14]
        });
      }

      function createBusPopupHtml(bus) {
        var color = escapeHtml(bus.renk || '#dc2626');
        return (
          '<div class="bus-popup-head">' +
            '<span class="bus-popup-pill" style="background:' + color + '">' + escapeHtml(bus.hatKodu) + '</span>' +
            '<strong>Kapı ' + escapeHtml(bus.kapiNo || '-') + '</strong>' +
          '</div>' +
          '<div class="bus-popup-meta">' +
            '<strong>Yön:</strong> ' + escapeHtml(bus.yon || '-') + '<br/>' +
            '<strong>Güncelleme:</strong> ' + escapeHtml(bus.guncellemeMetni || 'Canlı') +
          '</div>'
        );
      }

      function setBusMarkers(payload) {
        var buses = (payload && Array.isArray(payload.buses)) ? payload.buses : [];
        var activeIds = {};
        var boundsPoints = [];

        buses.forEach(function (bus) {
          if (!bus || typeof bus.enlem !== 'number' || typeof bus.boylam !== 'number') {
            return;
          }
          var id = String((bus.hatKodu || '') + ':' + (bus.kapiNo || (bus.enlem + ',' + bus.boylam)));
          activeIds[id] = true;
          var latLng = [bus.enlem, bus.boylam];
          boundsPoints.push(latLng);

          if (busMarkersById[id]) {
            busMarkersById[id].setLatLng(latLng);
            busMarkersById[id].setPopupContent(createBusPopupHtml(bus));
          } else {
            var marker = L.marker(latLng, {
              icon: createBusIcon(bus),
              zIndexOffset: 700
            });
            marker.bindPopup(createBusPopupHtml(bus));
            marker.on('click', function () {
              topBusZIndex += 10;
              marker.setZIndexOffset(topBusZIndex);
              postToNative({
                type: 'BUS_MARKER_PRESS',
                payload: { kapiNo: bus.kapiNo || id }
              });
            });
            marker.addTo(busLayerGroup);
            busMarkersById[id] = marker;
          }
        });

        Object.keys(busMarkersById).forEach(function (id) {
          if (!activeIds[id]) {
            busLayerGroup.removeLayer(busMarkersById[id]);
            delete busMarkersById[id];
          }
        });

        if (payload && payload.fitBounds && boundsPoints.length > 0) {
          map.fitBounds(boundsPoints, { padding: [70, 70], maxZoom: 14 });
        }
      }

      function setStopMarkers(payload) {
        stopLayerGroup.clearLayers();
        var stops = (payload && Array.isArray(payload.stops)) ? payload.stops : [];
        var boundsPoints = [];

        var seenHubs = {};
        stops.forEach(function (st) {
          if (!st || typeof st.enlem !== 'number' || typeof st.boylam !== 'number') {
            return;
          }
          if (seenHubs[st.hubId]) {
            return;
          }
          seenHubs[st.hubId] = true;
          var latLng = [st.enlem, st.boylam];
          boundsPoints.push(latLng);

          var icon = L.divIcon({
            className: '',
            html:
              '<div class="stop-pin">' +
                '<div class="stop-d-badge">D</div>' +
                '<div class="stop-mini-name">' + escapeHtml(st.kisaAd) + '</div>' +
              '</div>',
            iconSize: [96, 44],
            iconAnchor: [48, 13]
          });

          var marker = L.marker(latLng, { icon: icon, zIndexOffset: 450 });
          marker.on('click', function () {
            postToNative({
              type: 'STOP_MARKER_PRESS',
              payload: { hubId: st.hubId, durakKodu: st.durakKodu }
            });
          });
          marker.addTo(stopLayerGroup);
        });

        if (payload && payload.fitBounds && boundsPoints.length > 0) {
          map.fitBounds(boundsPoints, { padding: [90, 90], maxZoom: 13 });
        }
      }

      function clearBusMarkers() {
        busLayerGroup.clearLayers();
        busMarkersById = {};
      }

      function handleMessage(raw) {
        var msg = raw;
        if (typeof raw === 'string') {
          try { msg = JSON.parse(raw); } catch (e) { return; }
        }
        if (!msg || typeof msg.type !== 'string') {
          return;
        }
        switch (msg.type) {
          case 'SET_USER_LOCATION':
            setUserLocation(msg.payload);
            break;
          case 'CENTER_MAP':
            centerMap(msg.payload);
            break;
          case 'SET_BUS_MARKERS':
            setBusMarkers(msg.payload);
            break;
          case 'SET_STOP_MARKERS':
            setStopMarkers(msg.payload);
            break;
          case 'CLEAR_BUS_MARKERS':
            clearBusMarkers();
            break;
          default:
            break;
        }
      }

      window.__TRANSIT_BRIDGE__ = { dispatch: handleMessage };
      document.addEventListener('message', function (event) { handleMessage(event.data); });
      window.addEventListener('message', function (event) { handleMessage(event.data); });

      map.on('moveend', function () {
        var c = map.getCenter();
        postToNative({ type: 'MAP_MOVED', payload: { lat: c.lat, lng: c.lng, zoom: map.getZoom() } });
      });

      map.on('click', function (e) {
        postToNative({ type: 'MAP_CLICK', payload: { lat: e.latlng.lat, lng: e.latlng.lng } });
      });

      postToNative({ type: 'MAP_READY' });
    })();
  </script>
</body>
</html>`;
}
