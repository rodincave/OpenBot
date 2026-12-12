# Try a signed Personal Agent Protocol session in OpenBot

Ask your Bot to compare the stock of a fictional GPU through two interfaces.
The read-only `pap_guest_stock` tool opens a new anonymous [PAP 1.0 session](https://personalagentprotocol.org/docs/1.0/spec)
for each call. It discovers Sons of Anton, calls `gpu_listing` over MCP, then reads
the public HTTP API described by the site. It returns stock only if both agree.

## Run locally

Use Node.js 24.12 or later in the 24.x line and Bun. This example requires a
trusted local copy of the Sons of Anton Journey lab with its dependencies installed.
It imports the lab's `lab/server.mjs` and expects its `createLab` export and
`/api/v1/poppy-events` inspector. That separate project is not bundled here.

From this directory, set the path to the root of that checkout.

```sh
export SOA_CHECKOUT=/absolute/path/to/sons-of-anton
bun install --frozen-lockfile --ignore-scripts
bun run test
bun run start "$SOA_CHECKOUT"
```

On a development OpenBot server sharing the same loopback network, enable
[`OPENBOT_ALLOW_LOOPBACK_MCP=1`](../../docs/configuration.md) for this test only.
Open **Connections → Add custom MCP**, enter `http://127.0.0.1:39317/mcp`,
and grant your Bot the stock tool. See [custom MCP servers](../../docs/plugins/mcp-by-url.md).
A Docker container on a separate network cannot reach this loopback listener.
Keep the listener local. Stop it with Ctrl+C and remove the development setting when done.

> Use pap_guest_stock. How many Series A100 GPUs are available? Do MCP and the API agree?

## What the tests prove

The [OpenBot evaluation client](../business-intelligence/eval/mcp.ts) discovers the tool
and calls it twice over HTTP. The lab checks the delegated signatures. Its event
log must show the four MCP requests and the API read linked to one guest per call,
with distinct visitors and sessions between calls. A separate test expects an HTTP
401 and a scope challenge when a signed guest asks for a private reservation.

The [Poppy SDK](https://github.com/descope/poppy-agent) handles discovery, key
delegation and signing. The client identity and public key resolve in memory.
The private key is ephemeral. The lab expects an explicit empty redirect list
for this guest client. All Journey requests go over loopback, including discovery.
There is no public replay, OAuth login, model invocation or browser control.
