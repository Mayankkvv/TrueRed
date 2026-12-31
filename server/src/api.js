import express from "express";
import Run from "./models/Run.js";
import TestResult from "./models/TestResult.js";

const api = express.Router();

api.get("/runs", async (req, res) => {
  const runs = await Run.find()
    .select("-deliveryId -__v -steps.output")
    .sort({ createdAt: -1, _id: -1 })
    .limit(50)
    .lean();
  res.json(runs);
});

api.get("/runs/:id", async (req, res) => {
  const { id } = req.params;
  if (!/^[a-f0-9]{24}$/i.test(id)) {
    return res.status(400).json({ error: "Invalid run ID" });
  }

  const run = await Run.findById(id).select("-deliveryId -__v").lean();
  if (!run) return res.status(404).json({ error: "Run not found" });
  run.testResults = await TestResult.find({ runId: id }).select("-__v").lean();
  res.json(run);
});

api.use((error, req, res, next) => {
  if (error instanceof URIError && error.status === 400) {
    return res.status(400).json({ error: "Invalid run ID" });
  }
  res.status(500).json({ error: "Internal server error" });
});

export default api;
