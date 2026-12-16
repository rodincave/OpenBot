import scenarios from "./scenarios.json" with { type: "json" };
const hosts = [...new Set([...directory, ...Object.keys(scenarios)])];
import { publicRead } from "./public-read.mjs";
import { chromium } from "playwright";
import { discover } from "@descope/poppy-agent";
import { z } from "zod";
import directory from "./directory.json" with { type: "json" };
import { run } from "./run.mjs";

const journey = "journey.sonsofanton.com";
const clerk = "https://clerk.com";
const issuer = "https://clerk.clerk.com";
const join = issuer + "/v1/poppy/browser_sessions";
export const browserFields = {
  domain: z.enum(hosts),
  action: z.enum(["read", "join"]),
  link: z.string().trim().min(1).max(100).optional(),
};

// This connector accepts a visible link label, never an arbitrary URL, script, or selector.
export async function browserUse(input, identity) {
  const { domain, action, link } = z
    .object(browserFields)
    .strict()
    .parse(input);
  const joining = action === "join";
  if (
    joining &&
    (!identity || link || ![journey, "clerk.com"].includes(domain))
  )
    throw Error("Signed join unavailable");
  if (joining && domain === journey)
    return run(
      { domain, task: "Open the product page in a browser.", mode: "public" },
      undefined,
      identity,
    );
  const home = "https://" + domain + "/";
  const steps = [];
  const result = {
    domain,
    mode: "public",
    selected: ["Browser"],
    capabilities: ["Browser"],
    steps,
    results: [],
    outcome: "incomplete",
    message: "Could not verify the browser step.",
  };
  const signal = AbortSignal.timeout(23000);
  let browser, session;
  async function send(url, init = {}) {
    const began = Date.now();
    const res = joining
      ? await fetch(url, { ...init, redirect: "manual", signal })
      : await publicRead(url, signal);
    steps.push({
      method: init.method || "GET",
      action: new URL(url).pathname,
      channel: "Browser",
      status: res.status,
      ms: Date.now() - began,
      signed: url === join + "/authorize",
    });
    return res;
  }
  try {
    if (!joining) {
      const company = await discover("https://" + domain, {
        fetch: (url, init) => {
          if (init?.method && init.method !== "GET")
            throw Error("Unexpected discovery method");
          return publicRead(url, signal, true);
        },
      });
      if (
        company.domain !== domain ||
        company.webDisabled ||
        company.browserSessionEndpoint
      )
        throw Error("Plain browsing unavailable");
    }
    if (joining) {
      const metadata = new Set([
        clerk + "/.well-known/poppy.json",
        clerk + "/.well-known/oauth-protected-resource",
        issuer + "/.well-known/oauth-authorization-server",
      ]);
      const company = await discover(clerk, {
        fetch: (url, init) => {
          if (!metadata.has(String(url)) || (init?.method || "GET") !== "GET")
            throw Error("Unexpected discovery request");
          return send(String(url), { headers: init?.headers });
        },
      });
      if (
        company.domain !== "clerk.com" ||
        company.webDisabled ||
        company.browserSessionEndpoint !== join ||
        company.identifier !== issuer
      )
        throw Error("Unexpected issuer or join endpoint");
      session = identity
        .agent(issuer, signal, send)
        .anonymousUser(company)
        .session();
    }
    browser = await chromium.launch({
      timeout: 7000,
      env: { PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: "/tmp" },
    });
    const context = await browser.newContext({
      javaScriptEnabled: false,
      serviceWorkers: "block",
      acceptDownloads: false,
    });
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    let expected,
      code,
      bound = false,
      reused = false;
    await context.route("**/*", async (route) => {
      try {
        const req = route.request();
        if (
          !expected ||
          req.frame() !== page.mainFrame() ||
          !req.isNavigationRequest() ||
          req.url() !== expected.url ||
          req.method() !== expected.method
        )
          return route.abort();
        const { url, method } = expected;
        expected = null;
        const headers = { Accept: "text/html" };
        let body;
        if (url === join) {
          const cookie = await req.headerValue("cookie");
          if (cookie) headers.cookie = cookie;
          if (bound && method === "GET") {
            const c = (await context.cookies(join)).find(
              (x) =>
                x.name === "__Host-poppy_session" &&
                x.secure &&
                x.domain === "clerk.clerk.com",
            );
            reused = Boolean(
              c?.value && cookie?.split(/; */).includes(c.name + "=" + c.value),
            );
          }
        }
        if (method === "POST") {
          if (
            !code ||
            url !== join ||
            new URLSearchParams(req.postData()).get("code") !== code
          )
            return route.abort();
          headers.origin = issuer;
          body = new URLSearchParams({ code });
        }
        const response = await send(url, { method, headers, body });
        if (response.status !== (body ? 303 : 200)) return route.abort();
        const safe = {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy":
            "default-src 'none'; form-action 'self'; base-uri 'none'",
        };
        if (url === join) {
          const cookies = response.headers
            .getSetCookie()
            .filter((c) => /^__Host-poppy[\w-]*=/.test(c));
          if (cookies.length) safe["set-cookie"] = cookies.join("\n");
          if (body)
            bound = cookies.some((c) => c.startsWith("__Host-poppy_session="));
        }
        const chunks = [];
        let size = 0;
        if (!body && response.body)
          for await (const chunk of response.body) {
            size += chunk.length;
            if (size > 2000000) throw Error("Page too large");
            chunks.push(chunk);
          }
        if (body) await response.body?.cancel();
        await route.fulfill({
          status: 200,
          headers: safe,
          body: Buffer.concat(chunks),
        });
      } catch {
        await route.abort().catch(() => {});
      }
    });
    async function visit(url) {
      expected = { url, method: "GET" };
      const res = await page.goto(url);
      if (expected || !res?.ok() || page.url() !== url)
        throw Error("Navigation failed");
    }
    if (joining) {
      await visit(join);
      const form = page.locator("form");
      if (
        (await form.getAttribute("action")) !== join ||
        (await form.getAttribute("method"))?.toLowerCase() !== "post"
      )
        throw Error("Unexpected form");
      code = await form.locator('input[name="code"]').inputValue();
      if (!code || code.length > 1024) throw Error("Missing join code");
      await session.authorizeBrowserCode(code, { signedOut: true });
      result.signed = true;
      expected = { url: join, method: "POST" };
      await Promise.all([
        page.waitForResponse(
          (r) => r.url() === join && r.request().method() === "POST",
        ),
        form.locator("button").click(),
      ]);
      if (!bound) throw Error("No session cookie");
      await visit(home);
      await visit(join);
      if (!reused) throw Error("Cookie not reused");
      result.message =
        "Clerk accepted a guest session. Chromium sent the new cookie back. Account access was not tested.";
    } else {
      await visit(home);
      const eligible = (href) => {
        const u = new URL(href, home);
        return (
          u.origin + "/" === home &&
          !u.username &&
          !u.password &&
          !u.search &&
          !u.hash &&
          /^\/[a-z0-9_/-]{1,150}$/i.test(u.pathname) &&
          !/(logout|signout|delete|unsubscribe|revoke|callback|checkout|authorize)/i.test(
            u.pathname,
          )
        );
      };
      if (link) {
        const a = page.getByRole("link", { name: link, exact: true });
        const href = await a.getAttribute("href");
        if (!href || !eligible(href)) throw Error("Unavailable link");
        const url = new URL(href, home).href;
        expected = { url, method: "GET" };
        await Promise.all([page.waitForURL(url), a.click()]);
        if (expected || page.url() !== url)
          throw Error("Unexpected navigation");
      }
      const links = await page
        .locator("a[href]")
        .evaluateAll((as) =>
          as.slice(0, 300).map((a) => [a.href, a.innerText.trim()]),
        );
      result.links = [
        ...new Set(
          links
            .filter(([href, t]) => t && t.length <= 100 && eligible(href))
            .map(([, t]) => t),
        ),
      ].slice(0, 8);
      result.pageTitle = (await page.title()).slice(0, 140);
      result.excerpt = (await page.locator("body").innerText())
        .replace(/\s+/g, " ")
        .trim()
        .slice(0, 700);
      if (!result.excerpt) throw Error("No readable content");
      result.message = link
        ? "Opened “" + link + "” in a fresh browser."
        : "Read the public homepage in Chromium.";
    }
    result.outcome = "browser";
  } catch {
    result.message =
      "The browser could not confirm this step. Check the request trace. Redirects and page scripts are disabled.";
  } finally {
    session?.end();
    await browser?.close();
  }
  return result;
}
