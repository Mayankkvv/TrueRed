import "dotenv/config";
import { Worker } from "bullmq";
import mongoose from "mongoose";
import { connectDB } from "./db.js";
import { jobOptions } from "./jobOptions.js";
import { createPublisher } from "./live.js";
import Run from "./models/Run.js";
import TestResult from "./models/TestResult.js";
import { runTests } from "./runner.js";

async function processRun(job) {
  // Jobs already waiting before the retry policy was added have zero attempts.
  if (!job.opts.attempts) Object.assign(job.opts, jobOptions);
  const { runId } = job.data;
  const active = { _id: runId, status: { $in: ["queued", "running"] } };
  async function finish(status) {
    await Run.updateOne(active, { status, finishedAt: new Date() });
    await logs.publish({ type: "run", runId, status });
  }
  try {
    const run = await Run.findOneAndUpdate(active, {
      $set: { status: "running", startedAt: new Date(), steps: [] },
      $unset: { finishedAt: 1 },
    }, { returnDocument: "after" });
    if (!run) return;
    await TestResult.deleteMany({ runId });

    const result = await runTests(run, {
      onOutput: (step, output) => logs.publish({ type: "output", runId, step, output }),
      async onStep({ name, exitCode, durationMs, output }) {
        const step = { name, exitCode, durationMs, output };
        await Run.updateOne(active, { $push: { steps: step } });
        void logs.publish({ type: "step", runId, step: name, exitCode, durationMs, output });
      },
    });
    if (result.tests?.length) {
      await TestResult.bulkWrite(result.tests.map(({ file, name, outcome }) => ({
        updateOne: {
          filter: { runId, file, name },
          update: { $set: { attempts: [outcome], flaky: false } },
          upsert: true,
        },
      })));
    }
    if (result.status === "error") throw new Error("Runner error");
    await finish(result.status);
    console.log(runId, result.status);
  } catch {
    if (job.attemptsMade + 1 >= job.opts.attempts) {
      await finish("error");
    }
    throw new Error("TrueRed could not finish the Run");
  }
}

if (!process.env.REDIS_URL) throw new Error("REDIS_URL is required");
await connectDB();
await Run.init();
await TestResult.init();
const logs = createPublisher();

const worker = new Worker("runs", processRun, {
  connection: { url: process.env.REDIS_URL, maxRetriesPerRequest: null },
  concurrency: 1,
});
worker.on("error", () => console.error("Worker connection error"));
worker.on("failed", job => console.error("Attempt failed", job?.id, job?.attemptsMade));
worker.on("ready", () => console.log("Worker ready"));

async function shutdown() {
  await worker.close();
  logs.close();
  await mongoose.disconnect();
  console.log("Worker stopped");
}

process.once("SIGINT", shutdown);
process.once("SIGTERM", shutdown);
