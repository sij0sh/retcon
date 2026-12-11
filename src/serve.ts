// Stateless local HTTP bridge over compileSession(). No DB, no background state.
//   POST /v1/compile  body: CompileRequest JSON ({cwd, checkpoint, target?, outDir?, format?})
//                     or a raw CuratedCheckpoint with x-retcon-{cwd,harness,api,provider,model,thinking,dialect,prefix-*} headers.
//   Accept: application/x-ndjson (or format "jsonl") → raw session JSONL; else JSON {path, fork, meta}.
//   GET /healthz      → {ok:true}
// Compiles read files and run baseline commands in `cwd`: bind to loopback only.
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { ThinkingLevel } from "./manifest.ts";
import { compileSession, type CompileRequest } from "./session.ts";

const MAX_BODY = 4 * 1024 * 1024;

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw Object.assign(new Error("body too large"), { status: 413 });
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function toRequest(body: any, req: IncomingMessage): CompileRequest {
  if (body && typeof body === "object" && "checkpoint" in body) {
    if (typeof body.cwd !== "string") throw Object.assign(new Error("cwd required"), { status: 400 });
    return {
      cwd: body.cwd,
      checkpoint: body.checkpoint,
      target: body.target,
      outDir: body.outDir,
      format: body.format,
      tail: body.tail,
      tailPrune: body.tailPrune,
      maxTailTokens: body.maxTailTokens,
      refreshTailReads: body.refreshTailReads,
      includeGitDiff: body.includeGitDiff,
      parentSession: body.parentSession,
    };
  }
  const h = (k: string) => {
    const v = req.headers[`x-retcon-${k}`];
    return Array.isArray(v) ? v[0] : v;
  };
  const cwd = h("cwd");
  if (!cwd) throw Object.assign(new Error("x-retcon-cwd header required for raw checkpoint bodies"), { status: 400 });
  return {
    cwd,
    checkpoint: body,
    target: {
      harness: h("harness") as any,
      api: h("api"),
      provider: h("provider"),
      model: h("model"),
      thinking: h("thinking") as ThinkingLevel | undefined,
      dialect: h("dialect"),
      prefixThinking: h("prefix-thinking") as ThinkingLevel | undefined,
      prefixApi: h("prefix-api"),
      prefixProvider: h("prefix-provider"),
      prefixModel: h("prefix-model"),
    },
  };
}

export function createRetconServer(): Server {
  return createServer(async (req, res) => {
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, { "content-type": type });
      res.end(body);
    };
    const json = (status: number, v: unknown) => send(status, "application/json", JSON.stringify(v));
    try {
      if (req.method === "GET" && req.url === "/healthz") return json(200, { ok: true });
      if (req.method !== "POST" || req.url !== "/v1/compile") return json(404, { error: "not found" });
      let body: unknown;
      try {
        body = JSON.parse(await readBody(req));
      } catch (e: any) {
        return json(e?.status ?? 400, { error: e?.status ? e.message : "invalid JSON body" });
      }
      const creq = toRequest(body, req);
      const ndjson = (req.headers.accept ?? "").includes("application/x-ndjson") || creq.format === "jsonl";
      const result = await compileSession({ ...creq, format: ndjson ? "jsonl" : (creq.format ?? "file") });
      if (ndjson) return send(200, "application/x-ndjson", result.jsonl ?? "");
      const { jsonl: _jsonl, ...meta } = result;
      return json(200, { path: result.path, fork: result.fork, meta });
    } catch (e: any) {
      const msg = e instanceof Error ? e.message : String(e);
      return json(
        e?.status ??
          (/Invalid checkpoint|Unknown (dialect|harness)|incompatible with signed api|cannot emit reasoning_content/.test(msg)
            ? 400
            : 500),
        { error: msg },
      );
    }
  });
}
