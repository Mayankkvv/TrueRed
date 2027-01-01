import "dotenv/config";
import { execFile } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { promisify } from "node:util";
import mongoose from "mongoose";
import { connectDB } from "../src/db.js";
import Run from "../src/models/Run.js";
import TestResult from "../src/models/TestResult.js";
import { connectQueue, queue } from "../src/queue.js";

const mode = process.argv[2];
if (!["serial", "batch"].includes(mode)) throw new Error("Use serial or batch");
const repository = "Mayankkvv/TrueRed-demo";
const commit = "3fd283226354164e3587fcb640b37c3dae475ceb";
const body = JSON.stringify({ repository: { full_name: repository }, after: commit, ref: "refs/heads/main" });
const signature = createHmac("sha256", process.env.GITHUB_WEBHOOK_SECRET).update(body).digest("hex");
const url = `http://127.0.0.1:${process.env.PORT || 4000}/webhooks/github`;
const deliveries = [];
const samples = [];
let sampling = true;

async function submit() {
  const delivery = randomUUID();
  const response = await fetch(url, {
    method: "POST", body,
    headers: {
      "Content-Type": "application/json", "X-GitHub-Event": "push",
      "X-GitHub-Delivery": delivery, "X-Hub-Signature-256": "sha256=" + signature,
    },
  });
  if (response.status !== 202) throw new Error(`Webhook returned ${response.status}`);
  deliveries.push(delivery);
  const deadline = Date.now() + 600_000;
  while (Date.now() < deadline) {
    const run = await Run.findOne({ deliveryId: delivery }).lean();
    if (run?.finishedAt) return run;
    await wait(500);
  }
  throw new Error("Timed out waiting for Run");
}

async function monitor() {
  const exec = promisify(execFile);
  while (sampling) {
    const { stdout } = await exec("docker", ["stats", "--no-stream", "--no-trunc",
      "--format", "{{.ID}} {{.MemUsage}}"], { timeout: 15000 });
    const sample = new Map();
    for (const [, id, value, unit] of stdout.matchAll(/^(\S+) ([\d.]+)(KiB|MiB|GiB)/gm)) {
      sample.set(id, Number(value) * { KiB: 1 / 1024, MiB: 1, GiB: 1024 }[unit]);
    }
    samples.push(sample);
  }
}

async function cleanup() {
  const runs = await Run.find({ deliveryId: { $in: deliveries } }).select("deliveryId");
  for (const run of runs) {
    const job = await queue.getJob(run.id);
    if (job) {
      for (let i = 0; i < 40 && await job.isActive(); i++) await wait(250);
      if (await job.isActive()) throw new Error(`Still active: ${run.id}`);
      await job.remove();
    }
    await TestResult.deleteMany({ runId: run._id });
    await Run.deleteOne({ _id: run._id, deliveryId: run.deliveryId });
  }
  console.log("Cleaned up", runs.length, "Runs");
}

await connectDB();
await connectQueue();
let monitorError;
const stats = monitor().catch(error => { monitorError = error; });
try {
  const runs = [];
  if (mode === "serial") {
    for (let i = 0; i < 5; i++) runs.push(await submit());
  } else {
    const batch = await Promise.allSettled(Array.from({ length: 6 }, submit));
    const failure = batch.find(item => item.status === "rejected");
    if (failure) throw failure.reason;
    runs.push(...batch.map(item => item.value));
  }
  sampling = false;
  await stats;
  if (monitorError) throw monitorError;
  const ids = runs.map(run => run.steps[0].output.trim());
  const rows = runs.sort((a, b) => a.startedAt - b.startedAt).map(run => ({
    queue: run.startedAt - run.createdAt,
    ...Object.fromEntries(run.steps.map(step => [step.name, step.durationMs])),
    execution: run.finishedAt - run.startedAt, total: run.finishedAt - run.createdAt,
  }));
  console.table(rows);
  console.table(Object.keys(rows[0]).map(metric => {
    const values = rows.map(row => row[metric]).sort((a, b) => a - b);
    const mid = Math.floor(values.length / 2);
    const median = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
    return { metric, min: values[0], median, max: values.at(-1) };
  }));
  console.log("Span ms", Math.max(...runs.map(r => r.finishedAt)) - Math.min(...runs.map(r => r.createdAt)));
  console.log("Peak MiB", Math.max(...samples.map(s => ids.reduce((sum, id) => sum + (s.get(id) || 0), 0))));
  console.log("Samples per container", ids.map(id => samples.filter(s => s.has(id)).length));
  if (ids.some(id => !samples.some(s => s.has(id)))) throw new Error("Missing memory sample");
  if (runs.some(r => r.status !== "passed" || r.commitId !== commit)) throw new Error("Unexpected Run");
} finally {
  sampling = false;
  await stats;
  try {
    await cleanup();
  } finally {
    await queue.close();
    await mongoose.disconnect();
  }
}
