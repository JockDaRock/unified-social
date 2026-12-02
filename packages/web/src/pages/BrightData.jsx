import { useState } from "react";
import { api } from "../api.js";
import { Icon, PIcon } from "../lib/icons.jsx";
import { useApp } from "../state/app.jsx";
import { useApi } from "../state/useApi.js";
import { Notice } from "../ui/common.jsx";

const PLATFORMS = [
  ["tiktok", "TikTok", "Trend posts by keyword, creator search and creator tracking."],
  ["reddit", "Reddit", "Trend posts by keyword (past week)."],
  ["linkedin", "LinkedIn", "Track public profiles’ posts by profile link."],
  ["facebook", "Facebook", "Track public Facebook Pages’ posts by Page link."],
];
const DATASETS = [
  ["tiktokPosts", "TikTok – Posts"],
  ["redditPosts", "Reddit – Posts"],
  ["linkedinPosts", "LinkedIn – Posts"],
  ["facebookPagePosts", "Facebook – Pages Posts by Profile URL"],
];
const LIMITS = [
  ["trendRecordsPerTerm", "Trend posts per term, per platform", 1, 100],
  ["creatorPosts", "Posts per creator refresh", 1, 100],
  ["maxRecordsPerRun", "Max records per run (hard limit)", 1, 1000],
  ["refreshHours", "Refresh at most every (hours)", 1, 720],
];
const usd = (n) => `$${(n ?? 0).toFixed(2)}`;

function Field({ label, icon, help, children }) {
  return (
    <div>
      <div className="flbl">{label}</div>
      <div className="fld">
        {icon && <Icon n={icon} />}
        {children}
      </div>
      {help && <div className="help">{help}</div>}
    </div>
  );
}

function Toggle({ checked, onChange, label, testid, disabled }) {
  return (
    <label className="switch">
      <input
        type="checkbox"
        checked={checked}
        disabled={disabled}
        onChange={(e) => onChange(e.target.checked)}
        data-testid={testid}
      />
      <span className="tr" />
      <span>{label}</span>
    </label>
  );
}

/** Settings form, shared by Settings → Bright Data and the Setup step. Owner only. */
export function BrightDataForm({ v, onSaved }) {
  const app = useApp();
  const [f, setF] = useState(() => ({
    apiKey: "",
    enabled: v.enabled,
    platforms: { ...v.platforms },
    datasets: Object.fromEntries(
      DATASETS.map(([k]) => [k, v.datasets[k] === v.defaultDatasets[k] ? "" : v.datasets[k]]),
    ),
    monthlyCapUsd: v.monthlyCapUsd,
    pricePerRecordUsd: v.pricePerRecordUsd,
    ...Object.fromEntries(LIMITS.map(([k]) => [k, v[k]])),
  }));
  const [test, setTest] = useState(null);
  const [adv, setAdv] = useState(false);
  const set = (k, val) => setF((x) => ({ ...x, [k]: val }));
  const hasKey = v.hasApiKey || Boolean(f.apiKey.trim());
  async function save(e) {
    e?.preventDefault();
    const body = {
      enabled: f.enabled,
      platforms: f.platforms,
      datasets: f.datasets,
      monthlyCapUsd: Number(f.monthlyCapUsd),
      pricePerRecordUsd: Number(f.pricePerRecordUsd),
      ...Object.fromEntries(LIMITS.map(([k]) => [k, Number(f[k])])),
    };
    if (f.apiKey.trim()) body.apiKey = f.apiKey.trim();
    try {
      await api("/settings/brightdata", { method: "PUT", body });
      app.toast("Bright Data settings saved", "ok");
      set("apiKey", "");
      onSaved();
      return true;
    } catch (err) {
      app.toast(err.message, "bad");
      return false;
    }
  }
  const togglePlatform = async (k, on) => {
    if (on && v.warnings[k]) {
      const ok = await app.confirm({
        title: `Allow ${PLATFORMS.find((p) => p[0] === k)[1]} through Bright Data?`,
        body: v.warnings[k],
        ok: "I understand, allow it",
      });
      if (!ok) return;
    }
    setF((x) => ({ ...x, platforms: { ...x.platforms, [k]: on } }));
  };
  const perTrend = f.trendRecordsPerTerm * f.pricePerRecordUsd;
  const perCreator = f.creatorPosts * f.pricePerRecordUsd;
  return (
    <form className="form" onSubmit={save} data-testid="bd-form">
      <Field
        label="API key"
        icon="key"
        help="Your own Bright Data API key (Control Panel → Account settings → API keys). Stored only in the encrypted local vault."
      >
        <input
          type="password"
          autoComplete="off"
          value={f.apiKey}
          onChange={(e) => set("apiKey", e.target.value)}
          placeholder={v.hasApiKey ? "•••••••• stored (leave blank to keep)" : "paste your API key"}
          data-testid="bd-key"
        />
      </Field>
      <div className="row">
        <button
          type="button"
          className="btn"
          disabled={!hasKey}
          data-testid="bd-test"
          onClick={async () => {
            setTest({ running: true });
            if (!f.apiKey.trim() || (await save()))
              setTest(
                await api("/settings/brightdata/test", { method: "POST" }).catch((e) => ({
                  ok: false,
                  message: e.message,
                })),
              );
            else setTest(null);
          }}
        >
          <Icon n="refresh" />
          Test connection
        </button>
        {v.hasApiKey && (
          <button
            type="button"
            className="btn"
            style={{ color: "#f87171" }}
            onClick={async () => {
              const ok = await app.confirm({
                title: "Remove the Bright Data key?",
                body: "This also turns Bright Data off. Data already collected stays.",
                ok: "Remove",
                danger: true,
              });
              if (!ok) return;
              await api("/settings/brightdata", {
                method: "PUT",
                body: { enabled: false, apiKey: null },
              }).catch((e) => app.toast(e.message, "bad"));
              onSaved();
            }}
          >
            Remove key
          </button>
        )}
      </div>
      {test?.running && <div className="faint">Testing…</div>}
      {test && !test.running && (
        <Notice kind={test.ok ? "ok" : "bad"} testid="bd-test-result">
          {test.ok
            ? `Connected to Bright Data in ${test.ms} ms. Testing starts no collection and costs nothing.`
            : `Test failed: ${test.message}`}
        </Notice>
      )}
      <Toggle
        checked={f.enabled}
        onChange={(on) => set("enabled", on)}
        disabled={!hasKey}
        label="Use Bright Data (billed by Bright Data per record)"
        testid="bd-enabled"
      />
      <div>
        <div className="flbl">Platforms (each one is off until you turn it on)</div>
        <div style={{ display: "flex", flexDirection: "column", gap: 10, marginTop: 6 }}>
          {PLATFORMS.map(([k, name, what]) => (
            <div key={k} className="row" style={{ alignItems: "flex-start", gap: 10 }}>
              <PIcon p={k} s={20} />
              <div className="grow">
                <b>{name}</b>
                <div className="faint" style={{ fontSize: 11.5 }}>
                  {what}
                </div>
                {v.warnings[k] && (k === "tiktok" || k === "linkedin") && (
                  <div style={{ fontSize: 11.5, color: "#fbbf24", marginTop: 2 }}>
                    <Icon n="alert" s={12} /> {v.warnings[k]}
                  </div>
                )}
              </div>
              <Toggle
                checked={Boolean(f.platforms[k])}
                onChange={(on) => togglePlatform(k, on)}
                label={f.platforms[k] ? "On" : "Off"}
                testid={`bd-platform-${k}`}
              />
            </div>
          ))}
        </div>
      </div>
      <div className="grid2" style={{ gridTemplateColumns: "1fr 1fr" }}>
        <Field
          label="Bright Data monthly spending cap (USD, estimated)"
          icon="target"
          help="New runs are blocked once month-to-date cost plus runs still collecting would pass this. Bright Data’s own billing is authoritative."
        >
          <input
            type="number"
            min="0"
            step="0.5"
            value={f.monthlyCapUsd}
            onChange={(e) => set("monthlyCapUsd", e.target.value)}
            data-testid="bd-cap"
          />
        </Field>
        <Field
          label="Price per record (USD)"
          icon="target"
          help="Pay-as-you-go list price is $0.0015 (= $1.50 / 1,000). Change it if your plan differs."
        >
          <input
            type="number"
            min="0"
            step="0.0001"
            value={f.pricePerRecordUsd}
            onChange={(e) => set("pricePerRecordUsd", e.target.value)}
          />
        </Field>
        {LIMITS.map(([k, label, min, max]) => (
          <Field key={k} label={label} icon={k === "refreshHours" ? "clock" : "list"}>
            <input
              type="number"
              min={min}
              max={max}
              value={f[k]}
              onChange={(e) => set(k, e.target.value)}
            />
          </Field>
        ))}
      </div>
      <div className="faint" style={{ fontSize: 11.5 }}>
        Estimate: ≈ ${perTrend.toFixed(3)} per trend term per platform, ≈ ${perCreator.toFixed(3)}{" "}
        per creator refresh. Error records (for example a deleted profile) are billed too.
      </div>
      <div>
        <button type="button" className="btn sm" onClick={() => setAdv(!adv)}>
          <Icon n="settings" s={13} />
          {adv ? "Hide dataset IDs" : "Dataset IDs (advanced)"}
        </button>
      </div>
      {adv && (
        <div className="grid2" style={{ gridTemplateColumns: "1fr 1fr" }}>
          {DATASETS.map(([k, label]) => (
            <Field
              key={k}
              label={label}
              icon="layers"
              help={`Default ${v.defaultDatasets[k]}. Find IDs in the Control Panel scraper library (Scrapers → the scraper → API request).`}
            >
              <input
                value={f.datasets[k]}
                placeholder={v.defaultDatasets[k]}
                onChange={(e) => set("datasets", { ...f.datasets, [k]: e.target.value.trim() })}
              />
            </Field>
          ))}
        </div>
      )}
      <div>
        <button type="submit" className="btn pri" data-testid="bd-save">
          <Icon n="check" />
          Save
        </button>
      </div>
    </form>
  );
}

/** Settings → Bright Data, also the optional Setup step (#/setup/brightdata). */
export function BrightDataSettings({ from = "settings" }) {
  const app = useApp();
  const [v, error, reload] = useApi("/settings/brightdata");
  if (error) return <Notice kind="bad">{error}</Notice>;
  if (!v) return <div className="faint">Loading…</div>;
  const anyPlatform = Object.values(v.platforms).some(Boolean);
  const steps = [
    [
      "Create a Bright Data account",
      <>
        At{" "}
        <a className="lnk" href="https://brightdata.com" target="_blank" rel="noreferrer">
          brightdata.com
        </a>
        . The free tier includes 5,000 credits a month without a card; after that it’s
        pay-as-you-go.
      </>,
      v.hasApiKey,
    ],
    [
      "Create an API key and paste it",
      <>
        <a
          className="lnk"
          href="https://brightdata.com/cp/setting/users"
          target="_blank"
          rel="noreferrer"
        >
          Account settings → API keys
        </a>
        . No zone is needed for these scrapers.
      </>,
      v.hasApiKey,
    ],
    ["Test the connection", "Lists your snapshots; starts no collection and costs nothing.", null],
    [
      "Turn it on and pick platforms",
      "Each platform is off until you turn it on. Then switch Bright Data on per topic or creator.",
      v.enabled && anyPlatform,
    ],
    ["Set your monthly cap", `Currently ${usd(v.monthlyCapUsd)} a month.`, v.monthlyCapUsd > 0],
  ];
  const pct = v.monthlyCapUsd
    ? Math.min(100, ((v.monthToDateUsd + v.reservedUsd) / v.monthlyCapUsd) * 100)
    : 0;
  return (
    <div className="page" data-testid="bd-settings">
      <div className="page-h">
        <a className="btn sm" href={from === "setup" ? "#/setup" : "#/settings"}>
          ← {from === "setup" ? "Setup" : "Settings"}
        </a>
        <h2>Bright Data</h2>
        {v.enabled ? <span className="pill ok">on</span> : <span className="pill">off</span>}
        <span className="faint" style={{ marginLeft: 6 }}>
          optional · paid public-web data for TikTok, Reddit, LinkedIn and Facebook
        </span>
      </div>
      <div className="grid2">
        <div className="card">
          <div className="card-h">
            <Icon n="plug" />
            <h3>Connection &amp; limits</h3>
          </div>
          <div className="pad">
            <BrightDataForm
              v={v}
              onSaved={() => {
                reload();
                app.refresh();
              }}
              key={JSON.stringify(v)}
            />
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="card" data-testid="bd-steps">
            <div className="card-h">
              <h3>Set it up</h3>
            </div>
            <div className="steps">
              {steps.map(([t, d, done], i) => (
                <div className={`step ${done ? "done" : ""}`} key={t}>
                  <span className="num">{done ? <Icon n="check" s={12} /> : i + 1}</span>
                  <div>
                    <b>{t}</b>
                    <span className="muted" style={{ fontSize: 12 }}>
                      {d}
                    </span>
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="card pad" data-testid="bd-usage">
            <div className="row" style={{ marginBottom: 8 }}>
              <Icon n="target" />
              <b>This month</b>
              <span className="faint" style={{ marginLeft: "auto", fontSize: 11.5 }}>
                {v.activeRuns} run{v.activeRuns === 1 ? "" : "s"} collecting
              </span>
            </div>
            <div className="score" style={{ marginBottom: 8 }}>
              <div className="bar" style={{ flex: 1 }}>
                <i style={{ width: `${pct}%` }} />
              </div>
              <b>{usd(v.monthToDateUsd)}</b>
            </div>
            <div className="muted" style={{ fontSize: 12 }}>
              {usd(v.monthToDateUsd)} spent (estimated) · {usd(v.reservedUsd)} reserved for runs
              still collecting · {usd(v.remainingUsd)} left of your {usd(v.monthlyCapUsd)} cap.
            </div>
          </div>
          <div className="card pad">
            <b>How it’s used</b>
            <ul className="list-plain" style={{ marginTop: 8 }}>
              <li>Only public data. No logins or cookies are used for any platform.</li>
              <li>
                Nothing runs until you turn Bright Data on for a topic or creator; each turn-on
                shows the cost first.
              </li>
              <li>
                Runs finish in the background (usually minutes) and refresh at most once every{" "}
                {v.refreshHours}h.
              </li>
              <li>
                Your agent (MCP) can see status and runs, but can’t turn Bright Data on or start
                runs you haven’t turned on.
              </li>
            </ul>
          </div>
        </div>
      </div>
    </div>
  );
}
