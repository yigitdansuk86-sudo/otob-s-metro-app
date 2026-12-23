import React, {
  forwardRef,
  useCallback,
  useImperativeHandle,
  useMemo,
  useRef,
} from 'react';
import { StyleSheet, View } from 'react-native';
import { WebView, WebViewMessageEvent } from 'react-native-webview';

import {
  BusMarker,
  NativeToWebMessage,
  StopPinMarker,
  UserLocation,
  WebToNativeMessage,
} from '../types/map';
import { buildLeafletMapHtml } from './leafletHtml';

export interface TransitMapHandle {
  sendMessage: (message: NativeToWebMessage) => void;
  setUserLocation: (location: UserLocation) => void;
  centerOn: (lat: number, lng: number, zoom?: number, animate?: boolean) => void;
  setBusMarkers: (buses: BusMarker[], fitBounds?: boolean) => void;
  setStopMarkers: (stops: StopPinMarker[], fitBounds?: boolean) => void;
  clearBusMarkers: () => void;
}

interface TransitMapProps {
  onMapReady?: () => void;
  onMapMessage?: (message: WebToNativeMessage) => void;
  onBusMarkerPress?: (kapiNo: string) => void;
  onStopMarkerPress?: (hubId: string, durakKodu: string) => void;
  onMapError?: (errorMessage: string) => void;
}

export const TransitMap = forwardRef<TransitMapHandle, TransitMapProps>(
  function TransitMap(
    { onMapReady, onMapMessage, onBusMarkerPress, onStopMarkerPress, onMapError },
    ref
  ) {
    const webViewRef = useRef<WebView<{}>>(null);
    const isMapReadyRef = useRef(false);
    const pendingQueueRef = useRef<NativeToWebMessage[]>([]);

    const mapHtml = useMemo(() => buildLeafletMapHtml(), []);

    const dispatchToWebView = useCallback((message: NativeToWebMessage) => {
      const serialized = JSON.stringify(message);
      const script = `
        (function() {
          if (window.__TRANSIT_BRIDGE__ && typeof window.__TRANSIT_BRIDGE__.dispatch === 'function') {
            window.__TRANSIT_BRIDGE__.dispatch(${serialized});
          } else {
            window.postMessage(${JSON.stringify(serialized)}, '*');
          }
        })();
        true;
      `;
      webViewRef.current?.injectJavaScript(script);
    }, []);

    const sendMessage = useCallback(
      (message: NativeToWebMessage) => {
        if (!isMapReadyRef.current) {
          pendingQueueRef.current.push(message);
          return;
        }
        dispatchToWebView(message);
      },
      [dispatchToWebView]
    );

    useImperativeHandle(
      ref,
      () => ({
        sendMessage,
        setUserLocation: (location: UserLocation) => {
          sendMessage({ type: 'SET_USER_LOCATION', payload: location });
        },
        centerOn: (lat: number, lng: number, zoom?: number, animate = true) => {
          sendMessage({
            type: 'CENTER_MAP',
            payload: { lat, lng, zoom, animate },
          });
        },
        setBusMarkers: (buses: BusMarker[], fitBounds = false) => {
          sendMessage({
            type: 'SET_BUS_MARKERS',
            payload: { buses, fitBounds },
          });
        },
        setStopMarkers: (stops: StopPinMarker[], fitBounds = false) => {
          sendMessage({
            type: 'SET_STOP_MARKERS',
            payload: { stops, fitBounds },
          });
        },
        clearBusMarkers: () => {
          sendMessage({ type: 'CLEAR_BUS_MARKERS' });
        },
      }),
      [sendMessage]
    );

    const handleWebViewMessage = useCallback(
      (event: WebViewMessageEvent) => {
        let parsed: WebToNativeMessage;
        try {
          parsed = JSON.parse(event.nativeEvent.data) as WebToNativeMessage;
        } catch {
          return;
        }

        if (parsed.type === 'MAP_READY') {
          isMapReadyRef.current = true;
          if (pendingQueueRef.current.length > 0) {
            const queued = [...pendingQueueRef.current];
            pendingQueueRef.current = [];
            queued.forEach(dispatchToWebView);
          }
          onMapReady?.();
        } else if (parsed.type === 'BUS_MARKER_PRESS') {
          onBusMarkerPress?.(parsed.payload.kapiNo);
        } else if (parsed.type === 'STOP_MARKER_PRESS') {
          onStopMarkerPress?.(parsed.payload.hubId, parsed.payload.durakKodu);
        } else if (parsed.type === 'MAP_ERROR') {
          onMapError?.(parsed.payload.message);
        }

        onMapMessage?.(parsed);
      },
      [
        dispatchToWebView,
        onBusMarkerPress,
        onMapError,
        onMapMessage,
        onMapReady,
        onStopMarkerPress,
      ]
    );

    return (
      <View style={styles.container}>
        <WebView<{}>
          ref={webViewRef}
          source={{ html: mapHtml, baseUrl: 'https://istanbul-transit.local' }}
          style={styles.webview}
          originWhitelist={['*']}
          javaScriptEnabled
          domStorageEnabled
          mixedContentMode="compatibility"
          bounces={false}
          overScrollMode="never"
          showsHorizontalScrollIndicator={false}
          showsVerticalScrollIndicator={false}
          onMessage={handleWebViewMessage}
        />
      </View>
    );
  }
);

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#eef2f6',
  },
  webview: {
    flex: 1,
    backgroundColor: '#eef2f6',
  },
});
