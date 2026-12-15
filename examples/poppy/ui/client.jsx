import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import logo from "@/assets/openbot-logo.png";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import "./style.css";

const tasks = [
  ["Compare stock", "Check Series A100 stock using the available channels."],
  ["Reservation", "Get my reservation via the API."],
  ["Browser", "Open the product page in a browser."],
];
const journey = "journey.sonsofanton.com";
const domains = [
  "journey",
  "mcp-open",
  "api-open",
  "mcp-closed",
  "api-closed",
  "mcp-mixed",
  "api-mixed",
  "web",
  "web-login",
];
function Result({ data }) {
  const link = ["handoff", "sign-in"].includes(data.outcome);
  return (
    <section className="mt-7 border-t border-border pt-6" aria-live="polite">
      <div className="flex items-center gap-2 text-xs text-muted-foreground">
        <span
          className={
            data.outcome === "stock" || data.outcome === "browser"
              ? "size-2 rounded-full bg-success"
              : "size-2 rounded-full bg-warning"
          }
        />
        {
          {
            stock: "Stock checked",
            browser: "Product page opened",
            handoff: "Browser handoff",
            "sign-in": "Sign-in required",
            incomplete: "Incomplete",
          }[data.outcome]
        }
        <span>·</span>
        {data.selected.join(" → ") || "Discovery"}
      </div>
      <h2 className="mt-2 text-xl font-semibold leading-snug tracking-tight">
        {data.message}
      </h2>
      {data.results.map((x) => (
        <div key={x.route} className="mt-2 flex justify-between text-sm">
          <span>{x.route}</span>
          <span>{x.stock} in stock</span>
        </div>
      ))}
      {link && data.mode === "public" && (
        <a
          className="mt-3 inline-block text-sm underline"
          target="_blank"
          rel="noreferrer"
          href={
            "https://" +
            data.domain +
            (data.outcome === "handoff"
              ? "/about"
              : data.domain === journey
                ? "/account"
                : "/")
          }
        >
          Open company website ↗
        </a>
      )}
      {link && (
        <p className="mt-2 text-xs text-muted-foreground">
          No OAuth exchange or browser session join was performed.
        </p>
      )}
      {data.replay && (
        <a
          className="mt-3 block text-sm underline"
          target="_blank"
          rel="noreferrer"
          href={`https://${data.domain}/replay#${data.replay}`}
        >
          View matching SOA replay ↗
        </a>
      )}
      {data.verified && (
        <p className="mt-3 text-sm text-success">
          One verified guest session ·{" "}
          {data.steps.filter((x) => x.verified).length} signed requests
        </p>
      )}
    </section>
  );
}
function Trace({ data, busy }) {
  return (
    <aside className="min-w-0 rounded-xl border border-border bg-card px-5 py-5">
      <div className="flex items-center justify-between">
        <h2 className="font-semibold">Request trace</h2>
        <span className="text-xs text-muted-foreground">
          {data?.version ? `PAP ${data.version}` : ""}
        </span>
      </div>
      {!data ? (
        <div className="my-12 text-center text-sm text-muted-foreground">
          <div
            className="mx-auto mb-4 flex size-10 items-center justify-center rounded-full bg-muted font-mono text-lg"
            aria-hidden="true"
          >
            ⇄
          </div>
          {busy
            ? "Checking the company and its tools…"
            : "Run a task to see the requests."}
        </div>
      ) : (
        <>
          <p className="mt-3 break-all font-mono text-xs">{data.domain}</p>
          <p className="mt-1 text-xs text-muted-foreground">
            {data.mode === "local"
              ? "Local lab · signed guest"
              : data.signed
                ? "Public sandbox · signed guest"
                : "Public sandbox · unsigned requests"}
          </p>
          <p className="mt-4 text-sm">
            {data.capabilities.join(" · ") || "No supported capabilities found"}
          </p>
          {data.signIn?.length > 0 && (
            <p className="mt-1 text-xs text-muted-foreground">
              Sign-in offered · {data.signIn.join(" / ")}
            </p>
          )}
          <ol className="mt-4 border-t border-border">
            {data.steps.map((step, i) => (
              <li
                key={step.action + String(i)}
                className="grid grid-cols-[1fr_auto_auto] items-center gap-3 border-b border-border py-3 font-mono text-xs"
              >
                <div className="min-w-0 break-all">
                  {step.channel ? `${step.method} ` : ""}
                  {step.action}
                  {step.signed && (
                    <span className="ml-1 text-muted-foreground">signed</span>
                  )}
                  {step.verified && (
                    <span
                      className="ml-1 text-success"
                      title="Signature verified"
                    >
                      ✓
                    </span>
                  )}
                  {step.challenge && (
                    <p className="font-sans text-warning">
                      Sign-in requested by tool
                    </p>
                  )}
                </div>
                <span className="text-muted-foreground">{step.ms} ms</span>
                <span
                  className={
                    step.status >= 400 || step.challenge
                      ? "text-warning"
                      : "text-success"
                  }
                >
                  {step.status}
                </span>
              </li>
            ))}
          </ol>
          <p className="mt-4 text-xs leading-relaxed text-muted-foreground">
            {data.mode === "public"
              ? data.signed
                ? data.correlated
                  ? "One new SOA session matches this request sequence. Public client IDs are masked."
                  : "Signed requests sent. No unique match confirmed in the SOA feed."
                : "HTTP status and duration from this run. No signed replay."
              : "✓ SOA verified the signature. Discovery requests are unsigned."}
          </p>
        </>
      )}
    </aside>
  );
}
const permissions = [
  [
    "sandbox:read",
    "Read reservations",
    "Access a fictional pickup reservation through MCP or HTTP.",
  ],
  [
    "poppy:browser-sign-in",
    "Sign in the agent’s browser",
    "Open the account view in OpenBot’s isolated browser.",
  ],
];

function AccountAccess() {
  const [requested, setRequested] = useState(["sandbox:read"]);
  const [granted, setGranted] = useState([]);
  const [grantTrace, setGrantTrace] = useState([]);
  const [pending, setPending] = useState(false);
  const [result, setResult] = useState(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const url = new URL(window.location.href);
    const message = {
      connected: "Consent returned from Sons of Anton.",
      declined: "Consent declined. The connection remains signed out.",
      expired: "This sign-in request expired or belongs to another browser.",
      failed: "Sons of Anton could not complete sign-in.",
    }[url.searchParams.get("access")];
    if (message) {
      setNotice(message);
      url.searchParams.delete("access");
      window.history.replaceState(null, "", url);
    }
    fetch("/access/status")
      .then((response) => {
        if (!response.ok) throw Error();
        return response.json();
      })
      .then((body) => {
        setGranted(body.scopes);
        setGrantTrace(body.trace);
      })
      .catch(() => setError("Could not check the connection."));
  }, []);
  async function send(path, body) {
    setPending(true);
    setResult(null);
    setNotice("");
    setError("");
    try {
      const response = await fetch("/access/" + path, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
      const payload = await response.json();
      if (!response.ok) {
        setError(payload.error || "Could not complete the request.");
        if (payload.trace?.length) setResult({ trace: payload.trace });
        return;
      }
      if (path === "start") {
        window.location.assign(payload.url);
      } else if (path === "disconnect") {
        setGranted([]);
        setGrantTrace([]);
        setNotice(
          payload.revoked
            ? "Access revoked at Sons of Anton."
            : "The connection has ended.",
        );
      } else {
        setResult(payload);
      }
    } catch {
      setError("Could not reach OpenBot.");
    } finally {
      setPending(false);
    }
  }
  return (
    <section
      className="border-t border-border pt-6"
      aria-labelledby="account-heading"
    >
      <h2 id="account-heading" className="text-lg font-semibold">
        Account access
      </h2>
      <p className="mt-1 text-sm leading-6 text-muted-foreground">
        Connect a Sons of Anton demo account to try scoped access. You approve
        permissions on the company’s site.
      </p>
      {granted.length ? (
        <>
          <p className="mt-4 text-sm font-medium text-success">
            Connected to Sons of Anton
          </p>
          <ul className="mt-2 divide-y divide-border rounded-lg border border-border bg-card">
            {permissions.map(([scope, name]) => (
              <li
                key={scope}
                className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm"
              >
                <span>{name}</span>
                <span className="font-mono text-xs text-muted-foreground">
                  {granted.includes(scope) ? "Granted" : "Not granted"}
                </span>
              </li>
            ))}
          </ul>
          {grantTrace.length > 0 && (
            <details className="mt-3 text-xs text-muted-foreground">
              <summary className="cursor-pointer font-medium">
                Sign-in trace
              </summary>
              <ol className="mt-2 space-y-1 font-mono">
                {grantTrace.map((step, index) => (
                  <li key={index}>
                    {step.action} · {step.status}
                  </li>
                ))}
              </ol>
            </details>
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => send("check", { route: "api" })}
            >
              Read via HTTP
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => send("check", { route: "mcp" })}
            >
              Read via MCP
            </Button>
            <Button
              type="button"
              size="sm"
              variant="outline"
              disabled={pending}
              onClick={() => send("check", { route: "browser" })}
            >
              Open signed-in browser
            </Button>
            <Button
              type="button"
              size="sm"
              variant="ghost"
              disabled={pending}
              onClick={() => send("disconnect", {})}
            >
              Disconnect
            </Button>
          </div>
        </>
      ) : (
        <fieldset className="mt-4 space-y-3" disabled={pending}>
          <legend className="text-sm font-medium">Request permissions</legend>
          {permissions.map(([scope, name, description]) => (
            <label
              className="flex items-start gap-2.5 rounded-lg border border-border bg-card px-3 py-2 text-sm"
              key={scope}
            >
              <input
                type="checkbox"
                className="mt-1 size-4 accent-primary"
                checked={requested.includes(scope)}
                onChange={(event) =>
                  setRequested(
                    event.target.checked
                      ? [...requested, scope]
                      : requested.filter((value) => value !== scope),
                  )
                }
              />
              <span>
                <span className="font-medium">{name}</span>
                <span className="block text-xs text-muted-foreground">
                  {description}
                </span>
              </span>
            </label>
          ))}
          <Button
            type="button"
            disabled={!requested.length || pending}
            onClick={() => send("start", { scopes: requested })}
          >
            Connect Sons of Anton ↗
          </Button>
        </fieldset>
      )}
      <div aria-live="polite" className="text-sm">
        {notice && <p className="mt-3 text-muted-foreground">{notice}</p>}
        {error && (
          <p role="alert" className="mt-3 text-destructive">
            {error}
          </p>
        )}
        {pending && (
          <p className="mt-3 text-muted-foreground">
            Waiting for Sons of Anton…
          </p>
        )}
        {result?.result && (
          <p className="mt-3 font-medium text-success">
            {result.route === "browser"
              ? "The joined browser read the account reservation."
              : `Reservation read via ${result.route === "mcp" ? "MCP" : "HTTP"} · ${result.result.model} · Pickup ${result.result.pickup}`}
          </p>
        )}
        {result?.trace?.length > 0 && (
          <ol
            className="mt-3 divide-y divide-border rounded-lg border border-border bg-card font-mono text-xs"
            aria-label="Access request trace"
          >
            {result.trace.map((step, i) => (
              <li
                key={i}
                className="flex flex-wrap justify-between gap-2 px-3 py-2"
              >
                <span>{step.action}</span>
                <span className="text-muted-foreground">
                  {step.authorized ? "OAuth + " : ""}
                  {step.signed ? "Poppy · " : ""}
                  {step.status}
                </span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </section>
  );
}

function App() {
  const [hosted, setHosted] = useState(false),
    [local, setLocal] = useState(false),
    [mode, setMode] = useState("public"),
    [domain, setDomain] = useState(journey),
    [task, setTask] = useState(tasks[0][1]),
    [busy, setBusy] = useState(false),
    [data, setData] = useState(null),
    [error, setError] = useState("");
  useEffect(() => {
    fetch("/config")
      .then((r) => r.json())
      .then((x) => {
        setLocal(x.local);
        setHosted(x.hosted);
      })
      .catch(() => setError("Cannot reach the local connector."));
  }, []);
  function reset() {
    setData(null);
    setError("");
  }
  async function run(e) {
    e.preventDefault();
    reset();
    setBusy(true);
    try {
      const r = await fetch("/run", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ domain, task, mode }),
      });
      const body = await r.json();
      if (!r.ok) setError(body.error || "Could not run this task.");
      else setData(body);
    } catch {
      setError("Cannot reach the local connector.");
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="min-h-screen bg-background text-foreground">
      <header className="flex items-center gap-3 border-b border-border bg-card px-5 py-4 sm:px-9">
        <img width="28" height="28" alt="" src={logo} />
        <strong>OpenBot</strong>
        <span className="text-muted-foreground">/</span>
        <span className="text-sm">PAP lab</span>
        <span className="ml-auto text-xs text-muted-foreground">
          {hosted ? "Hosted client" : "Local client"}
        </span>
      </header>
      <div className="mx-auto grid max-w-6xl items-start gap-10 px-5 py-10 md:grid-cols-[1.2fr_1fr] md:gap-16 md:px-10 md:py-16">
        <section className="min-w-0">
          <h1 className="text-3xl font-semibold tracking-tight">
            What should OpenBot check?
          </h1>
          <p className="mt-2 text-sm leading-6 text-muted-foreground">
            Try a read-only task on Sons of Anton’s fictional GPU store. The
            client chooses a route from the task and the site’s PAP metadata.
          </p>
          <form onSubmit={run}>
            <fieldset
              disabled={busy}
              className="mt-7 flex min-w-0 flex-col gap-5"
            >
              <div className="flex w-fit rounded-lg bg-muted p-1">
                {(hosted ? ["public"] : ["public", "local"]).map((value) => (
                  <Button
                    key={value}
                    type="button"
                    size="sm"
                    variant={mode === value ? "outline" : "ghost"}
                    disabled={value === "local" && !local}
                    aria-pressed={mode === value}
                    onClick={() => {
                      reset();
                      setMode(value);
                      if (value === "local") setDomain(journey);
                    }}
                  >
                    {value === "local" ? "Signed local lab" : "Public sandbox"}
                  </Button>
                ))}
              </div>
              <label htmlFor="company" className="text-sm font-medium">
                Company domain
                <Input
                  id="company"
                  className="mt-2 font-mono"
                  required
                  list="companies"
                  value={domain}
                  readOnly={mode === "local"}
                  onChange={(e) => {
                    reset();
                    setDomain(e.target.value);
                  }}
                />
              </label>
              <datalist id="companies">
                {domains.map((d) => (
                  <option key={d} value={`${d}.sonsofanton.com`} />
                ))}
              </datalist>
              <label htmlFor="task" className="text-sm font-medium">
                Task
                <Textarea
                  id="task"
                  className="mt-2 min-h-24 text-base font-normal"
                  required
                  maxLength={300}
                  value={task}
                  onChange={(e) => {
                    reset();
                    setTask(e.target.value);
                  }}
                />
              </label>
              <div className="flex flex-wrap gap-2">
                {tasks.map(([label, value]) => (
                  <Button
                    key={label}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      reset();
                      setTask(value);
                    }}
                  >
                    {label}
                  </Button>
                ))}
              </div>
              <Button type="submit" size="lg" disabled={!task.trim() || busy}>
                {busy ? "Running…" : "Run task →"}
              </Button>
            </fieldset>
          </form>
          <p className="mt-3 text-xs leading-relaxed text-muted-foreground">
            {mode === "public"
              ? hosted
                ? "OpenBot signs guest requests to SOA. Only the selected operations are sent to SOA. Use fictional details."
                : "Unsigned guest requests to the live SOA sandbox. Task text stays local."
              : "Signed requests to your local SOA checkout. Keys stay in memory."}{" "}
            Rule-based routing, no LLM.
          </p>
          {error && (
            <p role="alert" className="mt-3 text-sm text-destructive">
              {error}
            </p>
          )}
          {data && <Result data={data} />}
        </section>
        <div className="min-w-0 space-y-8">
          {hosted && <AccountAccess />}
          <Trace data={data} busy={busy} />
        </div>
      </div>
    </div>
  );
}
createRoot(document.getElementById("root")).render(<App />);
