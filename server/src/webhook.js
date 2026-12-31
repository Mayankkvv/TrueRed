import { createHmac, timingSafeEqual } from "node:crypto";
import express from "express";
import Run from "./models/Run.js";
import { enqueue } from "./queue.js";

const webhook = express.Router();
const rawJson = express.raw({
  type: "application/json",
  limit: "5mb",
  inflate: false,
});

webhook.post("/", rawJson, async (req, res) => {
  const signature = req.get("X-Hub-Signature-256") || "";
  if (!/^sha256=[0-9a-f]{64}$/.test(signature)) {
    return res.sendStatus(401);
  }
  if (!Buffer.isBuffer(req.body)) return res.sendStatus(415);

  const expected = createHmac("sha256", process.env.GITHUB_WEBHOOK_SECRET)
    .update(req.body)
    .digest();
  const received = Buffer.from(signature.slice(7), "hex");
  if (!timingSafeEqual(expected, received)) return res.sendStatus(401);

  let payload;
  try {
    payload = JSON.parse(req.body.toString("utf8"));
  } catch {
    return res.sendStatus(400);
  }

  const event = req.get("X-GitHub-Event");
  const delivery = req.get("X-GitHub-Delivery");
  if (!event || !delivery || !payload || typeof payload !== "object" || Array.isArray(payload)) {
    return res.sendStatus(400);
  }

  console.log(JSON.stringify({ event, delivery }));
  if (event === "ping") return res.sendStatus(200);
  if (event !== "push") return res.json({ ignored: true });

  const { ref, after, deleted } = payload;
  const repository = payload.repository?.full_name;
  if (typeof ref !== "string") return res.sendStatus(400);
  if (ref.startsWith("refs/tags/")) return res.json({ ignored: true });
  const branch = ref.slice("refs/heads/".length);
  if (!ref.startsWith("refs/heads/") || !branch.trim()) return res.sendStatus(400);
  if (deleted === true || after === "0".repeat(40)) return res.json({ ignored: true });
  if (typeof repository !== "string" || !repository.trim() ||
      typeof after !== "string" || !/^[a-f0-9]{40}$/i.test(after)) {
    return res.sendStatus(400);
  }

  let run;
  let duplicate = false;
  try {
    run = await Run.create({ deliveryId: delivery, repository, branch, commitId: after });
  } catch (error) {
    if (error.code !== 11000 || !error.keyPattern?.deliveryId) return res.sendStatus(500);
    duplicate = true;
    run = await Run.findOne({ deliveryId: delivery });
    if (!run) return res.sendStatus(500);
  }

  if (run.status === "queued") {
    try {
      await enqueue(run.id);
    } catch {
      console.error("Failed to queue Run");
      return res.sendStatus(500);
    }
  }
  return duplicate ? res.json({ duplicate: true }) : res.sendStatus(202);
});

webhook.use((error, req, res, next) => {
  res.sendStatus(error.status || 500);
});

export default webhook;
