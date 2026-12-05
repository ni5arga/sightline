const RECENT_KEY = "sightline-recent";
const SAVED_KEY = "sightline-saved";

function read<T>(key: string, fallback: T): T {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(key);
    return raw ? (JSON.parse(raw) as T) : fallback;
  } catch {
    return fallback;
  }
}

function write(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {}
  window.dispatchEvent(new Event("sightline-storage"));
}

export function getRecent(): string[] {
  return read<string[]>(RECENT_KEY, []);
}

export function pushRecent(query: string) {
  const q = query.trim();
  if (!q) return;
  write(RECENT_KEY, [q, ...getRecent().filter((r) => r !== q)].slice(0, 8));
}

export function clearRecent() {
  write(RECENT_KEY, []);
}

export function getSaved(): string[] {
  return read<string[]>(SAVED_KEY, []);
}

export function toggleSaved(query: string): boolean {
  const saved = getSaved();
  const has = saved.includes(query);
  write(SAVED_KEY, has ? saved.filter((s) => s !== query) : [query, ...saved].slice(0, 30));
  return !has;
}
