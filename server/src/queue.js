import { Queue } from "bullmq";
import { jobOptions } from "./jobOptions.js";

const url = process.env.REDIS_URL;
if (!url) throw new Error("REDIS_URL is required");

export const queue = new Queue("runs", {
  defaultJobOptions: jobOptions,
  connection: {
    url,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: 2000,
    commandTimeout: 2500,
    retryStrategy: () => 500,
  },
});

let warned = false;
queue.on("error", () => {
  if (!warned) console.error("Redis connection error");
  warned = true;
});

export async function connectQueue() {
  const timer = setTimeout(() => {
    console.error("Redis startup timeout");
    process.exit(1);
  }, 3000);
  try {
    await queue.waitUntilReady();
    await queue.getWaitingCount();
    console.log("Redis connected");
  } catch {
    console.error("Redis startup failed");
    process.exit(1);
  } finally {
    clearTimeout(timer);
  }
}

export async function enqueue(runId) {
  await queue.add("run", { runId }, { jobId: runId });
  warned = false;
}
