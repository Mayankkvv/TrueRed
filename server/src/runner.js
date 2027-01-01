import { execFile, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { posix } from "node:path";
import { promisify } from "node:util";
import { restoreCache, saveCache } from "./cache.js";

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

export function recordAttempt(result, report, exitCode, round, loadErrors) {
  const keyOf = test => JSON.stringify([test.file, test.name]);
  const known = new Set(result.tests.map(keyOf));
  const files = new Set(result.tests.filter(test => !test.flaky && test.attempts.includes("failed") &&
    !loadErrors.has(keyOf(test))).map(test => test.file));

  for (const [key, row] of report) {
    if (row.loadError) loadErrors.add(key);
    if (!known.has(key)) {
      const attempts = Array(round).fill("missing");
      result.tests.push({ file: row.file, name: row.name, attempts, flaky: false });
    }
    files.add(row.file);
  }

  const retry = new Set();
  for (const test of result.tests) {
    const key = keyOf(test);
    if (files.has(test.file)) test.attempts.push(report.get(key)?.outcome ?? "missing");
    if (loadErrors.has(key) || !test.attempts.includes("failed")) continue;
    test.flaky = test.attempts.includes("passed");
    if (!test.flaky) retry.add(test.file);
  }

  if (exitCode !== 0 && ![...report.values()].some(row => row.outcome === "failed")) {
    result.status = "failed";
    return [];
  }
  if (loadErrors.size || retry.size) result.status = "failed";
  else result.status = result.tests.some(test => test.flaky) ? "passed_with_flaky" : "passed";
  return [...retry];
}

function docker(name, args, timeout, onOutput, prefix = "") {
  return new Promise(resolve => {
    const start = performance.now();
    const child = spawn("docker", args, { windowsHide: true });
    let output = Buffer.alloc(0);
    let npmStarted = false;
    let timedOut = false;
    const snapshot = () => prefix + output.toString();
    if (prefix) onOutput?.(name, prefix);
    const stream = onOutput && setInterval(() => onOutput(name, snapshot()), 500);
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, timeout);

    function capture(chunk) {
      const combined = Buffer.concat([output, chunk]);
      npmStarted ||= combined.includes("npm-start");
      output = combined.subarray(Buffer.byteLength(prefix) - cap);
    }
    child.stdout.on("data", capture);
    child.stderr.on("data", capture);
    child.on("error", error => capture(Buffer.from(error.message)));
    child.on("close", exitCode => {
      clearTimeout(timer);
      clearInterval(stream);
      const durationMs = Math.round(performance.now() - start);
      resolve({ name, exitCode, durationMs, output: snapshot(), timedOut, npmStarted });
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
    ["npm ci", ...work, "echo npm-start; exec npm ci --cache /home/node/.npm --prefer-offline"],
    testCommand(0),
  ];

  try {
    for (const [name, ...args] of commands) {
      const cache = name === "npm ci" && process.env.CACHE_ENABLED !== "false"
        ? await restoreCache(id, repository, deadline) : null;
      const remaining = deadline - performance.now();
      if (remaining <= 0) {
        result.status = "timed_out";
        break;
      }
      const prefix = cache ? (cache.hit ? "cache hit\n" : "cache miss\n") : "";
      const step = await docker(name, args, remaining, onOutput, prefix);
      if (cache?.dir && step.exitCode === 0 && !step.timedOut) {
        await saveCache(id, cache.dir, deadline);
      }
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
