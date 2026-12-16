import { setupOperator } from "./operator.mjs";
import { createHash, createPrivateKey, createPublicKey } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { clientMetadata, jwks, PoppyAgent } from "@descope/poppy-agent";
export async function createIdentity(publicOrigin, encoded) {
  const url = new URL(publicOrigin);
  if (url.origin !== publicOrigin || url.protocol !== "https:")
    throw Error("PUBLIC_ORIGIN must be a bare HTTPS origin");
  if (!encoded) throw Error("Hosted mode requires OPENBOT_SIGNING_KEY_P8");
  const der = Buffer.from(encoded, "base64");
  const algorithm = { name: "ECDSA", namedCurve: "P-256" };
  let privateKey, publicKey, kid;
  try {
    privateKey = await crypto.subtle.importKey("pkcs8", der, algorithm, false, [
      "sign",
    ]);
    const spki = createPublicKey(
      createPrivateKey({ key: der, type: "pkcs8", format: "der" }),
    ).export({ format: "der", type: "spki" });
    publicKey = await crypto.subtle.importKey("spki", spki, algorithm, true, [
      "verify",
    ]);
    kid = createHash("sha256").update(spki).digest("base64url");
  } catch {
    throw Error("Expected a Base64 DER PKCS#8 P-256 signing key");
  } finally {
    der.fill(0);
  }
  const clientPath = `/agents/${kid}/agent.json`;
  const clientId = publicOrigin + clientPath;
  const path = `/keys/${kid}.json`;
  const documents = new Map([
    [
      clientPath,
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
  documents.set("/agent.json", documents.get(clientPath));
  const accountClientId = publicOrigin + `/agents/${kid}/access.json`;
  const redirectUri = publicOrigin + "/access/callback";
  documents.set(new URL(accountClientId).pathname, {
    ...clientMetadata({
      clientId: accountClientId,
      clientName: "OpenBot access demo",
      jwksUri: publicOrigin + path,
    }),
    redirect_uris: [redirectUri],
  });
  const operatorSignature = await setupOperator(publicOrigin, documents);
  const probeId = "https://areyoupoppyready.com" + `/agents/${kid}/probe.json`;
  const probeCallback = "https://areyoupoppyready.com/api/lab/callback";
  documents.set(new URL(probeId).pathname, {
    ...clientMetadata({
      clientId: probeId,
      clientName: "Alpic Personal Agent",
      jwksUri: "https://areyoupoppyready.com" + path,
    }),
    redirect_uris: [probeCallback],
  });
  return {
    documents,
    account(origin, trace, guest = false, probe = false) {
      const methods = new Map([
        ["/.well-known/poppy.json", "GET"],
        ["/.well-known/oauth-protected-resource", "GET"],
        ["/.well-known/oauth-protected-resource/mcp", "GET"],
        ["/.well-known/oauth-protected-resource/api/private", "GET"],
        [
          "/.well-known/oauth-protected-resource/poppy/1.0/browser-session/authorize",
          "GET",
        ],
        ["/.well-known/oauth-authorization-server", "GET"],
        ["/openapi.json", "GET"],
        ["/oauth/par", "POST"],
        ["/oauth/token", "POST"],
        ["/oauth/revoke", "POST"],
        ["/api/public", "GET"],
        [
          "/.well-known/oauth-protected-resource/poppy/1.0/conversations",
          "GET",
        ],
        ["/api/private", "GET"],
        ["/poppy/1.0/conversations", "POST"],
        ["/mcp", "POST"],
        ["/poppy/1.0/browser-session/authorize", "POST"],
      ]);
      const order = origin === "https://sonsofanton.com";
      if (order) {
        methods.set("/poppy/1.0/openapi.json", "GET");
        methods.set("/poppy/1.0/tasks", "GET");
        methods.set("/poppy/1.0/sandbox/orders", "POST");
      }
      return new PoppyAgent({
        extensions: order ? { operations: { version: "3" } } : undefined,
        clientId: guest ? clientId : probe ? probeId : accountClientId,
        redirectUri: guest ? undefined : probe ? probeCallback : redirectUri,
        operatorSignature,
        signingKey: { privateKey, kid },
        fetch: async (input, init) => {
          const request = new Request(input, init);
          const url = new URL(request.url);
          if (
            (request.url !== origin + url.pathname &&
              request.url !== origin + "/poppy/1.0/conversations?wait=2") ||
            (methods.get(url.pathname) !== request.method &&
              !(
                /^\/poppy\/1\.0\/conversations\/[a-zA-Z0-9_-]{1,256}\/close$/.test(
                  url.pathname,
                ) && request.method === "POST"
              ))
          )
            throw Error("Unsupported lab path " + url.pathname);
          const response = await fetch(request, {
            redirect: "error",
            signal: AbortSignal.any([
              request.signal,
              AbortSignal.timeout(8000),
            ]),
          });
          if (trace.length >= 100) trace.shift();
          trace.push({
            action: url.pathname.endsWith("/close")
              ? "Close conversation"
              : url.pathname,
            status: response.status,
            signed: request.headers.has("poppy-session"),
            authorized: request.headers.has("authorization"),
          });
          return response;
        },
      });
    },
    agent(base, signal, send) {
      return new PoppyAgent({
        clientId,
        operatorSignature,
        signingKey: { privateKey, kid },
        fetch: async (input, init) => {
          const url = new URL(input);
          if (base === "https://clerk.clerk.com") {
            if (
              url.href !== base + "/v1/poppy/browser_sessions/authorize" ||
              init?.method !== "POST"
            )
              throw Error("Unsupported Clerk request");
            return send(url.href, init);
          }
          if (url.href === `${base}/openapi.json`) return send(input, init);
          if (
            url.href !== base + url.pathname ||
            ![
              "/mcp",
              "/api/public",
              "/api/private",
              "/poppy/1.0/browser-session/authorize",
            ].includes(url.pathname)
          )
            throw Error("Unexpected signed destination");
          if (url.pathname === "/poppy/1.0/browser-session/authorize")
            return send(input, init);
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
            e.channel === (steps[i].channel ?? "verified signature") &&
            e.signed === (steps[i].signed ?? true) &&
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
