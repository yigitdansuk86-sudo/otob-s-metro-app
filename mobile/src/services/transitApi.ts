import { API_ENDPOINTS } from '../config/api';
import {
  AppConfigResponse,
  MultiRouteBusesResponse,
  StopArrivalsResponse,
} from '../types/map';

export function normalizeRouteInput(raw: string): string {
  return (raw || '')
    .trim()
    .replace(/ş/g, 'Ş')
    .replace(/ç/g, 'Ç')
    .replace(/ğ/g, 'Ğ')
    .replace(/ö/g, 'Ö')
    .replace(/ü/g, 'Ü')
    .replace(/ı/g, 'I')
    .replace(/i/g, 'I')
    .toUpperCase();
}

export async function fetchAppConfig(): Promise<AppConfigResponse> {
  const res = await fetch(API_ENDPOINTS.config());
  if (!res.ok) {
    throw new Error('Yapılandırma alınamadı.');
  }
  return (await res.json()) as AppConfigResponse;
}

export async function fetchMultiRouteBuses(
  hatlar: string[],
  force = false
): Promise<MultiRouteBusesResponse> {
  const url = `${API_ENDPOINTS.multiRouteBuses(hatlar)}&force=${force ? '1' : '0'}&_t=${Date.now()}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error('Canlı otobüs verisi alınamadı.');
  }
  return (await res.json()) as MultiRouteBusesResponse;
}

export async function fetchStopArrivals(
  durakKodu: string,
  extraRoutes: string[] = []
): Promise<StopArrivalsResponse> {
  const res = await fetch(API_ENDPOINTS.stopArrivals(durakKodu, extraRoutes));
  if (!res.ok) {
    throw new Error('Durak varış süresi alınamadı.');
  }
  return (await res.json()) as StopArrivalsResponse;
}
