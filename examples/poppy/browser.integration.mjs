import assert from "node:assert/strict";
import { chromium, webkit } from "playwright";
import { startWeb } from "./web.mjs";

const app = await startWeb(process.env.SOA_CHECKOUT);
const browserType = process.env.WEBKIT ? webkit : chromium;
let browser;
try {
  browser = await browserType.launch({
    executablePath: browserType.executablePath(),
  });
  const page = await browser.newPage({
    viewport: { width: 1200, height: 880 },
  });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => console.error(error.message));
  await page.goto(app.url);
  const forbidden = await page.request.post(`${app.url}/run`, {
    headers: { Origin: "https://example.org" },
    data: {},
  });
  assert.equal(forbidden.status(), 403);
  const button = (name) => page.getByRole("button", { name });
  async function submit(task, expected) {
    await page.getByRole("textbox", { name: "Task" }).fill(task);
    const pending = page.waitForResponse(
      (res) => res.url() === `${app.url}/run`,
      { timeout: 30000 },
    );
    await button("Run task").click();
    const response = await pending;
    const data = await response.json();
    console.log(
      data.mode,
      data.domain,
      data.selected,
      data.outcome,
      data.message || data.error,
    );
    assert.equal(data.outcome, expected);
    await page.getByText(data.message, { exact: true }).waitFor();
    assert.doesNotMatch(
      JSON.stringify(data),
      /poppy-session|access_token|privateKey|eyJ[A-Za-z0-9_-]{10}/i,
    );
    return data;
  }
  if (process.env.LIVE) {
    const stock = await submit("Compare stock via MCP and API", "stock");
    assert.deepEqual(
      stock.results.map((r) => r.route),
      ["MCP", "API"],
    );
    assert.equal(stock.results[0].stock, stock.results[1].stock);
    const mcp = await submit("My reservation via MCP", "sign-in");
    assert.equal(mcp.steps.at(-1).status, 200);
    assert.equal(mcp.steps.at(-1).challenge, true);
    const denied = await submit("My reservation via API", "sign-in");
    assert.equal(denied.steps.at(-1).status, 401);
    await submit("Open product page in browser", "handoff");
    assert.equal(
      await page.getByRole("link").getAttribute("href"),
      "https://journey.sonsofanton.com/about",
    );
    const [tab] = await Promise.all([
      page.waitForEvent("popup", { timeout: 20000 }),
      page.getByRole("link").click(),
    ]);
    await tab.waitForLoadState("domcontentloaded");
    assert.equal(tab.url(), "https://journey.sonsofanton.com/about");
    assert.ok(await tab.locator("body").textContent());
    await tab.close();
    await page.getByLabel("Company domain").fill("api-open.sonsofanton.com");
    await submit("Check stock", "stock");
    await page.getByLabel("Company domain").fill("mcp-open.sonsofanton.com");
    await submit("Check stock", "stock");
  }
  if (process.env.SOA_CHECKOUT) {
    await button("Signed local lab").click();
    const result = await submit("Compare stock via MCP and API", "stock");
    assert.equal(result.verified, true);
    assert.equal(result.steps.filter((s) => s.verified).length, 5);
    if (process.env.SHOT)
      await page.screenshot({ path: process.env.SHOT, fullPage: true });
    await page.setViewportSize({ width: 390, height: 844 });
    assert.ok(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    );
    await submit("Get my reservation via API", "sign-in");
    await submit("Get my reservation via MCP", "sign-in");
  }
  await button("Public sandbox").click();
  await page
    .getByLabel("Company domain")
    .fill("journey.sonsofanton.com.example.org");
  await button("Run task").click();
  await page.getByRole("alert").waitFor();
} finally {
  await browser?.close();
  app.close();
}
