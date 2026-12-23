export interface Coordinates {
  lat: number;
  lng: number;
}

export interface UserLocation extends Coordinates {
  accuracy?: number | null;
  heading?: number | null;
}

export interface BusMarker {
  kapiNo: string;
  enlem: number;
  boylam: number;
  yon: string;
  sonKonumZamani: string;
  hatKodu: string;
  renk?: string;
  saniyeOnce?: number | null;
  guncellemeMetni?: string;
}

export interface PriorityRouteInfo {
  hatKodu: string;
  ad: string;
  renk: string;
}

export interface StopDirectionInfo {
  durakKodu: string;
  resmiAd: string;
  yonEtiketi: string;
  yonHam: string;
  ilce: string;
  enlem: number;
  boylam: number;
}

export interface PriorityStopHub {
  id: string;
  ad: string;
  kisaAd: string;
  enlem: number;
  boylam: number;
  yonler: StopDirectionInfo[];
}

export interface AppConfigResponse {
  oncelikliHatlar: PriorityRouteInfo[];
  oncelikliDuraklar: PriorityStopHub[];
  yenilemeSaniye: number;
}

export interface MultiRouteBusesResponse {
  hatlar: string[];
  toplam: number;
  guncellemeZamani: string;
  otobusler: BusMarker[];
  hatalar: Record<string, string>;
}

export interface StopArrivalItem {
  hatKodu: string;
  renk: string;
  kapiNo: string;
  yon: string;
  tahminiDakika: number | null;
  tahminiSureMetni: string;
  kalanMesafeKm: number;
  kalanMesafeMetni: string;
  kalanDurakSayisi: number | null;
  saniyeOnce: number | null;
  guncellemeMetni: string;
  duragiGecti: boolean;
  enlem: number;
  boylam: number;
}

export interface StopArrivalsResponse {
  durakKodu: string;
  durakAdi: string;
  hubId: string;
  hubAdi: string;
  yonEtiketi: string;
  guncellemeZamani: string;
  yaklasanlar: StopArrivalItem[];
  gecenler: StopArrivalItem[];
}

export interface StopPinMarker {
  hubId: string;
  kisaAd: string;
  durakKodu: string;
  yonEtiketi: string;
  enlem: number;
  boylam: number;
  offsetIndex: number;
}

/** React Native -> WebView (Leaflet) mesaj sözleşmesi */
export type NativeToWebMessage =
  | {
      type: 'SET_USER_LOCATION';
      payload: UserLocation;
    }
  | {
      type: 'CENTER_MAP';
      payload: {
        lat: number;
        lng: number;
        zoom?: number;
        animate?: boolean;
      };
    }
  | {
      type: 'SET_BUS_MARKERS';
      payload: {
        buses: BusMarker[];
        fitBounds?: boolean;
      };
    }
  | {
      type: 'SET_STOP_MARKERS';
      payload: {
        stops: StopPinMarker[];
        fitBounds?: boolean;
      };
    }
  | {
      type: 'CLEAR_BUS_MARKERS';
    };

/** WebView (Leaflet) -> React Native mesaj sözleşmesi */
export type WebToNativeMessage =
  | {
      type: 'MAP_READY';
    }
  | {
      type: 'MAP_MOVED';
      payload: {
        lat: number;
        lng: number;
        zoom: number;
      };
    }
  | {
      type: 'MAP_CLICK';
      payload: Coordinates;
    }
  | {
      type: 'BUS_MARKER_PRESS';
      payload: {
        kapiNo: string;
      };
    }
  | {
      type: 'STOP_MARKER_PRESS';
      payload: {
        hubId: string;
        durakKodu: string;
      };
    }
  | {
      type: 'MAP_ERROR';
      payload: {
        message: string;
      };
    };
