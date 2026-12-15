import { discover } from "@descope/poppy-agent";
import { z } from "zod";
import { join, readProduct } from "./browser.mjs";
import { correlate, snapshot } from "./identity.mjs";
import { openLab, origin } from "./lab.mjs";
import { listing, readMcp } from "./stock.mjs";

const hosts = [
  "journey",
  "web",
  "web-login",
  "api-open",
  "api-mixed",
  "api-closed",
  "mcp-open",
  "mcp-mixed",
  "mcp-closed",
].map((prefix) => `${prefix}.sonsofanton.com`);
export const fields = {
  domain: z
    .string()
    .trim()
    .toLowerCase()
    .refine(
      (value) => hosts.includes(value),
      "Choose a supported Sons of Anton domain.",
    ),
  task: z.string().trim().min(1).max(300),
  mode: z.enum(["public", "local"]),
};
const documents = [
  "/.well-known/poppy.json",
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-authorization-server",
  "/openapi.json",
];
function plan(task, capabilities) {
  if (/\b(browser|navigateur|website|site|page)\b/i.test(task))
    return ["Browser"];
  const reservation = /reserv|réserv|private|pickup reference/i.test(task);
  if (!reservation && !/stock|availab|disponib|gpu|a100|inventory/i.test(task))
    return [];
  const selected = ["MCP", "API"].filter((name) =>
    task.toUpperCase().includes(name),
  );
  const routes = selected.length
    ? selected
    : capabilities.filter((name) => name !== "Browser");
  return routes.length ? routes.slice(0, reservation ? 1 : 2) : ["Browser"];
}
export async function run(input, checkout, identity) {
  const { domain, mode, task } = z.object(fields).parse(input);
  const base = `https://${domain}`;
  const steps = [];
  const report = {
    domain,
    mode,
    steps,
    capabilities: [],
    selected: [],
    results: [],
    outcome: "incomplete",
  };
  const stop = (message) => Object.assign(report, { message });
  let lab, session, before;
  try {
    if (mode === "local") {
      if (!checkout || base !== origin)
        return stop(
          "Signed mode requires a local Journey checkout and journey.sonsofanton.com.",
        );
      lab = await openLab(checkout);
    }
    const timeout = AbortSignal.timeout(20000);
    async function send(input, init = {}) {
      const url = new URL(input);
      const method = init.method ?? "GET";
      const metadata = documents.includes(url.pathname);
      const rpc = url.pathname === "/mcp";
      const authorize = base === origin && url.pathname === `${join}/authorize`;
      const api = ["/api/private", "/api/public"].includes(url.pathname);
      if (
        url.href !== base + url.pathname ||
        !(metadata || rpc || api || authorize) ||
        method !== (rpc || authorize ? "POST" : "GET")
      )
        throw Error("Destination unavailable");
      const msg = rpc ? JSON.parse(init.body) : null;
      const action = msg?.params?.name ?? msg?.method ?? url.pathname;
      const start = performance.now();
      const options = {
        method,
        headers: init.headers,
        body: init.body,
        redirect: "error",
        signal: timeout,
      };
      const res =
        session && !metadata && !authorize
          ? await session.fetch(url, { ...options, signedOut: true })
          : await fetch(url, options);
      steps.push({
        signed: Boolean(session && !metadata),
        action,
        method,
        status: res.status,
        ms: Math.round(performance.now() - start),
      });
      return res;
    }
    const company = lab
      ? await lab.agent.discover(base)
      : await discover(base, { fetch: send });
    if (company.protocolVersion !== "1.0" || company.domain !== domain)
      return stop("No matching PAP 1.0 company was discovered.");
    report.version = company.protocolVersion;
    report.signIn = [
      company.signIn.direct && "Direct",
      company.signIn.device && "Device",
    ].filter(Boolean);
    const has = (type, path) =>
      company.apis.some((api) => api.type === type && api.url === base + path);
    if (has("mcp", "/mcp")) report.capabilities.push("MCP");
    if (has("openapi", "/openapi.json")) report.capabilities.push("API");
    if (
      !company.webDisabled &&
      (company.browserSessionEndpoint || domain.startsWith("web."))
    )
      report.capabilities.push("Browser");
    report.selected = plan(task, report.capabilities);
    if (!report.selected.length)
      return stop(
        "Try a stock lookup, a reservation check or opening the product page.",
      );
    if (report.selected.some((x) => !report.capabilities.includes(x)))
      return stop(
        "This site does not advertise the requested route. Try another capability.",
      );
    const browser = report.selected.includes("Browser");
    if (
      browser &&
      !(
        identity &&
        base === origin &&
        company.browserSessionEndpoint === origin + join
      )
    ) {
      report.outcome = "handoff";
      return stop(
        lab
          ? "Switch to Public sandbox to open the company website."
          : "Open the company page in your own browser. This does not join a signed session.",
      );
    }
    if (lab) session = lab.agent.anonymousUser(company).session();
    else if (identity) {
      before = await snapshot(base);
      session = identity
        .agent(base, timeout, send)
        .anonymousUser(company)
        .session();
      report.signed = true;
    }
    if (browser) {
      await readProduct(session, steps, timeout);
      report.outcome = "browser";
      return stop(
        "OpenBot read Series A100 on the product page in an isolated browser.",
      );
    }
    const privateRead = /reserv|réserv|private|pickup reference/i.test(task);
    for (const route of report.selected) {
      let result;
      if (route === "MCP") {
        result = await readMcp(`${base}/mcp`, send, privateRead);
      } else {
        if (!lab && !identity) {
          const desc = await send(`${base}/openapi.json`);
          if (!desc.ok) return stop("Could not read the OpenAPI document.");
          const spec = await desc.json();
          if (
            !spec.servers?.some((s) => s.url === base) ||
            spec.paths?.[privateRead ? "/api/private" : "/api/public"]?.get
              ?.operationId !== (privateRead ? "my_reservation" : "gpu_listing")
          )
            return stop("The requested operation is missing from OpenAPI.");
        }
        const res = await send(
          base + (privateRead ? "/api/private" : "/api/public"),
        );
        if (res.status === 401 && res.headers.has("www-authenticate"))
          result = { challenge: true };
        else if (!res.ok || privateRead)
          return stop(
            "The reservation or stock response was unexpected. No account data was retained.",
          );
        else result = listing(await res.json());
      }
      if (result.challenge) {
        steps.at(-1).challenge = true;
        report.outcome = "sign-in";
        return stop(
          "The service requested sign-in. No credentials were sent. Continue on the company website.",
        );
      }
      report.results.push({ route, ...result });
    }
    if (report.results.some((x) => x.stock !== report.results[0].stock))
      return stop("MCP and API returned different stock counts.");
    report.outcome = "stock";
    return stop(
      `${report.results[0].model} · ${report.results[0].stock} available`,
    );
  } catch {
    if (steps.at(-1)?.status === 401) {
      report.outcome = "sign-in";
      return stop(
        "The server requested sign-in before access. No credentials were sent.",
      );
    }
    return stop(
      "Could not complete the read. Inspect the last response and check the selected company and tool.",
    );
  } finally {
    session?.end();
    if (report.signed && before) {
      report.replay = await correlate(
        base,
        before,
        steps
          .filter((s) => s.signed || s.channel)
          .map((s) => ({ ...s, signed: Boolean(s.signed) })),
      );
      report.correlated = Boolean(report.replay);
    }
    if (lab) {
      try {
        const rows = await lab.evidence();
        steps.splice(
          0,
          steps.length,
          ...rows.map((e) => ({
            action: e.action,
            status: e.status,
            ms: e.elapsed,
            challenge:
              report.outcome === "sign-in" && e.action === "my_reservation",
            verified: e.channel === "verified signature",
          })),
        );
        const signed = rows.filter((e) => e.signed);
        report.verified =
          signed.length > 0 &&
          signed.every(
            (e) =>
              e.channel === "verified signature" &&
              !e.token &&
              e.session &&
              e.session === signed[0].session,
          );
      } finally {
        lab.close();
      }
    }
  }
}
