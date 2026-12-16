import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { origin } from "./lab.mjs";

export function listing(value) {
  if (
    value?.model !== "Series A100" ||
    !Number.isSafeInteger(value.stock) ||
    value.stock < 0 ||
    value.simulated !== true
  ) {
    throw new Error("Unexpected SOA listing");
  }
  return { model: value.model, stock: value.stock };
}

export async function compareStock(agent) {
  const company = await agent.discover(origin);
  const endpoint = `${origin}/mcp`;
  if (
    company.protocolVersion !== "1.0" ||
    company.identifier !== origin ||
    !company.apis.some((a) => a.type === "mcp" && a.url === endpoint) ||
    !company.apis.some(
      (a) => a.type === "openapi" && a.url === `${origin}/openapi.json`,
    )
  ) {
    throw new Error(
      "Expected PAP 1.0 and the SOA Journey MCP and OpenAPI declarations",
    );
  }

  // Each OpenBot tool invocation is a separate guest. Both transports
  // use that one session, but the SDK signs every request independently.
  const session = agent.anonymousUser(company).session();
  try {
    const viaMcp = await readMcp(endpoint, (url, init) =>
      session.fetch(url, { ...init, signedOut: true }),
    );
    const response = await session.fetch(`${origin}/api/public`, {
      signedOut: true,
    });
    if (!response.ok)
      throw new Error(`SOA API returned HTTP ${response.status}`);
    const viaApi = listing(await response.json());
    if (viaApi.stock !== viaMcp.stock)
      throw new Error("MCP and API stock disagree");
    return {
      ...viaMcp,
      simulated: true,
      protocol: company.protocolVersion,
      sources: ["MCP", "HTTP API"],
    };
  } finally {
    session.end();
  }
}

export async function readMcp(
  endpoint,
  send,
  privateRead = false,
  account = false,
  operation,
) {
  const name = operation ?? (privateRead ? "my_reservation" : "gpu_listing");
  const mcp = new Client({ name: "openbot-poppy-guest", version: "0.1.0" });
  try {
    await mcp.connect(
      new StreamableHTTPClientTransport(new URL(endpoint), {
        fetch: (url, init) => {
          if (String(url) !== endpoint || init?.method !== "POST") {
            throw new Error("Unexpected MCP destination or method");
          }
          return send(endpoint, init);
        },
      }),
    );
    const { tools } = await mcp.listTools();
    if (
      !tools.some(
        (t) => t.name === name && t.annotations?.readOnlyHint === true,
      )
    ) {
      throw new Error("SOA did not offer the read-only gpu_listing tool");
    }
    const result = await mcp.callTool({ name: name, arguments: {} });
    if (operation) {
      if (result.isError && result._meta?.["mcp/www_authenticate"]?.length)
        return { challenge: true };
      if (result.isError || result.content[0]?.type !== "text")
        throw Error("No tool result");
      return JSON.parse(result.content[0].text);
    }
    if (privateRead) {
      if (result.isError && result._meta?.["mcp/www_authenticate"]?.length)
        return { challenge: true };
      const item = result.content?.[0];
      if (account && !result.isError && item?.type === "text")
        return reservation(JSON.parse(item.text));
      throw new Error("Reservation unavailable");
    }
    const item = result.content?.[0];
    if (result.isError || item?.type !== "text")
      throw new Error("MCP stock lookup failed");
    return listing(JSON.parse(item.text));
  } finally {
    await mcp.close();
  }
}

export function reservation(value) {
  if (
    value?.model !== "Series A100" ||
    value.simulated !== true ||
    typeof value.pickup !== "string" ||
    value.pickup.length > 90 ||
    typeof value.reference !== "string" ||
    !/^GPU-[a-z0-9-]{3,40}$/i.test(value.reference)
  )
    throw Error("Unexpected reservation");
  return { model: value.model, pickup: value.pickup };
}
