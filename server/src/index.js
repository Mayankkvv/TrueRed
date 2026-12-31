import "dotenv/config";
import express from "express";
import { connectDB } from "./db.js";
import Run from "./models/Run.js";
import { connectQueue } from "./queue.js";
import webhook from "./webhook.js";

if (!process.env.GITHUB_WEBHOOK_SECRET?.trim()) {
  console.error("GITHUB_WEBHOOK_SECRET is required");
  process.exit(1);
}

const app = express();
const port = process.env.PORT || 4000;

app.use("/webhooks/github", webhook);

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

await connectDB();
await Run.init();
await connectQueue();

app.listen(port, (error) => {
  if (error) {
    console.error(error.message);
    process.exit(1);
  }

  console.log(`TrueRed server listening on port ${port}`);
});
