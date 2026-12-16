// Only the network boundary is local. SOA verifies the real signed requests.
import { once } from "node:events";
import { request } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { clientMetadata, jwks, PoppyAgent } from "@descope/poppy-agent";

export const origin = "https://journey.sonsofanton.com";

export async function openLab(checkout, fixture) {
  const origin = fixture?.origin ?? "https://journey.sonsofanton.com";
  if (!checkout)
    throw new Error(
      "Pass a trusted local Sons of Anton checkout as the first argument.",
    );
  const { createLab } = await import(
    pathToFileURL(resolve(checkout, "lab/server.mjs")).href
  );
  const clientId = "https://openbot.example/agent.json";
  const jwksUri = "https://openbot.example/jwks.json";
  const { privateKey, publicKey } = await crypto.subtle.generateKey(
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["sign", "verify"],
  );
  const kid = crypto.randomUUID();
  const redirectUri = fixture?.account
    ? "https://openbot.example/callback"
    : undefined;
  const metadata = clientMetadata({
    clientId,
    clientName: "OpenBot PAP guest",
    jwksUri,
  });
  const keys = await jwks([{ publicKey, kid }]);
  const lab = createLab({
    fetchJson: async (url) => {
      // SOA requires the array even for guest-only clients. The SDK omits empty arrays.
      if (fixture?.fetchJson) return fixture.fetchJson(url);
      if (url === clientId)
        return { ...metadata, redirect_uris: redirectUri ? [redirectUri] : [] };
      if (url === jwksUri) return keys;
      throw new Error("Unexpected identity URL");
    },
  });
  lab.listen(0, "127.0.0.1");
  await once(lab, "listening");

  // Keep the public URL in the JWT and Host header. No outgoing network requests.
  async function localFetch(input, init) {
    const req = new Request(input, init);
    const url = new URL(req.url);
    if (
      url.origin !== origin ||
      (!fixture?.account &&
        (req.headers.has("authorization") ||
          (!fixture?.browser && req.headers.has("cookie"))))
    )
      throw new Error("Only the signed-out SOA Journey lab is allowed");
    const body = req.body ? Buffer.from(await req.arrayBuffer()) : undefined;
    const socket = request({
      hostname: "127.0.0.1",
      port: lab.address().port,
      method: req.method,
      headers: { ...Object.fromEntries(req.headers), host: url.host },
      path: url.pathname + url.search,
      signal: AbortSignal.any([req.signal, AbortSignal.timeout(5000)]),
    });
    const response = once(socket, "response");
    socket.end(body);
    const [res] = await response;
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    const headers = new Headers();
    for (let i = 0; i < res.rawHeaders.length; i += 2)
      headers.append(res.rawHeaders[i], res.rawHeaders[i + 1]);
    const result = new Response(chunks.length ? Buffer.concat(chunks) : null, {
      status: res.statusCode,
      headers,
    });
    Object.defineProperty(result, "url", { value: req.url });
    return result;
  }

  return {
    localFetch,
    agent: new PoppyAgent({
      clientId,
      redirectUri,
      signingKey: { privateKey, kid },
      fetch: localFetch,
    }),
    async evidence() {
      const response = await localFetch(`${origin}/api/v1/poppy-events`);
      return (await response.json()).events;
    },
    close() {
      lab.close();
      lab.closeAllConnections();
    },
  };
}
