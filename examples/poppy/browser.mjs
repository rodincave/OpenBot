import { chromium } from "playwright";

export const join = "/poppy/1.0/browser-session";

// Only three top-level requests are allowed, in order. Fulfil them through
// server fetch with no automatic redirects, scripts, frames or asset traffic.
export async function readProduct(
  session,
  steps,
  signal,
  signedOut = true,
  options = {},
) {
  const origin = options.origin ?? "https://journey.sonsofanton.com";
  const fetch = options.send ?? globalThis.fetch;
  const browser = await chromium.launch({
    timeout: 7000,
    env: {
      PATH: process.env.PATH,
      HOME: process.env.HOME,
      TMPDIR: process.env.TMPDIR ?? "/tmp",
    },
  });
  try {
    const context = await browser.newContext({
      javaScriptEnabled: false,
      serviceWorkers: "block",
      acceptDownloads: false,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(4500);
    const queue = [
      ["GET", join],
      ["POST", join],
      ["GET", "/about"],
    ];
    let code;
    await context.route("**/*", async (route) => {
      try {
        const req = route.request();
        const [method, path] = queue[0] ?? [];
        if (
          !req.isNavigationRequest() ||
          req.frame() !== page.mainFrame() ||
          !path ||
          req.url() !== origin + path ||
          req.method() !== method
        )
          return route.abort();
        queue.shift();
        const start = performance.now();
        const headers = {};
        if (method === "POST") {
          if (!code || new URLSearchParams(req.postData()).get("code") !== code)
            return route.abort();
          headers["Content-Type"] = "application/x-www-form-urlencoded";
          headers.origin = origin;
        }
        const cookie = await req.headerValue("cookie");
        if (cookie) headers.cookie = cookie;
        const response = await fetch(origin + path, {
          method,
          headers,
          body: method === "POST" ? new URLSearchParams({ code }) : undefined,
          signal,
          redirect: "manual",
        });
        const bound = method === "POST";
        const channel = bound
          ? "browser bound"
          : path === "/about"
            ? "joined browser"
            : undefined;
        steps.push({
          action: path,
          method,
          status: response.status,
          channel,
          ms: Math.round(performance.now() - start),
        });
        if (options.expectChallenge && signedOut && path === "/about") {
          const challenged =
            response.status === 401 && response.headers.has("www-authenticate");
          const login =
            response.status === 303 &&
            response.headers.get("location") === "/account";
          await response.body?.cancel();
          if (!cookie?.includes("__Host-poppy=") || (!challenged && !login))
            return route.abort();
          return route.fulfill({
            status: 200,
            body: "",
            contentType: "text/plain",
          });
        }
        if (response.status !== (bound ? 303 : 200)) return route.abort();
        const safe = {
          "content-type": "text/html",
          "content-security-policy":
            "default-src 'none'; form-action 'self'; base-uri 'none'",
        };
        if (path === join) {
          const name = bound ? "__Host-poppy=" : "__Host-poppy_join=";
          const value = response.headers
            .getSetCookie()
            .find((c) => c.startsWith(name));
          if (!value) return route.abort();
          safe["set-cookie"] = value;
        }
        // Never forward Location. Only the fixed product page may follow the POST.
        await route.fulfill({
          status: 200,
          headers: safe,
          body: bound ? "" : await response.text(),
        });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    await page.goto(origin + join);
    code = await page.locator('input[name="code"]').inputValue();
    if (!code || code.length > 1024) throw Error("Invalid join code");
    await session.authorizeBrowserCode(code, { signedOut });
    await Promise.all([
      page.waitForEvent("load"),
      page.locator("form button").click(),
    ]);
    if (!(await context.cookies(origin)).some((c) => c.name === "__Host-poppy"))
      throw Error("Missing browser binding");
    await page.goto(`${origin}/about`);
    if (options.expectChallenge && signedOut && !queue.length) return null;
    if (options.origin) {
      const text = (
        (await page.locator("main").count())
          ? await page.locator("#human main").innerText()
          : await page.locator("body").innerText()
      ).trim();
      if (
        queue.length ||
        !text.includes(options.social ? "Demo Night" : "Series A100")
      )
        throw Error("Page did not match the scenario");
      if (
        !signedOut &&
        !(options.social ? /HH-[A-Z0-9]+/ : /GPU-[A-Z0-9]+/).test(text)
      )
        throw Error("Private record missing");
      return text.slice(0, 1200);
    }
    if (
      queue.length ||
      !(await page.locator("dd").allTextContents()).includes("Series A100")
    )
      throw Error("Unexpected product");
    if (!signedOut) {
      const heading = page.getByRole("heading", {
        name: "My reservation",
        exact: true,
      });
      const reference = heading.locator("+ p.rr-block");
      if (!/^GPU-[a-z0-9-]{3,40}$/i.test(await reference.textContent()))
        throw Error(
          "Expected the signed-in demo reservation on the joined page",
        );
    }
  } finally {
    await browser.close();
  }
}
