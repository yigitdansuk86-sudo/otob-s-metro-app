from datetime import datetime
from pydantic import BaseModel, Field


class HealthResponse(BaseModel):
    status: str = Field(..., examples=["ok"])
    service: str = Field(..., examples=["iett-transit-backend"])
    cacheTtlSeconds: int = Field(..., examples=[15])
    cachedRoutes: int = Field(..., examples=[0])
    soapClientReady: bool = Field(..., examples=[True])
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
