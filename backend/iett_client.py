import json
import logging
import threading
from typing import Any

import requests
import zeep
from lxml import etree
from zeep.exceptions import Fault, TransportError

try:
    from .schemas import BusLocation
except ImportError:
    from schemas import BusLocation

logger = logging.getLogger(__name__)

IETT_WSDL_URL = "https://api.ibb.gov.tr/iett/FiloDurum/SeferGerceklesme.asmx?wsdl"

_WSDL_NAMESPACES = {
    "wsdl": "http://schemas.xmlsoap.org/wsdl/",
    "soap": "http://schemas.xmlsoap.org/wsdl/soap/",
    "soap12": "http://schemas.xmlsoap.org/wsdl/soap12/",
}


class IETTServiceError(Exception):
    """İETT SOAP servisiyle iletişimde oluşan üst servis hatası."""


class IETTRouteNotFoundError(Exception):
    """İETT servisi belirtilen hat kodunu geçersiz/bulunamadı olarak döndürdü."""


class SanitizingTransport(zeep.Transport):
    """İETT WSDL belgesindeki tanımsız AuthHeader referanslarını temizler.

    İETT'nin SeferGerceklesme.asmx WSDL dosyasında bazı operasyonların
    <soap:header> tanımları WSDL içinde bulunmayan AuthHeader mesajlarına
    işaret ettiği için standart zeep çözümleyicisi IndexError fırlatır.
    Bu transport yalnızca eksik mesajlara işaret eden header düğümlerini kaldırır.
    """

    def load(self, url: str) -> bytes:
        content = super().load(url)
        if "wsdl" in url.lower():
            root = etree.fromstring(content)
            defined_messages = {
                msg.get("name")
                for msg in root.findall("wsdl:message", _WSDL_NAMESPACES)
            }
            for header in root.xpath(
                ".//soap:header | .//soap12:header",
                namespaces=_WSDL_NAMESPACES,
            ):
                message_attr = header.get("message") or ""
                local_name = message_attr.split(":")[-1]
                if local_name not in defined_messages:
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

            session = requests.Session()
            session.headers.update({"User-Agent": "iett-transit-backend/1.0"})
            transport = SanitizingTransport(
                session=session,
                timeout=self.connect_timeout,
                operation_timeout=self.operation_timeout,
            )
            settings = zeep.Settings(strict=False, xml_huge_tree=True)
            logger.info("İETT SOAP istemcisi başlatılıyor: %s", self.wsdl_url)
            self._client = zeep.Client(
                wsdl=self.wsdl_url,
                transport=transport,
                settings=settings,
            )
            logger.info("İETT SOAP istemcisi hazır.")
            return self._client

    def fetch_buses_by_route(self, hat_kodu: str) -> list[BusLocation]:
        """Belirtilen hat kodu için canlı otobüs konumlarını İETT SOAP servisinden çeker."""
        normalized_code = hat_kodu.strip().upper()
        try:
            client = self.initialize()
            raw_response = client.service.GetHatOtoKonum_json(HatKodu=normalized_code)
        except Fault as exc:
            message = str(exc)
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
            records = json.loads(raw_response) if isinstance(raw_response, str) else raw_response
        except json.JSONDecodeError as exc:
            logger.exception("İETT JSON ayrıştırma hatası (%s)", normalized_code)
            raise IETTServiceError("İETT servisinden geçersiz JSON yanıtı alındı.") from exc

        if not isinstance(records, list):
            return []

        buses: list[BusLocation] = []
        for item in records:
            if not isinstance(item, dict):
                continue

            enlem = _parse_float(item.get("enlem"))
            boylam = _parse_float(item.get("boylam"))
            if enlem is None or boylam is None:
                continue

            buses.append(
                BusLocation(
                    kapiNo=str(item.get("kapino") or "").strip(),
                    enlem=enlem,
                    boylam=boylam,
                    yon=str(item.get("yon") or "").strip(),
                    sonKonumZamani=str(item.get("son_konum_zamani") or "").strip(),
                )
            )

        return buses
