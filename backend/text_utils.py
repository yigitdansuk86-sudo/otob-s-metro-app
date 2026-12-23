import re

_TR_UPPER_MAP = str.maketrans(
    {
        "ş": "Ş",
        "ç": "Ç",
        "ğ": "Ğ",
        "ö": "Ö",
        "ü": "Ü",
        "ı": "I",
        "i": "I",
    }
)

_TR_ASCII_MAP = str.maketrans(
    {
        "İ": "i",
        "I": "i",
        "ı": "i",
        "Ş": "s",
        "ş": "s",
        "Ğ": "g",
        "ğ": "g",
        "Ü": "u",
        "ü": "u",
        "Ö": "o",
        "ö": "o",
        "Ç": "c",
        "ç": "c",
    }
)


def normalize_route_code(code: str) -> str:
    """Hat kodunu Türkçe karakterleri (ör. 29ş -> 29Ş) koruyarak büyük harfe çevirir."""
    cleaned = (code or "").strip()
    if not cleaned:
        return ""
    return cleaned.translate(_TR_UPPER_MAP).upper()


def normalize_tr(text: str) -> str:
    """Türkçe karakter, büyük/küçük harf ve noktalama duyarsız karşılaştırma metni üretir."""
    if not text:
        return ""
    ascii_lower = text.translate(_TR_ASCII_MAP).lower()
    ascii_lower = ascii_lower.replace(".", "")
    ascii_lower = re.sub(r"[^a-z0-9]+", " ", ascii_lower)
    return " ".join(ascii_lower.split())
