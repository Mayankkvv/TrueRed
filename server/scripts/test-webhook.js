import "dotenv/config";
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import mongoose from "mongoose";
import Run from "../src/models/Run.js";

const url = `http://127.0.0.1:${process.env.PORT || 4000}/webhooks/github`;
const repository = `test/truered-${randomUUID()}`;
const push = {
  ref: "refs/heads/feature/demo",
  repository: { full_name: repository },
  after: "a".repeat(40),
  deleted: false,
};
const body = JSON.stringify(push);
const ids = new Set();

function sign(data) {
  return "sha256=" + createHmac("sha256", process.env.GITHUB_WEBHOOK_SECRET)
    .update(data).digest("hex");
}

async function send({ id = randomUUID(), event = "push", data = body, signature = sign(data) } = {}) {
  const headers = { "Content-Type": "application/json", "X-GitHub-Event": event };
  if (id) {
    ids.add(id);
    headers["X-GitHub-Delivery"] = id;
  }
  if (signature) headers["X-Hub-Signature-256"] = signature;
  return fetch(url, { method: "POST", headers, body: data });
}

async function check(label, status, options, expected) {
  const response = await send(options);
  console.log(label, response.status);
  assert.equal(response.status, status);
  if (expected) assert.deepEqual(await response.json(), expected);
}

await mongoose.connect(process.env.MONGODB_URI);
try {
  const id = randomUUID();
  await check("ping", 200, { event: "ping" });
  await check("push", 202, { id });
  await check("duplicate", 200, { id }, { duplicate: true });
  const run = await Run.findOne({ deliveryId: id, repository });
  assert.equal(run.branch, "feature/demo");
  assert.equal(run.commitId, push.after);
  assert.equal(run.status, "queued");
  assert(run.createdAt && run.updatedAt);

  const pair = { id: randomUUID() };
  const results = await Promise.all([send(pair), send(pair)]);
  const codes = results.map(r => r.status).sort();
  console.log("simultaneous", codes);
  assert.deepEqual(codes, [200, 202]);
  assert.deepEqual(await results.find(r => r.status === 200).json(), { duplicate: true });
  assert.equal(await Run.countDocuments({ deliveryId: pair.id }), 1);

  const ignored = { ignored: true };
  const change = fields => ({ data: JSON.stringify({ ...push, ...fields }) });
  await check("issues", 200, { event: "issues" }, ignored);
  await check("deletion", 200, change({ deleted: true, after: "0".repeat(40) }), ignored);
  await check("tag", 200, change({ ref: "refs/tags/v1" }), ignored);
  await check("missing delivery", 400, { id: null });
  for (const field of ["ref", "repository", "after"]) {
    await check("missing " + field, 400, change({ [field]: undefined }));
  }
  await check("invalid JSON", 400, { data: "{" });
  await check("wrong", 401, { signature: "sha256=" + "0".repeat(64) });
  await check("missing signature", 401, { signature: null });
  await check("malformed", 401, { signature: "sha256=abc" });
  await check("changed body", 401, { data: body + " ", signature: sign(body) });
  const limit = body.padEnd(5 * 1024 * 1024);
  await check("5 MiB", 202, { data: limit });
  await check("over limit", 413, { data: limit + " " });
  assert.equal(await Run.countDocuments({ repository }), 3);
} finally {
  const filter = { repository, deliveryId: { $in: [...ids] } };
  const result = await Run.deleteMany(filter);
  console.log("test runs deleted", result.deletedCount);
  await mongoose.disconnect();
}
