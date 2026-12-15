import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { request } from "node:http";
import { correlate, createIdentity, matches } from "./identity.mjs";
import { openLab, origin } from "./lab.mjs";
import { startWeb } from "./web.mjs";

const host = "openbot.example";
const base = `https://${host}`;
const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
  .privateKey.export({ format: "der", type: "pkcs8" })
  .toString("base64");
await assert.rejects(createIdentity(base), /OPENBOT_SIGNING_KEY_P8/);
await assert.rejects(createIdentity(base, "invalid"), /PKCS/);
const app = await startWeb(undefined, 0, base, key);
const realFetch = globalThis.fetch;
let lab;
async function call(path, data) {
  const req = request(app.url + path, {
    method: data ? "POST" : "GET",
    headers: { host, origin: base, "content-type": "application/json" },
  });
  const pending = once(req, "response");
  req.end(JSON.stringify(data));
  const [res] = await pending;
  let body = "";
  for await (const chunk of res) body += chunk;
  assert.equal(res.statusCode, 200, body);
  return JSON.parse(body);
}
try {
  assert.equal((await call("/health")).ok, true);
  const other = await createIdentity(base, key);
  for (const [path, doc] of other.documents)
    assert.deepEqual(await call(path), JSON.parse(JSON.stringify(doc)));
  lab = await openLab(process.env.SOA_CHECKOUT, {
    browser: true,
    fetchJson: async (url) => {
      assert.equal(new URL(url).origin, base);
      const doc = await call(new URL(url).pathname);
      assert.ok(!doc.keys?.some((k) => k.d));
      return doc;
    },
  });
  globalThis.fetch = (url, init) =>
    new URL(url).origin === origin
      ? lab.localFetch(url, init)
      : realFetch(url, init);
  const data = await call("/run", {
    mode: "public",
    domain: new URL(origin).host,
    task: "Check stock via MCP and API",
  });
  console.log(
    data.outcome,
    data.steps.map((x) => [x.action, x.status]),
    data.correlated,
  );
  assert.equal(data.outcome, "stock");
  assert.equal(data.steps.filter((s) => s.signed).length, 5);
  assert.equal(data.correlated, true);
  assert.match(data.replay, /^ses_[0-9a-f]{12}$/);
  const rows = (await lab.evidence()).filter((e) => e.signed);
  assert.equal(
    matches(
      [],
      rows.concat(rows.map((e) => ({ ...e, session: "other" }))),
      rows,
    ),
    null,
  );
  let reads = 0;
  assert.equal(
    await correlate(origin, [], rows, async () => (++reads === 1 ? [] : rows)),
    data.replay,
  );
  assert.equal(reads, 3);
  await new Promise((resolve) => setTimeout(resolve, 2100));
  const page = await call("/run", {
    mode: "public",
    domain: new URL(origin).host,
    task: "Open product page",
  });
  console.log(
    page.outcome,
    page.steps.map((s) => [s.action, s.status]),
    page.correlated,
  );
  assert.equal(page.outcome, "browser");
  assert.equal(page.correlated, true);
} finally {
  globalThis.fetch = realFetch;
  lab?.close();
  app.close();
}
