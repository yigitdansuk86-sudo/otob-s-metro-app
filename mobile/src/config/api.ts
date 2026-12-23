/**
 * Backend API adres yapılandırması.
 *
 * Cloudflare Quick Tunnel her yeniden başlatıldığında yeni bir
 * https://....trycloudflare.com adresi üretir.
 * Adresi değiştirmek için yalnızca aşağıdaki DEFAULT_BACKEND_URL satırını
 * güncellemeniz (veya start-backend-tunnel.bat / -UpdateMobileConfig kullanmanız) yeterlidir.
 */
const DEFAULT_BACKEND_URL = 'https://naples-screenshots-mortgage-telecharger.trycloudflare.com';

const rawBaseUrl =
  process.env.EXPO_PUBLIC_API_URL?.trim() || DEFAULT_BACKEND_URL;

export const API_BASE_URL = rawBaseUrl.replace(/\/+$/, '');

export const API_ENDPOINTS = {
  health: () => `${API_BASE_URL}/health`,
  config: () => `${API_BASE_URL}/api/config`,
  routeBuses: (hatKodu: string) =>
    `${API_BASE_URL}/hat/${encodeURIComponent(hatKodu.trim())}/otobusler`,
  multiRouteBuses: (hatlar: string[]) =>
    `${API_BASE_URL}/api/otobusler?hatlar=${encodeURIComponent(hatlar.join(','))}`,
  stopArrivals: (durakKodu: string, extraRoutes: string[] = []) => {
    const base = `${API_BASE_URL}/api/durak/${encodeURIComponent(durakKodu)}/yaklasanlar`;
    if (extraRoutes.length === 0) {
      return base;
    }
    return `${base}?hatlar=${encodeURIComponent(extraRoutes.join(','))}`;
  },
} as const;
