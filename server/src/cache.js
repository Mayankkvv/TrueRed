import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, unlink, stat, writeFile } from "node:fs/promises";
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

export async function restoreCache(id, repository, deadline) {
  try {
    const image = await docker(["inspect", "--format", "{{.Image}}", id], deadline);
    const lock = await docker(["exec", id, "sha256sum", "repo/package-lock.json"], deadline);
    const key = hash(JSON.stringify([repository, lock.toString().slice(0, 64), image.toString().trim()]));
    const dir = join(root, key);
    const files = await readdir(dir).catch(error => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    if (!files) return { hit: false, dir };
    if (files.length !== 1 || !/^[a-f0-9]{64}\.tar$/.test(files[0])) return { hit: false };
    const path = join(dir, files[0]);
    const info = await stat(path);
    if (!info.isFile() || info.size > limit) return { hit: false };
    const data = await readFile(path);
    if (hash(data) + ".tar" !== files[0]) return { hit: false };
    const unpack = "mkdir restore && tar -xf - -C restore && test -d restore/_cacache" +
      " && test ! -L restore/_cacache && mkdir -p .npm && mv restore/_cacache .npm/";
    await docker(["exec", "-i", id, "sh", "-ec", unpack], deadline, data);
    return { hit: true };
  } catch {
    return { hit: false };
  }
}

export async function saveCache(id, dir, deadline) {
  const temp = join(root, id + ".tmp");
  try {
    const data = await docker(["exec", id, "tar", "-C", "/home/node/.npm", "-cf", "-", "_cacache"], deadline);
    await mkdir(root, { recursive: true });
    await writeFile(temp, data, { flag: "wx" });
    // Only the worker that creates this key's directory can publish a file.
    await mkdir(dir);
    await rename(temp, join(dir, hash(data) + ".tar"));
  } catch {
    // An unavailable cache or another writer must not change the Run.
  } finally {
    await unlink(temp).catch(() => {});
  }
}
