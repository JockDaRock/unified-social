import { useEffect, useState } from "react";

/** Parse "#/setup/x?discovery=1" into { path: "/setup/x", parts: ["setup","x"], query }. */
export function parseHash(hash = window.location.hash) {
  const raw = hash.replace(/^#/, "") || "/";
  const [p, q = ""] = raw.split("?");
  const path = p.startsWith("/") ? p : `/${p}`;
  return {
    path,
    parts: path.split("/").filter(Boolean),
    query: Object.fromEntries(new URLSearchParams(q)),
  };
}

export function useHashRoute() {
  const [route, setRoute] = useState(() => parseHash());
  useEffect(() => {
    const on = () => setRoute(parseHash());
    window.addEventListener("hashchange", on);
    return () => window.removeEventListener("hashchange", on);
  }, []);
  return route;
}

export const go = (path) => {
  window.location.hash = path;
};
