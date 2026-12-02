import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { api, getWorkspaceId, setWorkspaceId } from "../api.js";
import { demoStore } from "./demo-store.js";

const AppCtx = createContext(null);
export const useApp = () => useContext(AppCtx);

const THEME_KEY = "unified-social.theme";

/**
 * App-wide state: workspaces (the current one is sent with every API call), settings (incl.
 * Example data mode), accounts, setup status, AI status, counts for the sidebar, toasts and the
 * confirm dialog. Everything except settings/AI/health belongs to the current workspace.
 */
export function AppProvider({ children }) {
  const [core, setCore] = useState({ loaded: false });
  const [toastMsg, setToastMsg] = useState(null);
  const [confirmState, setConfirmState] = useState(null);
  const [theme, setThemeState] = useState(() => localStorage.getItem(THEME_KEY) ?? "dark");
  const tRef = useRef();

  const refresh = useCallback(async () => {
    const safe = (p) => api(p).catch(() => null);
    // Workspaces first: a stale id in localStorage (workspace deleted elsewhere) falls back to the
    // first one before anything else is loaded.
    const got = await safe("/workspaces");
    const workspaces = Array.isArray(got) ? got : [];
    let wsId = getWorkspaceId();
    if (workspaces.length && !workspaces.some((w) => w.id === wsId)) {
      wsId = workspaces[0].id;
      setWorkspaceId(wsId);
    }
    return Promise.all([
      safe("/settings"),
      safe("/accounts"),
      safe("/setup/status"),
      safe("/ai/status"),
      safe("/health"),
      safe("/inbox?status=open&limit=500"),
      safe("/posts"),
      safe("/campaigns?status=all"),
      safe("/me"),
    ]).then(([settings, accounts, setup, ai, health, inbox, posts, campaigns, me]) =>
      setCore({
        loaded: true,
        workspaces,
        workspace: workspaces.find((w) => w.id === wsId) ?? null,
        settings,
        accounts: accounts ?? [],
        setup,
        ai,
        health,
        inbox: inbox ?? [],
        posts: posts ?? [],
        campaigns: Array.isArray(campaigns) ? campaigns : [],
        me,
      }),
    );
  }, []);

  useEffect(() => {
    refresh();
  }, [refresh]);
  useEffect(() => {
    document.documentElement.dataset.theme = theme;
    localStorage.setItem(THEME_KEY, theme);
  }, [theme]);

  const toast = useCallback((msg, kind = "info") => {
    setToastMsg({ msg, kind, at: Date.now() });
    clearTimeout(tRef.current);
    tRef.current = setTimeout(() => setToastMsg(null), 2600);
  }, []);

  /** Promise-based confirm dialog (replaces window.confirm, matches the design). */
  const confirm = useCallback(
    (opts) => new Promise((resolve) => setConfirmState({ ...opts, resolve })),
    [],
  );

  const setDemo = useCallback(
    async (on) => {
      await api("/settings", { method: "PATCH", body: { demoMode: on } });
      demoStore.reset();
      await refresh();
    },
    [refresh],
  );

  /** Switch the whole UI to another workspace (example data restarts from scratch). */
  const switchWorkspace = useCallback(
    async (id) => {
      setWorkspaceId(id);
      demoStore.reset();
      await refresh();
    },
    [refresh],
  );

  const value = useMemo(() => {
    const demo = Boolean(core.settings?.demoMode);
    // What the current user may do in this workspace (server-enforced; the UI only hides or
    // disables what they can't). Without /me (older server) behave like the owner.
    // A signed-in person with no workspace has no role and no capabilities.
    const noWorkspace = Boolean(core.me?.user && !core.me.role);
    const caps = core.me?.capabilities
      ? new Set(core.me.capabilities)
      : noWorkspace
        ? new Set()
        : null;
    const role = noWorkspace ? null : (core.me?.role ?? "owner");
    const can = (cap) =>
      cap === "owner" ? role === "owner" && !core.me?.token : caps ? caps.has(cap) : true;
    return {
      ...core,
      role,
      roleLabel: core.me?.roleLabel ?? (noWorkspace ? "No role" : "Owner"),
      noWorkspace,
      can,
      readOnly: !can("posts.create") && !can("campaigns.edit"),
      demo,
      tz: core.settings?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      aiOn: Boolean(core.ai?.enabled),
      liveAccounts: (core.accounts ?? []).filter((a) => a.status !== "disconnected"),
      refresh,
      toast,
      confirm,
      setDemo,
      switchWorkspace,
      workspaces: core.workspaces ?? [],
      theme,
      toggleTheme: () => setThemeState((t) => (t === "dark" ? "light" : "dark")),
      toastMsg,
      confirmState,
      closeConfirm: (v) => {
        confirmState?.resolve(v);
        setConfirmState(null);
      },
    };
  }, [core, refresh, toast, confirm, setDemo, switchWorkspace, theme, toastMsg, confirmState]);
  return <AppCtx.Provider value={value}>{children}</AppCtx.Provider>;
}
