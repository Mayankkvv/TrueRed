import mongoose from "mongoose";

const schema = new mongoose.Schema({
  runId: { type: mongoose.Schema.Types.ObjectId, ref: "Run", required: true },
  file: { type: String, required: true },
  name: { type: String, required: true },
  attempts: { type: [String], required: true },
  flaky: { type: Boolean, default: false },
});

schema.index({ runId: 1, file: 1, name: 1 }, { unique: true });

export default mongoose.model("TestResult", schema);
