import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { promisify } from "node:util";

const limit = 300_000;
const cap = 16 * 1024;
const reportPath = "/tmp/truered-jest.json";
const exec = promisify(execFile);

async function readReport(id, timeout) {
  const { stdout } = await exec("docker", ["exec", id, "cat", reportPath], {
    maxBuffer: 5 * 1024 * 1024, timeout, windowsHide: true,
  });
  return parseReport(JSON.parse(stdout));
}

export function parseReport(report) {
  if (!Array.isArray(report.testResults)) throw new Error("Invalid Jest report");
  const tests = new Map();
  for (const suite of report.testResults) {
    const file = posix.relative("/home/node/repo", posix.resolve("/home/node/repo", suite.name));
    if (!file || file.startsWith("../") || !Array.isArray(suite.assertionResults)) {
      throw new Error("Invalid Jest suite");
    }
    if (suite.status === "failed" && !suite.assertionResults.length) {
      const name = "[file failed to load]";
      tests.set(JSON.stringify([file, name]), { file, name, outcome: "failed", loadError: true });
    }
    for (const test of suite.assertionResults) {
      if (!test.fullName || !test.status) throw new Error("Invalid Jest test");
      const key = JSON.stringify([file, test.fullName]);
      if (tests.get(key)?.outcome !== "failed") {
        tests.set(key, { file, name: test.fullName, outcome: test.status });
      }
    }
  }
  return tests;
}

function recordAttempt(result, report, exitCode, round, loadErrors) {
  const rows = [...report.values()];
  for (const [key, row] of report) {
    if (!round || (row.loadError && !loadErrors.has(key))) {
      result.tests.push({ file: row.file, name: row.name, attempts: [row.outcome], flaky: false });
    }
    if (row.loadError) loadErrors.add(key);
  }
  const failed = result.tests.filter(test => test.attempts[0] === "failed" &&
    !loadErrors.has(JSON.stringify([test.file, test.name])));
  if (round) {
    for (const test of failed) {
      const row = report.get(JSON.stringify([test.file, test.name]));
      test.attempts.push(row?.outcome ?? "missing");
      test.flaky ||= row?.outcome === "passed";
    }
  }
  const failures = rows.filter(row => row.outcome === "failed");
  if ((exitCode !== 0 && !failures.length) || failures.some(row => !row.loadError &&
      !failed.some(test => test.file === row.file && test.name === row.name))) {
    result.status = "failed";
    return [];
  }
  if (failed.some(test => !test.flaky)) {
    result.status = "failed";
    return [...new Set(failed.map(test => test.file))];
  }
  result.status = loadErrors.size ? "failed" : failed.length ? "passed_with_flaky" : "passed";
  return [];
}

function docker(name, args, timeout, onOutput) {
  return new Promise(resolve => {
    const start = performance.now();
    const child = spawn("docker", args, { windowsHide: true });
    let output = Buffer.alloc(0);
    let npmStarted = false;
    let timedOut = false;
    const stream = onOutput && setInterval(() => onOutput(name, output.toString()), 500);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeout);

    function capture(chunk) {
      const combined = Buffer.concat([output, chunk]);
      npmStarted ||= combined.includes("npm-start");
      output = combined.subarray(-cap);
    }
    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    child.on("error", error => capture(Buffer.from(error.message)));
    child.on("close", exitCode => {
      clearTimeout(timer);
      clearInterval(stream);
      const durationMs = Math.round(performance.now() - start);
      resolve({ name, exitCode, durationMs, output: output.toString(), timedOut, npmStarted });
    });
  });
}

export async function runTests({ repository, commitId, timeoutMs = limit }, { onOutput, onStep } = {}) {
  if (typeof repository !== "string" || !/^Mayankkvv\/[\w-][\w.-]*$/.test(repository) ||
      typeof commitId !== "string" || !/^[a-f0-9]{40}$/i.test(commitId) ||
      !Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > limit) {
    return { status: "error", steps: [] };
  }

  const id = `truered-test-${randomUUID()}`;
  const deadline = performance.now() + timeoutMs;
  const steps = [];
  const result = { status: "passed", steps, tests: [] };
  const work = ["exec", "-w", "/home/node/repo", id, "sh", "-ec"];
  function testCommand(round, files = []) {
    return [round ? `rerun ${round}` : "npm test", ...work,
      'rm -f "$1"; echo npm-start; exec npm test -- --json --outputFile "$@"',
      "test", reportPath, ...(round ? ["--runTestsByPath", ...files.map(file => "./" + file)] : [])];
  }
  let round = 0;
  const loadErrors = new Set();
  const commands = [
    ["start", "run", "-d", "--name", id, "--rm", "--user", "node",
      "--memory", "1g", "--memory-swap", "1g", "--cpus", "1", "--pids-limit", "128",
      "--cap-drop", "ALL", "--security-opt", "no-new-privileges",
      "-w", "/home/node", "node:24", "sleep", "300"],
    ["fetch", "exec", id, "sh", "-ec",
      'git init -q repo && cd repo && git fetch --depth=1 --no-tags "$1" "$2" && git checkout -q --detach FETCH_HEAD',
      "fetch", `https://github.com/${repository}.git`, commitId],
    ["npm ci", ...work, "echo npm-start; exec npm ci"],
    testCommand(0),
  ];

  try {
    for (const [name, ...args] of commands) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        result.status = "timed_out";
        break;
      }
      const step = await docker(name, args, remaining, onOutput);
      const isTest = name === "npm test" || name.startsWith("rerun ");
      if (isTest && step.npmStarted && !step.timedOut) {
        try {
          const report = await readReport(id, Math.max(1, Math.ceil(deadline - performance.now())));
          const files = recordAttempt(result, report, step.exitCode, round, loadErrors);
          if (files.length && round < 3) commands.push(testCommand(++round, files));
        } catch {
          if (round) recordAttempt(result, new Map(), step.exitCode, round, loadErrors);
          const warning = "\nJest report missing, unreadable, invalid, or larger than 5 MiB.\n";
          step.output = Buffer.from(step.output + warning).subarray(-cap).toString();
          result.status = step.exitCode === 0 ? "error" : "failed";
        }
      }
      steps.push(step);
      await onStep?.(step);
      if (step.timedOut || performance.now() >= deadline) {
        result.status = "timed_out";
        break;
      }
      if (isTest && step.npmStarted) continue;
      if (step.exitCode !== 0) {
        result.status = name.startsWith("npm ") && step.npmStarted ? "failed" : "error";
        break;
      }
    }
  } finally {
    const cleanup = await docker("cleanup", ["rm", "-f", id], 10_000, onOutput);
    steps.push(cleanup);
    await onStep?.(cleanup);
    if (cleanup.exitCode !== 0 && !cleanup.output.includes("No such container")) {
      result.status = "error";
    }
  }
  return result;
}
