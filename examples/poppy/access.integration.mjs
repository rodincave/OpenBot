import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import { openLab, origin } from "./lab.mjs";
import { startWeb } from "./web.mjs";

const host = "openbot.example";
const base = "https://" + host;
const { privateKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
const key = privateKey
  .export({ format: "der", type: "pkcs8" })
  .toString("base64");
const app = await startWeb(undefined, 0, base, key);
const realFetch = globalThis.fetch;
let lab;

async function call(path, { body, cookie, from = base } = {}) {
  const req = request(app.url + path, {
    method: body ? "POST" : "GET",
    headers: {
      host,
      origin: from,
      "content-type": "application/json",
      ...(cookie && { cookie }),
    },
  });
  const pending = once(req, "response");
  req.end(body ? JSON.stringify(body) : undefined);
  const [res] = await pending;
  const chunks = [];
  for await (const chunk of res) chunks.push(chunk);
  const text = Buffer.concat(chunks).toString();
  return {
    status: res.statusCode,
    headers: res.headers,
    body:
      text && res.headers["content-type"]?.includes("application/json")
        ? JSON.parse(text)
        : text,
  };
}

async function consent(scopes, decision = "approve") {
  const start = await call("/access/start", { body: { scopes } });
  assert.equal(start.status, 200, JSON.stringify(start.body));
  const cookieLine = start.headers["set-cookie"][0];
  assert.match(cookieLine, /HttpOnly; Secure; SameSite=Lax/);
  const cookie = cookieLine.split(";")[0];
  assert.equal(
    (await call("/access/check", { cookie, body: { route: "api" } })).status,
    401,
  );
  const consentUrl = new URL(start.body.url);
  assert.equal(consentUrl.origin, origin);
  assert.ok(consentUrl.searchParams.has("request_uri"));
  const page = await lab.localFetch(consentUrl);
  assert.equal(page.status, 200);
  const html = await page.text();
  const form = /name="consent" value="([^"]+)"/.exec(html)?.[1];
  assert.ok(form);
  const approve = await lab.localFetch(origin + "/oauth/authorize", {
    method: "POST",
    headers: {
      origin,
      cookie: page.headers
        .getSetCookie()
        .map((item) => item.split(";")[0])
        .join("; "),
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({ decision, consent: form }),
  });
  assert.equal(approve.status, 303);
  const callback = new URL(approve.headers.get("location"));
  assert.equal(callback.origin, base);
  const path = callback.pathname + callback.search;
  assert.equal((await call(path)).headers.location, "/?access=expired");
  const otherIssuer = new URL(callback);
  otherIssuer.searchParams.set("iss", "https://wrong.example");
  assert.equal(
    (await call(otherIssuer.pathname + otherIssuer.search, { cookie })).headers
      .location,
    "/?access=expired",
  );
  const returned = await call(path, { cookie });
  assert.equal(
    returned.headers.location,
    decision === "approve" ? "/?access=connected" : "/?access=declined",
  );
  const home = await call(returned.headers.location, { cookie });
  assert.equal(home.status, 200);
  assert.match(home.headers["content-type"], /text\/html/);
  assert.match(home.body, /OpenBot/);
  assert.equal(
    (await call(path, { cookie })).headers.location,
    "/?access=expired",
  );
  return cookie;
}

try {
  lab = await openLab(process.env.SOA_CHECKOUT, {
    account: true,
    fetchJson: async (input) => {
      const url = new URL(input);
      assert.equal(url.origin, base);
      const doc = await call(url.pathname);
      assert.equal(doc.status, 200);
      return doc.body;
    },
  });
  globalThis.fetch = (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    return url.origin === origin
      ? lab.localFetch(input, init)
      : realFetch(input, init);
  };

  assert.equal(
    (
      await call("/access/start", {
        from: "https://other.example",
        body: { scopes: ["sandbox:read"] },
      })
    ).status,
    403,
  );
  assert.equal(
    (await call("/access/start", { body: { scopes: ["sandbox:write"] } }))
      .status,
    400,
  );
  const declined = await consent(["sandbox:read"], "deny");
  assert.deepEqual(
    (await call("/access/status", { cookie: declined })).body.scopes,
    [],
  );

  const readOnly = await consent(["sandbox:read"]);
  assert.deepEqual(
    (await call("/access/status", { cookie: readOnly })).body.scopes,
    ["sandbox:read"],
  );
  assert.deepEqual((await call("/access/status")).body.scopes, []);
  const forbidden = await call("/access/check", {
    cookie: readOnly,
    body: { route: "browser" },
  });
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.body.scope, "poppy:browser-sign-in");
  for (const route of ["api", "mcp"]) {
    const result = await call("/access/check", {
      cookie: readOnly,
      body: { route },
    });
    assert.equal(result.status, 200, JSON.stringify(result.body));
    assert.equal(result.body.result.model, "Series A100");
    assert.ok(!result.body.result.reference);
    assert.ok(
      result.body.trace.some(
        (step) => step.signed && step.authorized && step.status === 200,
      ),
    );
  }
  assert.equal(
    (await call("/access/disconnect", { cookie: readOnly, body: {} })).body
      .revoked,
    true,
  );
  assert.equal(
    (await call("/access/check", { cookie: readOnly, body: { route: "api" } }))
      .status,
    401,
  );

  const browserOnly = await consent(["poppy:browser-sign-in"]);
  assert.equal(
    (
      await call("/access/check", {
        cookie: browserOnly,
        body: { route: "api" },
      })
    ).status,
    403,
  );
  const browser = await call("/access/check", {
    cookie: browserOnly,
    body: { route: "browser" },
  });
  assert.equal(browser.status, 200, JSON.stringify(browser.body));
  assert.ok(
    browser.body.trace.some(
      (step) => step.action === "/about" && step.status === 200,
    ),
  );
  const evidence = await lab.evidence();
  assert.ok(
    evidence.some(
      (event) =>
        event.action === "my_reservation" &&
        event.outcome === "record returned" &&
        event.token,
    ),
  );
  assert.ok(
    evidence.some(
      (event) =>
        event.action === "/about" && event.channel === "joined browser",
    ),
  );
  console.log(
    "Verified Direct Sign-In, state and issuer checks, denial, two distinct scopes, authorized HTTP/MCP/browser, and revocation.",
  );
} finally {
  globalThis.fetch = realFetch;
  lab?.close();
  app.close();
}
