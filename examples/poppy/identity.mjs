import { setTimeout as delay } from "node:timers/promises";
import { clientMetadata, jwks, PoppyAgent } from "@descope/poppy-agent";
export async function createIdentity(publicOrigin) {
  const url = new URL(publicOrigin);
  if (url.origin !== publicOrigin || url.protocol !== "https:")
    throw Error("PUBLIC_ORIGIN must be a bare HTTPS origin");
  const { privateKey, publicKey } = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const kid = crypto.randomUUID();
  const clientId = `${publicOrigin}/agent.json`;
  const path = `/keys/${kid}.json`;
  const documents = new Map([
    [
      "/agent.json",
      {
        ...clientMetadata({
          clientId,
          clientName: "OpenBot PAP guest",
          jwksUri: publicOrigin + path,
        }),
        redirect_uris: [],
      },
    ],
    [path, await jwks([{ publicKey, kid }])],
  ]);
  return {
    documents,
    agent(base, signal, send) {
      return new PoppyAgent({
        clientId,
        signingKey: { privateKey, kid },
        fetch: async (input, init) => {
          const url = new URL(input);
          if (url.href === `${base}/openapi.json`) return send(input, init);
          if (
            url.href !== base + url.pathname ||
            !["/mcp", "/api/public", "/api/private"].includes(url.pathname)
          )
            throw Error("Unexpected signed destination");
          return fetch(input, { ...init, signal, redirect: "error" });
        },
      });
    },
  };
}

// SOA pseudonymizes client and session IDs. Only report a correlation when a
// single new session has exactly this sequence. Never return other visitors' data.
export async function snapshot(base, signal = AbortSignal.timeout(3000)) {
  try {
    const res = await fetch(`${base}/api/v1/poppy-events`, {
      redirect: "error",
      signal,
      cache: "no-store",
    });
    if (!res.ok) return;
    const { events } = await res.json();
    return events.filter(
      (e) =>
        e.case === new URL(base).hostname.split(".")[0] &&
        /^ses_[0-9a-f]{12}$/.test(e.session),
    );
  } catch {
    return undefined;
  }
}
export function matches(before, after, steps) {
  if (!before || !after || !steps.length) return false;
  const seen = new Set(before.map((e) => e.session));
  const groups = Map.groupBy(
    after.filter((e) => !seen.has(e.session)),
    (e) => e.session,
  );
  const candidates = [...groups.values()].filter(
    (rows) =>
      rows.length === steps.length &&
      rows
        .sort((a, b) => a.time - b.time)
        .every(
          (e, i) =>
            e.channel === "verified signature" &&
            e.signed &&
            !e.token &&
            e.action === steps[i].action &&
            e.status === steps[i].status,
        ),
  );
  return candidates.length === 1
    ? candidates[0][0].session
    : candidates.length > 1
      ? null
      : false;
}

// Two consecutive observations reduce races with the asynchronous event writer.
export async function correlate(base, before, steps, read = snapshot) {
  if (!steps.length) return;
  const signal = AbortSignal.timeout(3500);
  let previous;
  for (const ms of [120, 250, 450, 800, 1100]) {
    try {
      await delay(ms, undefined, { signal });
    } catch {
      return;
    }
    const candidate = matches(before, await read(base, signal), steps);
    if (candidate === null || (candidate && previous && candidate !== previous))
      return;
    if (candidate && previous === candidate) return candidate;
    previous = candidate;
  }
}
