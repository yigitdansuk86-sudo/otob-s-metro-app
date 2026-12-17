import * as Location from 'expo-location';
import { useCallback, useEffect, useRef, useState } from 'react';

import { UserLocation } from '../types/map';

export type LocationPermissionState = 'loading' | 'granted' | 'denied';

interface UseUserLocationResult {
  location: UserLocation | null;
  permissionStatus: LocationPermissionState;
  isLocating: boolean;
  error: string | null;
  locateUser: () => Promise<UserLocation | null>;
}

function toUserLocation(position: Location.LocationObject): UserLocation {
  return {
    lat: position.coords.latitude,
    lng: position.coords.longitude,
    accuracy: position.coords.accuracy,
    heading: position.coords.heading,
  };
}

export function useUserLocation(): UseUserLocationResult {
  const [location, setLocation] = useState<UserLocation | null>(null);
  const [permissionStatus, setPermissionStatus] =
    useState<LocationPermissionState>('loading');
  const [isLocating, setIsLocating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const watcherRef = useRef<Location.LocationSubscription | null>(null);
  const isMountedRef = useRef(true);

  const startWatching = useCallback(async () => {
    if (watcherRef.current) {
      return;
    }
    try {
      const subscription = await Location.watchPositionAsync(
        {
          accuracy: Location.Accuracy.Balanced,
          timeInterval: 4000,
          distanceInterval: 5,
        },
        (position) => {
          if (!isMountedRef.current) {
            return;
          }
          setLocation(toUserLocation(position));
          setError(null);
        }
      );

      if (!isMountedRef.current) {
        subscription.remove();
        return;
      }
      watcherRef.current = subscription;
    } catch {
      if (isMountedRef.current) {
        setError('Anlık konum takibi başlatılamadı.');
      }
    }
  }, []);

  const fetchInitialPosition = useCallback(async (): Promise<UserLocation | null> => {
    setIsLocating(true);
    try {
      const lastKnown = await Location.getLastKnownPositionAsync();
      if (lastKnown && isMountedRef.current) {
        setLocation(toUserLocation(lastKnown));
      }

      const current = await Location.getCurrentPositionAsync({
        accuracy: Location.Accuracy.Balanced,
      });
      const parsed = toUserLocation(current);
      if (isMountedRef.current) {
        setLocation(parsed);
        setError(null);
      }
      return parsed;
    } catch {
      if (isMountedRef.current) {
        setError('GPS konumu alınamadı. Konum servislerinin açık olduğundan emin olun.');
      }
      return null;
    } finally {
      if (isMountedRef.current) {
        setIsLocating(false);
      }
    }
  }, []);

  const requestPermissionAndTrack = useCallback(async (): Promise<UserLocation | null> => {
    try {
      const servicesEnabled = await Location.hasServicesEnabledAsync();
      if (!servicesEnabled) {
        if (isMountedRef.current) {
          setError('Cihazın konum (GPS) servisi kapalı.');
        }
      }

      const permission = await Location.requestForegroundPermissionsAsync();
      if (!isMountedRef.current) {
        return null;
      }

      if (permission.status !== Location.PermissionStatus.GRANTED) {
        setPermissionStatus('denied');
        setError('Konum izni verilmedi.');
        return null;
      }

      setPermissionStatus('granted');
      setError(null);
      const freshLocation = await fetchInitialPosition();
      await startWatching();
      return freshLocation;
    } catch {
      if (isMountedRef.current) {
        setPermissionStatus('denied');
        setError('Konum izni alınırken bir hata oluştu.');
      }
      return null;
    }
  }, [fetchInitialPosition, startWatching]);

  useEffect(() => {
    isMountedRef.current = true;
    void requestPermissionAndTrack();

    return () => {
      isMountedRef.current = false;
      watcherRef.current?.remove();
      watcherRef.current = null;
    };
  }, [requestPermissionAndTrack]);

  const locateUser = useCallback(async (): Promise<UserLocation | null> => {
    if (permissionStatus !== 'granted') {
      return requestPermissionAndTrack();
    }
    const fresh = await fetchInitialPosition();
    return fresh ?? location;
  }, [fetchInitialPosition, location, permissionStatus, requestPermissionAndTrack]);

  return {
    location,
    permissionStatus,
    isLocating,
    error,
    locateUser,
  };
}
