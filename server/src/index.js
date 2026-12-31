import "dotenv/config";
import { createServer } from "node:http";
import { attachLogs } from "./live.js";
import express from "express";
import api from "./api.js";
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

app.use("/api", api);
app.use("/webhooks/github", webhook);

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

await connectDB();
await Run.init();
await connectQueue();

const server = createServer(app);
await attachLogs(server);
server.on("error", error => {
  console.error(error.message);
  process.exit(1);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`TrueRed server listening on port ${port}`);
});
