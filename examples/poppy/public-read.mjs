// Public GETs only. Re-resolve and pin each hop, including discovery metadata.
import { lookup } from "node:dns/promises";
import { request } from "node:https";
import { isIP } from "node:net";
import ip from "ipaddr.js";
export function publicAddress(address) {
  const addr = ip.parse(address);
  if (addr.range() !== "unicast") return false;
  if (addr.kind() === "ipv6")
    return (
      addr.match(ip.parse("2000::"), 3) &&
      !addr.match(ip.parse("2001::"), 23) &&
      !addr.match(ip.parse("3fff::"), 20)
    );
  return (
    !addr.match(ip.parse("192.0.0.0"), 24) &&
    !addr.match(ip.parse("192.88.99.0"), 24)
  );
}
export async function publicRead(input, signal, metadata = false) {
  const url = new URL(input);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    url.hash ||
    url.search ||
    !url.hostname.includes(".") ||
    isIP(url.hostname) ||
    /\.(internal|localhost|local|test|invalid|onion)\.?$/i.test(url.hostname)
  )
    throw Error("Public HTTPS required");
  const answers = await lookup(url.hostname, { all: true });
  if (!answers.length || !answers.every((x) => publicAddress(x.address)))
    throw Error("Nonpublic resolution");
  const dest = answers.find((x) => x.family === 4) ?? answers[0];
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const req = request(
      url,
      {
        agent: false,
        signal,
        headers: {
          Accept: metadata ? "application/json" : "text/html",
          "Accept-Encoding": "identity",
        },
        lookup: (_, options, done) =>
          queueMicrotask(() =>
            options.all
              ? done(null, [dest])
              : done(null, dest.address, dest.family),
          ),
      },
      async (res) => {
        try {
          const chunks = [];
          let size = 0;
          for await (const part of res) {
            size += part.length;
            if (size > (metadata ? 524288 : 2000000))
              throw Error("Document too large");
            chunks.push(part);
          }
          const headers = new Headers();
          for (const key of ["content-type", "location"])
            if (res.headers[key]) headers.set(key, res.headers[key]);
          resolve(
            new Response(size ? Buffer.concat(chunks) : null, {
              status: res.statusCode,
              headers,
            }),
          );
        } catch (error) {
          reject(error);
        }
      },
    );
    req.on("error", reject);
    req.end();
  });
}
