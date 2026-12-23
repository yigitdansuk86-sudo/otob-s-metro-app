from datetime import datetime, timedelta, timezone
import json
import logging
import math
from pathlib import Path
import threading
import time
from typing import Any

try:
    from .iett_client import IETTStaticSoapClient, RawBusRecord
    from .schemas import (
        LiveBusItem,
        PriorityRouteInfo,
        PriorityStopHub,
        StopArrivalItem,
        StopDirectionInfo,
        StopSearchResult,
    )
    from .text_utils import normalize_route_code, normalize_tr
except ImportError:
    from iett_client import IETTStaticSoapClient, RawBusRecord
    from schemas import (
        LiveBusItem,
        PriorityRouteInfo,
        PriorityStopHub,
        StopArrivalItem,
        StopDirectionInfo,
        StopSearchResult,
    )
    from text_utils import normalize_route_code, normalize_tr

logger = logging.getLogger(__name__)

ISTANBUL_TZ = timezone(timedelta(hours=3))

# Öncelikli 5 hat ve ayırt edici yüksek kontrastlı harita renkleri
PRIORITY_ROUTES_META: list[dict[str, str]] = [
    {"hatKodu": "62G", "ad": "Emniyettepe / Hamidiye - Beşiktaş", "renk": "#E11D48"},
    {"hatKodu": "58A", "ad": "Poligon Mahallesi - Kabataş", "renk": "#2563EB"},
    {"hatKodu": "58N", "ad": "Fatih Sultan Mehmet - Kabataş", "renk": "#7C3AED"},
    {"hatKodu": "29Ş", "ad": "İstinye Dereiçi - Şişli", "renk": "#EA580C"},
    {"hatKodu": "41C", "ad": "Ayazağa - Sarıyer", "renk": "#059669"},
]

ROUTE_COLOR_MAP: dict[str, str] = {
    item["hatKodu"]: item["renk"] for item in PRIORITY_ROUTES_META
}
FALLBACK_ROUTE_COLORS = [
    "#0284C7",
    "#D97706",
    "#0D9488",
    "#9333EA",
    "#DC2626",
    "#4F46E5",
]

PRIORITY_ROUTE_CODES: list[str] = [item["hatKodu"] for item in PRIORITY_ROUTES_META]

STATIC_CACHE_FILE = Path(__file__).resolve().parent / "data" / "iett_static_cache.json"
STATIC_CACHE_VERSION = 2
STATIC_CACHE_TTL_SECONDS = 24 * 60 * 60  # 24 saat

# Ortalama İstanbul şehir içi otobüs seyir hızı (km/sa) + ara durak beklemesi (sn)
AVERAGE_URBAN_BUS_SPEED_KMH = 18.0
SECONDS_PER_INTERMEDIATE_STOP = 12


_DISTRICT_TR_MAP = {
    "kagithane": "Kağıthane",
    "sisli": "Şişli",
    "besiktas": "Beşiktaş",
    "sariyer": "Sarıyer",
    "eyupsultan": "Eyüpsultan",
    "eyup": "Eyüpsultan",
    "beyoglu": "Beyoğlu",
    "atasehir": "Ataşehir",
    "maltepe": "Maltepe",
    "kadikoy": "Kadıköy",
    "uskudar": "Üsküdar",
    "umraniye": "Ümraniye",
    "bakirkoy": "Bakırköy",
    "bahcelievler": "Bahçelievler",
    "bagcilar": "Bağcılar",
    "basaksehir": "Başakşehir",
    "bayrampasa": "Bayrampaşa",
    "beylikduzu": "Beylikdüzü",
    "buyukcekmece": "Büyükçekmece",
    "catalca": "Çatalca",
    "cekmekoy": "Çekmeköy",
    "gungoren": "Güngören",
    "kucukcekmece": "Küçükçekmece",
    "sancaktepe": "Sancaktepe",
    "sile": "Şile",
    "sultangazi": "Sultangazi",
    "zeytinburnu": "Zeytinburnu",
}


def format_district_tr(ilce: str) -> str:
    raw = (ilce or "").strip()
    if not raw:
        return ""
    return _DISTRICT_TR_MAP.get(normalize_tr(raw), raw)


def get_route_color(hat_kodu: str) -> str:
    code = normalize_route_code(hat_kodu)
    if code in ROUTE_COLOR_MAP:
        return ROUTE_COLOR_MAP[code]
    idx = sum(ord(ch) for ch in code) % len(FALLBACK_ROUTE_COLORS)
    return FALLBACK_ROUTE_COLORS[idx]


def haversine_km(lat1: float, lng1: float, lat2: float, lng2: float) -> float:
    r = 6371.0
    dlat = math.radians(lat2 - lat1)
    dlng = math.radians(lng2 - lng1)
    a = (
        math.sin(dlat / 2) ** 2
        + math.cos(math.radians(lat1))
        * math.cos(math.radians(lat2))
        * math.sin(dlng / 2) ** 2
    )
    return 2 * r * math.atan2(math.sqrt(a), math.sqrt(1 - a))


def compute_age_seconds(son_konum_zamani: str) -> tuple[int | None, str]:
    """İETT 'YYYY-MM-DD HH:MM:SS' (UTC+3) zaman damgasını okunabilir göreceli süreye çevirir."""
    raw = (son_konum_zamani or "").strip()
    if not raw:
        return None, "Bilinmiyor"
    try:
        dt = datetime.strptime(raw, "%Y-%m-%d %H:%M:%S").replace(tzinfo=ISTANBUL_TZ)
    except ValueError:
        return None, raw

    now = datetime.now(ISTANBUL_TZ)
    diff = int(max(0, (now - dt).total_seconds()))
    if diff < 5:
        return diff, "Az önce"
    if diff < 60:
        return diff, f"{diff} sn önce"
    minutes = diff // 60
    if minutes < 60:
        return diff, f"{minutes} dk önce"
    hours = minutes // 60
    return diff, f"{hours} sa önce"


def format_distance(km: float) -> str:
    if km < 1.0:
        meters = max(50, int(round((km * 1000) / 50.0) * 50))
        if meters >= 1000:
            return "1.0 km"
        return f"{meters} m"
    return f"{km:.1f} km"


def format_eta_minutes(minutes: int, distance_km: float) -> str:
    if distance_km <= 0.18 or minutes <= 1:
        return "Yaklaşıyor (~1 dk)"
    return f"~{minutes} dk"


def to_live_bus_item(record: RawBusRecord) -> LiveBusItem:
    saniye_once, guncelleme_metni = compute_age_seconds(record.son_konum_zamani)
    return LiveBusItem(
        hatKodu=record.hat_kodu,
        renk=get_route_color(record.hat_kodu),
        kapiNo=record.kapi_no,
        enlem=record.enlem,
        boylam=record.boylam,
        yon=record.yon,
        sonKonumZamani=record.son_konum_zamani,
        saniyeOnce=saniye_once,
        guncellemeMetni=guncelleme_metni,
        guzergahKodu=record.guzergah_kodu,
        yakinDurakKodu=record.yakin_durak_kodu,
    )


class TransitDataStore:
    """İETT statik durak ve güzergah verilerini önbellekler, öncelikli durakları eşleştirir ve ETA hesaplar."""

    def __init__(self, static_client: IETTStaticSoapClient) -> None:
        self._static_client = static_client
        self._lock = threading.Lock()
        self._loaded = False
        self._loaded_at: float = 0.0
        self._stops_by_code: dict[str, dict[str, Any]] = {}
        self._route_sequences: dict[str, dict[str, dict[str, Any]]] = {}
        self._route_names: dict[str, str] = {
            item["hatKodu"]: item["ad"] for item in PRIORITY_ROUTES_META
        }
        self._priority_hubs: list[PriorityStopHub] = []
        self._direction_lookup: dict[str, tuple[PriorityStopHub, StopDirectionInfo]] = {}
        self._search_index: list[tuple[str, str, str, str, dict[str, Any]]] = []

    @property
    def is_ready(self) -> bool:
        return self._loaded and len(self._priority_hubs) > 0

    @property
    def total_stops_count(self) -> int:
        return len(self._stops_by_code)

    def ensure_loaded(self, force_refresh: bool = False) -> None:
        if self._loaded and not force_refresh:
            return

        with self._lock:
            if self._loaded and not force_refresh:
                return

            if not force_refresh and self._load_from_disk():
                self._rebuild_priority_hubs()
                self._rebuild_search_index()
                self._loaded = True
                logger.info(
                    "Statik İETT verisi yerel önbellekten yüklendi (%d durak, %d öncelikli durak grubu).",
                    len(self._stops_by_code),
                    len(self._priority_hubs),
                )
                return

            try:
                self._refresh_from_iett()
                self._rebuild_priority_hubs()
                self._rebuild_search_index()
                self._save_to_disk()
                self._loaded = True
                logger.info(
                    "Statik İETT verisi İETT SOAP servisinden yüklendi (%d durak, %d öncelikli durak grubu).",
                    len(self._stops_by_code),
                    len(self._priority_hubs),
                )
            except Exception:
                if self._load_from_disk(allow_stale=True):
                    self._rebuild_priority_hubs()
                    self._rebuild_search_index()
                    self._loaded = True
                    logger.warning(
                        "İETT statik servisi geçici hata verdi; mevcut yerel disk önbelleği kullanılıyor (%d durak).",
                        len(self._stops_by_code),
                    )
                    return
                raise

    def _load_from_disk(self, allow_stale: bool = False) -> bool:
        if not STATIC_CACHE_FILE.exists():
            return False
        try:
            payload = json.loads(STATIC_CACHE_FILE.read_text(encoding="utf-8"))
            if int(payload.get("cacheVersion", 0)) < STATIC_CACHE_VERSION:
                return False
            cached_at = float(payload.get("cachedAt", 0))
            if not allow_stale and (time.time() - cached_at > STATIC_CACHE_TTL_SECONDS):
                return False
            route_sequences = payload.get("routeSequences", {})
            if not all(code in route_sequences for code in PRIORITY_ROUTE_CODES):
                return False
            stops_by_code = payload.get("stopsByCode", {})
            if len(stops_by_code) < 5000:
                return False
            self._stops_by_code = stops_by_code
            self._route_sequences = route_sequences
            self._route_names.update(payload.get("routeNames", {}))
            self._loaded_at = cached_at
            return True
        except Exception:
            logger.warning("Yerel statik önbellek okunamadı, yeniden çekilecek.", exc_info=True)
            return False

    def _save_to_disk(self) -> None:
        try:
            STATIC_CACHE_FILE.parent.mkdir(parents=True, exist_ok=True)
            payload = {
                "cacheVersion": STATIC_CACHE_VERSION,
                "cachedAt": time.time(),
                "stopsByCode": self._stops_by_code,
                "routeSequences": self._route_sequences,
                "routeNames": self._route_names,
            }
            STATIC_CACHE_FILE.write_text(
                json.dumps(payload, ensure_ascii=False),
                encoding="utf-8",
            )
        except Exception:
            logger.warning("Yerel statik önbellek yazılamadı.", exc_info=True)

    def _refresh_from_iett(self) -> None:
        all_stops = self._static_client.fetch_all_stops()
        all_stops_map = {s["durakKodu"]: s for s in all_stops if s.get("durakKodu")}

        # 5 öncelikli hattın durak sıralamalarını ve hat adlarını çek
        for code in PRIORITY_ROUTE_CODES:
            try:
                seq = self._static_client.fetch_route_stop_sequences(code)
                if seq:
                    self._route_sequences[code] = seq
            except Exception:
                logger.warning("Hat durak sırası alınamadı (%s)", code, exc_info=True)

            info = self._static_client.fetch_route_info(code)
            if info and info.get("hatAdi"):
                self._route_names[code] = info["hatAdi"]

        # Tüm İstanbul duraklarını arama için sakla (~15.000 durak)
        self._stops_by_code = all_stops_map
        self._loaded_at = time.time()

    def _rebuild_search_index(self) -> None:
        index: list[tuple[str, str, str, str, dict[str, Any]]] = []
        for code, st in self._stops_by_code.items():
            norm_name = normalize_tr(st.get("durakAdi", ""))
            norm_ilce = normalize_tr(st.get("ilce", ""))
            norm_yon = normalize_tr(st.get("yon", ""))
            index.append((code, norm_name, norm_ilce, norm_yon, st))
        self._search_index = index

    def search_stops(self, query: str, limit: int = 25) -> list[StopSearchResult]:
        """İstanbul'daki tüm duraklar içinde Türkçe duyarsız hızlı arama yapar."""
        self.ensure_loaded()
        raw_q = (query or "").strip()
        if not raw_q:
            return []

        norm_q = normalize_tr(raw_q)
        tokens = norm_q.split()
        if not tokens:
            return []

        scored: list[tuple[int, str, dict[str, Any]]] = []
        for code, norm_name, norm_ilce, norm_yon, st in self._search_index:
            score = 0
            if raw_q == code:
                score = 1000
            elif code.startswith(raw_q):
                score = 800
            elif norm_name == norm_q:
                score = 700
            elif norm_name.startswith(norm_q):
                score = 520
            elif norm_q in norm_name:
                score = 380
            else:
                combined = f"{norm_name} {norm_ilce} {norm_yon} {code}"
                if all(tok in combined for tok in tokens):
                    name_hits = sum(1 for tok in tokens if tok in norm_name)
                    score = 180 + name_hits * 70
                else:
                    continue

            scored.append((score, code, st))

        scored.sort(key=lambda item: (-item[0], item[2].get("durakAdi", ""), item[1]))

        results: list[StopSearchResult] = []
        for _, _, st in scored[:limit]:
            results.append(
                StopSearchResult(
                    durakKodu=st["durakKodu"],
                    durakAdi=st.get("durakAdi", "").strip(),
                    ilce=format_district_tr(st.get("ilce", "")),
                    yon=(st.get("yon") or "").strip() or "Ana Yön",
                    enlem=float(st["enlem"]),
                    boylam=float(st["boylam"]),
                )
            )
        return results

    def ensure_route_sequence(self, hat_kodu: str) -> dict[str, dict[str, Any]]:
        code = normalize_route_code(hat_kodu)
        if code in self._route_sequences:
            return self._route_sequences[code]

        try:
            seq = self._static_client.fetch_route_stop_sequences(code)
            if seq:
                with self._lock:
                    self._route_sequences[code] = seq
                    self._save_to_disk()
                return seq
        except Exception:
            logger.warning("Dinamik hat durak sırası alınamadı (%s)", code, exc_info=True)
        return {}

    def _collect_priority_route_stop_codes(self) -> set[str]:
        codes: set[str] = set()
        for hat_code in PRIORITY_ROUTE_CODES:
            for direction in self._route_sequences.get(hat_code, {}).values():
                for st in direction.get("duraklar", []):
                    codes.add(st["durakKodu"])
        return codes

    def _find_matching_stops(
        self,
        keywords: list[str],
        route_stop_codes: set[str],
        exclude_keywords: tuple[str, ...] = (),
        allowed_districts: tuple[str, ...] = (),
    ) -> list[dict[str, Any]]:
        matches: list[dict[str, Any]] = []
        for stop in self._stops_by_code.values():
            norm_name = normalize_tr(stop.get("durakAdi", ""))
            if not any(kw in norm_name for kw in keywords):
                continue
            if any(ex in norm_name for ex in exclude_keywords):
                continue
            if allowed_districts:
                ilce_norm = normalize_tr(stop.get("ilce", ""))
                if ilce_norm and ilce_norm not in allowed_districts:
                    continue
            matches.append(stop)

        # Öncelikli hatların gerçekten geçtiği durakları öne al
        on_priority = [s for s in matches if s["durakKodu"] in route_stop_codes]
        return on_priority if on_priority else matches

    def _build_hub_directions(
        self,
        stops: list[dict[str, Any]],
        extra_related_by_code: dict[str, list[str]] | None = None,
        custom_labels: dict[str, str] | None = None,
    ) -> list[StopDirectionInfo]:
        directions: list[StopDirectionInfo] = []
        seen_codes: set[str] = set()
        for st in sorted(stops, key=lambda item: item["durakKodu"]):
            code = st["durakKodu"]
            if code in seen_codes:
                continue
            seen_codes.add(code)
            raw_yon = (st.get("yon") or "").strip()
            yon_label = (
                custom_labels.get(code)
                if custom_labels and code in custom_labels
                else (f"{raw_yon.title()} Yönü" if raw_yon else "Ana Yön")
            )
            matched_codes = [code]
            if extra_related_by_code and code in extra_related_by_code:
                for extra in extra_related_by_code[code]:
                    if extra not in matched_codes:
                        matched_codes.append(extra)

            directions.append(
                StopDirectionInfo(
                    durakKodu=code,
                    resmiAd=st.get("durakAdi", "").strip(),
                    yonEtiketi=yon_label,
                    yonHam=raw_yon,
                    ilce=format_district_tr(st.get("ilce", "")),
                    enlem=float(st["enlem"]),
                    boylam=float(st["boylam"]),
                    eslesenDurakKodlari=matched_codes,
                )
            )
        return directions

    def _rebuild_priority_hubs(self) -> None:
        route_stop_codes = self._collect_priority_route_stop_codes()
        hubs: list[PriorityStopHub] = []

        # 1. Girne Caddesi (Kağıthane - 62G güzergahındaki iki yön)
        girne_stops = self._find_matching_stops(
            keywords=["girne caddesi"],
            route_stop_codes=route_stop_codes,
            allowed_districts=("kagithane",),
        )
        if not girne_stops:
            girne_stops = self._find_matching_stops(
                keywords=["girne caddesi"],
                route_stop_codes=route_stop_codes,
            )[:2]
        if girne_stops:
            dirs = self._build_hub_directions(
                girne_stops[:2],
                custom_labels={
                    "118011": "Beşiktaş Yönü",
                    "118012": "Emniyettepe Yönü",
                },
            )
            hubs.append(
                PriorityStopHub(
                    id="girne-caddesi",
                    ad="Girne Caddesi",
                    kisaAd="Girne Cad.",
                    enlem=sum(d.enlem for d in dirs) / len(dirs),
                    boylam=sum(d.boylam for d in dirs) / len(dirs),
                    yonler=dirs,
                )
            )

        # 2. Zincirlikuyu (62G, 58A, 58N ve 29Ş'nin geçtiği iki ana yön)
        zincirli_main = [
            s
            for s in self._find_matching_stops(
                keywords=["zincirlikuyu"],
                route_stop_codes=route_stop_codes,
                allowed_districts=("sisli", "besiktas"),
            )
            if normalize_tr(s.get("durakAdi", "")) == "zincirlikuyu"
            and not s["durakKodu"].startswith("900")
        ]
        # Yakındaki Zincirlikuyu Metrobüs ve Zincirlikuyu-Üniversite (29Ş) duraklarını aynı yön grubuna bağla
        zincirli_all = self._find_matching_stops(
            keywords=["zincirlikuyu"],
            route_stop_codes=route_stop_codes,
            allowed_districts=("sisli", "besiktas"),
        )
        south_extra: list[str] = []
        north_extra: list[str] = []
        for s in zincirli_all:
            y = normalize_tr(s.get("yon", ""))
            code = s["durakKodu"]
            if any(k in y for k in ("besiktas", "taksim", "sisli", "mecidiyekoy")):
                south_extra.append(code)
            elif any(k in y for k in ("maslak", "levent", "etiler", "sariyer")):
                north_extra.append(code)

        if zincirli_main:
            extra_map: dict[str, list[str]] = {}
            labels: dict[str, str] = {}
            for s in zincirli_main:
                y = normalize_tr(s.get("yon", ""))
                code = s["durakKodu"]
                if any(k in y for k in ("besiktas", "taksim", "sisli")):
                    extra_map[code] = south_extra
                    labels[code] = "Beşiktaş / Şişli Yönü"
                else:
                    extra_map[code] = north_extra
                    labels[code] = "Maslak / Levent Yönü"

            dirs = self._build_hub_directions(
                zincirli_main[:2],
                extra_related_by_code=extra_map,
                custom_labels=labels,
            )
            hubs.append(
                PriorityStopHub(
                    id="zincirlikuyu",
                    ad="Zincirlikuyu",
                    kisaAd="Zincirlikuyu",
                    enlem=sum(d.enlem for d in dirs) / len(dirs),
                    boylam=sum(d.boylam for d in dirs) / len(dirs),
                    yonler=dirs,
                )
            )

        # 3. İTÜ Ayazağa (İETT veritabanında İTÜ Ayazağa Kampüsü önündeki resmi durak: İTÜ REKTÖRLÜĞÜ)
        itu_stops = self._find_matching_stops(
            keywords=["itu ayazaga", "itu rektorlugu", "itu"],
            route_stop_codes=route_stop_codes,
            exclude_keywords=("denizcilik",),
            allowed_districts=("sariyer",),
        )
        # 41C dönüşü İTÜ kapısı karşısındaki AYAZAĞA YOLU (114581) durağından geçtiği için Levent/Ayazağa yönüne dahil et
        ayazaga_yolu_codes = [
            s["durakKodu"]
            for s in self._stops_by_code.values()
            if normalize_tr(s.get("durakAdi", "")) == "ayazaga yolu"
            and s["durakKodu"] in route_stop_codes
        ]
        if itu_stops:
            extra_map = {}
            labels = {}
            for s in itu_stops:
                y = normalize_tr(s.get("yon", ""))
                code = s["durakKodu"]
                if "levent" in y or "sisli" in y:
                    extra_map[code] = ayazaga_yolu_codes
                    labels[code] = "Levent / Şişli / Ayazağa Yönü"
                else:
                    labels[code] = "Maslak / Sarıyer Yönü"

            dirs = self._build_hub_directions(
                itu_stops[:2],
                extra_related_by_code=extra_map,
                custom_labels=labels,
            )
            hubs.append(
                PriorityStopHub(
                    id="itu-ayazaga",
                    ad="İTÜ Ayazağa",
                    kisaAd="İTÜ Ayazağa",
                    enlem=sum(d.enlem for d in dirs) / len(dirs),
                    boylam=sum(d.boylam for d in dirs) / len(dirs),
                    yonler=dirs,
                )
            )

        self._priority_hubs = hubs
        self._direction_lookup = {}
        for hub in hubs:
            for d in hub.yonler:
                self._direction_lookup[d.durakKodu] = (hub, d)

    def get_priority_routes(self) -> list[PriorityRouteInfo]:
        return [
            PriorityRouteInfo(
                hatKodu=item["hatKodu"],
                ad=self._route_names.get(item["hatKodu"], item["ad"]),
                renk=item["renk"],
            )
            for item in PRIORITY_ROUTES_META
        ]

    def get_priority_hubs(self) -> list[PriorityStopHub]:
        self.ensure_loaded()
        return self._priority_hubs

    def get_stop_direction(
        self, durak_kodu: str
    ) -> tuple[PriorityStopHub, StopDirectionInfo] | None:
        self.ensure_loaded()
        code = durak_kodu.strip()
        if code in self._direction_lookup:
            return self._direction_lookup[code]

        raw_stop = self._stops_by_code.get(code)
        if raw_stop is None:
            return None

        raw_yon = (raw_stop.get("yon") or "").strip()
        yon_label = f"{raw_yon} Yönü" if raw_yon else "Ana Yön"
        dir_info = StopDirectionInfo(
            durakKodu=code,
            resmiAd=raw_stop.get("durakAdi", "").strip(),
            yonEtiketi=yon_label,
            yonHam=raw_yon,
            ilce=format_district_tr(raw_stop.get("ilce", "")),
            enlem=float(raw_stop["enlem"]),
            boylam=float(raw_stop["boylam"]),
            eslesenDurakKodlari=[code],
        )
        hub = PriorityStopHub(
            id=f"stop-{code}",
            ad=dir_info.resmiAd,
            kisaAd=dir_info.resmiAd[:18],
            enlem=dir_info.enlem,
            boylam=dir_info.boylam,
            yonler=[dir_info],
        )
        return hub, dir_info

    def _match_bus_direction(
        self, bus: RawBusRecord, sequences: dict[str, dict[str, Any]]
    ) -> dict[str, Any] | None:
        if not sequences:
            return None

        candidates = list(sequences.values())

        # 1. En kesin fiziksel sinyal: yakinDurakKodu yalnızca tek bir gidiş/dönüş yönünde geçiyorsa
        # (İETT ring hatlarında 62G/58A/58N/29Ş gibi her iki yönde aynı 'yon' metnini gönderdiği için bu kritik!)
        if bus.yakin_durak_kodu:
            matching_by_stop = [
                d
                for d in candidates
                if any(
                    st["durakKodu"] == bus.yakin_durak_kodu
                    for st in d.get("duraklar", [])
                )
            ]
            if len(matching_by_stop) == 1:
                return matching_by_stop[0]

        # 2. İkinci sinyal: canlı aracın 'yon' adı ile DurakDetay 'YON_ADI' veya son durak adı
        bus_yon_norm = normalize_tr(bus.yon)
        if bus_yon_norm:
            best_score = 0
            best_dir: dict[str, Any] | None = None
            for direction in candidates:
                yon_adi_norm = normalize_tr(direction.get("yonAdi", ""))
                last_stop_norm = (
                    normalize_tr(direction["duraklar"][-1]["durakAdi"])
                    if direction.get("duraklar")
                    else ""
                )
                score = 0
                if bus_yon_norm == yon_adi_norm or bus_yon_norm == last_stop_norm:
                    score = 100
                elif (
                    yon_adi_norm
                    and (bus_yon_norm in yon_adi_norm or yon_adi_norm in bus_yon_norm)
                ) or (
                    last_stop_norm
                    and (bus_yon_norm in last_stop_norm or last_stop_norm in bus_yon_norm)
                ):
                    score = 70
                else:
                    bus_tokens = set(bus_yon_norm.split())
                    dir_tokens = set(yon_adi_norm.split()) | set(last_stop_norm.split())
                    overlap = len(bus_tokens & dir_tokens)
                    if overlap > 0:
                        score = overlap * 25

                if score > best_score:
                    best_score = score
                    best_dir = direction

            if best_dir is not None and best_score >= 30:
                return best_dir

        # 3. Son çare: guzergahKodu içindeki _G_ / _D_ kodu
        parts = bus.guzergah_kodu.upper().split("_")
        if len(parts) >= 2 and parts[1] in sequences:
            return sequences[parts[1]]

        return None

    def _find_bus_index_on_route(
        self, bus: RawBusRecord, stops: list[dict[str, Any]]
    ) -> int:
        # Önce en yakın durak indeksini GPS mesafesiyle bul
        nearest_idx = 0
        nearest_dist = float("inf")
        for idx, st in enumerate(stops):
            dist = haversine_km(bus.enlem, bus.boylam, st["enlem"], st["boylam"])
            if dist < nearest_dist:
                nearest_dist = dist
                nearest_idx = idx

        # İETT'nin bildirdiği yakinDurakKodu güzergah üzerindeyse ve GPS ile tutarlıysa (< 1.2 km) onu tercih et
        if bus.yakin_durak_kodu:
            for idx, st in enumerate(stops):
                if st["durakKodu"] == bus.yakin_durak_kodu:
                    d_yakin = haversine_km(bus.enlem, bus.boylam, st["enlem"], st["boylam"])
                    if d_yakin <= max(1.2, nearest_dist + 0.5):
                        return idx
                    break

        return nearest_idx

    def _has_passed_target_stop(
        self,
        bus: RawBusRecord,
        stops: list[dict[str, Any]],
        bus_idx: int,
        target_idx: int,
    ) -> bool:
        if bus_idx > target_idx:
            return True
        if bus_idx < target_idx:
            return False

        # bus_idx == target_idx: araç durak hizasında veya az önce geçmiş olabilir
        target = stops[target_idx]
        dist_to_target = haversine_km(
            bus.enlem, bus.boylam, target["enlem"], target["boylam"]
        )
        if dist_to_target <= 0.12:
            # Durağın hemen önünde/içinde -> hâlâ yaklaşıyor say
            return False

        if target_idx + 1 < len(stops):
            nxt = stops[target_idx + 1]
            # Vektör izdüşümü: hedef duraktan bir sonraki durağa doğru 120m'den fazla ilerlediyse geçti
            vx = nxt["boylam"] - target["boylam"]
            vy = nxt["enlem"] - target["enlem"]
            bx = bus.boylam - target["boylam"]
            by = bus.enlem - target["enlem"]
            dot = vx * bx + vy * by
            if dot > 0:
                return True
        return False

    def _route_distance_km(
        self,
        bus: RawBusRecord,
        stops: list[dict[str, Any]],
        bus_idx: int,
        target_idx: int,
    ) -> float:
        target = stops[target_idx]
        direct_km = haversine_km(
            bus.enlem, bus.boylam, target["enlem"], target["boylam"]
        )
        if bus_idx >= target_idx:
            return direct_km

        # Otobüs konumundan bir sonraki durağa, oradan hedef durağa kadar duraklar arası kümülatif yol mesafesi
        next_idx = min(bus_idx + 1, target_idx)
        d_to_next = haversine_km(
            bus.enlem, bus.boylam, stops[next_idx]["enlem"], stops[next_idx]["boylam"]
        )
        d_to_curr = haversine_km(
            bus.enlem, bus.boylam, stops[bus_idx]["enlem"], stops[bus_idx]["boylam"]
        )
        seg_len = haversine_km(
            stops[bus_idx]["enlem"],
            stops[bus_idx]["boylam"],
            stops[next_idx]["enlem"],
            stops[next_idx]["boylam"],
        )

        # Araç bus_idx ile next_idx arasındaysa doğrudan next_idx'ten devam et; gerisindeyse bus_idx'ten ekle
        if d_to_next < seg_len and d_to_curr < seg_len * 1.25:
            total = d_to_next
            start = next_idx
        else:
            total = d_to_curr
            start = bus_idx

        for i in range(start, target_idx):
            total += haversine_km(
                stops[i]["enlem"],
                stops[i]["boylam"],
                stops[i + 1]["enlem"],
                stops[i + 1]["boylam"],
            )

        return max(direct_km, total)

    def resolve_bus_display_yon(self, bus: RawBusRecord) -> str:
        sequences = self._route_sequences.get(bus.hat_kodu)
        if not sequences:
            return bus.yon
        matched_dir = self._match_bus_direction(bus, sequences)
        if matched_dir and matched_dir.get("yonAdi"):
            return str(matched_dir["yonAdi"]).strip()
        return bus.yon

    def compute_stop_arrivals(
        self,
        durak_kodu: str,
        buses_by_route: dict[str, list[RawBusRecord]],
    ) -> tuple[PriorityStopHub, StopDirectionInfo, list[StopArrivalItem], list[StopArrivalItem]]:
        self.ensure_loaded()
        found = self.get_stop_direction(durak_kodu)
        if found is None:
            raise KeyError(f"Durak bulunamadı: {durak_kodu}")

        hub, direction_info = found
        target_codes = set(direction_info.eslesenDurakKodlari or [direction_info.durakKodu])

        approaching: list[StopArrivalItem] = []
        passed: list[StopArrivalItem] = []

        for hat_kodu, buses in buses_by_route.items():
            sequences = self.ensure_route_sequence(hat_kodu)
            if not sequences:
                continue

            for bus in buses:
                matched_dir = self._match_bus_direction(bus, sequences)
                if not matched_dir:
                    continue

                stops = matched_dir.get("duraklar", [])
                if not stops:
                    continue

                # Bu güzergah yönü hedef durak kodlarından birinden geçiyor mu?
                target_idx: int | None = None
                for idx, st in enumerate(stops):
                    if st["durakKodu"] in target_codes:
                        target_idx = idx
                        break

                if target_idx is None:
                    continue

                bus_idx = self._find_bus_index_on_route(bus, stops)
                is_passed = self._has_passed_target_stop(bus, stops, bus_idx, target_idx)
                saniye_once, guncelleme_metni = compute_age_seconds(bus.son_konum_zamani)

                display_yon = matched_dir.get("yonAdi", "").strip() or bus.yon

                if is_passed:
                    dist_passed = haversine_km(
                        bus.enlem,
                        bus.boylam,
                        stops[target_idx]["enlem"],
                        stops[target_idx]["boylam"],
                    )
                    passed.append(
                        StopArrivalItem(
                            hatKodu=bus.hat_kodu,
                            renk=get_route_color(bus.hat_kodu),
                            kapiNo=bus.kapi_no,
                            yon=display_yon,
                            tahminiDakika=None,
                            tahminiSureMetni="Durağı geçti",
                            kalanMesafeKm=round(dist_passed, 2),
                            kalanMesafeMetni=format_distance(dist_passed),
                            kalanDurakSayisi=0,
                            saniyeOnce=saniye_once,
                            guncellemeMetni=guncelleme_metni,
                            duragiGecti=True,
                            enlem=bus.enlem,
                            boylam=bus.boylam,
                        )
                    )
                    continue

                remaining_km = self._route_distance_km(bus, stops, bus_idx, target_idx)
                remaining_stops = max(0, target_idx - bus_idx)
                travel_seconds = (
                    (remaining_km / AVERAGE_URBAN_BUS_SPEED_KMH) * 3600.0
                    + remaining_stops * SECONDS_PER_INTERMEDIATE_STOP
                )
                eta_minutes = max(1, int(round(travel_seconds / 60.0)))

                approaching.append(
                    StopArrivalItem(
                        hatKodu=bus.hat_kodu,
                        renk=get_route_color(bus.hat_kodu),
                        kapiNo=bus.kapi_no,
                        yon=display_yon,
                        tahminiDakika=eta_minutes,
                        tahminiSureMetni=format_eta_minutes(eta_minutes, remaining_km),
                        kalanMesafeKm=round(remaining_km, 2),
                        kalanMesafeMetni=format_distance(remaining_km),
                        kalanDurakSayisi=remaining_stops,
                        saniyeOnce=saniye_once,
                        guncellemeMetni=guncelleme_metni,
                        duragiGecti=False,
                        enlem=bus.enlem,
                        boylam=bus.boylam,
                    )
                )

        approaching.sort(key=lambda item: (item.kalanMesafeKm, item.tahminiDakika or 999))
        passed.sort(key=lambda item: item.kalanMesafeKm)
        return hub, direction_info, approaching, passed
