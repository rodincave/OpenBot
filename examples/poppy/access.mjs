import { profile, checkScenario } from "./scenario.mjs";
import { randomBytes } from "node:crypto";
import { join, readProduct } from "./browser.mjs";
import { origin } from "./lab.mjs";
import { readMcp, reservation } from "./stock.mjs";

const cookieName = "__Host-openbot-access";
const duration = 15 * 60_000;
const scopes = {
  reservation: "sandbox:read",
  browser: "poppy:browser-sign-in",
};
const cookie = (id, age = Math.floor(duration / 1000)) =>
  `${cookieName}=${id}; Max-Age=${age}; Path=/; HttpOnly; Secure; SameSite=Lax`;

function browserId(req) {
  return req.headers.cookie
    ?.split("; ")
    .find((value) => value.startsWith(cookieName + "="))
    ?.split("=")[1];
}

export function createAccess(identity, publicOrigin) {
  const sessions = new Map();
  let browserBusy = false,
    nextLab = 0;
  const cleanup = setInterval(() => {
    for (const [id, entry] of sessions) {
      if (entry.expires > Date.now() || entry.busy) continue;
      sessions.delete(id);
      if (entry.user?.signedIn) void entry.user.signOut().catch(() => {});
    }
  }, 30_000).unref();

  async function start(requested, send, res, domain) {
    const origin = domain
      ? profile(domain).origin
      : "https://journey.sonsofanton.com";
    if (
      !Array.isArray(requested) ||
      !requested.length ||
      requested.some((scope) => !Object.values(scopes).includes(scope))
    )
      return send(400, { error: "Choose a permission to request." });
    if (sessions.size >= 96)
      return send(429, { error: "Try again in a few minutes." });
    const id = randomBytes(32).toString("base64url");
    const entry = {
      domain,
      origin,
      expires: Date.now() + duration,
      trace: [],
      busy: true,
    };
    sessions.set(id, entry);
    try {
      const agent = identity.account(origin, entry.trace, false, !!domain);
      const company = await agent.discover(origin);
      if (
        company.identifier !== origin ||
        company.domain !== new URL(origin).hostname ||
        company.protocolVersion !== "1.0" ||
        !company.signIn.direct
      )
        throw Error("Unexpected issuer");
      entry.user = await agent.user(company, id);
      const auth = await entry.user.startDirectSignIn({
        scope: [...new Set(requested)],
      });
      const url = new URL(auth.url);
      if (url.origin !== origin || url.pathname !== "/oauth/authorize")
        throw Error("Unexpected consent page");
      entry.state = auth.state;
      res.setHeader("Set-Cookie", cookie(id));
      return send(200, { url: auth.url });
    } catch {
      sessions.delete(id);
      return send(502, {
        error: "Could not open the Sons of Anton consent page.",
      });
    } finally {
      entry.busy = false;
    }
  }

  return {
    close() {
      clearInterval(cleanup);
    },
    async handle(req, res, url, send, read) {
      const id = browserId(req);
      const found = sessions.get(id);
      const entry = found?.expires > Date.now() ? found : undefined;
      if (req.method === "GET" && url.pathname === "/access/callback") {
        const back = (status) =>
          entry?.domain
            ? res
                .writeHead(303, {
                  Location:
                    "/#/probe?host=" + entry.domain + "&access=" + status,
                })
                .end()
            : res.writeHead(303, { Location: "/?access=" + status }).end();
        if (
          !entry?.state ||
          entry.busy ||
          url.searchParams.getAll("state").length !== 1 ||
          url.searchParams.get("state") !== entry.state ||
          url.searchParams.getAll("iss").length !== 1 ||
          url.searchParams.get("iss") !== entry.origin
        )
          return back("expired");
        entry.state = undefined;
        entry.busy = true;
        try {
          await entry.user.completeDirectSignIn(url);
          entry.grantTrace = entry.trace.filter((item) =>
            ["/oauth/par", "/oauth/token"].includes(item.action),
          );
          return back("connected");
        } catch (error) {
          sessions.delete(id);
          res.setHeader("Set-Cookie", cookie("", 0));
          return back(error.error === "access_denied" ? "declined" : "failed");
        } finally {
          entry.busy = false;
        }
      }
      if (req.method === "GET" && url.pathname === "/access/lab-status")
        return send(200, {
          domain: entry?.user?.signedIn ? entry.domain : null,
        });
      if (req.method === "GET" && url.pathname === "/access/status")
        return send(200, {
          scopes: entry?.user?.scope ?? [],
          trace: entry?.grantTrace ?? [],
        });
      if (
        req.method !== "POST" ||
        req.headers.origin !== publicOrigin ||
        req.headers["content-type"] !== "application/json"
      )
        return send(403, {});
      if (entry?.busy)
        return send(409, { error: "Another access request is running." });
      if (url.pathname === "/access/lab-start") {
        const { domain } = await read();
        const { scopes } = profile(domain);
        if (entry?.user?.signedIn)
          return send(409, {
            error: "Disconnect your current lab account first.",
          });
        if (entry) sessions.delete(id);
        return start(scopes, send, res, domain);
      }
      if (url.pathname === "/access/lab-run") {
        const { domain, support } = await read();
        const { origin } = profile(domain);
        if (browserBusy || Date.now() < nextLab)
          return send(429, { error: "The lab is busy. Try again shortly." });
        browserBusy = true;
        nextLab = Date.now() + 1800;
        const connected = entry?.domain === domain && entry.user?.signedIn;
        if (connected) entry.busy = true;
        try {
          const agent = identity.account(origin, [], true);
          const user = connected
            ? entry.user
            : agent.anonymousUser(await agent.discover(origin));
          const report = await checkScenario(domain, user, {
            support: support === true,
          });
          return send(200, { ...report, connected: !!connected });
        } catch (e) {
          console.warn("Lab task failed", domain, e.name, e.code ?? "");
          return send(502, {
            error:
              "The lab could not verify this scenario. No result was inferred.",
          });
        } finally {
          browserBusy = false;
          if (connected) entry.busy = false;
        }
      }
      if (url.pathname === "/access/start") {
        if (entry?.user?.signedIn)
          return send(409, {
            error: "Disconnect before requesting different permissions.",
          });
        if (entry) sessions.delete(id);
        return start((await read()).scopes, send, res);
      }
      if (url.pathname === "/access/disconnect") {
        const revoked = Boolean(entry?.user?.signedIn);
        if (revoked) {
          entry.busy = true;
          try {
            await entry.user.signOut();
          } catch {
            return send(502, {
              error: "Sons of Anton could not revoke the grant. Try again.",
            });
          } finally {
            entry.busy = false;
          }
        }
        sessions.delete(id);
        res.setHeader("Set-Cookie", cookie("", 0));
        return send(200, { scopes: [], revoked });
      }
      if (entry?.domain) return send(403, {});
      if (url.pathname !== "/access/check") return send(404, {});
      const { route } = await read();
      if (!["api", "mcp", "browser"].includes(route)) return send(400, {});
      const need = route === "browser" ? scopes.browser : scopes.reservation;
      if (!entry?.user?.signedIn)
        return send(401, {
          error: "Connect to Sons of Anton to run this check.",
        });
      if (!entry.user.scope.includes(need))
        return send(403, {
          error: "Required permission was not granted.",
          scope: need,
        });
      const browser = route === "browser";
      if (entry.busy || (browser && browserBusy))
        return send(409, { error: "Another access request is running." });
      const session = entry.user.session();
      entry.busy = true;
      if (browser) browserBusy = true;
      entry.trace.length = 0;
      try {
        let result;
        if (route === "api") {
          const response = await session.fetch(origin + "/api/private");
          if (!response.ok)
            return send(response.status, {
              error: "Sons of Anton refused the reservation read.",
              trace: entry.trace,
            });
          result = reservation(await response.json());
        } else if (route === "mcp") {
          result = await readMcp(
            origin + "/mcp",
            (input, init) => session.fetch(input, init),
            true,
            true,
          );
          if (result.challenge)
            return send(403, {
              error: "The reservation tool requested additional access.",
              trace: entry.trace,
            });
        } else {
          if (entry.user.company.browserSessionEndpoint !== origin + join)
            throw Error("Unexpected browser session endpoint");
          await readProduct(
            session,
            entry.trace,
            AbortSignal.timeout(15000),
            false,
          );
          result = { model: "Series A100" };
        }
        return send(200, { route, result, trace: entry.trace });
      } catch {
        return send(502, {
          error: "Sons of Anton could not complete the check.",
          trace: entry.trace,
        });
      } finally {
        session.end();
        entry.busy = false;
        if (browser) browserBusy = false;
      }
    },
  };
}
