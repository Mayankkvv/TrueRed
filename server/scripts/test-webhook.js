import "dotenv/config";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";

const url = `http://127.0.0.1:${process.env.PORT || 4000}/webhooks/github`;
const body = '{ "sample": true }';

function sign(payload) {
  const hash = createHmac("sha256", process.env.GITHUB_WEBHOOK_SECRET)
    .update(payload)
    .digest("hex");
  return `sha256=${hash}`;
}

async function check(label, event, status, payload = body, signature = sign(payload)) {
  const headers = {
    "Content-Type": "application/json",
    "X-GitHub-Event": event,
    "X-GitHub-Delivery": randomUUID(),
  };
  if (signature) headers["X-Hub-Signature-256"] = signature;

  const response = await fetch(url, { method: "POST", headers, body: payload });
  console.log(label, response.status);
  assert.equal(response.status, status);
  if (event === "issues") assert.deepEqual(await response.json(), { ignored: true });
}

await check("ping", "ping", 200);
await check("push", "push", 202);
await check("ignored", "issues", 200);
await check("wrong", "push", 401, body, "sha256=" + "0".repeat(64));
await check("missing", "push", 401, body, null);
await check("malformed", "push", 401, body, "sha256=abc");
await check("changed whitespace", "push", 401, body.trimEnd() + " ", sign(body));

const atLimit = JSON.stringify("a".repeat(5 * 1024 * 1024 - 2));
await check("5 MiB", "push", 202, atLimit);
await check("over limit", "push", 413, atLimit + " ");
