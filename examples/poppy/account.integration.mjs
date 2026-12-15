// Private fixture only. No public traffic or real accounts.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { openLab, origin } from "./lab.mjs";

const lab = await openLab(process.env.SOA_CHECKOUT, { account: true });
let browser;
try {
  browser = await chromium.launch({
    executablePath: chromium.executablePath(),
  });
  const page = await browser.newPage({ serviceWorkers: "block" });
  page.setDefaultTimeout(4000);
  let callback;
  await page.route("**/*", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin + url.pathname === "https://openbot.example/callback") {
      callback = url;
      return route.fulfill({ body: "Returned to OpenBot" });
    }
    if (url.origin !== origin) return route.abort();
    const response = await lab.localFetch(url, {
      method: req.method(),
      headers: await req.allHeaders(),
      body: req.postDataBuffer(),
    });
    if (response.status === 303) {
      const next = new URL(response.headers.get("location"), url);
      if (next.origin === "https://openbot.example") {
        callback = next;
        return route.fulfill({ body: "Returned to OpenBot" });
      }
      return route.fulfill({
        status: 200,
        headers: {
          "set-cookie": response.headers
            .getSetCookie()
            .find((c) => c.startsWith("__Host-poppy=")),
        },
        body: "Joined",
      });
    }
    await route.fulfill({
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body: Buffer.from(await response.arrayBuffer()),
    });
  });
  const company = await lab.agent.discover(origin);
  const user = await lab.agent.user(company, "local-demo");
  const auth = await user.startDirectSignIn({
    scope: "sandbox:read poppy:browser-sign-in",
    sameDevice: true,
  });
  await page.goto(auth.url);
  console.log("Consent", await page.title());
  await page.locator('[name="decision"][value="approve"]').click();
  await page.getByText("Returned to OpenBot").waitFor();
  assert.equal(callback.pathname, "/callback");
  await user.completeDirectSignIn(callback);
  const session = user.session();
  const res = await session.fetch(`${origin}/api/private`);
  assert.equal(res.status, 200);
  const { reference } = await res.json();
  assert.ok(reference);
  console.log("Private read verified");
  const join = `${origin}/poppy/1.0/browser-session`;
  await page.goto(join);
  const code = await page.locator('[name="code"]').inputValue();
  await session.authorizeBrowserCode(code);
  await page
    .locator("form")
    .first()
    .evaluate((form) => form.submit());
  await page.waitForFunction(
    () => document.querySelector('[name="code"]') === null,
  );
  await page.goto(`${origin}/about`);
  assert.ok((await page.textContent("body")).includes(reference));
  const rows = await lab.evidence();
  const api = rows.find((e) => e.action === "/api/private" && e.status === 200);
  assert.ok(api?.session && api.token);
  assert.ok(
    rows.some(
      (e) =>
        e.action === "/about" &&
        e.channel === "joined browser" &&
        e.session === api.session,
    ),
  );
  console.log(
    "Joined browser and API returned the same reservation in one session",
  );
  session.end();
} catch (err) {
  console.error(err.name, err.message.split("?")[0].slice(0, 145));
  process.exitCode = 1;
} finally {
  await browser?.close();
  lab.close();
}
