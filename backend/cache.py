import asyncio
import time
from dataclasses import dataclass
from typing import Generic, TypeVar

T = TypeVar("T")


@dataclass
class CacheEntry(Generic[T]):
    value: T
    cached_at: float
    expires_at: float


class InMemoryTTLCache(Generic[T]):
    """Bellek içi TTL (süre bazlı) önbellek.

    - Aynı anahtar için eşzamanlı isteklerde tek üst servis çağrısı yapılmasını sağlar.
    - Üst servis geçici olarak hız sınırına (rate limit) takılırsa son geçerli veriyi
      (stale) güvenle döndürebilmek için kısa süre saklar.
    """

    def __init__(
        self,
        ttl_seconds: int = 15,
        max_stale_seconds: int = 300,
        max_entries: int = 1000,
    ) -> None:
        self.ttl_seconds = ttl_seconds
        self.max_stale_seconds = max_stale_seconds
        self.max_entries = max_entries
        self._store: dict[str, CacheEntry[T]] = {}
        self._locks: dict[str, asyncio.Lock] = {}

    def get(self, key: str) -> CacheEntry[T] | None:
        now = time.monotonic()
        entry = self._store.get(key)
        if entry is None:
            return None
        if now >= entry.expires_at:
            return None
        return entry

    def get_stale(self, key: str) -> CacheEntry[T] | None:
        now = time.monotonic()
        entry = self._store.get(key)
        if entry is None:
            return None
        if now - entry.cached_at > self.max_stale_seconds:
            self._store.pop(key, None)
            return None
        return entry

    def set(self, key: str, value: T, ttl_override: int | None = None) -> CacheEntry[T]:
        now = time.monotonic()
        if len(self._store) >= self.max_entries:
            self._prune_expired(now)
            if len(self._store) >= self.max_entries:
                oldest_key = min(self._store, key=lambda k: self._store[k].cached_at)
                self._store.pop(oldest_key, None)

        ttl = self.ttl_seconds if ttl_override is None else ttl_override
        entry = CacheEntry(
            value=value,
            cached_at=now,
            expires_at=now + ttl,
        )
        self._store[key] = entry
        return entry

    def lock_for(self, key: str) -> asyncio.Lock:
        lock = self._locks.get(key)
        if lock is None:
            lock = asyncio.Lock()
            self._locks[key] = lock
        return lock

    def active_count(self) -> int:
        now = time.monotonic()
        return sum(1 for v in self._store.values() if now < v.expires_at)

    def clear(self) -> None:
        self._store.clear()

    def _prune_expired(self, now: float) -> None:
        expired_keys = [
            k
            for k, v in self._store.items()
            if now - v.cached_at > self.max_stale_seconds
        ]
        for k in expired_keys:
            self._store.pop(k, None)
