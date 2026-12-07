import { useCallback, useEffect, useState } from "react";
import { getSessionSnapshot } from "../../../shared/auth/session";
import { cacheKey, currentEpoch, peek, store } from "../../../shared/api/readCache";
import { expensesApi } from "../api/expensesApi";

//fetch/state

export function useExpenses() {
  const [expenses, setExpenses] = useState(() => peek(cacheKey(getSessionSnapshot(), "expenses")) ?? []);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);

  const refresh = useCallback(async function refresh() {
    const session = getSessionSnapshot();
    const key = cacheKey(session, "expenses");
    const epoch = currentEpoch();
    // With cached rows on screen, read again in the background without a spinner.
    setLoading(peek(key) === undefined);
    setError(null);
    try {
      const res = await expensesApi.getAll();
      if (!Array.isArray(res?.data)) throw new Error("Invalid expense list response.");
      store(key, res.data, epoch, session);
      setExpenses(res.data);
    } catch (requestError) {
      setExpenses([]);
      setError(requestError);
      throw requestError;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { refresh().catch(() => {}); }, [refresh]);

  // A successful write remains successful if the following list read fails.
  // Let the page explain that distinction without inviting a duplicate create.
  async function refreshAfterWrite() {
    try {
      await refresh();
      return { refreshFailed: false };
    } catch {
      return { refreshFailed: true };
    }
  }

  async function addExpense(payload) {
    await expensesApi.create(payload);
    return refreshAfterWrite();
  }

  async function updateExpense(id, payload) {
    await expensesApi.update(id, payload);
    return refreshAfterWrite();
  }

  async function deleteExpense(id) {
    await expensesApi.remove(id);
    return refreshAfterWrite();
  }

  return { expenses, loading, error, refresh, addExpense, updateExpense, deleteExpense };
}
