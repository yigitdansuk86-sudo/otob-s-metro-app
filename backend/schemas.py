from datetime import datetime
from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    status: str = Field(..., examples=["ok"])
    service: str = Field(..., examples=["iett-transit-backend"])
    cacheTtlSeconds: int = Field(..., examples=[15])
    cachedRoutes: int = Field(..., examples=[0])
    soapClientReady: bool = Field(..., examples=[True])
    staticDataReady: bool = Field(default=False)
    priorityStopsCount: int = Field(default=0)
    totalStopsCount: int = Field(default=0)
    manualMode: bool = Field(default=True)
    soapCallCount: int = Field(default=0)
    lastFetchedAt: datetime | None = None
    timestamp: datetime


class BusLocation(BaseModel):
    kapiNo: str = Field(..., description="Aracın kapı numarası", examples=["C-287"])
    enlem: float = Field(..., description="Enlem (latitude)", examples=[41.03936])
    boylam: float = Field(..., description="Boylam (longitude)", examples=[29.04293])
    yon: str = Field(..., description="Aracın gittiği yön", examples=["KURAN KURSU"])
    sonKonumZamani: str = Field(
        ...,
        description="Son konum bilgisinin zaman damgası",
        examples=["2026-12-17 09:57:57"],
    )


class RouteBusesResponse(BaseModel):
    hatKodu: str = Field(..., examples=["15B"])
    toplam: int = Field(..., examples=[15])
    onbellekten: bool = Field(..., description="Yanıtın 15 saniyelik önbellekten gelip gelmediği")
    guncellemeZamani: datetime
    otobusler: list[BusLocation]


class LiveBusItem(BaseModel):
    hatKodu: str
    renk: str
    kapiNo: str
    enlem: float
    boylam: float
    yon: str
    sonKonumZamani: str
    saniyeOnce: int | None = None
    guncellemeMetni: str
    guzergahKodu: str = ""
    yakinDurakKodu: str = ""


class MultiRouteBusesResponse(BaseModel):
    hatlar: list[str]
    toplam: int
    guncellemeZamani: datetime
    otobusler: list[LiveBusItem]
    hatalar: dict[str, str] = Field(default_factory=dict)


class PriorityRouteInfo(BaseModel):
    hatKodu: str
    ad: str
    renk: str


class StopDirectionInfo(BaseModel):
    durakKodu: str
    resmiAd: str
    yonEtiketi: str
    yonHam: str
    ilce: str
    enlem: float
    boylam: float
    eslesenDurakKodlari: list[str] = Field(default_factory=list)


class PriorityStopHub(BaseModel):
    id: str
    ad: str
    kisaAd: str
    enlem: float
    boylam: float
    yonler: list[StopDirectionInfo]


class AppConfigResponse(BaseModel):
    oncelikliHatlar: list[PriorityRouteInfo]
    oncelikliDuraklar: list[PriorityStopHub]
    yenilemeSaniye: int = 15


class StopArrivalItem(BaseModel):
    hatKodu: str
    renk: str
    kapiNo: str
    yon: str
    tahminiDakika: int | None = None
    tahminiSureMetni: str
    kalanMesafeKm: float
    kalanMesafeMetni: str
    kalanDurakSayisi: int | None = None
    saniyeOnce: int | None = None
    guncellemeMetni: str
    duragiGecti: bool = False
    enlem: float
    boylam: float


class StopArrivalsResponse(BaseModel):
    durakKodu: str
    durakAdi: str
    hubId: str
    hubAdi: str
    yonEtiketi: str
    guncellemeZamani: datetime
    yaklasanlar: list[StopArrivalItem]
    gecenler: list[StopArrivalItem]


class StopSearchResult(BaseModel):
    durakKodu: str
    durakAdi: str
    ilce: str
    yon: str
    enlem: float
    boylam: float


class StopSearchResponse(BaseModel):
    sorgu: str
    toplam: int
    duraklar: list[StopSearchResult]
