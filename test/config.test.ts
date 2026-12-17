import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  DEFAULT_MAX_READ_BYTES,
  DEFAULT_MAX_SINGLE_FILE_BYTES,
  DEFAULT_MODEL,
  DEFAULT_PROVIDER,
  DEFAULT_THINKING,
  isRetconError,
  loadRetconConfig,
} from "../src/index.ts";
import { DEFAULT_COMMAND_TIMEOUT_MS } from "../src/node-runner.ts";
import { lookupPiModelApi } from "../src/config.ts";

test("loadRetconConfig enforces precedence: env > config.json > pi settings > built-in defaults", () => {
  const base = mkdtempSync(join(tmpdir(), "retcon-cfg-"));
  try {
    const xdg = join(base, "xdg");
    const piDir = join(base, "pi");
    mkdirSync(join(xdg, "retcon"), { recursive: true });
    mkdirSync(piDir, { recursive: true });

    // 1. Missing config and missing pi settings -> built-in defaults
    const defaultsOnly = loadRetconConfig({
      env: { XDG_CONFIG_HOME: join(base, "missing-xdg"), PI_CODING_AGENT_DIR: join(base, "missing-pi") },
    });
    assert.equal(defaultsOnly.harness, "pi");
    assert.equal(defaultsOnly.provider, DEFAULT_PROVIDER);
    assert.equal(defaultsOnly.model, DEFAULT_MODEL);
    assert.equal(defaultsOnly.thinking, DEFAULT_THINKING);
    assert.equal(defaultsOnly.maxReadBytes, DEFAULT_MAX_READ_BYTES);
    assert.equal(defaultsOnly.maxSingleFileBytes, DEFAULT_MAX_SINGLE_FILE_BYTES);
    assert.equal(defaultsOnly.commandTimeoutMs, DEFAULT_COMMAND_TIMEOUT_MS);

    // 2. Pi settings override built-in provider/model
    writeFileSync(
      join(piDir, "settings.json"),
      JSON.stringify({ defaultProvider: "anthropic", defaultModel: "claude-sonnet-4-5" }),
    );
    const fromPi = loadRetconConfig({
      env: { XDG_CONFIG_HOME: join(base, "missing-xdg"), PI_CODING_AGENT_DIR: piDir },
    });
    assert.equal(fromPi.provider, "anthropic");
    assert.equal(fromPi.model, "claude-sonnet-4-5");

    // 3. retcon config.json overrides Pi settings
    writeFileSync(
      join(xdg, "retcon", "config.json"),
      JSON.stringify({
        harness: "messages",
        provider: "openai",
        model: "gpt-5",
        thinking: "high",
        commandTimeoutMs: 12000,
      }),
    );
    const fromFile = loadRetconConfig({
      env: { XDG_CONFIG_HOME: xdg, PI_CODING_AGENT_DIR: piDir },
    });
    assert.equal(fromFile.harness, "messages");
    assert.equal(fromFile.provider, "openai");
    assert.equal(fromFile.model, "gpt-5");
    assert.equal(fromFile.thinking, "high");
    assert.equal(fromFile.commandTimeoutMs, 12000);

    // 4. RETCON_* env overrides config.json
    const fromEnv = loadRetconConfig({
      env: {
        XDG_CONFIG_HOME: xdg,
        PI_CODING_AGENT_DIR: piDir,
        RETCON_PROVIDER: "google",
        RETCON_MODEL: "gemini-2.5-pro",
        RETCON_THINKING: "max",
        RETCON_COMMAND_TIMEOUT_MS: "5000",
      },
    });
    assert.equal(fromEnv.harness, "messages");
    assert.equal(fromEnv.provider, "google");
    assert.equal(fromEnv.model, "gemini-2.5-pro");
    assert.equal(fromEnv.thinking, "max");
    assert.equal(fromEnv.commandTimeoutMs, 5000);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("loadRetconConfig rejects malformed JSON and unknown keys with INVALID_CONFIG", () => {
  const base = mkdtempSync(join(tmpdir(), "retcon-cfg-bad-"));
  try {
    const badJson = join(base, "bad.json");
    writeFileSync(badJson, "{ not valid json");
    assert.throws(
      () => loadRetconConfig({ file: badJson, env: {} }),
      (err: unknown) => isRetconError(err) && err.code === "INVALID_CONFIG" && err.exitCode === 2,
    );

    const unknownKey = join(base, "unknown.json");
    writeFileSync(unknownKey, JSON.stringify({ provider: "openai", bogusKey: 123 }));
    assert.throws(
      () => loadRetconConfig({ file: unknownKey, env: {} }),
      (err: unknown) => isRetconError(err) && err.code === "INVALID_CONFIG" && err.message.includes("bogusKey"),
    );
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test("lookupPiModelApi resolves exact models.json > models-store.json > models.json provider default", () => {
  const base = mkdtempSync(join(tmpdir(), "retcon-pi-models-"));
  try {
    // Missing dir fails open
    assert.equal(lookupPiModelApi("meta", "muse-ember-1.1", { PI_CODING_AGENT_DIR: join(base, "missing") }), undefined);

    writeFileSync(
      join(base, "models.json"),
      JSON.stringify({
        providers: {
          commandcode: { api: "openai-completions", models: [{ id: "deepseek/deepseek-v4.1-flash" }] },
          meta: { models: [] },
          custom: { api: "openai-completions", models: [{ id: "m-override", api: "openai-responses" }] },
        },
      }),
    );
    writeFileSync(
      join(base, "models-store.json"),
      JSON.stringify({
        meta: {
          models: [{ id: "muse-ember-1.1", provider: "meta", api: "openai-responses" }],
        },
        custom: {
          models: [
            { id: "m-override", provider: "custom", api: "openai-completions" },
            { id: "m-store", provider: "custom", api: "anthropic-messages" },
          ],
        },
      }),
    );

    const env = { PI_CODING_AGENT_DIR: base };
    assert.equal(lookupPiModelApi("meta", "muse-ember-1.1", env), "openai-responses");
    assert.equal(lookupPiModelApi("commandcode", "deepseek/deepseek-v4.1-flash", env), "openai-completions");
    assert.equal(lookupPiModelApi("custom", "m-override", env), "openai-responses");
    assert.equal(lookupPiModelApi("custom", "m-store", env), "anthropic-messages");
    assert.equal(lookupPiModelApi("custom", "m-unlisted", env), "openai-completions");
    assert.equal(lookupPiModelApi("unknown", "x", env), undefined);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
