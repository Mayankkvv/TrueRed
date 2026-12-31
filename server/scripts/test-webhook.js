import "dotenv/config";
import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { setTimeout as sleep } from "node:timers/promises";
import { createHmac, randomUUID } from "node:crypto";
import mongoose from "mongoose";
import Run from "../src/models/Run.js";
import { connectQueue, queue } from "../src/queue.js";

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
  return fetch(url, { method: "POST", headers, body: data, signal: AbortSignal.timeout(5000) });
}

async function check(label, status, options, expected) {
  const response = await send(options);
  console.log(label, response.status);
  assert.equal(response.status, status);
  if (expected) assert.deepEqual(await response.json(), expected);
}

async function testOutage() {
  assert.equal(process.env.REDIS_URL, "redis://127.0.0.1:6379");
  const id = randomUUID();
  try {
    execFileSync("docker", ["compose", "stop", "redis"]);
    const start = Date.now();
    await check("Redis down", 500, { id });
    console.log("failure latency (ms)", Date.now() - start);
    const boot = spawnSync(process.execPath, ["src/index.js"], {
      env: { ...process.env, PORT: "0" }, timeout: 8000, encoding: "utf8",
    });
    console.log(boot.stderr.trim(), "exit", boot.status);
    assert.equal(boot.status, 1);
    assert.match(boot.stderr, /Redis startup/);
    assert.doesNotMatch(boot.stdout, /listening/);
  } finally {
    execFileSync("docker", ["compose", "start", "redis"]);
    await sleep(2000);
  }
  const saved = await Run.findOne({ repository, deliveryId: id });
  assert.equal(saved.status, "queued");
  assert(!await queue.getJob(saved.id));
  await check("recovery", 200, { id }, { duplicate: true });
  assert(await queue.getJob(saved.id));
}

await connectQueue();
await mongoose.connect(process.env.MONGODB_URI);
const outage = process.argv.includes("--outage");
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
  if (outage) await testOutage();
  const runs = await Run.find({ repository });
  assert.equal(runs.length, outage ? 4 : 3);
  const waiting = await queue.getWaiting();
  for (const run of runs) {
    const jobs = waiting.filter(job => job.id === run.id || job.data.runId === run.id);
    assert.equal(jobs.length, 1);
    assert.equal(jobs[0].id, run.id);
    assert.deepEqual(jobs[0].data, { runId: run.id });
  }
  console.log("one waiting job per run", runs.length);
} finally {
  const filter = { repository, deliveryId: { $in: [...ids] } };
  try {
    for (const run of await Run.find(filter)) await queue.remove(run.id);
    const result = await Run.deleteMany(filter);
    console.log("test runs deleted", result.deletedCount);
  } finally {
    await Promise.all([queue.close(), mongoose.disconnect()]);
  }
}
