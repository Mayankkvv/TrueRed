import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, rmdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const root = fileURLToPath(new URL("../.npm-cache/", import.meta.url));
const limit = 64 * 1024 * 1024;
const exec = promisify(execFile);
const hash = data => createHash("sha256").update(data).digest("hex");

async function docker(args, deadline, input) {
  const timeout = Math.min(10_000, Math.floor(deadline - performance.now()));
  if (timeout <= 0) throw new Error("No cache time left");
  const task = exec("docker", args, {
    encoding: "buffer", maxBuffer: limit, timeout, windowsHide: true,
  });
  if (input) {
    task.child.stdin.on("error", () => task.child.kill());
    task.child.stdin.end(input);
  }
  return (await task).stdout;
}

async function readEntry(dir) {
  const info = await lstat(dir).catch(error => {
    if (error.code !== "ENOENT") throw error;
  });
  if (!info) return null;
  if (!info.isDirectory()) {
    await rm(dir);
    return null;
  }

  const files = await readdir(dir);
  // Accept older checksum-only filenames too.
  const match = files.length === 1 && /^([a-f0-9]{64})(?:\.[a-f0-9-]{36})?\.tar$/.exec(files[0]);
  if (match) {
    const path = join(dir, files[0]);
    const file = await lstat(path);
    if (file.isFile() && file.size > 0 && file.size <= limit) {
      const data = await readFile(path);
      if (hash(data) === match[1]) return data;
    }
  }

  // New publications have unique names. Never recursively delete the key itself.
  for (const name of files) await rm(join(dir, name), { recursive: true, force: true });
  await rmdir(dir);
  return null;
}

export async function restoreCache(id, repository, deadline) {
  try {
    const image = await docker(["inspect", "--format", "{{.Image}}", id], deadline);
    const lock = await docker(["exec", id, "sha256sum", "repo/package-lock.json"], deadline);
    const key = hash(JSON.stringify([repository, lock.toString().slice(0, 64), image.toString().trim()]));
    const dir = join(root, key);
    const data = await readEntry(dir);
    if (!data) return { hit: false, dir };
    const unpack = "mkdir restore && tar -xf - -C restore && test -d restore/_cacache" +
      " && test ! -L restore/_cacache && mkdir -p .npm && mv restore/_cacache .npm/";
    await docker(["exec", "-i", id, "sh", "-ec", unpack], deadline, data);
    return { hit: true };
  } catch {
    return { hit: false };
  }
}

export async function saveCache(id, dir, deadline) {
  let temp;
  try {
    const data = await docker(["exec", id, "tar", "-C", "/home/node/.npm", "-cf", "-", "_cacache"], deadline);
    await mkdir(root, { recursive: true });
    temp = await mkdtemp(join(root, "saving-"));
    await writeFile(join(temp, hash(data) + "." + randomUUID() + ".tar"), data, { flag: "wx" });
    // A directory rename cannot replace another worker's nonempty entry.
    await rename(temp, dir);
    temp = undefined;
  } catch {
    // An unavailable cache or another writer must not change the Run.
  } finally {
    if (temp) await rm(temp, { recursive: true, force: true }).catch(() => {});
  }
}
