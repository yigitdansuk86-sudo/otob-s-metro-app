/**
 * Backend API adres yapılandırması.
 *
 * Render.com dağıtımı tamamlandığında sadece aşağıdaki
 * DEFAULT_BACKEND_URL değerini Render'ın verdiği kalıcı HTTPS adresiyle değiştirin.
 * Örnek: 'https://otobus-metro-backend.onrender.com'
 */
const DEFAULT_BACKEND_URL = 'https://otobus-metro-backend.onrender.com';

const rawBaseUrl =
  process.env.EXPO_PUBLIC_API_URL?.trim() || DEFAULT_BACKEND_URL;

export const API_BASE_URL = rawBaseUrl.replace(/\/+$/, '');

export const API_ENDPOINTS = {
  health: () => `${API_BASE_URL}/health`,
  routeBuses: (hatKodu: string) =>
    `${API_BASE_URL}/hat/${encodeURIComponent(hatKodu.trim().toUpperCase())}/otobusler`,
} as const;
