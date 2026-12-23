from dataclasses import dataclass
import json
import logging
import re
import threading
from typing import Any

import requests
import zeep
from lxml import etree
from zeep.exceptions import Fault, TransportError

try:
    from .schemas import BusLocation
    from .text_utils import normalize_route_code
except ImportError:
    from schemas import BusLocation
    from text_utils import normalize_route_code

logger = logging.getLogger(__name__)

IETT_WSDL_URL = "https://api.ibb.gov.tr/iett/FiloDurum/SeferGerceklesme.asmx?wsdl"
IETT_HAT_DURAK_WSDL_URL = (
    "https://api.ibb.gov.tr/iett/UlasimAnaVeri/HatDurakGuzergah.asmx?wsdl"
)
IETT_IBB_WSDL_URL = "https://api.ibb.gov.tr/iett/ibb/ibb.asmx?wsdl"

_WSDL_NAMESPACES = {
    "wsdl": "http://schemas.xmlsoap.org/wsdl/",
    "soap": "http://schemas.xmlsoap.org/wsdl/soap/",
    "soap12": "http://schemas.xmlsoap.org/wsdl/soap12/",
}

_POINT_RE = re.compile(r"POINT\s*\(\s*([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)\s*\)")


class IETTServiceError(Exception):
    """İETT SOAP servisiyle iletişimde oluşan üst servis hatası."""


class IETTRouteNotFoundError(Exception):
    """İETT servisi belirtilen hat kodunu geçersiz/bulunamadı olarak döndürdü."""


class IETTRateLimitError(IETTServiceError):
    """İETT API Gateway geçici hız sınırına (rate limit) ulaşıldı."""


@dataclass
class RawBusRecord:
    hat_kodu: str
    kapi_no: str
    enlem: float
    boylam: float
    yon: str
    son_konum_zamani: str
    guzergah_kodu: str
    yakin_durak_kodu: str

    def to_bus_location(self) -> BusLocation:
        return BusLocation(
            kapiNo=self.kapi_no,
            enlem=self.enlem,
            boylam=self.boylam,
            yon=self.yon,
            sonKonumZamani=self.son_konum_zamani,
        )


class SanitizingTransport(zeep.Transport):
    """İETT WSDL belgelerindeki tanımsız/eksik AuthHeader referanslarını temizler."""

    def load(self, url: str) -> bytes:
        content = super().load(url)
        if "wsdl" in url.lower():
            root = etree.fromstring(content)
            message_parts: dict[str, set[str]] = {}
            for msg in root.findall("wsdl:message", _WSDL_NAMESPACES):
                msg_name = msg.get("name") or ""
                parts = {
                    part.get("name") or ""
                    for part in msg.findall("wsdl:part", _WSDL_NAMESPACES)
                }
                message_parts[msg_name] = parts

            for header in root.xpath(
                ".//soap:header | .//soap12:header",
                namespaces=_WSDL_NAMESPACES,
            ):
                message_attr = header.get("message") or ""
                local_name = message_attr.split(":")[-1]
                part_name = header.get("part") or ""
                if (
                    local_name not in message_parts
                    or part_name not in message_parts[local_name]
                ):
                    parent = header.getparent()
                    if parent is not None:
                        parent.remove(header)
            return etree.tostring(root)
        return content


def _parse_float(value: Any) -> float | None:
    if value is None:
        return None
    if isinstance(value, (int, float)):
        return float(value)
    text = str(value).strip().replace(",", ".")
    if not text:
        return None
    try:
        return float(text)
    except ValueError:
        return None


def parse_wkt_point(wkt: str) -> tuple[float, float] | None:
    """WKT 'POINT (boylam enlem)' metnini (enlem, boylam) ikilisine çevirir."""
    if not wkt:
        return None
    match = _POINT_RE.search(wkt)
    if not match:
        return None
    lng = float(match.group(1))
    lat = float(match.group(2))
    return (lat, lng)


def _create_zeep_client(
    wsdl_url: str,
    connect_timeout: int = 15,
    operation_timeout: int = 30,
) -> zeep.Client:
    session = requests.Session()
    session.headers.update({"User-Agent": "iett-transit-backend/1.1"})
    transport = SanitizingTransport(
        session=session,
        timeout=connect_timeout,
        operation_timeout=operation_timeout,
    )
    settings = zeep.Settings(strict=False, xml_huge_tree=True)
    return zeep.Client(wsdl=wsdl_url, transport=transport, settings=settings)


class IETTSoapClient:
    """zeep tabanlı İETT canlı araç konumu SOAP istemcisi."""

    def __init__(
        self,
        wsdl_url: str = IETT_WSDL_URL,
        connect_timeout: int = 15,
        operation_timeout: int = 20,
    ) -> None:
        self.wsdl_url = wsdl_url
        self.connect_timeout = connect_timeout
        self.operation_timeout = operation_timeout
        self._client: zeep.Client | None = None
        self._init_lock = threading.Lock()

    @property
    def is_ready(self) -> bool:
        return self._client is not None

    def initialize(self) -> zeep.Client:
        if self._client is not None:
            return self._client

        with self._init_lock:
            if self._client is not None:
                return self._client

            logger.info("İETT SOAP istemcisi başlatılıyor: %s", self.wsdl_url)
            self._client = _create_zeep_client(
                self.wsdl_url,
                connect_timeout=self.connect_timeout,
                operation_timeout=self.operation_timeout,
            )
            logger.info("İETT SOAP istemcisi hazır.")
            return self._client

    def fetch_raw_buses_by_route(self, hat_kodu: str) -> list[RawBusRecord]:
        """Belirtilen hat kodu için canlı otobüs kayıtlarını (güzergah ve yakın durak dahil) çeker."""
        normalized_code = normalize_route_code(hat_kodu)
        try:
            client = self.initialize()
            raw_response = client.service.GetHatOtoKonum_json(HatKodu=normalized_code)
        except Fault as exc:
            message = str(exc)
            detail_xml = (
                etree.tostring(exc.detail, encoding="unicode")
                if getattr(exc, "detail", None) is not None
                else ""
            )
            if "Rate limit exceeded" in detail_xml:
                logger.warning("İETT hız sınırı aşıldı (%s): %s", normalized_code, message)
                raise IETTRateLimitError(
                    "İETT servisi geçici hız sınırına ulaştı, birazdan tekrar deneyin."
                ) from exc
            if "Error in Assertion Processing" in detail_xml or "Policy Falsified" in message:
                logger.warning("İBB/İETT sunucu iç hatası (%s): %s", normalized_code, detail_xml or message)
                raise IETTServiceError(
                    "İBB / İETT sunucuları şu an geçici iç hata veriyor; lütfen biraz sonra tekrar deneyin."
                ) from exc
            if "(400)" in message or "Bad Request" in message:
                raise IETTRouteNotFoundError(
                    f"'{normalized_code}' hat kodu için İETT servisinde kayıt bulunamadı."
                ) from exc
            logger.exception("İETT SOAP Fault hatası (%s)", normalized_code)
            raise IETTServiceError(f"İETT SOAP hatası: {message}") from exc
        except (TransportError, requests.RequestException) as exc:
            logger.exception("İETT bağlantı hatası (%s)", normalized_code)
            raise IETTServiceError(
                "İETT servisine bağlanılamadı veya zaman aşımına uğradı."
            ) from exc
        except Exception as exc:
            logger.exception("İETT beklenmeyen hata (%s)", normalized_code)
            raise IETTServiceError(f"İETT servisi işlenirken hata oluştu: {exc}") from exc

        if not raw_response:
            return []

        try:
            records = (
                json.loads(raw_response)
                if isinstance(raw_response, str)
                else raw_response
            )
        except json.JSONDecodeError as exc:
            logger.exception("İETT JSON ayrıştırma hatası (%s)", normalized_code)
            raise IETTServiceError(
                "İETT servisinden geçersiz JSON yanıtı alındı."
            ) from exc

        if not isinstance(records, list):
            return []

        buses: list[RawBusRecord] = []
        for item in records:
            if not isinstance(item, dict):
                continue

            enlem = _parse_float(item.get("enlem"))
            boylam = _parse_float(item.get("boylam"))
            if enlem is None or boylam is None:
                continue

            buses.append(
                RawBusRecord(
                    hat_kodu=normalize_route_code(str(item.get("hatkodu") or normalized_code)),
                    kapi_no=str(item.get("kapino") or "").strip(),
                    enlem=enlem,
                    boylam=boylam,
                    yon=str(item.get("yon") or "").strip(),
                    son_konum_zamani=str(item.get("son_konum_zamani") or "").strip(),
                    guzergah_kodu=str(item.get("guzergahkodu") or "").strip(),
                    yakin_durak_kodu=str(item.get("yakinDurakKodu") or "").strip(),
                )
            )

        return buses

    def fetch_buses_by_route(self, hat_kodu: str) -> list[BusLocation]:
        """Belirtilen hat kodu için sadeleştirilmiş otobüs konumlarını döndürür."""
        return [
            record.to_bus_location()
            for record in self.fetch_raw_buses_by_route(hat_kodu)
        ]

    def fetch_fleet_positions(self) -> dict[str, dict[str, Any]]:
        """Tek SOAP çağrısıyla (GetFiloAracKonum_json) tüm filonun anlık konumlarını çeker."""
        try:
            client = self.initialize()
            raw_response = client.service.GetFiloAracKonum_json()
        except Fault as exc:
            message = str(exc)
            detail_xml = (
                etree.tostring(exc.detail, encoding="unicode")
                if getattr(exc, "detail", None) is not None
                else ""
            )
            if "Rate limit exceeded" in detail_xml:
                raise IETTRateLimitError(
                    "İETT filo servisi geçici hız sınırına ulaştı."
                ) from exc
            if "Error in Assertion Processing" in detail_xml or "Policy Falsified" in message:
                raise IETTServiceError(
                    "İBB / İETT sunucuları şu an geçici iç hata veriyor; lütfen biraz sonra tekrar deneyin."
                ) from exc
            raise IETTServiceError(f"İETT filo SOAP hatası: {message}") from exc
        except (TransportError, requests.RequestException) as exc:
            raise IETTServiceError(
                "İETT filo servisine bağlanılamadı veya zaman aşımına uğradı."
            ) from exc

        if not raw_response:
            return {}

        records = (
            json.loads(raw_response)
            if isinstance(raw_response, str)
            else raw_response
        )
        if not isinstance(records, list):
            return {}

        fleet_map: dict[str, dict[str, Any]] = {}
        for item in records:
            if not isinstance(item, dict):
                continue
            kapi_no = str(item.get("KapiNo") or "").strip()
            if not kapi_no:
                continue
            enlem = _parse_float(item.get("Enlem"))
            boylam = _parse_float(item.get("Boylam"))
            if enlem is None or boylam is None:
                continue
            fleet_map[kapi_no] = {
                "enlem": enlem,
                "boylam": boylam,
                "saat": str(item.get("Saat") or "").strip(),
                "hiz": str(item.get("Hiz") or "").strip(),
            }
        return fleet_map


class IETTStaticSoapClient:
    """HatDurakGuzergah.asmx ve ibb.asmx servislerinden durak ve güzergah sırası çeker."""

    def __init__(self) -> None:
        self._hat_durak_client: zeep.Client | None = None
        self._ibb_client: zeep.Client | None = None
        self._lock = threading.Lock()

    def _get_hat_durak_client(self) -> zeep.Client:
        if self._hat_durak_client is None:
            with self._lock:
                if self._hat_durak_client is None:
                    self._hat_durak_client = _create_zeep_client(
                        IETT_HAT_DURAK_WSDL_URL,
                        connect_timeout=20,
                        operation_timeout=45,
                    )
        return self._hat_durak_client

    def _get_ibb_client(self) -> zeep.Client:
        if self._ibb_client is None:
            with self._lock:
                if self._ibb_client is None:
                    self._ibb_client = _create_zeep_client(
                        IETT_IBB_WSDL_URL,
                        connect_timeout=20,
                        operation_timeout=35,
                    )
        return self._ibb_client

    def fetch_all_stops(self) -> list[dict[str, Any]]:
        """HatDurakGuzergah.asmx -> GetDurak_json('') ile tüm durakları çeker."""
        client = self._get_hat_durak_client()
        raw = client.service.GetDurak_json(DurakKodu="")
        if not raw:
            return []
        records = json.loads(raw) if isinstance(raw, str) else raw
        stops: list[dict[str, Any]] = []
        for item in records:
            if not isinstance(item, dict):
                continue
            coords = parse_wkt_point(str(item.get("KOORDINAT") or ""))
            if not coords:
                continue
            lat, lng = coords
            stops.append(
                {
                    "durakKodu": str(item.get("SDURAKKODU") or "").strip(),
                    "durakAdi": str(item.get("SDURAKADI") or "").strip(),
                    "ilce": str(item.get("ILCEADI") or "").strip(),
                    "yon": str(item.get("SYON") or "").strip(),
                    "enlem": lat,
                    "boylam": lng,
                }
            )
        return stops

    def fetch_route_info(self, hat_kodu: str) -> dict[str, Any] | None:
        """HatDurakGuzergah.asmx -> GetHat_json(HatKodu) ile hat adını çeker."""
        normalized = normalize_route_code(hat_kodu)
        try:
            client = self._get_hat_durak_client()
            raw = client.service.GetHat_json(HatKodu=normalized)
            if not raw:
                return None
            records = json.loads(raw) if isinstance(raw, str) else raw
            if isinstance(records, list) and records:
                item = records[0]
                return {
                    "hatKodu": normalized,
                    "hatAdi": str(item.get("SHATADI") or normalized).strip(),
                }
        except Exception:
            logger.warning("GetHat_json alınamadı (%s)", normalized, exc_info=True)
        return None

    def fetch_route_stop_sequences(
        self, hat_kodu: str
    ) -> dict[str, dict[str, Any]]:
        """ibb.asmx -> DurakDetay_GYY_wYonAdi ile hattın gidiş/dönüş durak sırasını çeker."""
        normalized = normalize_route_code(hat_kodu)
        client = self._get_ibb_client()
        res = client.service.DurakDetay_GYY_wYonAdi(hat_kodu=normalized)
        if res is None or not hasattr(res, "findall"):
            return {}

        grouped: dict[str, dict[str, Any]] = {}
        for row in res.findall(".//Table"):
            data = {child.tag: (child.text or "").strip() for child in row}
            yon_kod = data.get("YON", "").upper()
            if not yon_kod:
                continue
            lat = _parse_float(data.get("YKOORDINATI"))
            lng = _parse_float(data.get("XKOORDINATI"))
            if lat is None or lng is None:
                continue
            try:
                sira = int(data.get("SIRANO", "0"))
            except ValueError:
                sira = 0

            entry = grouped.setdefault(
                yon_kod,
                {
                    "yonKod": yon_kod,
                    "yonAdi": data.get("YON_ADI", "").strip(),
                    "duraklar": [],
                },
            )
            if not entry["yonAdi"] and data.get("YON_ADI"):
                entry["yonAdi"] = data["YON_ADI"].strip()

            entry["duraklar"].append(
                {
                    "sira": sira,
                    "durakKodu": data.get("DURAKKODU", "").strip(),
                    "durakAdi": data.get("DURAKADI", "").strip(),
                    "enlem": lat,
                    "boylam": lng,
                    "ilce": data.get("ILCEADI", "").strip(),
                }
            )

        for entry in grouped.values():
            entry["duraklar"].sort(key=lambda d: d["sira"])
            if not entry["yonAdi"] and entry["duraklar"]:
                entry["yonAdi"] = entry["duraklar"][-1]["durakAdi"]

        return grouped
