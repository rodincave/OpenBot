import { approvals } from "./approval.mjs";
import { lunaTask, taskInput } from "./luna.mjs";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { z } from "zod";
import { McpClient } from "../business-intelligence/eval/mcp.ts";
import { createAccess } from "./access.mjs";
import { createIdentity } from "./identity.mjs";
import { fields } from "./run.mjs";
import { start } from "./server.mjs";

export async function startWeb(checkout, port = 0, publicOrigin, encoded) {
  if (publicOrigin && checkout)
    throw Error("Hosted mode excludes local fixtures");
  const identity = publicOrigin
    ? await createIdentity(publicOrigin, encoded)
    : undefined;
  const access = identity && createAccess(identity, publicOrigin);
  const review = identity && approvals(identity);
  let nextRun = 0;
  const connector = await start(checkout, 0, true, identity);
  const bot = new McpClient(connector.url);
  const files = {
    "/": ["index.html", "text/html"],
    "/client.js": ["client.js", "text/javascript"],
    "/client.css": ["client.css", "text/css"],
  };
  let busy = false;
  const server = createServer(async (req, res) => {
    const host = publicOrigin
      ? new URL(publicOrigin).host
      : `127.0.0.1:${server.address().port}`;
    const done = (code, obj) =>
      res
        .writeHead(code, { "Content-Type": "application/json" })
        .end(JSON.stringify(obj));
    res.setHeader(
      "Content-Security-Policy",
      "default-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    );
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Content-Type-Options", "nosniff");
    if (req.method === "GET" && req.url === "/health")
      return done(200, { ok: true });
    if (req.headers.host !== host) return done(403, {});
    if (req.method === "GET" && identity?.documents.has(req.url))
      return done(200, identity.documents.get(req.url));
    try {
      const webOrigin = publicOrigin ?? `http://${host}`;
      const url = new URL(req.url, webOrigin);
      if (url.origin !== webOrigin) return done(403, {});
      async function read() {
        let raw = "";
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > 2000)
            throw new RangeError("Request body is too large");
        }
        return JSON.parse(raw);
      }
      if (req.url === "/agent") {
        if (
          !identity ||
          !process.env.OPENAI_API_KEY ||
          !process.env.RAILWAY_VOLUME_MOUNT_PATH
        )
          return done(503, { error: "Inference is not enabled." });
        if (
          req.method !== "POST" ||
          req.headers.origin !== "https://areyoupoppyready.com" ||
          req.headers["content-type"] !== "application/json"
        )
          return done(403, { error: "Open the hosted Probe." });
        const input = taskInput.safeParse(await read());
        if (!input.success)
          return done(400, {
            error: "Choose a listed site and enter a short task.",
          });
        if (busy || Date.now() < nextRun)
          return done(429, {
            error: "Another check is running. Try again shortly.",
          });
        busy = true;
        nextRun = Date.now() + 2000;
        try {
          const [status, body] = await lunaTask(input.data, bot);
          return done(status, body);
        } catch {
          return done(502, {
            error: "The task did not finish. No account actions were taken.",
          });
        } finally {
          busy = false;
        }
      }
      if (review && req.url === "/access/review")
        return await review.handle(req, res, url, done, read);
      if (access && url.pathname.startsWith("/access/"))
        return await access.handle(req, res, url, done, read);
      if (req.method === "GET" && Object.hasOwn(files, url.pathname)) {
        const [file, type] = files[url.pathname];
        const body = await readFile(new URL(`./dist/${file}`, import.meta.url));
        return res
          .writeHead(200, { "Content-Type": `${type}; charset=utf-8` })
          .end(body);
      }
      if (req.method === "GET" && req.url === "/config")
        return done(200, {
          local: Boolean(checkout),
          hosted: Boolean(identity),
        });
      if (req.method !== "POST" || req.url !== "/run") return done(404, {});
      if (
        req.headers.origin !== (publicOrigin ?? `http://${host}`) ||
        req.headers["content-type"] !== "application/json"
      )
        return done(403, {});
      const parsed = z.object(fields).safeParse(await read());
      if (!parsed.success)
        return done(400, {
          error:
            "Use a supported SOA hostname and a task of up to 300 characters.",
        });
      if (identity && parsed.data.mode !== "public") return done(403, {});
      if (busy || Date.now() < nextRun)
        return done(429, {
          error: "A check is running. Try again when it finishes.",
        });
      if (identity) nextRun = Date.now() + 2000;
      busy = true;
      try {
        const result = await bot.callTool("pap_journey", parsed.data);
        if (!result.structuredContent || result.isError)
          throw Error("Tool failed");
        return done(200, result.structuredContent);
      } finally {
        busy = false;
      }
    } catch (error) {
      if (error instanceof SyntaxError || error instanceof RangeError)
        return done(error instanceof RangeError ? 413 : 400, {
          error: "Invalid request body.",
        });
      return done(502, {
        error:
          "OpenBot could not finish the tool call. Check the lab path and try again.",
      });
    }
  });
  server.listen(port, publicOrigin ? "0.0.0.0" : "127.0.0.1");
  try {
    await once(server, "listening");
  } catch (err) {
    review?.close();
    access?.close();
    connector.close();
    throw err;
  }
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    mcp: connector.url,
    close() {
      review?.close();
      access?.close();
      server.close();
      server.closeAllConnections();
      connector.close();
    },
  };
}
if (import.meta.main) {
  const publicOrigin =
    process.env.PUBLIC_ORIGIN ||
    (process.env.RAILWAY_PUBLIC_DOMAIN
      ? `https://${process.env.RAILWAY_PUBLIC_DOMAIN}`
      : undefined);
  if (process.env.RAILWAY_ENVIRONMENT_ID && !publicOrigin)
    throw Error("Configure a Railway domain or PUBLIC_ORIGIN");
  const app = await startWeb(
    process.env.SOA_CHECKOUT,
    Number(process.env.PORT || process.env.HTTP_PORT || 39318),
    publicOrigin,
    process.env.OPENBOT_SIGNING_KEY_P8,
  );
  delete process.env.OPENBOT_SIGNING_KEY_P8;
  console.log("OpenBot PAP ·", app.url, "· MCP", app.mcp);
  process.once("SIGINT", app.close);
  process.once("SIGTERM", app.close);
}
