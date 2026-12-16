import { parseOperation, userApproval } from "@descope/poppy-agent";
import { randomBytes } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
const origin = "https://sonsofanton.com",
  path = "/poppy/1.0/sandbox/orders";
const terms = {
  sku: "DEMO-001",
  quantity: 1,
  charge: { amount: "0.00", currency: "USD" },
  simulated: true,
  ships: false,
};
const cookie = "__Host-poppy-review";
const id = () => randomBytes(32).toString("base64url");
export function approvals(identity) {
  const pending = new Map();
  let next = 0;
  function expire() {
    for (const [key, item] of pending)
      if (item.until <= Date.now()) {
        pending.delete(key);
        item.session.end();
      }
  }
  const timer = setInterval(expire, 30000).unref();
  async function post(session, body, approval) {
    return session.fetch(origin + path, {
      method: "POST",
      signedOut: true,
      headers: { "content-type": "application/json" },
      body,
      approval,
    });
  }
  return {
    close() {
      clearInterval(timer);
      for (const item of pending.values()) item.session.end();
      pending.clear();
    },
    async handle(req, res, url, send, read) {
      const from = new URL(
        process.env.PUBLIC_ORIGIN ||
          "https://openbot-poppy-demo-production.up.railway.app",
      ).origin;
      if (
        req.method !== "POST" ||
        req.headers.origin !== from ||
        req.headers["content-type"] !== "application/json"
      )
        return send(403, {});
      const { decision, nonce } = await read();
      const key = req.headers.cookie?.match(
        /(?:^|; )__Host-poppy-review=([\w-]{43})(?:;|$)/,
      )?.[1];
      expire();
      const item = pending.get(key);
      const clear = () =>
        res.setHeader(
          "Set-Cookie",
          cookie + "=; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=0",
        );
      if (decision === "prepare") {
        if (pending.size >= 40 || Date.now() < next)
          return send(429, {
            error: "Please wait before trying another order.",
          });
        next = Date.now() + 5000;
        if (item) {
          pending.delete(key);
          item.session.end();
        }
        const trace = [];
        const agent = identity.account(origin, trace, true);
        const company = await agent.discover(origin);
        if (
          company.domain !== "sonsofanton.com" ||
          company.identifier !== origin ||
          company.protocolVersion !== "1.0" ||
          !company.apis.some(
            (a) =>
              a.type === "openapi" &&
              a.url === origin + "/poppy/1.0/openapi.json",
          )
        )
          throw Error("Unexpected sandbox");
        const session = agent.anonymousUser(company).session();
        let retained = false;
        try {
          if (session.operationsVersion !== "3")
            throw Error("No operations v3");
          await session.taskCoverage();
          const schema = await (
            await fetch(origin + "/poppy/1.0/openapi.json", {
              redirect: "error",
              signal: AbortSignal.timeout(6000),
            })
          ).json();
          if (
            schema.paths?.[path]?.post?.operationId !== "placeSandboxOrder" ||
            schema.servers?.[0]?.url !== origin
          )
            throw Error("No sandbox contract");
          const body = JSON.stringify({
            sku: terms.sku,
            quantity: 1,
            reference: id(),
          });
          const challenge = await post(session, body);
          if (challenge.status !== 403) throw Error("No challenge");
          const json = await challenge.json();
          const op = parseOperation(json.operation);
          if (
            json.error !== "approval_required" ||
            !isDeepStrictEqual(op.terms, terms) ||
            op.expiresAtMs <= Date.now() ||
            op.summary !==
              "Record a sandbox order for 1 × Demo Sample. No payment or shipping."
          )
            throw Error("Unexpected terms");
          const ticket = id(),
            nonce = id();
          const until = Math.min(Date.now() + 300000, op.expiresAtMs);
          pending.set(ticket, { session, op, body, nonce, until });
          retained = true;
          res.setHeader(
            "Set-Cookie",
            cookie +
              "=" +
              ticket +
              "; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=300",
          );
          return send(200, {
            answer: op.summary,
            review: { nonce, until },
            trace: [
              {
                name: "Operations v3",
                detail: path,
                status: "HTTP 403 · Approval required",
              },
            ],
          });
        } finally {
          if (!retained) session.end();
        }
      }
      if (
        !item ||
        item.nonce !== nonce ||
        !["approve", "decline"].includes(decision)
      )
        return send(409, {
          error: "Review expired or already used. Start a fresh review.",
        });
      pending.delete(key);
      clear();
      try {
        if (decision === "decline")
          return send(200, {
            answer: "Declined. No approval was sent.",
            trace: [
              {
                name: "User decision",
                detail: "Closed in Probe",
                status: "Declined",
              },
            ],
          });
        const result = await post(
          item.session,
          item.body,
          userApproval(item.op),
        );
        const order = await result.json();
        const { reference, order_id, ...received } = order;
        if (
          result.status !== 201 ||
          !isDeepStrictEqual(received, terms) ||
          reference !== JSON.parse(item.body).reference ||
          !/^ord_[\w-]+$/.test(order_id)
        )
          return send(409, {
            error:
              "The sandbox did not confirm these terms. Check its records before trying again.",
          });
        return send(200, {
          answer:
            "Sons of Anton recorded a simulated order for one Demo Sample. No charge or shipping.",
          trace: [
            {
              name: "User approval",
              detail: order_id,
              status: "HTTP 201 · Recorded",
            },
          ],
        });
      } finally {
        item.session.end();
      }
    },
  };
}
