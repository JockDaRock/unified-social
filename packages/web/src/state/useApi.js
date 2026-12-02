import { useCallback, useEffect, useState } from "react";
import { api } from "../api.js";

/** Load a GET endpoint; returns [data, error, reload]. Pass null to skip. */
export function useApi(path) {
  const [state, setState] = useState({ path: null, data: null, error: null });
  const load = useCallback(() => {
    if (!path) return Promise.resolve();
    return api(path)
      .then((data) => setState({ path, data, error: null }))
      .catch((e) => setState({ path, data: null, error: e.message }));
  }, [path]);
  useEffect(() => {
    load();
  }, [load]);
  const fresh = state.path === path;
  return [fresh ? state.data : null, fresh ? state.error : null, load];
}
