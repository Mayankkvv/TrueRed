# TrueRed baseline before caching

Measured 2027-01-01 (UTC+05:30) on TrueRed `8e6a29a`. All 17 Runs passed on
`Mayankkvv/TrueRed-demo` main commit `3fd283226354164e3587fcb640b37c3dae475ceb`.

## Setup

- Windows 11 Home Single Language, build 26300, Intel Core i5-1235U, 10 cores,
  12 logical CPUs, 7.68 GiB usable RAM. Host Node 26.14.0 and npm 12.0.2.
- Docker Desktop, engine 29.1.3, 12 CPUs and 3.66 GiB available to Docker.
  MongoDB 8.3.18 and Redis 7.4.12 ran locally in Docker.
- Each Run used a fresh container with 1 CPU, 1 GiB RAM, 128 processes and a
  300-second deadline. The local `node:24` image (`94e2ee3f505e`) had Node
  24.24.0 and npm 11.21.3. No shared dependency cache. No image pull needed.

From `server/` with the API and one worker ready, run `node scripts/measure.js serial`,
then `node scripts/measure.js batch`. Start a second worker and repeat the batch.
Each worker handles one job at a time. The script sends signed local push webhooks,
reads MongoDB and removes only its own jobs, results and Runs.

## Measurements

All times are milliseconds. Queue delay is `startedAt − createdAt`, from saving
the Run to the worker claiming it. Execution is `finishedAt − startedAt`.
Total is `finishedAt − createdAt`. These exclude GitHub delivery and time before
the Run was saved. Batch elapsed is the latest finish minus the earliest creation.

Step times measure individual Docker commands. Start launches the container,
fetch checks out the commit, npm ci installs dependencies, npm test runs Jest,
and cleanup removes the container. Execution also includes work between commands
such as reading the Jest report and saving results.

### Five sequential Runs, one worker

| Run | Queue | Start | Fetch | npm ci | npm test | Cleanup | Execution | Total |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| 1 | 48 | 643 | 1270 | 9067 | 883 | 654 | 12876 | 12924 |
| 2 | 15 | 503 | 1169 | 7822 | 1000 | 656 | 11464 | 11479 |
| 3 | 8 | 467 | 1087 | 9567 | 1066 | 735 | 13237 | 13245 |
| 4 | 11 | 616 | 1285 | 7866 | 956 | 760 | 11756 | 11767 |
| 5 | 6 | 550 | 1157 | 7180 | 879 | 814 | 10835 | 10841 |
| Min | 6 | 467 | 1087 | 7180 | 879 | 654 | 10835 | 10841 |
| Median | 11 | 550 | 1169 | 7866 | 956 | 735 | 11756 | 11767 |
| Max | 48 | 643 | 1285 | 9567 | 1066 | 814 | 13237 | 13245 |

Each column is summarized independently. The slowest step was npm ci.

### Six simultaneous submissions per batch

| Workers | Batch elapsed | Queue min | Queue median | Queue max | Median execution | Peak MiB |
|---|---:|---:|---:|---:|---:|---:|
| 1 | 64319 | 32 | 27668 | 53935 | 10747.5 | 145.9 |
| 2 | 38868 | 55 | 15813 | 27516 | 11783.5 | 297.1 |

Peak is the largest sum of benchmark container memory in one `docker stats
--no-stream` sample. It excludes host workers, API, Redis and MongoDB. Each
container appeared in 4–7 samples. Short peaks may be missed.

Two workers cut batch elapsed time by 39.6% and median queue delay by 42.8%.
Median execution per Run rose by 1036 ms and sampled peak memory roughly doubled.
These are single batches run in order. Network and machine load can vary.
