export type CacheEntry<T> = { expiresAt: number; value: T };

/** The subset of chrome.storage.local used by the caches, so tests can pass an in-memory area. */
export type StorageArea = {
  get(keys: string | null): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(keys: string[]): Promise<void>;
};

function isEntry(value: unknown): value is CacheEntry<unknown> {
  return Boolean(value) && typeof value === "object" && typeof (value as { expiresAt?: unknown }).expiresAt === "number";
}

/**
 * Stores entries under `prefix` keys. Each write removes expired entries and then the
 * soonest-expiring ones so at most `maxEntries` remain.
 */
export function createStorageCache<T>(area: StorageArea, prefix: string, maxEntries: number, clock = Date.now) {
  return {
    async get(key: string): Promise<CacheEntry<T> | undefined> {
      const value = (await area.get(key))[key];
      return isEntry(value) ? value as CacheEntry<T> : undefined;
    },
    async set(key: string, entry: CacheEntry<T>): Promise<void> {
      const cached = Object.entries(await area.get(null)).filter(([name]) => name.startsWith(prefix) && name !== key);
      const now = clock();
      const expired = cached.filter(([, value]) => !isEntry(value) || value.expiresAt <= now).map(([name]) => name);
      const live = cached.filter(([name]) => !expired.includes(name))
        .sort((a, b) => (a[1] as CacheEntry<T>).expiresAt - (b[1] as CacheEntry<T>).expiresAt);
      const remove = [...expired, ...live.slice(0, Math.max(0, live.length - (maxEntries - 1))).map(([name]) => name)];
      if (remove.length) await area.remove(remove);
      await area.set({ [key]: entry });
    },
  };
}
