# OpenBot PAP lab

Try [the hosted client](https://openbot-poppy-demo-production.up.railway.app/)
or run it from this directory with Node 24.12+ and Bun 1.3.6.

```sh
bun install --frozen-lockfile --ignore-scripts
bun run web
```

Open http://127.0.0.1:39318/ and keep `journey.sonsofanton.com`. Click **Run task**.
The client discovers PAP 1.0, lists tools, calls `gpu_listing`, reads the HTTP API
and compares the results. Try “My reservation via MCP” and “My reservation via API”.
The task runner is a guest. Both reservation tasks should ask for sign-in. MCP can return a tool error inside HTTP 200.

### Try account access on Railway

Under **Account access**, choose **Read reservations**, **Sign in the agent’s browser**, or both. **Connect Sons of Anton** takes you to the company’s own demo sign-in and consent page. Use a fictional account. You can deny the request there. The panel shows the scopes that Sons of Anton actually grants and the PAR and token exchange statuses.

**Read via HTTP** and **Read via MCP** require `sandbox:read`. **Open signed-in browser** requires `poppy:browser-sign-in` and uses a fresh browser on the server. Request one permission and try the other action to see the scope denial. **Disconnect** revokes the grant. Access is held in memory for up to 15 minutes, bound to a browser cookie, and cleared on service restart. The UI shows the demo pickup time and request statuses. Tokens, account identifiers and pickup references stay out of the UI and the public replay links.
On hosted Journey, “Open the product page” starts fresh Chromium, authorizes
the browser with a signed guest request, binds its cookie and reads the model
from the product page. Only the Journey join form and product page are loaded.
Scripts, redirects and other requests are blocked. Other browser routes offer
a manual link. A manual visit does not join a PAP session.

This standalone example uses the OpenBot UI components and evaluation MCP client
to call the local `pap_journey` connector. Task selection uses keywords. It does
not run the full OpenBot chat stack or a language model. Use fictional data.
Only the listed SOA hosts and read-only operations are supported.

- Local **Public sandbox** reads the live site unsigned.
- **Signed local lab** requires `SOA_CHECKOUT` below. It uses a fresh local SOA server.
- Railway signs guest reads with a dedicated server-side key. The timeline
  compares signed actions and statuses with new verified sessions in the public
  SOA feed for that case. A replay link requires one match twice within 3.5 seconds.
  This is correlation. The feed masks the client identity and concurrent runs
  can prevent attribution. The signed-in controls use a separate client ID and do not generate replay links.

## Verify

```sh
bun run build
./node_modules/.bin/playwright install chromium webkit
# Real network reads against SOA and the hosted demo
LIVE=1 node --experimental-transform-types browser.integration.mjs
node railway.integration.mjs
# Local Journey checkout with dependencies installed
export SOA_CHECKOUT=/absolute/path/to/sons-of-anton
bun run test
node --experimental-transform-types hosted.integration.mjs
node --experimental-transform-types browser.integration.mjs
WEBKIT=1 node --experimental-transform-types browser.integration.mjs
node account.integration.mjs
node --experimental-transform-types access.integration.mjs
```

The hosted integration test routes SOA to loopback and checks key lookup,
signature verification, stable identity across restarts, a real headless browser join,
delayed events and ambiguous matches.
The isolated account test uses Chromium to approve a fictional account, passes
the intercepted redirect to the SDK, reads the private API and binds a browser
to that session. It checks that the product page shows the same reservation.
The access integration test uses the deployed app’s routes against an isolated issuer. It verifies authorization in the initiating browser, declined consent, both scopes in isolation, access through HTTP, MCP and a joined browser, and disconnect.

## Stage one Railway replica

Run `sh stage.sh` and use only the printed directory as the Docker build context.
The Dockerfile starts `node --experimental-transform-types web.mjs` in
`/srv/examples/poppy`. Set `PORT=8080` or `HTTP_PORT=8080` and provide
`RAILWAY_PUBLIC_DOMAIN` (hostname) or `PUBLIC_ORIGIN` (bare HTTPS origin).
Check `/health`. Only the web listener binds all interfaces.
Set the service secret `OPENBOT_SIGNING_KEY_P8` to a dedicated P-256 private
key encoded as Base64 PKCS#8 DER, without PEM headers. Never include it in
the build context. The process imports a non-exportable signing key.
`/agent.json` points to the canonical `/agents/<fingerprint>/agent.json` and
public JWKS. Rotating the key changes both URLs. Keep one replica and leave
`SOA_CHECKOUT` unset on Railway. No model credentials are required.

## Optional custom MCP connection

Ask your Bot to compare the stock of a fictional GPU through two interfaces.
The read-only `pap_guest_stock` tool opens a new anonymous [PAP 1.0 session](https://personalagentprotocol.org/docs/1.0/spec)
for each call. It discovers Sons of Anton, calls `gpu_listing` over MCP, then reads
the public HTTP API described by the site. It returns stock only if both agree.

### Run locally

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

### What the connector tests prove

The [OpenBot evaluation client](../business-intelligence/eval/mcp.ts) discovers the tool
and calls it twice over HTTP. The lab checks the delegated signatures. Its event
log must show the four MCP requests and the API read linked to one guest per call,
with distinct visitors and sessions between calls. A separate test expects an HTTP
401 and a scope challenge when a signed guest asks for a private reservation.

The [Poppy SDK](https://github.com/descope/poppy-agent) handles discovery, key
delegation and signing. The client identity and public key resolve in memory.
The private key is ephemeral. The lab expects an explicit empty redirect list
for this guest client. In this connector test all Journey requests go over loopback, including discovery.
There is no public replay, OAuth login, model invocation or browser control.

## Hosted Alpic Probe

[Open the hosted Probe](https://areyoupoppyready.com/#/probe). The directory Worker relays short public tasks to this service. Only the selected hostname, question and public evidence go to the model. Never enter credentials. Use the lab buttons for deterministic checks. The 19 active profiles and the separate [zero-cost operation](https://areyoupoppyready.com/#/probe?host=sonsofanton.com) do not use inference. A lab account lives in memory for up to 15 minutes. The account cookie is separate from a single-use sandbox review. Neither is passed to the model. Direct sign-in returns to the public UI and resumes the selected read. An order requires an explicit decision on the exact review.

Use one Railway replica, mount a persistent volume at /data, and set PUBLIC_ORIGIN, OPENBOT_SIGNING_KEY_P8 and OPENAI_API_KEY on the service. The volume stores the operator key and SQLite daily counter. The public model limit is 25 tasks per UTC day across visitors and restarts. Each task uses at most four responses capped at 650 output tokens each. The counter reserves capacity before inference and counts interrupted tasks. This is a task limit, not a price guarantee. Keep a provider spending limit.

### Local verification with no inference

Use Node 24 and set SOA_CHECKOUT to a local Sons of Anton checkout with dependencies installed. Use a disposable directory for the test operator key. The following integration runs only use local company fixtures.

```sh
node --test quota.test.mjs
RAILWAY_VOLUME_MOUNT_PATH="$(mktemp -d)" node scenario.integration.mjs
node approval.integration.mjs
node --experimental-transform-types routed.integration.mjs
node --experimental-transform-types access.integration.mjs
```

The signed matrix checks every active scenario including private challenges, fictional consent and sign-out. The routing test supplies the model's tool choice and verifies the same session in browser, HTTP and MCP events. The approval test checks foreign cookies, wrong nonces, both decisions and replay. No production key is needed for these tests.
