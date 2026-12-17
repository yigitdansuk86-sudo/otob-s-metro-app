import asyncio
from contextlib import asynccontextmanager
from datetime import datetime, timezone
import logging
import os

from fastapi import FastAPI, HTTPException, Path, Response
from fastapi.middleware.cors import CORSMiddleware
import uvicorn

try:
    from .cache import InMemoryTTLCache
    from .iett_client import (
        IETTRouteNotFoundError,
        IETTServiceError,
        IETTSoapClient,
    )
    from .schemas import BusLocation, HealthResponse, RouteBusesResponse
except ImportError:
    from cache import InMemoryTTLCache
    from iett_client import (
        IETTRouteNotFoundError,
        IETTServiceError,
        IETTSoapClient,
    )
    from schemas import BusLocation, HealthResponse, RouteBusesResponse

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

CACHE_TTL_SECONDS = int(os.getenv("CACHE_TTL_SECONDS", "15"))


def _parse_allowed_origins(raw_value: str) -> list[str]:
    origins = [item.strip() for item in raw_value.split(",") if item.strip()]
    return origins or ["*"]


ALLOWED_ORIGINS = _parse_allowed_origins(os.getenv("ALLOWED_ORIGINS", "*"))

iett_client = IETTSoapClient()
bus_cache: InMemoryTTLCache[tuple[list[BusLocation], datetime]] = InMemoryTTLCache(
    ttl_seconds=CACHE_TTL_SECONDS
)


@asynccontextmanager
async def lifespan(_app: FastAPI):
    try:
        await asyncio.to_thread(iett_client.initialize)
    except Exception:
        logger.warning(
            "Başlangıçta İETT WSDL yüklenemedi; ilk istekte tekrar denenecek.",
            exc_info=True,
        )
    yield
    bus_cache.clear()


app = FastAPI(
    title="İETT Canlı Toplu Taşıma Ara Sunucusu",
    description="İETT SOAP servisinden canlı otobüs konumlarını çeken ve 15 saniye önbellekleyen FastAPI backend.",
    version="1.0.0",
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


@app.get("/", tags=["Sistem"])
async def root() -> dict[str, object]:
    """Kök adres için temel servis bilgisini döndürür."""
    return {
        "service": "iett-transit-backend",
        "status": "ok",
        "endpoints": {
            "health": "/health",
            "routeBuses": "/hat/{hat_kodu}/otobusler",
            "docs": "/docs",
        },
    }


@app.get("/health", response_model=HealthResponse, tags=["Sistem"])
async def health_check() -> HealthResponse:
    """Servisin çalışma durumunu ve önbellek istatistiklerini döndürür."""
    return HealthResponse(
        status="ok",
        service="iett-transit-backend",
        cacheTtlSeconds=CACHE_TTL_SECONDS,
        cachedRoutes=bus_cache.active_count(),
        soapClientReady=iett_client.is_ready,
        timestamp=datetime.now(timezone.utc),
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
        description="İETT hat kodu (ör. 15B, 500T, 34AS)",
    ),
) -> RouteBusesResponse:
    """Belirtilen hattaki aktif otobüslerin canlı konumlarını sadeleştirilmiş JSON olarak döndürür."""
    normalized_code = hat_kodu.strip().upper()
    if not normalized_code:
        raise HTTPException(status_code=400, detail="Geçerli bir hat kodu belirtilmelidir.")

    cached = bus_cache.get(normalized_code)
    if cached is not None:
        buses, fetched_at = cached.value
        response.headers["X-Cache"] = "HIT"
        return RouteBusesResponse(
            hatKodu=normalized_code,
            toplam=len(buses),
            onbellekten=True,
            guncellemeZamani=fetched_at,
            otobusler=buses,
        )

    async with bus_cache.lock_for(normalized_code):
        cached = bus_cache.get(normalized_code)
        if cached is not None:
            buses, fetched_at = cached.value
            response.headers["X-Cache"] = "HIT"
            return RouteBusesResponse(
                hatKodu=normalized_code,
                toplam=len(buses),
                onbellekten=True,
                guncellemeZamani=fetched_at,
                otobusler=buses,
            )

        try:
            buses = await asyncio.to_thread(
                iett_client.fetch_buses_by_route, normalized_code
            )
        except IETTRouteNotFoundError as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except IETTServiceError as exc:
            raise HTTPException(status_code=502, detail=str(exc)) from exc

        fetched_at = datetime.now(timezone.utc)
        bus_cache.set(normalized_code, (buses, fetched_at))
        response.headers["X-Cache"] = "MISS"
        return RouteBusesResponse(
            hatKodu=normalized_code,
            toplam=len(buses),
            onbellekten=False,
            guncellemeZamani=fetched_at,
            otobusler=buses,
        )


if __name__ == "__main__":
    host = os.getenv("HOST", "0.0.0.0")
    port = int(os.getenv("PORT", "8000"))
    uvicorn.run("main:app", host=host, port=port)
