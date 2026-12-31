import mongoose from "mongoose";

const runSchema = new mongoose.Schema({
  deliveryId: { type: String, required: true, unique: true },
  repository: { type: String, required: true },
  branch: { type: String, required: true },
  commitId: { type: String, required: true },
  startedAt: Date,
  finishedAt: Date,
  steps: [{
    _id: false,
    name: String,
    exitCode: Number,
    durationMs: Number,
    output: String,
  }],
  status: {
    type: String,
    enum: ["queued", "running", "passed", "passed_with_flaky", "failed", "error", "timed_out"],
    default: "queued",
    required: true,
  },
}, { timestamps: true });

export default mongoose.model("Run", runSchema);
