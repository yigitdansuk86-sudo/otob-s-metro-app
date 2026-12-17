export interface Coordinates {
  lat: number;
  lng: number;
}

export interface UserLocation extends Coordinates {
  accuracy?: number | null;
  heading?: number | null;
}

/**
 * Bir sonraki aşamada backend'den (GET /hat/{hat_kodu}/otobusler)
 * gelecek sadeleştirilmiş otobüs konum modeli.
 */
export interface BusMarker {
  kapiNo: string;
  enlem: number;
  boylam: number;
  yon: string;
  sonKonumZamani: string;
  hatKodu?: string;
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
      type: 'MAP_ERROR';
      payload: {
        message: string;
      };
    };
