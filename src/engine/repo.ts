// Current-repo index: files, import graph (JS/TS/Python/Rust mod/Go pkg-light), tests, manifests, baseline cmd.
// Static edges are possible links only.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize, posix } from "node:path";
import { isRepo, lsFiles } from "./git.ts";

export interface FileInfo { path: string; bytes: number; lang: string; isTest: boolean; isDoc: boolean; imports: string[]; symbols: string[] }
export interface RepoIndex {
  root: string; files: Map<string, FileInfo>; importers: Map<string, string[]>;
  manifests: string[]; docs: string[]; baseline?: string; toolchain: string;
}

const SKIP_DIR = /(^|\/)(node_modules|\.git|dist|build|target|\.venv|venv|__pycache__|\.pi|\.next|coverage|vendor|\.cache)(\/|$)/;
const CODE = /\.(m?[jt]sx?|cjs|py|rs|go|java|kt|rb|lua|c|cc|cpp|h|hpp|cs|swift|sh|zig)$/;
const TEXT = /\.(md|json|toml|ya?ml|txt|cfg|ini|html|css|sql)$/;
const TEST_RX = /(^|\/)(tests?|__tests__|spec)\/|\.(test|spec)\.[a-z]+$|(^|\/)test_[^/]+\.py$|_test\.(py|go|rs)$/;
export const isTestPath = (p: string) => TEST_RX.test(p);
const MAX_BYTES = 400_000;

const lang = (p: string) => (/\.(m?[jt]sx?|cjs)$/.test(p) ? "js" : p.endsWith(".py") ? "py" : p.endsWith(".rs") ? "rs" : p.endsWith(".go") ? "go" : p.endsWith(".md") ? "md" : posix.extname(p).slice(1));

function walk(root: string): string[] {
  const out: string[] = [];
  const rec = (d: string) => { for (const e of readdirSync(join(root, d), { withFileTypes: true })) {
    const p = d ? `${d}/${e.name}` : e.name;
    if (SKIP_DIR.test(p)) continue;
    if (e.isDirectory()) rec(p); else out.push(p);
  } };
  rec("");
  return out;
}

function resolveJs(from: string, spec: string, files: Set<string>): string | undefined {
  if (!spec.startsWith(".")) return;
  const b = normalize(join(dirname(from), spec)).replace(/\\/g, "/");
  const cands = [b, ...[".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx", "/index.ts", "/index.js", "/index.tsx"].map((x) => b + x), b.replace(/\.js$/, ".ts"), b.replace(/\.js$/, ".tsx")];
  return cands.find((c) => files.has(c));
}
function resolvePy(from: string, mod: string, files: Set<string>): string | undefined {
  let base: string;
  if (mod.startsWith(".")) { const dots = /^\.+/.exec(mod)![0].length; let d = dirname(from); for (let i = 1; i < dots; i++) d = dirname(d); base = join(d, mod.slice(dots).replace(/\./g, "/")); }
  else base = mod.replace(/\./g, "/");
  base = normalize(base).replace(/^\.\/?/, "");
  for (const pre of ["", "src/", "scripts/", "lib/"]) for (const c of [`${pre}${base}.py`, `${pre}${base}/__init__.py`]) if (files.has(c)) return c;
  // suffix match (package-relative imports like `helper.x` under scripts/)
  const tail = `/${base}.py`;
  return [...files].find((f) => f.endsWith(tail));
}

function parse(p: string, src: string, files: Set<string>): { imports: string[]; symbols: string[] } {
  const imps = new Set<string>(); const syms = new Set<string>();
  const l = lang(p);
  if (l === "js") {
    for (const m of src.matchAll(/(?:import|export)[^'"`;]*?from\s*["']([^"']+)["']|import\s*\(\s*["']([^"']+)["']\s*\)|require\(\s*["']([^"']+)["']\s*\)|^\s*import\s+["']([^"']+)["']/gm)) {
      const r = resolveJs(p, m[1] ?? m[2] ?? m[3] ?? m[4], files); if (r) imps.add(r);
    }
    for (const m of src.matchAll(/export\s+(?:default\s+)?(?:async\s+)?(?:function\*?|class|const|let|interface|type|enum)\s+([A-Za-z_$][\w$]*)/g)) syms.add(m[1]);
  } else if (l === "py") {
    for (const m of src.matchAll(/^\s*from\s+([.\w]+)\s+import\s+([\w, ()*]+)|^\s*import\s+([\w.]+(?:\s*,\s*[\w.]+)*)/gm)) {
      if (m[1]) {
        let sub = false;
        for (const n of m[2].replace(/[()]/g, "").split(",").map((x) => x.trim().split(/\s+/)[0]).filter(Boolean)) { const s = resolvePy(p, `${m[1]}${m[1].endsWith(".") ? "" : "."}${n}`, files); if (s) { imps.add(s); sub = true; } }
        if (!sub) { const r = resolvePy(p, m[1], files); if (r) imps.add(r); }
      } else for (const mod of m[3].split(",").map((x) => x.trim())) { const r = resolvePy(p, mod, files); if (r) imps.add(r); }
    }
    for (const m of src.matchAll(/^(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/gm)) syms.add(m[1]);
  } else if (l === "rs") {
    for (const m of src.matchAll(/^\s*(?:pub\s+)?mod\s+(\w+)\s*;/gm)) { const d = dirname(p); for (const c of [`${d}/${m[1]}.rs`, `${d}/${m[1]}/mod.rs`]) if (files.has(normalize(c))) imps.add(normalize(c)); }
    for (const m of src.matchAll(/^\s*pub\s+(?:async\s+)?(?:fn|struct|enum|trait|type|const)\s+(\w+)/gm)) syms.add(m[1]);
  } else if (l === "go") {
    for (const m of src.matchAll(/^func\s+(?:\([^)]*\)\s*)?([A-Z]\w*)/gm)) syms.add(m[1]);
  }
  return { imports: [...imps].filter((x) => x !== p), symbols: [...syms].slice(0, 80) };
}

export function indexRepo(root: string): RepoIndex {
  const all = (isRepo(root) ? lsFiles(root) : walk(root)).filter((p) => !SKIP_DIR.test(p) && existsSync(join(root, p)));
  const fileSet = new Set(all);
  const files = new Map<string, FileInfo>();
  for (const p of all) {
    if (!CODE.test(p) && !TEXT.test(p)) continue;
    let st; try { st = statSync(join(root, p)); } catch { continue; }
    if (!st.isFile()) continue;
    const info: FileInfo = { path: p, bytes: st.size, lang: lang(p), isTest: isTestPath(p), isDoc: /\.md$/.test(p), imports: [], symbols: [] };
    if (CODE.test(p) && st.size <= MAX_BYTES) Object.assign(info, parse(p, readFileSync(join(root, p), "utf8"), fileSet));
    files.set(p, info);
  }
  const importers = new Map<string, string[]>();
  for (const f of files.values()) for (const i of f.imports) importers.set(i, [...(importers.get(i) ?? []), f.path]);
  const manifests = ["package.json", "pyproject.toml", "Cargo.toml", "go.mod", "setup.py", "requirements.txt", "mise.toml"].filter((m) => files.has(m) || existsSync(join(root, m)));
  const docs = ["AGENTS.md", "CLAUDE.md", "README.md", "docs/ARCHITECTURE.md", "ARCHITECTURE.md"].filter((d) => files.has(d));
  const { toolchain, baseline } = detectBaseline(root, manifests, files);
  return { root, files, importers, manifests, docs, baseline, toolchain };
}

function detectBaseline(root: string, manifests: string[], files: Map<string, FileInfo>) {
  if (manifests.includes("package.json")) {
    try { const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")); if (pkg.scripts?.test && !/no test specified/.test(pkg.scripts.test)) return { toolchain: "node", baseline: "timeout 600 npm test 2>&1 | tail -n 25" }; } catch {}
    const hasTests = [...files.keys()].some((f) => /\.test\.[mc]?[jt]s$/.test(f));
    return { toolchain: "node", baseline: hasTests ? "timeout 600 node --test 2>&1 | tail -n 25" : undefined };
  }
  if (manifests.includes("Cargo.toml")) return { toolchain: "rust", baseline: "timeout 600 cargo build -q 2>&1 | tail -n 25" };
  if (manifests.includes("go.mod")) return { toolchain: "go", baseline: "timeout 600 go test ./... 2>&1 | tail -n 25" };
  if (manifests.includes("pyproject.toml") || [...files.keys()].some((f) => f.endsWith(".py"))) {
    const hasTests = [...files.keys()].some((f) => isTestPath(f) && f.endsWith(".py"));
    return { toolchain: "python", baseline: hasTests ? "timeout 600 python3 -m pytest -q -x 2>&1 | tail -n 25" : undefined };
  }
  return { toolchain: "unknown", baseline: undefined };
}

/** Tests that statically import `p` (direct) or share its stem. */
export function testsFor(ix: RepoIndex, p: string): string[] {
  const stem = posix.basename(p).replace(/\.[^.]+$/, "").replace(/^test_|_test$|\.test$|\.spec$/, "");
  const out = new Set<string>();
  for (const f of ix.files.values()) if (f.isTest && (f.imports.includes(p) || (stem.length > 2 && posix.basename(f.path).replace(/\.[^.]+$/, "").replace(/^test_|_test$|\.test$|\.spec$/, "") === stem))) out.add(f.path);
  return [...out].sort();
}

export function neighbours(ix: RepoIndex, p: string) {
  return { imports: ix.files.get(p)?.imports ?? [], importers: (ix.importers.get(p) ?? []).filter((x) => !ix.files.get(x)?.isTest) };
}
