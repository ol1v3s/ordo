// In-memory cache of page reads (#366). It shows a page you already visited at
// once while the hook reads again in the background. Never persisted: memory only.
//
// Safety rules:
// - Every key starts with the sign-in id and generation, so one user's data is
//   never reachable from another sign-in.
// - A change of generation clears everything.
// - Every clearAll() bumps the epoch. A read remembers the epoch and the session
//   it started in; store() drops its result if either has changed (a write or a
//   sign-out happened while the read was in flight).
import { getSessionSnapshot, subscribeToSession } from "../auth/session";

export const CACHE_TTL_MS = 5 * 60 * 1000;
export const CACHE_MAX_ENTRIES = 30;

const entries = new Map();
let epoch = 0;
let watchedGeneration = null;
let unsubscribe = null;

// The cache must be cleared when the session changes even if no component is
// mounted, so it listens for the life of the page once first used.
function watchSession() {
  if (unsubscribe) return;
  watchedGeneration = getSessionSnapshot().generation;
  unsubscribe = subscribeToSession(() => {
    const { generation } = getSessionSnapshot();
    if (generation !== watchedGeneration) {
      watchedGeneration = generation;
      clearAll();
    }
  });
}

export function cacheKey(session, ...parts) {
  return JSON.stringify([session?.id ?? null, session?.generation ?? null, ...parts]);
}

export function currentEpoch() {
  return epoch;
}

export function clearAll() {
  epoch += 1;
  entries.clear();
}

export function peek(key, now = Date.now()) {
  watchSession();
  const entry = entries.get(key);
  if (!entry) return undefined;
  if (now - entry.at > CACHE_TTL_MS) {
    entries.delete(key);
    return undefined;
  }
  return entry.value;
}

export function store(key, value, epochAtStart, sessionAtStart, now = Date.now()) {
  watchSession();
  if (epochAtStart !== epoch) return false;
  const session = getSessionSnapshot();
  if (!sessionAtStart?.signedIn || sessionAtStart !== session) return false;
  entries.delete(key);
  entries.set(key, { value, at: now });
  while (entries.size > CACHE_MAX_ENTRIES) entries.delete(entries.keys().next().value);
  return true;
}
