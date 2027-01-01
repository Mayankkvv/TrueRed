# TrueRed benchmarks

## Baseline before caching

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

To repeat the baseline on current code, set `CACHE_ENABLED=false` before starting
each worker. From `server/` with the API and one worker ready, run `node scripts/measure.js serial`,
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

## Dependency caching

On 2027-01-01, cache hits cut median worker time by **6.287 seconds (38.2%)**
compared with caching off. Hits were faster in four of five cycles. In cycle 2
the hit took 380 ms longer even though `npm ci` finished sooner.

Each cell shows **median (minimum–maximum)** in milliseconds for five Runs.
Zero means the worker skipped that operation.

| Mode | Worker total | npm ci | Restore or lookup | Save |
|---|---:|---:|---:|---:|
| A off | 16469 (10720–39056) | 12912 (7117–35704) | 0 (0–0) | 0 (0–0) |
| B miss | 22044 (16671–31232) | 17875 (12158–27058) | 424 (372–458) | 363 (351–438) |
| C hit | 10182 (9474–11673) | 5577 (4815–6821) | 988 (828–1061) | 0 (0–0) |

### Method

I used the same laptop, local Node image and demo commit listed above. One
worker processed one job at a time. All 15 Runs passed on their first attempt.
Each used the same runner and a fresh container with the same limits. I created
Runs and queued jobs directly in isolated MongoDB and Redis instances.

I repeated A → B → C five times. A set `CACHE_ENABLED=false`. B and C used
the default setting. The separate benchmark cache started empty. Before each
later B, I removed only the previous demo entry. Each B saved a 7,915,520-byte
archive (7.55 MiB) that the following C restored. All modes ran the same
`npm ci --cache /home/node/.npm --prefer-offline` command.

- Worker total is `finishedAt − startedAt`, called execution in the baseline.
  It includes container startup, checkout, cache work, install, tests, cleanup
  and result processing. It excludes webhook delivery and queue delay.
- The saved `npm ci` duration covers the Docker exec command only.
- A temporary timing wrapper used `performance.now()` around the unchanged cache
  functions. Restore includes key calculation and lookup, plus verification,
  copying and unpacking on a hit. Save includes archiving, transfer, hashing
  and writing the entry. Times are rounded to milliseconds.

### Individual Runs

| Cycle | Mode | Worker total (ms) | npm ci (ms) | Restore (ms) | Save (ms) |
|---:|---|---:|---:|---:|---:|
| 1 | A | 23924 | 18991 | 0 | 0 |
| 1 | B | 16778 | 12158 | 394 | 438 |
| 1 | C | 11673 | 6821 | 953 | 0 |
| 2 | A | 10720 | 7117 | 0 | 0 |
| 2 | B | 16671 | 12285 | 424 | 362 |
| 2 | C | 11100 | 6372 | 988 | 0 |
| 3 | A | 16469 | 12912 | 0 | 0 |
| 3 | B | 31232 | 27058 | 430 | 406 |
| 3 | C | 9474 | 4815 | 1032 | 0 |
| 4 | A | 15172 | 11563 | 0 | 0 |
| 4 | B | 28412 | 24158 | 372 | 363 |
| 4 | C | 10182 | 5549 | 1061 | 0 |
| 5 | A | 39056 | 35704 | 0 | 0 |
| 5 | B | 22044 | 17875 | 458 | 351 |
| 5 | C | 9919 | 5577 | 828 | 0 |

### Limits of this comparison

Five samples per mode on one laptop and one tiny Jest project give a rough
estimate. The fixed order can favor a later Run. Network and machine load can
vary. With caching off, installs ranged from 7.117 to 35.704 seconds. Misses
had the highest median total, but the difference cannot all be attributed to
cache work. Each column has its own median.
