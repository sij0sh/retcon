// retcon engine CLI.
//   manifest --repo WS --goal TEXT [--path P]... [--history-root DIR] [--before ISO] [--exclude ID] [--out FILE]
//   cites --manifest FILE           (table, used inside checkpoints)
//   show CITE_ID --manifest FILE    (context window, used inside checkpoints)
//   facts --repo DIR [--kind K] [--grep RX] [--before ISO]   (debug: raw extracted facts)
//   index --repo DIR                (debug: repo index summary)
//   sessions --repo DIR             (debug: discovered sessions)
import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildManifest, loadManifest, renderCites, renderShow } from "./manifest.ts";
import { indexRepo, testsFor } from "./repo.ts";
import { extractFacts, loadSessions } from "./sessions.ts";

const argv = process.argv.slice(2);
const cmd = argv[0];
const opt = (k: string) => { const i = argv.indexOf(`--${k}`); return i >= 0 ? argv[i + 1] : undefined; };
const many = (k: string) => argv.flatMap((a, i) => (a === `--${k}` ? [argv[i + 1]] : []));
const pos = argv[1] && !argv[1].startsWith("--") ? argv[1] : undefined;
const before = opt("before") ? Date.parse(opt("before")!) : undefined;
const repo = resolve(opt("repo") ?? process.cwd());

if (cmd === "manifest") {
  const m = buildManifest({ ws: repo, goal: opt("goal") ?? "", targets: many("path"), historyRoot: opt("history-root"), before, excludeSessions: many("exclude"), maxReadBytes: opt("budget") ? Number(opt("budget")) : undefined });
  const s = JSON.stringify(m, null, 2);
  if (opt("out")) writeFileSync(opt("out")!, s); else console.log(s);
  if (opt("out")) console.error(renderCites(m));
} else if (cmd === "cites") console.log(renderCites(loadManifest(opt("manifest")!)));
else if (cmd === "show") console.log(renderShow(loadManifest(opt("manifest")!), pos ?? ""));
else if (cmd === "facts") {
  const ix = indexRepo(repo);
  const facts = extractFacts(loadSessions(opt("history-root") ?? repo, { before, files: new Set(ix.files.keys()) }));
  const rx = opt("grep") ? new RegExp(opt("grep")!, "i") : undefined;
  for (const f of facts) if ((!opt("kind") || f.kind === opt("kind")) && (!rx || rx.test(f.text))) console.log(`${f.kind}\t${f.ref}\t${new Date(f.ts).toISOString().slice(0, 10)}\t${f.text.replace(/\s+/g, " ").slice(0, 200)}\t${f.paths.join(",")}`);
} else if (cmd === "index") {
  const ix = indexRepo(repo);
  console.log(`files=${ix.files.size} toolchain=${ix.toolchain} baseline=${ix.baseline ?? "-"} docs=${ix.docs.join(",")} manifests=${ix.manifests.join(",")}`);
  for (const f of [...ix.files.values()].filter((f) => !f.isTest && f.imports.length + (ix.importers.get(f.path)?.length ?? 0) > 0).slice(0, Number(opt("limit") ?? 40)))
    console.log(`${f.path} imports=${f.imports.length} importers=${ix.importers.get(f.path)?.length ?? 0} tests=${testsFor(ix, f.path).join(",")}`);
} else if (cmd === "sessions") {
  for (const s of loadSessions(opt("history-root") ?? repo, { before })) console.log(`${s.harness}\t${s.id}\t${new Date(s.start).toISOString().slice(0, 16)}\tevents=${s.events.length}\t${s.cwd}`);
} else {
  console.error("usage: retcon manifest|cites|show|facts|index|sessions ...");
  process.exit(2);
}
