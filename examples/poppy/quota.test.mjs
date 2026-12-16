import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync } from "node:fs";
import { quota, taskInput } from "./luna.mjs";
test("25 public tasks per UTC day across connections and restarts", () => {
  const file = join(mkdtempSync(join(tmpdir(), "probe-test-")), "quota.sqlite");
  const a = quota(file),
    b = quota(file);
  for (let i = 1; i <= 25; i++) assert.equal((i % 2 ? a : b)(), i);
  assert.equal(a(), undefined);
  assert.equal(b(), undefined);
  assert.equal(quota(file)(), undefined);
});
test("Only listed sites and explicit read-only access", () => {
  const task = { domain: "www.gofundme.com", task: "Check the manifest" };
  assert.equal(taskInput.parse(task).access, "manifest");
  for (const extra of [
    { domain: "localhost" },
    { domain: "https://clerk.com" },
    { access: "admin" },
    { url: "https://example.org" },
    { task: " " },
  ])
    assert.equal(taskInput.safeParse({ ...task, ...extra }).success, false);
});
import { lunaTask } from "./luna.mjs";
test("Read explicit declarations without inference, fail closed on mismatches", async () => {
  const domain = "www.gofundme.com",
    endpoint = "https://" + domain + "/poppy/tasks";
  const input = {
    domain,
    task: "In one sentence, what protocol version and task index does the manifest advertise?",
    access: "guest",
  };
  const file = {
    protocol_version: "0.4",
    organization: { domain },
    tasks: { endpoint },
  };
  const opts = {
    take: () => assert.fail("quota spent"),
    read: async () => ({ file }),
    respond: () => assert.fail("paid inference"),
  };
  assert.equal(
    (await lunaTask(input, null, opts))[1].answer,
    "Poppy 0.4. The task index is " + endpoint,
  );
  file.organization.domain = "other.com";
  assert.equal((await lunaTask(input, null, opts))[0], 422);
});
test("Unsupported public reads and forged tool calls cannot reach the browser", async () => {
  const domain = "www.gofundme.com";
  const file = {
    protocol_version: "1.0",
    organization: { domain },
    web: { disabled: true },
    tasks: { endpoint: "https://other.example/tasks" },
  };
  const opts = {
    take: () => 1,
    read: async () => ({ file }),
    respond: async ({ tools }) => {
      assert.equal(tools.length, 0);
      return [{ type: "function_call", name: "browser_use", arguments: "{}" }];
    },
  };
  await assert.rejects(
    lunaTask({ domain, task: "open", access: "guest" }, null, opts),
    /Unexpected operation/,
  );
});
import { publicAddress } from "./public-read.mjs";
test("private, mapped, link-local and reserved destinations stay out of public reads", () => {
  for (const ip of [
    "127.0.0.1",
    "0.0.0.0",
    "10.2.1.1",
    "172.16.0.1",
    "169.254.169.254",
    "192.168.1.1",
    "::1",
    "fe80::1",
    "::ffff:127.0.0.1",
    "2001:db8::1",
    "fc00::1",
  ])
    assert.equal(publicAddress(ip), false, ip);
  assert.equal(publicAddress("8.8.8.8"), true);
});
test("credential-like questions never reach a tool or inference", async () => {
  const result = await lunaTask(
    { domain: "clerk.com", task: "password: secret" },
    null,
    {
      take: () => assert.fail(),
      read: () => assert.fail(),
      respond: () => assert.fail(),
    },
  );
  assert.equal(result[0], 400);
});
test("Luna cannot bypass a required browser join or select a private session", async () => {
  const domain = "journey.sonsofanton.com",
    file = {
      protocol_version: "1.0",
      organization: { domain },
      web: { browser_session_endpoint: "https://" + domain + "/join" },
    };
  let turn = 0;
  const respond = async ({ tools, input }) => {
    assert.ok(!tools.some((t) => t.name === "browser_use"));
    if (!turn++) {
      assert.equal(tools[0].name, "pap_guest_read");
      return [
        {
          type: "function_call",
          name: "pap_guest_read",
          call_id: "a",
          arguments: '{"domain":"other.com","support":true}',
        },
      ];
    }
    assert.equal(tools.length, 0);
    assert.match(input.at(-1).output, /seven/);
    return [
      { type: "message", content: [{ type: "output_text", text: "seven" }] },
    ];
  };
  const bot = {
    callTool: async (name, args) => {
      assert.equal(name, "pap_guest_read");
      assert.deepEqual(args, { domain });
      return {
        structuredContent: { answer: "seven", trace: [{ status: "Guest" }] },
      };
    },
  };
  const r = await lunaTask(
    { domain, task: "What is in stock?", access: "guest" },
    bot,
    { take: () => 1, read: async () => ({ file }), respond },
  );
  assert.equal(r[1].answer, "seven");
});
