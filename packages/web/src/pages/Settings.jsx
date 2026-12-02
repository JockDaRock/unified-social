import { useState } from "react";
import { api } from "../api.js";
import { Icon } from "../lib/icons.jsx";
import { tzLabel } from "../lib/format.js";
import { useApp } from "../state/app.jsx";
import { useApi } from "../state/useApi.js";
import { Notice } from "../ui/common.jsx";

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

function Switch({ checked, onChange, label, testid }) {
  return (
    <label className="switch">
      <input
        type="checkbox"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        data-testid={testid}
      />
      <span className="tr" />
      <span>{label}</span>
    </label>
  );
}

function GeneralForm({ s, onSaved }) {
  const app = useApp();
  const [f, setF] = useState({
    ownerName: s.ownerName ?? "",
    workspaceName: s.workspaceName ?? "",
    timezone: s.timezone,
    policy: s.missedPosts.policy,
    window: s.missedPosts.autoPublishWindowMinutes,
    cap: s.spendCaps?.x?.monthlyUsd ?? 0,
  });
  const set = (k, v) => setF((x) => ({ ...x, [k]: v }));
  let tzOk = true;
  try {
    tzLabel(f.timezone);
  } catch {
    tzOk = false;
  }
  return (
    <form
      className="form"
      onSubmit={async (e) => {
        e.preventDefault();
        try {
          await api("/settings", {
            method: "PATCH",
            body: {
              ownerName: f.ownerName.trim(),
              workspaceName: f.workspaceName.trim(),
              timezone: f.timezone,
              missedPosts: { policy: f.policy, autoPublishWindowMinutes: Number(f.window) },
              spendCaps: { x: { monthlyUsd: Number(f.cap) } },
            },
          });
          app.toast("Settings saved", "ok");
          onSaved();
        } catch (err) {
          app.toast(err.message, "bad");
        }
      }}
      data-testid="settings-form"
    >
      <div className="grid2" style={{ gridTemplateColumns: "1fr 1fr" }}>
        <Field label="Your name" icon="users" help="Shown on your avatar and in replies you send.">
          <input
            value={f.ownerName}
            maxLength={80}
            onChange={(e) => set("ownerName", e.target.value)}
            placeholder="e.g. Alex"
          />
        </Field>
        <Field
          label="Current workspace name"
          icon="sparkles"
          help="Renames the workspace you are in. Create, switch and delete workspaces on the Workspaces page."
        >
          <input
            value={f.workspaceName}
            maxLength={60}
            onChange={(e) => set("workspaceName", e.target.value)}
            placeholder="e.g. My brand"
          />
        </Field>
      </div>
      <Field
        label="Time zone"
        icon="clock"
        help={
          tzOk
            ? `Dates and times are shown in ${tzLabel(f.timezone)} (IANA name, e.g. America/Chicago).`
            : "Not a valid IANA time zone."
        }
      >
        <input value={f.timezone} onChange={(e) => set("timezone", e.target.value)} />
      </Field>
      <div className="grid2" style={{ gridTemplateColumns: "1fr 1fr" }}>
        <Field
          label="Missed posts"
          icon="pause"
          help="When the computer was off or asleep at the scheduled time."
        >
          <select value={f.policy} onChange={(e) => set("policy", e.target.value)}>
            <option value="hold">Hold for my review (default)</option>
            <option value="auto">Publish late if within the window</option>
          </select>
        </Field>
        <Field label="Auto-publish window (minutes late)" icon="clock">
          <input
            type="number"
            min="0"
            max="1440"
            value={f.window}
            onChange={(e) => set("window", e.target.value)}
            disabled={f.policy !== "auto"}
          />
        </Field>
      </div>
      <Field
        label="X monthly spending cap (USD, estimated)"
        icon="target"
        help="X API calls are blocked once the estimated month-to-date cost reaches this. X’s own billing is authoritative."
      >
        <input
          type="number"
          min="0"
          step="0.5"
          value={f.cap}
          onChange={(e) => set("cap", e.target.value)}
        />
      </Field>
      <div>
        <button type="submit" className="btn pri" disabled={!tzOk}>
          <Icon n="check" />
          Save settings
        </button>
      </div>
    </form>
  );
}

export function Settings() {
  const app = useApp();
  const [s, error, reload] = useApi("/settings");
  if (error) return <Notice kind="bad">{error}</Notice>;
  if (!s) return <div className="faint">Loading…</div>;
  const toggleDemo = async (on) => {
    if (on) {
      const ok = await app.confirm({
        title: "Show example data?",
        body: "Inbox, Analytics, Trends, Influencers and Publishing will show the mockup’s sample content (Northwind Coffee) instead of your data. Your real data is hidden, not changed, and nothing you do in example mode is sent to any platform.",
        ok: "Show example data",
      });
      if (!ok) return;
    }
    try {
      await app.setDemo(on);
      reload();
      app.toast(on ? "Example data on" : "Example data off; showing your real data", "ok");
    } catch (e) {
      app.toast(e.message, "bad");
    }
  };
  return (
    <div className="page" data-testid="settings">
      <div className="grid2">
        <div className="card">
          <div className="card-h">
            <Icon n="settings" />
            <h3>General</h3>
          </div>
          <div className="pad">
            <GeneralForm s={s} onSaved={() => (reload(), app.refresh())} key={JSON.stringify(s)} />
          </div>
        </div>
        <div style={{ display: "flex", flexDirection: "column", gap: 14 }}>
          <div className="card pad" data-testid="demo-card">
            <div className="row" style={{ marginBottom: 8 }}>
              <span className="badge-ex">● Example data</span>
              <b>Demo mode</b>
            </div>
            <div className="muted" style={{ fontSize: 12, marginBottom: 12 }}>
              Explore the app with the mockup’s sample brand. Example data is never mixed with your
              real data: while it’s on, every screen shows only example content and actions stay in
              this browser tab.
            </div>
            <Switch
              checked={Boolean(s.demoMode)}
              onChange={toggleDemo}
              label={s.demoMode ? "On" : "Off"}
              testid="demo-toggle"
            />
          </div>
          <a className="card pcard" href="#/settings/ai">
            <div className="row">
              <span className="spark">
                <Icon n="sparkles" s={18} />
              </span>
              <h4>AI assistant</h4>
              <span style={{ marginLeft: "auto" }}>
                {app.aiOn ? <span className="pill ok">on</span> : <span className="pill">off</span>}
              </span>
            </div>
            <div className="muted" style={{ fontSize: 12 }}>
              Optional. Bring your own provider key for suggested replies, ideas and summaries.
            </div>
            <span className="cta">Configure →</span>
          </a>
          <a className="card pcard" href="#/settings/brightdata" data-testid="bd-card">
            <div className="row">
              <Icon n="layers" s={18} />
              <h4>Bright Data</h4>
              <span style={{ marginLeft: "auto" }}>
                {s.integrations?.brightdata?.enabled ? (
                  <span className="pill ok">on</span>
                ) : (
                  <span className="pill">off</span>
                )}
              </span>
            </div>
            <div className="muted" style={{ fontSize: 12 }}>
              Optional, paid. Public TikTok, Reddit, LinkedIn and Facebook data for Trends and
              Influencers, with your own API key and a monthly cap.
            </div>
            <span className="cta">Configure →</span>
          </a>
          <div className="card pad">
            <div className="row" style={{ marginBottom: 6 }}>
              <Icon n="bot" />
              <b>Use your own agent (MCP)</b>
            </div>
            <div className="muted" style={{ fontSize: 12 }}>
              Run <code>unified-social mcp</code> and add it to your MCP client. Each workspace has
              its own agent key; agents can read the inbox and analytics and create drafts, while
              approving, scheduling and publishing stay with you.
            </div>
          </div>
          <a className="card pcard" href="#/setup">
            <div className="row">
              <Icon n="plug" s={18} />
              <h4>Platform connections</h4>
            </div>
            <span className="cta">Open Setup →</span>
          </a>
        </div>
      </div>
    </div>
  );
}

const PRESETS = {
  openai: {
    baseUrl: "https://api.openai.com/v1",
    hint: "Any OpenAI-compatible /chat/completions endpoint (OpenAI, xAI, OpenRouter, LM Studio…).",
  },
  anthropic: {
    baseUrl: "https://api.anthropic.com",
    hint: "Anthropic-compatible /v1/messages endpoint.",
  },
  ollama: { baseUrl: "http://127.0.0.1:11434", hint: "Local Ollama /api/chat. No key needed." },
};

function AiForm({ ai, onSaved }) {
  const app = useApp();
  const [form, setForm] = useState({
    enabled: ai.enabled,
    provider: ai.provider ?? "",
    baseUrl: ai.baseUrl ?? "",
    model: ai.model ?? "",
    apiKey: "",
  });
  const [test, setTest] = useState(null);
  const set = (k, v) => setForm((f) => ({ ...f, [k]: v }));
  async function save(e) {
    e?.preventDefault();
    const body = {
      enabled: form.enabled,
      provider: form.provider || null,
      baseUrl: form.baseUrl || null,
      model: form.model || null,
    };
    if (form.apiKey) body.apiKey = form.apiKey;
    try {
      await api("/settings/ai", { method: "PUT", body });
      app.toast("AI settings saved", "ok");
      set("apiKey", "");
      onSaved();
      return true;
    } catch (err) {
      app.toast(err.message, "bad");
      return false;
    }
  }
  return (
    <form className="form" onSubmit={save} data-testid="ai-form">
      <Switch
        checked={form.enabled}
        onChange={(v) => set("enabled", v)}
        label="Enable in-app AI (suggested replies, rewrites, ideas, summaries)"
        testid="ai-enabled"
      />
      <div className="grid2" style={{ gridTemplateColumns: "1fr 1fr" }}>
        <Field label="Provider style" icon="bot" help={PRESETS[form.provider]?.hint}>
          <select
            value={form.provider}
            onChange={(e) => {
              set("provider", e.target.value);
              if (!form.baseUrl && PRESETS[e.target.value])
                set("baseUrl", PRESETS[e.target.value].baseUrl);
            }}
          >
            <option value="">Choose…</option>
            {ai.styles.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Model" icon="sparkles">
          <input
            value={form.model}
            onChange={(e) => set("model", e.target.value)}
            placeholder="the model id your provider uses"
          />
        </Field>
      </div>
      <Field label="Base URL" icon="link">
        <input
          value={form.baseUrl}
          onChange={(e) => set("baseUrl", e.target.value)}
          placeholder="https://…"
        />
      </Field>
      <Field label="API key" icon="key" help="Stored only in the encrypted local vault.">
        <input
          type="password"
          autoComplete="off"
          value={form.apiKey}
          onChange={(e) => set("apiKey", e.target.value)}
          placeholder={
            ai.hasApiKey ? "•••••••• stored (leave blank to keep)" : "optional for local models"
          }
        />
      </Field>
      <div className="row">
        <button type="submit" className="btn pri">
          <Icon n="check" />
          Save
        </button>
        <button
          type="button"
          className="btn"
          onClick={async () => {
            setTest({ running: true });
            if (await save())
              setTest(
                await api("/ai/test", { method: "POST" }).catch((e) => ({
                  ok: false,
                  message: e.message,
                })),
              );
            else setTest(null);
          }}
        >
          <Icon n="refresh" />
          Save &amp; test
        </button>
        {ai.hasApiKey && (
          <button
            type="button"
            className="btn"
            style={{ color: "#f87171" }}
            onClick={async () => {
              const ok = await app.confirm({
                title: "Remove the AI key?",
                body: "This also turns in-app AI off.",
                ok: "Remove",
                danger: true,
              });
              if (!ok) return;
              await api("/settings/ai", {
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
        <Notice kind={test.ok ? "ok" : "bad"} testid="ai-test-result">
          {test.ok
            ? `Provider replied “${test.reply}” in ${test.ms} ms.`
            : `Test failed: ${test.message}`}
        </Notice>
      )}
    </form>
  );
}

export function AiSettings() {
  const app = useApp();
  const [ai, error, reload] = useApi("/settings/ai");
  if (error) return <Notice kind="bad">{error}</Notice>;
  if (!ai) return <div className="faint">Loading…</div>;
  return (
    <div className="page" data-testid="ai-settings">
      <div className="page-h">
        <a className="btn sm" href="#/settings">
          ← Settings
        </a>
        <h2>AI assistant</h2>
        {ai.enabled ? <span className="pill ok">on</span> : <span className="pill">off</span>}
      </div>
      <div className="grid2">
        <div className="card">
          <div className="card-h">
            <span className="spark">
              <Icon n="sparkles" />
            </span>
            <h3>Provider</h3>
          </div>
          <div className="pad">
            <AiForm
              ai={ai}
              onSaved={() => {
                reload();
                app.refresh();
              }}
              key={`${ai.provider}-${ai.model}-${ai.hasApiKey}-${ai.enabled}`}
            />
          </div>
        </div>
        <div className="card pad">
          <b>What AI does here</b>
          <ul className="list-plain" style={{ marginTop: 8 }}>
            <li>Suggests inbox replies in a tone you pick. You approve before anything is sent.</li>
            <li>Classifies inbox intent, sentiment and priority.</li>
            <li>Drafts post ideas into Publishing › AI Suggested.</li>
            <li>Adapts or rewrites a post per platform, and summarizes analytics.</li>
          </ul>
          <div className="ainote" style={{ marginTop: 12 }}>
            <Icon n="bot" />
            <span>
              Optional. With AI off everything still works, and you can drive drafts from your own
              agent over MCP instead. AI never approves, schedules or publishes.
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
