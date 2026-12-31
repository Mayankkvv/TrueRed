import assert from "node:assert/strict";
import test from "node:test";
import { parseReport, recordAttempt } from "../src/runner.js";

test("a new flaky test does not stop other retries", () => {
  const result = { tests: [] };
  const errors = new Set();
  function run(round, a, b) {
    const report = parseReport({ testResults: [{
      name: "pair.test.js",
      assertionResults: [
        { fullName: "A", status: a },
        { fullName: "B", status: b },
      ],
    }] });
    return recordAttempt(result, report, 1, round, errors);
  }
  assert.deepEqual(run(0, "passed", "failed"), ["pair.test.js"]);
  const files = run(1, "failed", "failed");
  assert.deepEqual(result.tests[0].attempts, ["passed", "failed"]);
  assert.deepEqual(files, ["pair.test.js"]);
  assert.equal(result.status, "failed");
  assert.deepEqual(run(2, "failed", "passed"), []);
  assert.deepEqual(result.tests[0].attempts, ["passed", "failed", "failed"]);
  assert.deepEqual(result.tests[1].attempts, ["failed", "failed", "passed"]);
  assert.ok(result.tests.every(row => row.flaky));
  assert.equal(result.status, "passed_with_flaky");
});

test("only files still being rerun get more attempts", () => {
  const result = { tests: [] };
  const errors = new Set();
  function run(round, statuses) {
    const report = parseReport({ testResults: Object.entries(statuses).map(([name, status]) => ({
      name, assertionResults: [{ fullName: "test", status }],
    })) });
    return recordAttempt(result, report, 1, round, errors);
  }
  run(0, { a: "failed", b: "failed" });
  assert.deepEqual(run(1, { a: "passed", b: "failed" }), ["b"]);
  run(2, { b: "failed" });
  assert.deepEqual(result.tests[0].attempts, ["failed", "passed"]);
  assert.deepEqual(result.tests[1].attempts, ["failed", "failed", "failed"]);
  assert.equal(result.status, "failed");
});
