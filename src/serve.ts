// Stateless local HTTP bridge over compileSession(). No DB, no background state.
//   POST /v1/compile  body: CompileRequest JSON ({cwd, checkpoint, target?, outDir?, format?, register?})
//                     or a raw CuratedCheckpoint with x-retcon-{cwd,harness,api,provider,model,thinking,dialect,prefix-*,register} headers.
//   Accept: application/x-ndjson (or format "jsonl") → raw session JSONL; else JSON {path, fork, meta}.
//   GET /healthz      → {ok:true}
// Compiles read files and run baseline commands in `cwd`: bind to loopback only unless explicitly opted in.
import { timingSafeEqual } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { isRetconError, RetconError } from "./errors.ts";
import type { ThinkingLevel } from "./manifest.ts";
import { compileSession, type CompileRequest } from "./session.ts";

const MAX_BODY = 4 * 1024 * 1024;
const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost"]);

export interface RetconServerOptions {
  host?: string;
  allowRemote?: boolean;
  authToken?: string;
  commandTimeoutMs?: number;
}

async function readBody(req: IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > MAX_BODY) throw new RetconError("PAYLOAD_TOO_LARGE", "body too large");
    chunks.push(c as Buffer);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function toRequest(body: any, req: IncomingMessage): CompileRequest {
  const h = (k: string) => {
    const v = req.headers[`x-retcon-${k}`];
    return Array.isArray(v) ? v[0] : v;
  };
  const register = h("register") === "true" || h("register") === "1" ? true : undefined;
  if (body && typeof body === "object" && "checkpoint" in body) {
    if (typeof body.cwd !== "string") throw new RetconError("INVALID_INPUT", "cwd required");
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
      register: body.register ?? register,
    };
  }
  const cwd = h("cwd");
  if (!cwd) throw new RetconError("INVALID_INPUT", "x-retcon-cwd header required for raw checkpoint bodies");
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
    register,
  };
}

export function createRetconServer(opts: RetconServerOptions = {}): Server {
  const host = opts.host ?? "127.0.0.1";
  if (!LOOPBACK.has(host) && (!opts.allowRemote || !opts.authToken)) {
    throw new RetconError(
      "INVALID_INPUT",
      `refusing to bind ${host} without both --allow-remote and --token (or RETCON_SERVE_TOKEN)`,
    );
  }
  const expectedToken = opts.authToken ? Buffer.from(`Bearer ${opts.authToken}`) : undefined;

  return createServer(async (req, res) => {
    const send = (status: number, type: string, body: string) => {
      res.writeHead(status, { "content-type": type });
      res.end(body);
    };
    const json = (status: number, v: unknown) => send(status, "application/json", JSON.stringify(v));

    const ac = new AbortController();
    res.once("close", () => {
      if (!res.writableEnded) ac.abort(new Error("client disconnected"));
    });

    try {
      if (req.method === "GET" && req.url === "/healthz") return json(200, { ok: true });
      if (expectedToken) {
        const auth = Buffer.from(String(req.headers.authorization ?? ""));
        if (auth.length !== expectedToken.length || !timingSafeEqual(auth, expectedToken)) {
          throw new RetconError("UNAUTHORIZED", "missing or invalid bearer token");
        }
      }
      if (req.method !== "POST" || req.url !== "/v1/compile") return json(404, { error: "not found" });
      let body: unknown;
      const raw = await readBody(req);
      try {
        body = JSON.parse(raw);
      } catch (e) {
        throw new RetconError("INVALID_INPUT", "invalid JSON body", { cause: e });
      }
      const creq = toRequest(body, req);
      const ndjson = (req.headers.accept ?? "").includes("application/x-ndjson") || creq.format === "jsonl";
      const result = await compileSession({
        ...creq,
        format: ndjson ? "jsonl" : (creq.format ?? "file"),
        signal: ac.signal,
        commandTimeoutMs: opts.commandTimeoutMs,
      });
      if (ndjson) return send(200, "application/x-ndjson", result.jsonl ?? "");
      const { jsonl: _jsonl, ...meta } = result;
      return json(200, {
        path: result.path,
        fork: result.fork,
        sessionId: result.sessionId,
        registered: result.registered,
        launch: result.launch,
        meta,
      });
    } catch (e) {
      if (isRetconError(e)) return json(e.httpStatus, { error: e.message, code: e.code });
      return json(500, { error: e instanceof Error ? e.message : String(e), code: "INTERNAL_ERROR" });
    }
  });
}
