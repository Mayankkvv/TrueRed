import "dotenv/config";
import { Worker } from "bullmq";
import mongoose from "mongoose";
import { connectDB } from "./db.js";
import { jobOptions } from "./jobOptions.js";
import Run from "./models/Run.js";
import { runTests } from "./runner.js";

async function processRun(job) {
  // Jobs already waiting before the retry policy was added have zero attempts.
  if (!job.opts.attempts) Object.assign(job.opts, jobOptions);
  const { runId } = job.data;
  const active = { _id: runId, status: { $in: ["queued", "running"] } };
  let steps = [];
  try {
    const run = await Run.findOneAndUpdate(active, {
      $set: { status: "running", startedAt: new Date(), steps: [] },
      $unset: { finishedAt: 1 },
    }, { returnDocument: "after" });
    if (!run) return;

    const result = await runTests(run);
    steps = result.steps;
    if (result.status === "error") throw new Error("Runner error");
    await Run.updateOne(active, {
      status: result.status, steps, finishedAt: new Date(),
    });
    console.log(runId, result.status);
  } catch {
    if (job.attemptsMade + 1 >= job.opts.attempts) {
      await Run.updateOne(active, { status: "error", steps, finishedAt: new Date() });
    }
    throw new Error("TrueRed could not finish the Run");
  }
}

if (!process.env.REDIS_URL) throw new Error("REDIS_URL is required");
await connectDB();
await Run.init();

const worker = new Worker("runs", processRun, {
  connection: { url: process.env.REDIS_URL, maxRetriesPerRequest: null },
  concurrency: 1,
});
worker.on("error", () => console.error("Worker connection error"));
worker.on("failed", job => console.error("Attempt failed", job?.id, job?.attemptsMade));
worker.on("ready", () => console.log("Worker ready"));

async function shutdown() {
  await worker.close();
  await mongoose.disconnect();
  console.log("Worker stopped");
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
