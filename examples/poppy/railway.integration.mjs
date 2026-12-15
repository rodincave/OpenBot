import assert from "node:assert/strict";
import { chromium } from "playwright";

const site = "https://openbot-poppy-demo-production.up.railway.app";
const browser = await chromium.launch({
  executablePath: chromium.executablePath(),
});
try {
  const page = await browser.newPage({
    viewport: { width: 1200, height: 910 },
  });
  await page.goto(site);
  await page.getByText("Hosted client").waitFor();
  const pending = page.waitForResponse((r) => r.url() === `${site}/run`);
  await page.getByRole("button", { name: "Run task" }).click();
  const response = await pending;
  const data = await response.json();
  console.log(data.results, data.correlated);
  await page.getByText(data.message, { exact: true }).waitFor();
  if (process.env.SHOT)
    await page.screenshot({ path: process.env.SHOT, fullPage: true });
  assert.equal(data.outcome, "stock");
  assert.equal(data.results.length, 2);
  assert.equal(data.results[0].stock, data.results[1].stock);
  assert.equal(data.steps.filter((s) => s.signed).length, 5);
  assert.equal(data.correlated, true);
  for (const [task, outcome, status] of [
    ["My reservation via MCP", "sign-in", 200],
    ["My reservation via API", "sign-in", 401],
    ["Open product page", "browser", 200],
  ]) {
    await new Promise((resolve) => setTimeout(resolve, 2200));
    await page.getByRole("textbox", { name: "Task" }).fill(task);
    const pending = page.waitForResponse((r) => r.url() === `${site}/run`);
    await page.getByRole("button", { name: "Run task" }).click();
    const report = await (await pending).json();
    console.log(task, report.outcome, report.steps?.at(-1), report.correlated);
    assert.equal(report.outcome, outcome);
    assert.equal(report.steps.at(-1).status, status);
    await page.getByText(report.message, { exact: true }).waitFor();
    if (outcome === "browser") {
      assert.equal(report.correlated, true);
      assert.deepEqual(
        report.steps.slice(-4).map((x) => x.status),
        [200, 204, 303, 200],
      );
      assert.equal(
        await page
          .getByRole("link", { name: "View matching SOA replay" })
          .getAttribute("href"),
        `https://journey.sonsofanton.com/replay#${report.replay}`,
      );
      if (process.env.BROWSER_SHOT)
        await page.screenshot({
          path: process.env.BROWSER_SHOT,
          fullPage: true,
        });
    }
    if (outcome === "sign-in")
      assert.equal(report.steps.at(-1).challenge, true);
  }
} finally {
  await browser.close();
}
