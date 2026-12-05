import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { getSessionSnapshot, subscribeToSession } from "../../../shared/auth/session";
import { cacheKey, currentEpoch, peek, store } from "../../../shared/api/readCache";
import { localThroughDate } from "../../analytics/utils/cashFlowPresentation";
import { homeApi } from "../api/homeApi";
import { isHomeResponse } from "../utils/homePresentation";

export function useHomeData() {
  const session = useSyncExternalStore(subscribeToSession, getSessionSnapshot);
  // A page already visited shows its cached data at once; the read below still runs.
  const [state, setState] = useState(() => {
    if (!session.signedIn) return null;
    const activityThroughDate = localThroughDate();
    const data = peek(cacheKey(session, "home", activityThroughDate));
    return data ? { session, activityThroughDate, loading: false, data, error: false } : null;
  });
  const latest = useRef(0);
  const activeController = useRef(null);

  const read = useCallback(async (readSession) => {
    if (!readSession?.signedIn || readSession !== getSessionSnapshot()) return { stale: true };

    activeController.current?.abort();
    const controller = new AbortController();
    activeController.current = controller;
    const requestId = ++latest.current;
    const activityThroughDate = localThroughDate();
    const current = () => requestId === latest.current
      && readSession === getSessionSnapshot()
      && !controller.signal.aborted;

    const key = cacheKey(readSession, "home", activityThroughDate);
    const epoch = currentEpoch();
    const cached = peek(key);
    setState({ session: readSession, activityThroughDate, loading: cached === undefined, data: cached ?? null, error: false });
    try {
      const response = await homeApi.getHome(activityThroughDate, controller.signal);
      if (!current()) return { stale: true };
      if (!isHomeResponse(response?.data)) throw new Error("Invalid Home response.");
      store(key, response.data, epoch, readSession);
      setState({ session: readSession, activityThroughDate, loading: false, data: response.data, error: false });
      return { stale: false, failed: false, data: response.data };
    } catch {
      if (!current()) return { stale: true };
      setState({ session: readSession, activityThroughDate, loading: false, data: null, error: true });
      return { stale: false, failed: true };
    } finally {
      if (activeController.current === controller) activeController.current = null;
    }
  }, []);

  useEffect(() => {
    if (!session.signedIn) {
      latest.current += 1;
      activeController.current?.abort();
      activeController.current = null;
      setState({ session, activityThroughDate: null, loading: false, data: null, error: false });
      return undefined;
    }

    void read(session);
    return () => {
      latest.current += 1;
      activeController.current?.abort();
      activeController.current = null;
    };
  }, [read, session]);

  const refresh = useCallback(() => read(session), [read, session]);
  const matches = state?.session === session;

  return {
    data: matches ? state.data : null,
    loading: matches ? state.loading : Boolean(session.signedIn),
    error: matches ? state.error : false,
    activityThroughDate: matches ? state.activityThroughDate : null,
    refresh,
  };
}
