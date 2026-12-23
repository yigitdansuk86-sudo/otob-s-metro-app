import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import logging
import os
from pathlib import Path as FilePath
import time

from fastapi import FastAPI, HTTPException, Path, Query, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from fastapi.staticfiles import StaticFiles
import uvicorn

try:
    from .iett_client import (
        IETTRateLimitError,
        IETTRouteNotFoundError,
        IETTServiceError,
        IETTSoapClient,
        IETTStaticSoapClient,
        RawBusRecord,
    )
    from .schemas import (
        AppConfigResponse,
        HealthResponse,
        LiveBusItem,
        MultiRouteBusesResponse,
        PriorityStopHub,
        RouteBusesResponse,
        StopArrivalsResponse,
        StopSearchResponse,
    )
    from .text_utils import normalize_route_code
    from .transit_engine import (
        ISTANBUL_TZ,
        PRIORITY_ROUTE_CODES,
        TransitDataStore,
        to_live_bus_item,
    )
except ImportError:
    from iett_client import (
        IETTRateLimitError,
        IETTRouteNotFoundError,
        IETTServiceError,
        IETTSoapClient,
        IETTStaticSoapClient,
        RawBusRecord,
    )
    from schemas import (
        AppConfigResponse,
        HealthResponse,
        LiveBusItem,
        MultiRouteBusesResponse,
        PriorityStopHub,
        RouteBusesResponse,
        StopArrivalsResponse,
        StopSearchResponse,
    )
    from text_utils import normalize_route_code
    from transit_engine import (
        ISTANBUL_TZ,
        PRIORITY_ROUTE_CODES,
        TransitDataStore,
        to_live_bus_item,
    )

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

STATIC_DIR = FilePath(__file__).resolve().parent / "static"
ROSTER_MAX_AGE_SECONDS = 180.0
SOFT_REUSE_SECONDS = 8.0
INTER_ROUTE_DELAY_SECONDS = 0.35

NO_CACHE_HEADERS = {
    "Cache-Control": "no-store, no-cache, must-revalidate, max-age=0",
    "Pragma": "no-cache",
    "Expires": "0",
}


def _apply_no_cache(response: Response) -> None:
    for key, val in NO_CACHE_HEADERS.items():
        response.headers[key] = val


def _parse_allowed_origins(raw_value: str) -> list[str]:
    origins = [item.strip() for item in raw_value.split(",") if item.strip()]
    return origins or ["*"]


def _parse_route_list(hatlar: str | None) -> list[str]:
    if not hatlar:
        return list(PRIORITY_ROUTE_CODES)
    requested: list[str] = []
    seen: set[str] = set()
    for part in hatlar.split(","):
        code = normalize_route_code(part)
        if code and code not in seen:
            seen.add(code)
            requested.append(code)
    return (requested or list(PRIORITY_ROUTE_CODES))[:12]


ALLOWED_ORIGINS = _parse_allowed_origins(os.getenv("ALLOWED_ORIGINS", "*"))

iett_client = IETTSoapClient()
static_soap_client = IETTStaticSoapClient()
transit_store = TransitDataStore(static_soap_client)

# Tamamen manuel bellek durumu (hiçbir arka plan döngüsü yok!)
_fetch_lock = asyncio.Lock()
_route_records: dict[str, list[RawBusRecord]] = {}
_route_roster_mono: dict[str, float] = {}
_route_updated_mono: dict[str, float] = {}
_route_updated_utc: dict[str, datetime] = {}
_soap_call_count: int = 0
_last_fetched_at: datetime | None = None


async def _fetch_single_route_soap(code: str) -> list[RawBusRecord]:
    global _soap_call_count, _last_fetched_at
    _soap_call_count += 1
    logger.info("Manuel İETT hat sorgusu (#%d): %s", _soap_call_count, code)
    records = await asyncio.to_thread(iett_client.fetch_raw_buses_by_route, code)
    now_mono = time.monotonic()
    now_utc = datetime.now(timezone.utc)
    _route_records[code] = records
    _route_roster_mono[code] = now_mono
    _route_updated_mono[code] = now_mono
    _route_updated_utc[code] = now_utc
    _last_fetched_at = now_utc
    return records


async def _refresh_positions_from_fleet(codes: list[str]) -> bool:
    """Kadrosu bellekte olan çoklu hatların koordinatlarını tek SOAP çağrısıyla günceller."""
    global _soap_call_count, _last_fetched_at
    _soap_call_count += 1
    logger.info("Manuel İETT tekil filo yenilemesi (#%d): %s", _soap_call_count, ",".join(codes))
    fleet_map = await asyncio.to_thread(iett_client.fetch_fleet_positions)
    if not fleet_map:
        return False

    now_mono = time.monotonic()
    now_utc = datetime.now(timezone.utc)
    today_tr = datetime.now(ISTANBUL_TZ).strftime("%Y-%m-%d")

    for code in codes:
        records = _route_records.get(code)
        if records is None:
            continue
        updated_list: list[RawBusRecord] = []
        for rec in records:
            live_pos = fleet_map.get(rec.kapi_no)
            if live_pos is not None:
                saat = live_pos.get("saat") or ""
                ts_str = (
                    f"{today_tr} {saat}"
                    if len(saat) == 8 and ":" in saat
                    else rec.son_konum_zamani
                )
                updated_list.append(
                    RawBusRecord(
                        hat_kodu=rec.hat_kodu,
                        kapi_no=rec.kapi_no,
                        enlem=live_pos["enlem"],
                        boylam=live_pos["boylam"],
                        yon=rec.yon,
                        son_konum_zamani=ts_str,
                        guzergah_kodu=rec.guzergah_kodu,
                        yakin_durak_kodu=rec.yakin_durak_kodu,
                    )
                )
            else:
                updated_list.append(rec)
        _route_records[code] = updated_list
        _route_updated_mono[code] = now_mono
        _route_updated_utc[code] = now_utc

    _last_fetched_at = now_utc
    return True


async def _fetch_routes_on_demand(
    requested: list[str],
    force: bool = False,
) -> tuple[list[LiveBusItem], dict[str, str], datetime]:
    """İETT'ye yalnızca kullanıcı istediğinde (ilk açılış, yeni hat veya Yenile butonu) gider."""
    errors: dict[str, str] = {}

    async with _fetch_lock:
        now_mono = time.monotonic()

        # Hangi hatların kadrosu henüz hiç çekilmedi veya 3 dk'yı aştı?
        needs_roster = [
            code
            for code in requested
            if code not in _route_records
            or (force and (now_mono - _route_roster_mono.get(code, 0.0)) >= ROSTER_MAX_AGE_SECONDS)
        ]

        # Çoklu hatta tüm kadrolar tazeyse ve kullanıcı 'Yenile'ye bastıysa tek SOAP çağrısı yeter!
        if force and len(requested) > 1 and not needs_roster:
            try:
                await _refresh_positions_from_fleet(requested)
            except IETTRateLimitError as exc:
                for code in requested:
                    errors[code] = str(exc)
            except IETTServiceError as exc:
                for code in requested:
                    errors[code] = str(exc)
        else:
            # Tekil hat yenilemesi veya eksik/eskimiş kadrolar için sıralı (patlamasız) çekim
            to_fetch: list[str] = []
            for code in requested:
                if code in needs_roster:
                    to_fetch.append(code)
                elif force:
                    to_fetch.append(code)
                elif (now_mono - _route_updated_mono.get(code, 0.0)) >= SOFT_REUSE_SECONDS:
                    # force=False iken sadece henüz hiç çekilmemiş olanları çek (filtre geçişinde istek atma)
                    pass

            for idx, code in enumerate(to_fetch):
                if idx > 0:
                    await asyncio.sleep(INTER_ROUTE_DELAY_SECONDS)
                try:
                    await _fetch_single_route_soap(code)
                except IETTRateLimitError as exc:
                    errors[code] = str(exc)
                    break
                except IETTRouteNotFoundError as exc:
                    errors[code] = str(exc)
                except IETTServiceError as exc:
                    errors[code] = str(exc)

    combined: list[LiveBusItem] = []
    for code in requested:
        records = _route_records.get(code, [])
        for rec in records:
            item = to_live_bus_item(rec)
            resolved_yon = transit_store.resolve_bus_display_yon(rec)
            if resolved_yon:
                item.yon = resolved_yon
            combined.append(item)

    fetched_ts = _last_fetched_at or datetime.now(timezone.utc)
    return combined, errors, fetched_ts


@asynccontextmanager
async def lifespan(_app: FastAPI):
    # Sadece yerel diskteki statik durak kataloğunu yükle; İETT canlı servisine otomatik istek ATMA!
    try:
        await asyncio.to_thread(transit_store.ensure_loaded)
    except Exception:
        logger.warning(
            "Başlangıçta statik durak kataloğu yüklenemedi; ilk aramada tekrar denenecek.",
            exc_info=True,
        )
    logger.info("Backend TAM MANUEL modda hazır (arka plan döngüsü kapalı).")
    yield


app = FastAPI(
    title="Otobüsüm Nerede — İETT Manuel Canlı Harita",
    description="Sıfır arka plan döngüsüyle yalnızca kullanıcı istediğinde İETT canlı konumlarını çeken ve tüm İstanbul durak araması sunan FastAPI uygulaması.",
    version="4.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=ALLOWED_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET", "OPTIONS"],
    allow_headers=["*"],
    expose_headers=["X-Cache"],
)

if STATIC_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(STATIC_DIR)), name="static")


@app.get("/", include_in_schema=False)
async def serve_web_app() -> FileResponse:
    """Mobil uyumlu tam ekran harita arayüzünü sunar."""
    index_path = STATIC_DIR / "index.html"
    if not index_path.exists():
        raise HTTPException(status_code=404, detail="Web arayüzü dosyaları bulunamadı.")
    return FileResponse(
        path=str(index_path),
        media_type="text/html; charset=utf-8",
        headers=NO_CACHE_HEADERS,
    )


@app.get("/manifest.json", include_in_schema=False)
async def serve_manifest() -> FileResponse:
    manifest_path = STATIC_DIR / "manifest.json"
    if not manifest_path.exists():
        raise HTTPException(status_code=404, detail="manifest.json bulunamadı.")
    return FileResponse(
        path=str(manifest_path),
        media_type="application/manifest+json",
    )


@app.get("/health", response_model=HealthResponse, tags=["Sistem"])
async def health_check(response: Response) -> HealthResponse:
    """Servis durumunu, durak sayısını ve toplam manuel İETT çağrı sayacını döndürür."""
    _apply_no_cache(response)
    hubs_count = len(transit_store._priority_hubs) if transit_store.is_ready else 0
    return HealthResponse(
        status="ok",
        service="iett-transit-backend",
        cacheTtlSeconds=0,
        cachedRoutes=len(_route_records),
        soapClientReady=iett_client.is_ready,
        staticDataReady=transit_store.is_ready,
        priorityStopsCount=hubs_count,
        totalStopsCount=transit_store.total_stops_count,
        manualMode=True,
        soapCallCount=_soap_call_count,
        lastFetchedAt=_last_fetched_at,
        timestamp=datetime.now(timezone.utc),
    )


@app.get("/api/config", response_model=AppConfigResponse, tags=["Arayüz"])
async def get_app_config(response: Response) -> AppConfigResponse:
    """Öncelikli hatlar ve öncelikli durakları döndürür (İETT canlı servisine gitmez)."""
    _apply_no_cache(response)
    hubs = await asyncio.to_thread(transit_store.get_priority_hubs)
    return AppConfigResponse(
        oncelikliHatlar=transit_store.get_priority_routes(),
        oncelikliDuraklar=hubs,
        yenilemeSaniye=0,
    )


@app.get("/api/duraklar", response_model=list[PriorityStopHub], tags=["Duraklar"])
async def get_priority_stops(response: Response) -> list[PriorityStopHub]:
    """Öncelikli durakları iki yönüyle döndürür."""
    _apply_no_cache(response)
    return await asyncio.to_thread(transit_store.get_priority_hubs)


@app.get("/duraklar/ara", response_model=StopSearchResponse, tags=["Duraklar"])
@app.get("/api/duraklar/ara", response_model=StopSearchResponse, tags=["Duraklar"])
async def search_stops(
    response: Response,
    q: str = Query(
        ...,
        min_length=1,
        max_length=60,
        description="Durak adı, ilçe, yön veya durak kodu (Türkçe duyarsız: 'itu', 'sisli', '113351')",
    ),
    limit: int = Query(default=25, ge=1, le=50),
) -> StopSearchResponse:
    """İstanbul'daki tüm İETT durakları içinde yerel önbellekten Türkçe duyarsız hızlı arama yapar."""
    _apply_no_cache(response)
    results = await asyncio.to_thread(transit_store.search_stops, q, limit)
    return StopSearchResponse(
        sorgu=q.strip(),
        toplam=len(results),
        duraklar=results,
    )


@app.get(
    "/hat/{hat_kodu}/otobusler",
    response_model=RouteBusesResponse,
    tags=["İETT"],
)
async def get_route_buses(
    response: Response,
    hat_kodu: str = Path(
        ...,
        min_length=1,
        max_length=20,
        description="İETT hat kodu (ör. 15B, 62G, 29Ş)",
    ),
    force: bool = Query(default=True, description="True ise İETT'den taze veri çeker"),
) -> RouteBusesResponse:
    """Belirtilen hattaki aktif otobüslerin konumlarını manuel olarak çeker."""
    _apply_no_cache(response)
    normalized_code = normalize_route_code(hat_kodu)
    if not normalized_code:
        raise HTTPException(status_code=400, detail="Geçerli bir hat kodu belirtilmelidir.")

    async with _fetch_lock:
        if not force and normalized_code in _route_records:
            records = _route_records[normalized_code]
            fetched_at = _route_updated_utc.get(normalized_code, datetime.now(timezone.utc))
            response.headers["X-Cache"] = "HIT"
            return RouteBusesResponse(
                hatKodu=normalized_code,
                toplam=len(records),
                onbellekten=True,
                guncellemeZamani=fetched_at,
                otobusler=[rec.to_bus_location() for rec in records],
            )

        try:
            records = await _fetch_single_route_soap(normalized_code)
        except IETTRouteNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except IETTRateLimitError as exc:
            if normalized_code in _route_records:
                records = _route_records[normalized_code]
            else:
                raise HTTPException(status_code=429, detail=str(exc)) from exc
        except IETTServiceError as exc:
            if normalized_code in _route_records:
                records = _route_records[normalized_code]
            else:
                raise HTTPException(status_code=502, detail=str(exc)) from exc

    response.headers["X-Cache"] = "MISS"
    return RouteBusesResponse(
        hatKodu=normalized_code,
        toplam=len(records),
        onbellekten=False,
        guncellemeZamani=_route_updated_utc.get(normalized_code, datetime.now(timezone.utc)),
        otobusler=[rec.to_bus_location() for rec in records],
    )


@app.get(
    "/api/otobusler",
    response_model=MultiRouteBusesResponse,
    tags=["İETT"],
)
async def get_multiple_route_buses(
    response: Response,
    hatlar: str = Query(
        default=",".join(PRIORITY_ROUTE_CODES),
        description="Virgülle ayrılmış hat kodları (ör. 62G,58A,58N,29Ş,41C)",
    ),
    force: bool = Query(
        default=False,
        description="Yenile butonuna basıldığında True gönderilir ve İETT'den taze konum çekilir",
    ),
    _t: str | None = Query(
        default=None,
        description="Önbellek atlatma zaman damgası (yalnızca güncel manuel istemcilerden gelir)",
    ),
) -> MultiRouteBusesResponse:
    """Seçili hatların otobüs konumlarını yalnızca kullanıcı isteğiyle (manuel) döndürür."""
    _apply_no_cache(response)
    requested = _parse_route_list(hatlar)

    # Eski (yenilenmemiş) sekmelerin arka plan istekleri _t ve force olmadan gelir; İETT'ye gitme!
    if not force and not _t:
        combined: list[LiveBusItem] = []
        for code in requested:
            for rec in _route_records.get(code, []):
                item = to_live_bus_item(rec)
                resolved_yon = transit_store.resolve_bus_display_yon(rec)
                if resolved_yon:
                    item.yon = resolved_yon
                combined.append(item)
        return MultiRouteBusesResponse(
            hatlar=requested,
            toplam=len(combined),
            guncellemeZamani=_last_fetched_at or datetime.now(timezone.utc),
            otobusler=combined,
            hatalar={},
        )

    combined, errors, fetched_ts = await _fetch_routes_on_demand(
        requested, force=force
    )
    return MultiRouteBusesResponse(
        hatlar=requested,
        toplam=len(combined),
        guncellemeZamani=fetched_ts,
        otobusler=combined,
        hatalar=errors,
    )


@app.get(
    "/api/durak/{durak_kodu}/yaklasanlar",
    response_model=StopArrivalsResponse,
    tags=["Duraklar"],
)
async def get_stop_arrivals(
    response: Response,
    durak_kodu: str = Path(..., description="İETT durak kodu (herhangi bir İstanbul durağı)"),
    hatlar: str | None = Query(
        default=None,
        description="Kontrol edilecek hatlar",
    ),
) -> StopArrivalsResponse:
    """Bellekteki son çekilmiş konumlar üzerinden durağa yaklaşan otobüsleri ve tahmini dakikaları hesaplar."""
    _apply_no_cache(response)
    route_codes = list(PRIORITY_ROUTE_CODES)
    if hatlar:
        for part in hatlar.split(","):
            code = normalize_route_code(part)
            if code and code not in route_codes:
                route_codes.append(code)
    route_codes = route_codes[:12]

    await asyncio.to_thread(transit_store.ensure_loaded)
    if transit_store.get_stop_direction(durak_kodu) is None:
        raise HTTPException(
            status_code=404,
            detail=f"'{durak_kodu}' kodlu durak İETT kataloğunda bulunamadı.",
        )

    # Henüz hiç veri çekilmediyse tek seferlik yükle; aksi halde bellekteki son konumları kullan (ek SOAP isteği atma)
    missing = [c for c in route_codes if c not in _route_records]
    if missing and not _route_records:
        await _fetch_routes_on_demand(missing, force=False)

    buses_by_route = {
        c: _route_records[c] for c in route_codes if c in _route_records
    }
    hub, direction_info, approaching, passed = await asyncio.to_thread(
        transit_store.compute_stop_arrivals,
        durak_kodu,
        buses_by_route,
    )

    return StopArrivalsResponse(
        durakKodu=direction_info.durakKodu,
        durakAdi=direction_info.resmiAd,
        hubId=hub.id,
        hubAdi=hub.ad,
        yonEtiketi=direction_info.yonEtiketi,
        guncellemeZamani=_last_fetched_at or datetime.now(timezone.utc),
        yaklasanlar=approaching,
        gecenler=passed,
    )


if __name__ == "__main__":
    host = os.getenv("HOST", "0.0.0.0")
    port = int(os.getenv("PORT", "8000"))
    uvicorn.run("main:app", host=host, port=port)
