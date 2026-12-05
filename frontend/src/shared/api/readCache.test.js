import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { clearSession, establishSession, getSessionSnapshot } from "../auth/session";
import { CACHE_MAX_ENTRIES, CACHE_TTL_MS, cacheKey, clearAll, currentEpoch, peek, store } from "./readCache";

function signIn(email = "a@example.invalid") {
  establishSession("token", email);
  return getSessionSnapshot();
}

describe("readCache", () => {
  beforeEach(() => { clearSession(); localStorage.clear(); clearAll(); });
  afterEach(() => { clearSession(); clearAll(); });

  it("keys include the session id and generation", () => {
    const a = signIn();
    const keyA = cacheKey(a, "home");
    clearSession();
    const b = signIn("b@example.invalid");
    expect(cacheKey(b, "home")).not.toBe(keyA);
    expect(keyA).toContain(a.id);
    expect(keyA).toContain(`${a.generation}`);
  });

  it("stores and returns a value", () => {
    const s = signIn();
    const key = cacheKey(s, "x");
    expect(store(key, { n: 1 }, currentEpoch(), s)).toBe(true);
    expect(peek(key)).toEqual({ n: 1 });
  });

  it("clears everything when the generation changes", () => {
    const s = signIn();
    const key = cacheKey(s, "x");
    store(key, 1, currentEpoch(), s);
    signIn("b@example.invalid");
    expect(peek(key)).toBeUndefined();
  });

  it("clears on sign-out", () => {
    const s = signIn();
    const key = cacheKey(s, "x");
    store(key, 1, currentEpoch(), s);
    clearSession();
    expect(peek(key)).toBeUndefined();
  });

  it("drops a late store after an epoch bump", () => {
    const s = signIn();
    const key = cacheKey(s, "x");
    const started = currentEpoch();
    clearAll();
    expect(store(key, 1, started, s)).toBe(false);
    expect(peek(key)).toBeUndefined();
  });

  it("drops a store from another session", () => {
    const old = signIn();
    const key = cacheKey(old, "x");
    const started = currentEpoch();
    signIn("b@example.invalid");
    expect(store(key, 1, started, old)).toBe(false);
    expect(store(key, 1, currentEpoch(), old)).toBe(false);
  });

  it("does not store without a signed-in session", () => {
    expect(store("k", 1, currentEpoch(), getSessionSnapshot())).toBe(false);
  });

  it("expires entries after five minutes", () => {
    const s = signIn();
    const key = cacheKey(s, "x");
    const t0 = 1_000_000;
    store(key, 1, currentEpoch(), s, t0);
    expect(peek(key, t0 + CACHE_TTL_MS)).toBe(1);
    expect(peek(key, t0 + CACHE_TTL_MS + 1)).toBeUndefined();
  });

  it("keeps at most 30 entries, dropping the oldest", () => {
    const s = signIn();
    for (let i = 0; i < CACHE_MAX_ENTRIES + 5; i += 1) store(cacheKey(s, i), i, currentEpoch(), s);
    expect(peek(cacheKey(s, 0))).toBeUndefined();
    expect(peek(cacheKey(s, 4))).toBeUndefined();
    expect(peek(cacheKey(s, 5))).toBe(5);
    expect(peek(cacheKey(s, CACHE_MAX_ENTRIES + 4))).toBe(CACHE_MAX_ENTRIES + 4);
  });
});
