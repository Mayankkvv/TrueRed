import { createHmac, timingSafeEqual } from "node:crypto";
import express from "express";

const webhook = express.Router();
const rawJson = express.raw({
  type: "application/json",
  limit: "5mb",
  inflate: false,
});

webhook.post("/", rawJson, (req, res) => {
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

  const event = req.get("X-GitHub-Event");
  const delivery = req.get("X-GitHub-Delivery");
  console.log(JSON.stringify({ event, delivery }));

  if (event === "ping") return res.sendStatus(200);
  if (event === "push") return res.sendStatus(202);
  return res.json({ ignored: true });
});

webhook.use((error, req, res, next) => {
  res.sendStatus(error.status || 500);
});

export default webhook;
