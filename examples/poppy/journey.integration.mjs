import assert from "node:assert/strict";
import { test } from "node:test";
import { McpClient } from "../business-intelligence/eval/mcp.ts";
import { openLab, origin } from "./lab.mjs";
import { start } from "./server.mjs";

test("OpenBot reads stock through both PAP interfaces and isolates each guest", async (t) => {
  const app = await start(process.env.SOA_CHECKOUT);
  t.after(app.close);
  const bot = new McpClient(app.url);
  const tools = await bot.listTools();
  assert.deepEqual(
    tools.map((t) => t.name),
    ["pap_guest_stock"],
  );
  assert.equal(tools[0].annotations.readOnlyHint, true);
  const sessions = new Set();
  const guests = new Set();
  for (let run = 0; run < 2; run++) {
    const before = (await app.evidence()).length;
    const result = await bot.callTool("pap_guest_stock", {});
    assert.ok(!result.isError);
    assert.deepEqual(result.structuredContent, {
      model: "Series A100",
      stock: 7,
      simulated: true,
      protocol: "1.0",
      sources: ["MCP", "HTTP API"],
    });
    const events = (await app.evidence()).slice(before);
    const discovery = events.find(
      (e) => e.action === "/.well-known/poppy.json",
    );
    assert.equal(discovery?.status, 200);
    assert.ok(events.every((e) => !e.token));
    assert.ok(
      events
        .filter(
          (e) =>
            e.action.startsWith("/.well-known/") ||
            e.action === "/openapi.json",
        )
        .every((e) => !e.signed),
    );
    const signed = events.filter((e) => e.signed);
    assert.deepEqual(
      signed.map((e) => e.action),
      [
        "initialize",
        "notifications/initialized",
        "tools/list",
        "gpu_listing",
        "/api/public",
      ],
    );
    const [first] = signed;
    assert.ok(first.session && first.visitor);
    assert.ok(
      signed.every(
        (e) =>
          e.channel === "verified signature" &&
          e.version === "1.0" &&
          e.session === first.session &&
          e.visitor === first.visitor &&
          e.status >= 200 &&
          e.status < 300,
      ),
    );
    sessions.add(first.session);
    guests.add(first.visitor);
  }
  assert.equal(sessions.size, 2);
  assert.equal(guests.size, 2);
});

test("a signed guest is still challenged for private account access", async (t) => {
  const lab = await openLab(process.env.SOA_CHECKOUT);
  t.after(lab.close);
  const company = await lab.agent.discover(origin);
  const session = lab.agent.anonymousUser(company).session();
  try {
    const r = await session.fetch(`${origin}/api/private`, { signedOut: true });
    assert.equal(r.status, 401);
    assert.match(
      r.headers.get("www-authenticate") ?? "",
      /scope="sandbox:read"/,
    );
    assert.equal((await r.json()).error, "sign_in_required");
    const event = (await lab.evidence()).find(
      (e) => e.action === "/api/private",
    );
    assert.equal(event?.channel, "verified signature");
    assert.equal(event.token, false);
  } finally {
    session.end();
  }
});
