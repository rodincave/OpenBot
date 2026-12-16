import { openLab } from "./lab.mjs";
import { checkScenario, profile } from "./scenario.mjs";
import scenarios from "./scenarios.json" with { type: "json" };
import assert from "node:assert/strict";
import { generateKeyPairSync } from "node:crypto";
import { createIdentity } from "./identity.mjs";
const identity = await createIdentity(
  "https://openbot.example",
  generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ format: "der", type: "pkcs8" })
    .toString("base64"),
);
const original = globalThis.fetch;
for (const domain of Object.keys(scenarios)) {
  const { origin, scopes } = profile(domain);
  const lab = await openLab(process.env.SOA_CHECKOUT, {
    account: true,
    origin,
    fetchJson: async (input) => identity.documents.get(new URL(input).pathname),
  });
  try {
    globalThis.fetch = async (input, init) => {
      const req = new Request(input, init);
      if (
        process.env.RAILWAY_VOLUME_MOUNT_PATH &&
        req.headers.has("poppy-session")
      )
        assert.ok(req.headers.has("Signature"));
      return lab.localFetch(req);
    };
    const agent = identity.account(origin, [], false, true);
    const company = await agent.discover(origin);
    const user = await agent.user(company, "local-only");
    const run = () =>
      checkScenario(domain, user, { send: lab.localFetch, support: true });
    const guest = await checkScenario(
      domain,
      identity.account(origin, [], true).anonymousUser(company),
      { send: lab.localFetch, support: true },
    );
    assert.equal(guest.needsLogin, !!scopes.length);
    assert.equal(
      guest.trace.some((x) => x.status === "Sign-in required"),
      !!scopes.length,
    );
    if (profile(domain).web)
      assert.ok(guest.trace.some((x) => x.status === "Joined"));
    if (profile(domain).support)
      assert.ok(guest.trace.some((x) => x.status === "Answered"));
    assert.doesNotMatch(guest.answer, /HH-[A-Z0-9]+|GPU-[A-Z0-9]+/);
    if (scopes.length) {
      const { url } = await user.startDirectSignIn({
        scope: scopes,
        sameDevice: true,
      });
      const page = await lab.localFetch(url);
      const consent = /name="consent" value="([^"]+)"/.exec(
        await page.text(),
      )?.[1];
      assert.ok(consent);
      const res = await lab.localFetch(origin + "/oauth/authorize", {
        method: "POST",
        headers: {
          origin,
          cookie: page.headers
            .getSetCookie()
            .map((x) => x.split(";")[0])
            .join("; "),
          "content-type": "application/x-www-form-urlencoded",
        },
        body: new URLSearchParams({ decision: "approve", consent }),
      });
      assert.equal(res.status, 303);
      await user.completeDirectSignIn(new URL(res.headers.get("location")));
      const account = await run();
      assert.equal(account.needsLogin, false);
      assert.match(account.answer, /GPU-|HH-/);
      await user.signOut();
    }
    console.log("PASS", domain);
  } catch (e) {
    console.error(
      "FAIL",
      domain,
      e.message.slice(0, 120),
      e.stack.split("\n")[1],
    );
    process.exitCode = 1;
  } finally {
    globalThis.fetch = original;
    lab.close();
  }
}
