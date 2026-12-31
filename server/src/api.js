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

api.get("/flaky-tests", async (req, res) => {
  const tests = await TestResult.aggregate([
    { $lookup: {
      from: Run.collection.name, localField: "runId", foreignField: "_id", as: "run",
      pipeline: [{ $project: { repository: 1, at: { $ifNull: ["$finishedAt", "$createdAt"] } } }],
    } },
    { $unwind: "$run" },
    { $group: {
      _id: { repository: "$run.repository", file: "$file", name: "$name" },
      totalRuns: { $sum: 1 },
      flakyRuns: { $sum: { $cond: ["$flaky", 1, 0] } },
      last: { $top: {
        sortBy: { flaky: -1, "run.at": -1, runId: -1 },
        output: { at: "$run.at", id: "$runId" },
      } },
    } },
    { $match: { flakyRuns: { $gt: 0 } } },
    { $sort: { "last.at": -1, "_id.repository": 1, "_id.file": 1, "_id.name": 1 } },
    { $limit: 50 },
    { $project: {
      _id: 0, repository: "$_id.repository", file: "$_id.file", name: "$_id.name",
      totalRuns: 1, flakyRuns: 1, lastFlakyAt: "$last.at", lastFlakyRunId: "$last.id",
    } },
  ]);
  res.json(tests);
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
