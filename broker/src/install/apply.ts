// Executes the actions of plan.ts, and the install / manifest-sync entry
// points that build a plan from the real machine.

import { spawn, spawnSync } from "node:child_process";
import {
  chmodSync,
  closeSync,
  constants,
  copyFileSync,
  existsSync,
  fchmodSync,
  fstatSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  readlinkSync,
  renameSync,
  rmSync,
  statSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, relative, sep } from "node:path";
import pkg from "../../package.json";
import { BROKER_KEY_FILENAME, deleteBrokerKeyFileIfOwned, readBrokerKeyFile } from "../broker-key.ts";
import { atomicWriteFileSync } from "../fs-atomic.ts";
import {
  type Action,
  type Cli,
  type Env,
  HOST_NAME,
  type Sandbox,
  detectBrowsers,
  detectSandboxes,
  isBrokerImage,
  planInstall,
  planUserManifests,
  renderLauncher,
  renderManifest,
  SYSTEM_EXE,
} from "./plan.ts";

export interface ApplyOpts {
  dryRun?: boolean;
  log?: (line: string) => void;
  /** Receives the plain-English progress lines; defaults to `log`. */
  say?: (line: string) => void;
}

export function describe(a: Action): string {
  switch (a.kind) {
    case "mkdir":
      return `mkdir ${a.path}`;
    case "write":
      return `write ${a.path}`;
    case "copy":
      return `copy ${a.from} -> ${a.to}`;
    case "rename":
      return `rename ${a.from} -> ${a.to}`;
    case "remove":
      return `remove ${a.path}`;
    case "stop-broker":
      return `stop the running broker, wait for port ${a.port}`;
    case "say":
      return a.text;
    case "run":
      return `run ${a.cmd.join(" ")}`;
    case "sandbox":
      return `${a.exe ? "link" : "unlink"} the sandboxed browser in ${a.dir}`;
  }
}

/**
 * A descriptor on `dir`, reached from `root` one component at a time, never through a symlink: each must be
 * a directory of this user (missing ones created 0700 when `create`). Linux only: callers name files
 * through /proc/self/fd/<fd>/, so a component swapped for a symlink afterwards cannot redirect a write.
 */
function openTree(root: string, dir: string, create: boolean): number {
  let fd = openSync(root, constants.O_RDONLY | constants.O_DIRECTORY);
  try {
    for (const part of relative(root, dir).split(sep).filter(Boolean)) {
      if (part === "..") throw new Error(`${dir} is outside ${root}`);
      const next = `/proc/self/fd/${fd}/${part}`;
      if (create) {
        try {
          mkdirSync(next, { mode: 0o700 });
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST") throw e;
        }
      }
      const child = openSync(next, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
      closeSync(fd);
      fd = child;
      if (fstatSync(fd).uid !== process.getuid?.()) throw new Error(`${part} belongs to another user`);
    }
    return fd;
  } catch (e) {
    closeSync(fd);
    throw e;
  }
}

function inTree<T>(root: string, dir: string, create: boolean, use: (at: (name: string) => string, fd: number) => T): T {
  const fd = openTree(root, dir, create);
  try {
    return use((name) => `/proc/self/fd/${fd}/${name}`, fd);
  } finally {
    closeSync(fd);
  }
}

const lstatIf = (path: string) => lstatSync(path, { throwIfNoEntry: false });

/** Atomic write, refused over anything but this user's regular file; false when already up to date. */
function writeOwn(path: string, data: string | Buffer, mode: number): boolean {
  const st = lstatIf(path);
  if (st && (!st.isFile() || st.uid !== process.getuid?.())) throw new Error(`${path} is not a file of yours`);
  if (st && typeof data === "string" && (st.mode & 0o777) === mode && readFileSync(path, "utf8") === data) return false;
  atomicWriteFileSync(path, data, mode);
  return true;
}

/**
 * S is writable from inside the browser's sandbox: the program is copied there, never hard-linked (the
 * sandbox could then rewrite the binary the host runs), and Coati never runs anything from S. A refusal
 * skips this browser only.
 */
function linkSandbox(a: Extract<Action, { kind: "sandbox" }>, log: (line: string) => void, warn: (line: string) => void): void {
  const exe = a.exe;
  try {
    if (!exe) {
      try {
        if (a.nmh) inTree(a.root, a.nmh, false, (at) => rmSync(at(HOST_NAME + ".json"), { force: true }));
      } catch {
        // no manifest dir
      }
      inTree(a.root, a.dir, false, (at) => {
        for (const name of ["coati-broker", "coati-host.sh", "coati"]) rmSync(at(name), { recursive: true, force: true });
      });
      log(describe(a));
      return;
    }
    let changed = false;
    inTree(a.root, a.dir, a.create, (at) => {
      const src = statSync(exe);
      const copy = lstatIf(at("coati-broker"));
      if (!(copy?.isFile() && copy.size === src.size && copy.mtimeMs >= src.ctimeMs)) changed = writeOwn(at("coati-broker"), readFileSync(exe), 0o755);
      changed = writeOwn(at("coati-host.sh"), renderLauncher(a.dir), 0o755) || changed;
    });
    inTree(a.root, join(a.dir, "coati"), true, (at, fd) => {
      fchmodSync(fd, 0o700);
      const key = a.dataDir && readIfExists(join(a.dataDir, BROKER_KEY_FILENAME));
      if (key) changed = writeOwn(at(BROKER_KEY_FILENAME), key, 0o600) || changed;
      else rmSync(at(BROKER_KEY_FILENAME), { force: true });
    });
    // Last: a manifest only ever names a launcher already in place.
    if (a.nmh) {
      inTree(a.root, a.nmh, true, (at) => {
        changed = writeOwn(at(HOST_NAME + ".json"), renderManifest("chromium", join(a.dir, "coati-host.sh")), 0o644) || changed;
      });
    }
    if (changed) log(describe(a));
  } catch (e) {
    warn(`Warning: Coati left ${a.dir} alone: ${(e as Error).message}`);
  }
}

const readlinkIf = (path: string): string | undefined => {
  try {
    return readlinkSync(path);
  } catch {
    return undefined;
  }
};

/** Snap and Flatpak browsers of the real machine (see detectSandboxes). */
export const currentSandboxes = (env: Env, forRemoval = false): Sandbox[] =>
  process.platform === "linux" ? detectSandboxes(env, existsSync, readlinkIf, forRemoval) : [];

/** Clean shutdown: removes the key mirrors written for this broker (its pid only). */
export function removeKeyMirrors(pid: number): void {
  for (const s of currentSandboxes(currentEnv(), true)) {
    try {
      inTree(s.root, join(s.dir, "coati"), false, (at) => deleteBrokerKeyFileIfOwned({ dataDir: at("") }, pid));
    } catch {
      // no mirror there
    }
  }
}

function imageOf(pid: number): string | undefined {
  try {
    if (process.platform === "linux") return readlinkSync(`/proc/${pid}/exe`).replace(/ \(deleted\)$/, "");
    if (process.platform === "win32") {
      const out = spawnSync("tasklist.exe", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], { encoding: "utf8" }).stdout;
      return out.match(/^"([^"]*)"/)?.[1];
    }
    return spawnSync("ps", ["-p", String(pid), "-o", "comm="], { encoding: "utf8" }).stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

const portFree = (port: number): boolean => {
  try {
    Bun.listen({ hostname: "127.0.0.1", port, socket: { data() {} } }).stop(true);
    return true;
  } catch {
    return false;
  }
};

/** Stops the broker recorded in broker-key.json (only a live coati-broker process), then waits up to 10 s for its port. */
function stopBroker({ dataDir, port }: { dataDir: string; port: number }, log: (line: string) => void, warn: (line: string) => void): void {
  const key = readBrokerKeyFile({ dataDir });
  if (key.ok && key.file.pid !== process.pid && isBrokerImage(imageOf(key.file.pid) ?? "")) {
    try {
      process.kill(key.file.pid);
      log(`stopped broker pid ${key.file.pid}`);
    } catch {
      // already gone
    }
  }
  const end = Date.now() + 10_000;
  while (!portFree(port) && Date.now() < end) Bun.sleepSync(200);
  if (!portFree(port)) warn(`Warning: port ${port} is still in use, continuing`);
}

/** A previous upgrade left the running exe renamed; it can go once that process has exited. */
export function removeLeftoverOldExe(exe: string): void {
  try {
    rmSync(exe + ".old", { force: true });
  } catch {
    // still locked: next start
  }
}

function readIfExists(path: string): string | undefined {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return undefined;
  }
}

function runCommand(a: Extract<Action, { kind: "run" }>, warn: (line: string) => void): void {
  const [cmd, ...args] = a.cmd as [string, ...string[]];
  if (a.detached) {
    spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true }).unref();
    return;
  }
  const r = spawnSync(cmd, args, { encoding: "utf8" });
  if (!r.error && r.status === 0) return;
  const why = r.error?.message ?? (r.stderr.trim() || `exit ${r.status}`);
  if (!a.optional) throw new Error(`${a.cmd.join(" ")} failed: ${why}`);
  if (a.warn) warn(`Warning: ${cmd} failed, continuing: ${why}`);
}

/** Runs the actions in order. A file already holding the wanted content is left untouched. */
export function applyActions(actions: readonly Action[], { dryRun = false, log = console.log, say = log }: ApplyOpts = {}): void {
  for (const a of actions) {
    if (dryRun) {
      log(`[dry-run] ${describe(a)}`);
      continue;
    }
    switch (a.kind) {
      case "say":
        say(a.text);
        break;
      case "stop-broker":
        stopBroker(a, log, say);
        break;
      case "rename":
        if (!existsSync(a.from)) break;
        rmSync(a.to, { force: true });
        renameSync(a.from, a.to);
        log(describe(a));
        break;
      case "mkdir":
        mkdirSync(a.path, { recursive: true, mode: a.mode });
        break;
      case "write":
        if (readIfExists(a.path) === a.content) break;
        atomicWriteFileSync(a.path, a.content, a.mode);
        log(describe(a));
        break;
      case "copy": {
        const tmp = `${a.to}.tmp`;
        copyFileSync(a.from, tmp);
        chmodSync(tmp, 0o755);
        renameSync(tmp, a.to);
        log(describe(a));
        break;
      }
      case "remove":
        if (!existsSync(a.path)) break;
        try {
          rmSync(a.path, { recursive: a.recursive ?? false, force: true });
          log(describe(a));
        } catch (e) {
          say(`Warning: could not remove ${a.path}: ${(e as Error).message}`);
        }
        break;
      case "run":
        runCommand(a, say);
        break;
      case "sandbox":
        linkSandbox(a, log, say);
        break;
    }
  }
}

/** The real machine as an Env. COATI_INSTALL_PREFIX is for tests: it replaces the home/LocalAppData root and implies no service. */
export function currentEnv(prefix?: string): Env & { prefixFromEnv: boolean } {
  const fromEnv = !prefix && !!process.env.COATI_INSTALL_PREFIX;
  const domain = process.env.USERDOMAIN;
  const name = process.env.USERNAME;
  return {
    os: process.platform === "win32" ? "win32" : process.platform === "darwin" ? "darwin" : "linux",
    home: homedir(),
    localAppData: process.env.LOCALAPPDATA,
    prefix: prefix ?? process.env.COATI_INSTALL_PREFIX ?? undefined,
    uid: process.getuid?.(),
    user: name ? (domain ? `${domain}\\${name}` : name) : undefined,
    prefixFromEnv: fromEnv,
  };
}

/** A system-wide install registers `exe` for every account: it must be the packaged path, or owned by root and not writable by others. */
function assertTrustedSystemExe(exe: string): void {
  if (exe === SYSTEM_EXE) return;
  const trusted = (path: string, dir: boolean) => {
    const st = statSync(path);
    return st.uid === 0 && (st.mode & 0o022) === 0 && (dir ? st.isDirectory() : st.isFile());
  };
  if (!trusted(exe, false) || !trusted(dirname(exe), true)) {
    throw new Error("--system needs the binary installed by the .deb or .rpm package, or a root-owned one in a directory only root can write");
  }
}

export function runInstall(cli: Cli, exe: string, log: (line: string) => void = console.log, say: (line: string) => void = log): void {
  const env = currentEnv(cli.prefix);
  if (env.uid === 0 && !cli.system) throw new Error("run as your own user, not root (for a system-wide install, use the .deb or .rpm package)");
  if (cli.system && process.platform !== "win32") assertTrustedSystemExe(exe);
  const detected = detectBrowsers(env, existsSync);
  const actions = planInstall({
    ...env,
    exe,
    system: cli.system,
    service: cli.service && !env.prefixFromEnv,
    all: cli.all,
    detected,
    sandboxes: cli.system ? [] : currentSandboxes(env),
    version: pkg.version,
    sizeKb: Math.ceil(statSync(exe).size / 1024),
  });
  applyActions(actions, { dryRun: cli.dryRun, log, say });
  log(cli.dryRun ? "Nothing written (dry run)." : "Installation complete.");
}

/**
 * Called by a serving, compiled broker: writes a per-user manifest for every
 * installed browser that lacks one (covers browsers installed after the
 * installer ran), and links the Snap and Flatpak browsers, key mirror included:
 * run right after the key is written. A manifest pointing to another live executable is left alone.
 */
export function syncUserManifests(exe: string, log: (line: string) => void = console.log): void {
  const env = currentEnv();
  if (env.os === "win32" || env.uid === 0) return;
  const actions = planUserManifests(env, exe, detectBrowsers(env, existsSync), false, currentSandboxes(env));
  const keep = actions.filter((a) => {
    if (a.kind !== "write") return true;
    try {
      const other = (JSON.parse(readIfExists(a.path) ?? "null") as { path?: string } | null)?.path;
      if (other && other !== exe && existsSync(other)) {
        log(`coati-broker: ${HOST_NAME} manifest ${a.path} points to ${other}, left unchanged`);
        return false;
      }
    } catch {
      // unreadable manifest: rewrite it
    }
    return true;
  });
  applyActions(keep, { log: (l) => log(`coati-broker: ${l}`) });
}
