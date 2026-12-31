import { runTests } from "../src/runner.js";

const [repository, commitId, timeout] = process.argv.slice(2);
const timeoutMs = timeout === undefined ? undefined : Number(timeout);
const result = await runTests({ repository, commitId, timeoutMs });
console.log(JSON.stringify(result, null, 2));
process.exitCode = result.status === "passed" ? 0 : 1;
