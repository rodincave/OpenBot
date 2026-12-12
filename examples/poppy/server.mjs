import { once } from "node:events";
import { createServer } from "node:http";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import { openLab } from "./lab.mjs";
import { compareStock } from "./stock.mjs";

export async function start(checkout, port = 0) {
  const lab = await openLab(checkout);
  const http = createServer(async (req, res) => {
    if (
      req.headers.host !== `127.0.0.1:${http.address().port}` ||
      req.headers.origin
    ) {
      res.writeHead(403).end();
      return;
    }
    if (req.url !== "/mcp" || req.method !== "POST") {
      res.writeHead(405, { Allow: "POST" }).end();
      return;
    }
    const server = new McpServer({
      name: "openbot-poppy-guest",
      version: "0.1.0",
    });
    const transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    res.once("close", () => void server.close());
    server.registerTool(
      "pap_guest_stock",
      {
        description:
          "Compare simulated Series A100 stock via MCP and HTTP API in one signed PAP guest session on the local Sons of Anton lab.",
        annotations: {
          readOnlyHint: true,
          destructiveHint: false,
          openWorldHint: false,
        },
      },
      async () => {
        try {
          const result = await compareStock(lab.agent);
          return {
            content: [{ type: "text", text: JSON.stringify(result) }],
            structuredContent: result,
          };
        } catch {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: "Could not confirm matching stock through both SOA interfaces. Check discovery, session verification and the lab version.",
              },
            ],
          };
        }
      },
    );
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    }
  });
  try {
    http.listen(port, "127.0.0.1");
    await once(http, "listening");
  } catch (error) {
    lab.close();
    throw error;
  }
  return {
    url: `http://127.0.0.1:${http.address().port}/mcp`,
    evidence: lab.evidence,
    close() {
      http.close();
      http.closeAllConnections();
      lab.close();
    },
  };
}

if (import.meta.main) {
  const app = await start(process.argv[2], 39317);
  console.log("OpenBot custom MCP:", app.url);
  process.once("SIGINT", app.close);
  process.once("SIGTERM", app.close);
}
