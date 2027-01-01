# TrueRed

TrueRed runs Jest tests after a GitHub branch push. When a test fails, TrueRed checks whether it fails again on the same code.

For example, a test fails on the first try and passes on the second. TrueRed shows both attempts and marks the test **Flaky**. If another test keeps failing, the Run still fails.

## How it works

```mermaid
flowchart TD
    G[GitHub push] -->|Signed webhook| S[Smee development relay]
    S --> A[Express API]
    A -->|Save Run| M[(MongoDB)]
    A -->|Queue Run ID| Q[BullMQ on Redis]
    Q --> W[Worker]
    W -->|Fetch commit and run Jest| D[Fresh Docker container]
    D -->|Logs and test report| W
    W -->|Steps and results| M
    W -->|Live output| P[Redis Pub/Sub]
    P --> A
    M -->|History| A
    A -->|HTTP and Socket.IO| R[React dashboard]
```

- The API checks the signature before reading the JSON. It ignores tags and branch deletions. Repeated delivery IDs reuse the same Run.
- Each worker handles one job at a time. It checks for missing queued jobs and final failures at startup and every minute.
- The dashboard shows recent Runs, live logs, step times and test attempts. **Flaky tests** shows how often each test was flaky and links to its last flaky Run.

## What counts as flaky?

TrueRed reruns each file that contains a failing test up to three times in the same container on the same commit. It records every test in the file and stops retrying it once every failing test has passed at least once.

A test is flaky if it both passes and fails, in either order. A failure without a pass, or a file that cannot load, fails the Run. If all failures are flaky, the status is `passed_with_flaky`.

A rare failure can escape detection if its file passes the first time. A flaky test can also fail all four times. Leftover files or a different test order can change the outcome. The history alone cannot tell you why.

## Run on Windows

Use PowerShell, Git, Node.js with npm, and Docker Desktop running Linux containers. Tested on Windows 11 with Node 26 and npm 12. Keep ports 4000, 5173, 27017 and 6379 free. The demo needs internet access to download images, code and packages.

### 1. Set up a fresh clone

The Node command generates a private webhook secret in `server/.env`. Run this setup once. Leave `SMEE_URL` empty for the local demo.

```powershell
git clone https://github.com/Mayankkvv/TrueRed.git
Set-Location TrueRed
npm --prefix server ci
npm --prefix client ci
Copy-Item server/.env.example server/.env
node -e "const fs=require('node:fs'),p='server/.env',s=require('node:crypto').randomBytes(32).toString('hex');fs.writeFileSync(p,fs.readFileSync(p,'utf8').replace('GITHUB_WEBHOOK_SECRET=', 'GITHUB_WEBHOOK_SECRET='+s))"
docker compose up -d
docker compose ps
```

Wait for MongoDB and Redis to be running. Keep `server/.env` out of Git.

### 2. Start the services

Open three PowerShell terminals in the cloned `TrueRed` folder. Run one command in each and leave it running.

| Terminal | Command | Expected |
|---|---|---|
| API | `npm --prefix server start` | Listening on port 4000 |
| Worker | `npm --prefix server run worker` | Worker ready |
| Dashboard | `npm --prefix client run dev` | http://127.0.0.1:5173/ |

### 3. Try a flaky test without setting up GitHub

In a fourth terminal in `TrueRed`, send a signed local request for a fixed commit from [TrueRed-demo](https://github.com/Mayankkvv/TrueRed-demo).

```powershell
Set-Location server
@'
import "dotenv/config";
import { createHmac, randomUUID } from "node:crypto";
const body = JSON.stringify({
  repository: { full_name: "Mayankkvv/TrueRed-demo" },
  ref: "refs/heads/flaky",
  after: "835941835b2130cf419e07cfa95e6c974dfe2e4f"
});
const mac = createHmac("sha256", process.env.GITHUB_WEBHOOK_SECRET).update(body).digest("hex");
const res = await fetch("http://127.0.0.1:4000/webhooks/github", {
  method: "POST", body, headers: {
    "Content-Type": "application/json", "X-GitHub-Event": "push",
    "X-GitHub-Delivery": randomUUID(), "X-Hub-Signature-256": "sha256=" + mac
  }
});
console.log(res.status);
'@ | node --input-type=module -
Set-Location ..
```

`202` means the job was accepted. Open the dashboard and select the Run. Expect **Passed with flaky tests** and a failed attempt followed by a pass.

### 4. Optional GitHub pushes

For a supported repository you administer, create a Smee channel and put its address in `SMEE_URL` in `server/.env`. Run `npm --prefix server run smee` from the project root. In the repository's webhook settings, use the channel address as the payload URL, select `application/json` and push events only, and use the same `GITHUB_WEBHOOK_SECRET`. Keep the relay running while you push.

To stop, press Ctrl+C in each terminal. Let the worker finish its job before running `docker compose stop` from the project root. This keeps the data volumes.

## Measured performance

On one laptop with a tiny demo project, all 15 Runs passed. With one worker and five Runs per setting, cache hits reduced median time from worker start to finish by **38.2%**. Hits were faster than caching off in four of five cycles.

| Cache | Median worker time | Median npm ci |
|---|---:|---:|
| Off | 16.469 s | 12.912 s |
| Miss | 22.044 s | 17.875 s |
| Hit | 10.182 s | 5.577 s |

Worker time includes cache work and excludes queue delay. Install times varied widely. See the [cache measurements and limitations](docs/benchmarks.md#dependency-caching). Caching is on by default. To turn it off, set `CACHE_ENABLED=false` in `server/.env` and restart the worker.

In an earlier benchmark before caching, the median time from saving a Run to finishing it was 11.767 seconds across five sequential Runs, including queue delay. The batch results below are from that earlier benchmark.

| Six simultaneous submissions | Batch time | Median queue delay | Sampled peak runner memory |
|---|---:|---:|---:|
| One worker | 64.319 s | 27.668 s | 145.9 MiB |
| Two workers | 38.868 s | 15.813 s | 297.1 MiB |

Queue delay runs from saving the Run to the worker starting it. Batch time runs from the first save to the last finish. Both exclude GitHub delivery. See [measurements and machine details](docs/benchmarks.md).

## Limits and future work

- The runner accepts only my public `Mayankkvv` repositories. It expects a root npm lockfile and an `npm test` script that runs Jest. Every Run still runs `npm ci`. It can reuse a private copy of npm downloads for the same repository, lockfile and Node image. Each local archive is limited to 64 MiB.
- Use trusted code only. Containers have network access. Docker alone is insufficient isolation for strangers' code. There is no login. Keep the API and dashboard local and use Smee only for development.
- Each container gets one CPU, 1 GiB of memory and 128 processes. The five-minute deadline includes setup and reruns. Only the last 16 KiB of each step's output is kept. Jest reports are limited to 5 MiB.
- Future work includes login and stronger isolation for workers.
