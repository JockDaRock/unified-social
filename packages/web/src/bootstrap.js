async function loadRuntimeConfig() {
  const url = `${import.meta.env.BASE_URL}config.json`;
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) throw new Error(`Can't load frontend configuration (HTTP ${response.status})`);
  const config = await response.json();
  if (!config || typeof config !== "object" || Array.isArray(config))
    throw new Error("Frontend configuration must be a JSON object");
  globalThis.__UNIFIED_SOCIAL_CONFIG__ = config;
}

try {
  await loadRuntimeConfig();
  await import("./main.jsx");
} catch (error) {
  console.error(error);
  document.getElementById("root").textContent =
    "Unified Social could not load its deployment configuration. Refresh or contact the administrator.";
}
