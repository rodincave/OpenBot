import { start } from "./server.mjs";
import { McpClient } from "../business-intelligence/eval/mcp.ts";
import { openLab } from "./lab.mjs";
import { generateKeyPairSync } from "node:crypto";
import { createIdentity } from "./identity.mjs";
import { lunaTask } from "./luna.mjs";
import assert from "node:assert/strict";
// Only the model decision is supplied by this test. OpenBot and the company use their real transports.
const identity = await createIdentity(
  "https://openbot.example",
  generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ format: "der", type: "pkcs8" })
    .toString("base64"),
);
const domain = "social-journey.sonsofanton.com",
  origin = "https://" + domain;
const lab = await openLab(process.env.SOA_CHECKOUT, {
  origin,
  browser: true,
  fetchJson: async (url) => identity.documents.get(new URL(url).pathname),
});
const app = await start(undefined, 0, true, identity);
const original = globalThis.fetch;
try {
  globalThis.fetch = async (input, init) =>
    String(input) === app.url
      ? original(input, init)
      : lab.localFetch(input, init);
  let calls = 0;
  const respond = async ({ input, tools }) => {
    if (!calls++) {
      assert.ok(tools.some((x) => x.name === "pap_guest_read"));
      return [
        {
          type: "function_call",
          name: "pap_guest_read",
          arguments: "{}",
          call_id: "test",
        },
      ];
    }
    const evidence = JSON.parse(input.at(-1).output);
    assert.equal(evidence.signInRequired, true);
    assert.match(evidence.publicRead, /19:00/);
    assert.doesNotMatch(evidence.publicRead, /HH-|Bearer |session_id/);
    return [
      {
        type: "message",
        content: [{ type: "output_text", text: evidence.publicRead }],
      },
    ];
  };
  const [status, result] = await lunaTask(
    { domain, access: "guest", task: "When is the next Demo Night?" },
    new McpClient(app.url),
    {
      take: () => 1,
      respond,
      read: async (url) => ({ file: await (await lab.localFetch(url)).json() }),
    },
  );
  assert.equal(status, 200);
  assert.ok(result.trace.some((x) => x.status === "Joined"));
  const events = await lab.evidence();
  const rows = events.filter(
    (x) =>
      x.action === "demo_night" ||
      x.action === "/api/public" ||
      x.channel === "joined browser",
  );
  assert.ok(
    rows.length >= 3 &&
      rows.every((x) => x.session && x.session === rows[0].session),
  );
  console.log(
    "PASS signed OpenBot MCP guest read, shared session across browser, MCP and HTTP, no private result",
  );
} finally {
  globalThis.fetch = original;
  app.close();
  lab.close();
}
