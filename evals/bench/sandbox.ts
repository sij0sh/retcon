// Agent isolation for real-repo benches: bash runs inside bubblewrap seeing only the workspace (rw),
// toolchains (ro) and explicit extra mounts; read/edit/write reject paths outside allowed roots.
// Without this, agents found the original repo and applied the real fix commit (answer leakage).
import { createBashToolDefinition, createEditToolDefinition, createReadToolDefinition, createWriteToolDefinition, type ToolDefinition } from "@earendil-works/pi-coding-agent";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";

const H = homedir();
const q = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`;

/** binds: [src, dest] read-only mounts at a different path (e.g. baked checkpoint → /opt/retcon); path: extra PATH entries. */
export interface SandboxOpts { ws: string; ro?: string[]; rw?: string[]; binds?: [string, string][]; path?: string[] }

/** Env the agent may inherit; everything else (API keys, harness vars) is cleared by `--clearenv`. */
const ENV_ALLOW = ["PATH", "LANG", "LC_ALL", "TERM", "USER", "SHELL", "TZ"];

export function bwrapPrefix(o: SandboxOpts): string[] {
  const nodeDir = dirname(dirname(process.execPath));
  const a = ["bwrap", "--clearenv", "--die-with-parent", "--unshare-pid", "--unshare-ipc", "--unshare-uts",
    "--ro-bind", "/usr", "/usr", "--ro-bind", "/etc", "/etc", "--symlink", "usr/bin", "/bin", "--symlink", "usr/lib", "/lib",
    "--symlink", "usr/lib64", "/lib64", "--symlink", "usr/sbin", "/sbin", "--proc", "/proc", "--dev", "/dev",
    "--tmpfs", "/tmp", "--tmpfs", "/run", "--tmpfs", H,
    "--ro-bind", nodeDir, nodeDir];
  // Only these survive --clearenv (CARGO_* covers rust toolchain selection).
  for (const k of [...ENV_ALLOW, ...Object.keys(process.env).filter((k) => /^CARGO_/.test(k))]) {
    const v = process.env[k];
    if (v !== undefined) a.push("--setenv", k, v);
  }
  for (const p of [join(H, ".rustup")]) if (existsSync(p)) a.push("--ro-bind", p, p);
  for (const p of [join(H, ".cargo")]) if (existsSync(p)) a.push("--bind", p, p);
  for (const p of o.ro ?? []) if (existsSync(p)) a.push("--ro-bind", p, p);
  for (const p of o.rw ?? []) if (existsSync(p)) a.push("--bind", p, p);
  for (const [src, dest] of o.binds ?? []) if (existsSync(src)) a.push("--ro-bind", src, dest);
  a.push("--bind", o.ws, o.ws, "--chdir", o.ws, "--setenv", "HOME", H);
  if (o.path?.length) a.push("--setenv", "PATH", [...o.path, process.env.PATH ?? "/usr/bin:/bin"].join(":"));
  return a;
}

export function sandboxToolOptions(o: SandboxOpts) {
  const prefix = bwrapPrefix(o).map(q).join(" ");
  return {
    bash: {
      exposeSessionEnvironment: false,
      spawnHook: (ctx: { command: string; cwd: string; env: NodeJS.ProcessEnv }) => ({ ...ctx, command: `${prefix} -- bash -c ${q(ctx.command)}` }),
    },
  };
}

/** read/edit/write/bash definitions confined to the sandbox; same names/schemas as built-ins. */
export function sandboxTools(o: SandboxOpts, names = ["read", "bash", "edit", "write"]): ToolDefinition[] {
  const roots = [o.ws, ...(o.ro ?? []), ...(o.rw ?? []), ...(o.binds ?? []).map(([s]) => s)].map((r) => resolve(r));
  const nodeDir = dirname(dirname(process.execPath));
  const allowed = (p: string, write: boolean) => {
    const abs = resolve(o.ws, p);
    const ok = (r: string) => abs === r || abs.startsWith(r + "/");
    return write ? ok(o.ws) || (o.rw ?? []).some((r) => ok(resolve(r))) : roots.some(ok) || ok(nodeDir);
  };
  return names.map((name) => {
    const make: Record<string, (cwd: string, opts?: any) => ToolDefinition> = { read: createReadToolDefinition, bash: createBashToolDefinition, edit: createEditToolDefinition, write: createWriteToolDefinition } as any;
    const def = make[name](o.ws, name === "bash" ? sandboxToolOptions(o).bash : undefined);
    if (name === "bash") return def;
    return { ...def, async execute(id: string, params: any, ...rest: any[]) {
      let p = String(params?.path ?? "");
      // read-only binds are visible to the read tool at their sandbox path
      for (const [src, dest] of o.binds ?? []) if (name === "read" && (p === dest || p.startsWith(dest + "/"))) { p = src + p.slice(dest.length); params = { ...params, path: p }; }
      if (p && !allowed(isAbsolute(p) ? p : join(o.ws, p), name !== "read")) throw new Error(`ENOENT: no such file or directory, access '${p}' (outside workspace sandbox)`);
      return (def.execute as any)(id, params, ...rest);
    } } as ToolDefinition;
  });
}
