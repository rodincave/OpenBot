import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createServer } from "node:http";
import { once } from "node:events";
import { createIdentity } from "./identity.mjs";
import { approvals } from "./approval.mjs";
const root = process.env.SOA_CHECKOUT;
const { PoppyService } = await import(root + "/src/poppy/service.mjs");
const { createPoppyHttp } = await import(root + "/src/poppy/http.mjs");
const origin = (process.env.PUBLIC_ORIGIN = "https://openbot.example");
const identity = await createIdentity(
  origin,
  generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ format: "der", type: "pkcs8" })
    .toString("base64"),
);
const service = new PoppyService({
  sandboxOAuthEnabled: true,
  fetchJson: async (url) => identity.documents.get(new URL(url).pathname),
});
const http = createPoppyHttp(service);
const server = createServer(async (req, res) => {
  if (!(await http(req, res, new URL(req.url, service.origin))))
    res.writeHead(404).end();
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
const original = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const req = new Request(input, init),
    url = new URL(req.url);
  assert.equal(url.origin, service.origin);
  return original("http://127.0.0.1:" + server.address().port + url.pathname, {
    method: req.method,
    redirect: "manual",
    headers: req.headers,
    body: req.body ? await req.arrayBuffer() : undefined,
  });
};
try {
  for (const decision of ["decline", "approve"]) {
    const review = approvals(identity);
    try {
      let cookie = "";
      const call = async (decision, nonce, saved = cookie) =>
        review.handle(
          {
            method: "POST",
            headers: {
              origin,
              cookie: saved,
              "content-type": "application/json",
            },
          },
          { setHeader: (_, v) => (cookie = v.split(";")[0]) },
          null,
          (status, result) => ({ status, result }),
          () => ({ decision, nonce }),
        );
      const { status, result } = await call("prepare");
      assert.equal(status, 200);
      const saved = cookie;
      const { nonce } = result.review;
      assert.equal((await call("approve", nonce, "")).status, 409);
      assert.equal((await call("approve", "wrong")).status, 409);
      const answer = await call(decision, nonce);
      assert.equal(answer.status, 200);
      assert.equal((await call("approve", nonce, saved)).status, 409);
      assert.equal(
        Object.values(service.state.sandboxOperations).filter((x) => x.order)
          .length,
        decision === "approve" ? 1 : 0,
      );
      console.log("PASS", decision, "and replay rejected");
    } finally {
      review.close();
    }
  }
} finally {
  globalThis.fetch = original;
  server.close();
  server.closeAllConnections();
}
