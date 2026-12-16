import scenarios from "./scenarios.json" with { type: "json" };
import { readMcp } from "./stock.mjs";
import { readProduct, join } from "./browser.mjs";
export function profile(domain) {
  if (!Object.hasOwn(scenarios, domain)) throw Error("Unknown lab host");
  const social = domain.startsWith("social-");
  const name = domain.split(".")[0].replace(/^social-/, "");
  const web = name === "journey" || name.startsWith("web");
  const support = name === "journey" || name === "support";
  const scopes = [];
  if (name === "journey" || name.endsWith("login"))
    scopes.push("poppy:browser-sign-in");
  if (name === "journey" || /-(closed|mixed)$/.test(name))
    scopes.push("sandbox:read");
  return { social, name, web, support, scopes, origin: "https://" + domain };
}
export async function checkScenario(
  domain,
  user,
  { send = fetch, support = false } = {},
) {
  const { origin, social, name, web, scopes, support: chat } = profile(domain);
  const company = user.company;
  if (
    company.domain !== domain ||
    company.protocolVersion !== "1.0" ||
    company.identifier !== origin
  )
    throw Error("Unexpected company");
  const session = user.session(),
    signedOut = !user.signedIn;
  const trace = [
      {
        name: "Poppy 1.0",
        detail: domain,
        status: signedOut ? "Guest" : "Signed in",
      },
    ],
    answers = [];
  const signal = AbortSignal.timeout(28000);
  const record = (name, detail, status) => trace.push({ name, detail, status });
  const read = (url, init = {}) =>
    session.fetch(url, { ...init, signal, signedOut, redirect: "error" });
  let listing, personal;
  const page = async () => {
    if (
      !web ||
      company.webDisabled ||
      company.browserSessionEndpoint !== origin + join
    )
      throw Error("Browser unavailable");
    const steps = [];
    const text = await readProduct(session, steps, signal, signedOut, {
      origin,
      social,
      expectChallenge: name === "web-login" && signedOut,
      send,
    });
    record(
      "Chromium",
      steps.map((s) => s.method + " " + s.action + " " + s.status).join(" · "),
      "Joined",
    );
    if (text === null) {
      record("Private page", "/about", "Sign-in required");
      return;
    }
    if (name !== "journey" && !answers.includes(text)) answers.push(text);
  };
  try {
    await session.taskCoverage();
    if (web) await page();
    for (const type of ["mcp", "openapi"]) {
      if (
        name !== "journey" &&
        !name.startsWith(type === "mcp" ? "mcp" : "api")
      )
        continue;
      const rpc = type === "mcp",
        url = origin + (rpc ? "/mcp" : "/openapi.json");
      if (!company.apis.some((a) => a.type === type && a.url === url))
        throw Error("Missing API declaration");
      const schema = rpc
        ? null
        : await (await send(url, { redirect: "error", signal })).json();
      if (
        schema &&
        schema.servers?.some((s) => s.url !== origin && s.url !== origin + "/")
      )
        throw Error("Unexpected API server");
      for (const priv of [false, true]) {
        if (priv ? !scopes.length : name.endsWith("closed")) continue;
        const op = priv
          ? social
            ? "my_invitation"
            : "my_reservation"
          : social
            ? "demo_night"
            : "gpu_listing";
        const path = priv ? "/api/private" : "/api/public";
        if (!rpc && schema?.paths?.[path]?.get?.operationId !== op)
          throw Error("Unexpected operation");
        let value;
        try {
          if (rpc) value = await readMcp(url, read, priv, !signedOut, op);
          else {
            const res = await read(origin + path);
            if (res.status === 401 && res.headers.has("www-authenticate"))
              value = { challenge: true };
            else if (res.ok) value = await res.json();
            else throw Error("HTTP " + res.status);
          }
        } catch (e) {
          if (
            priv &&
            signedOut &&
            /401|Unauthorized|sign_in_required/i.test(e.message)
          )
            value = { challenge: true };
          else throw e;
        }
        if (priv && signedOut && value?.challenge) {
          record(type, op, "Sign-in required");
          continue;
        }
        if (
          (priv && signedOut) ||
          value?.simulated !== true ||
          (priv && !value.reference) ||
          (!priv && !(social ? value.start : value.model))
        )
          throw Error("Unexpected lab response");
        if (priv) personal = value;
        else listing = value;
        record(type, op, "Verified");
        const line = Object.entries(value)
          .filter(
            ([k, v]) =>
              k !== "simulated" && ["string", "number"].includes(typeof v),
          )
          .map(([k, v]) => k.replaceAll("_", " ") + " · " + v)
          .join("\n");
        if (!answers.includes(line)) answers.push(line);
      }
    }
    if (listing && personal) {
      const minutes = (v) => {
        const match = /(\d{2}):(\d{2})$/.exec(v);
        return match ? Number(match[1]) * 60 + Number(match[2]) : NaN;
      };
      if (social) {
        const difference = minutes(listing.start) - minutes(personal.call_time);
        if (Number.isFinite(difference) && difference >= 0)
          answers.unshift(
            "Arrive " + difference + " minutes before Demo Night starts.",
          );
      } else if (
        name === "mcp-mixed" &&
        Number.isFinite(listing.price_usd - personal.locked_usd)
      ) {
        answers.unshift(
          "You saved $" +
            (listing.price_usd - personal.locked_usd) +
            " against the listed price.",
        );
      } else if (name === "api-mixed") {
        const [start, end] = listing.pickup_hours.split("–").map(minutes);
        const time = minutes(personal.pickup);
        if ([start, end, time].every(Number.isFinite))
          answers.unshift(
            time >= start && time <= end
              ? "Your pickup falls within shop hours."
              : "Your pickup falls outside shop hours.",
          );
      }
    }
    if (chat && support) {
      const question = social
        ? "Can I bring a guest to Demo Night?"
        : "What happens if I am late to collect a GPU?";
      const { conversation, ...reply } = await session.conversations().start(
        {
          text: question,
          context: { locale: "en-US", user_available: true },
        },
        { wait: 2 },
      );
      try {
        const message = (
          reply.update.events.length
            ? reply.update
            : await conversation.readAll({ wait: 2 })
        ).events?.find((e) => e.message?.role === "company")?.message.text;
        if (!message) throw Error("No support response " + Object.keys(reply));
        answers.push(message);
        record("Support", question, "Answered");
      } finally {
        await conversation.close();
      }
    }
    if (name === "journey" && support) await page();
    const needsLogin = signedOut && scopes.length > 0;
    if (needsLogin)
      answers.push("Sign in with Sons of Anton to read the private details.");
    if (chat && !support)
      answers.push(
        "You can ask the lab’s support agent about " +
          (social ? "bringing a guest." : "late pickup."),
      );
    return {
      answer: answers.join("\n\n"),
      trace,
      needsLogin,
      askSupport: chat && !support,
    };
  } finally {
    session.end();
  }
}
