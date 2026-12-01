import { createAgentSession, createExtensionRuntime, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
const runtime = createExtensionRuntime();
const loader: any = {
  getExtensions: () => ({ extensions: [], errors: [], runtime }),
  getSkills: () => ({ skills: [], diagnostics: [] }), getPrompts: () => ({ prompts: [], diagnostics: [] }),
  getThemes: () => ({ themes: [], diagnostics: [] }), getAgentsFiles: () => ({ agentsFiles: [] }),
  getSystemPrompt: () => undefined, getSystemPromptSource: () => undefined,
  getAppendSystemPrompt: () => [], getAppendSystemPromptSources: () => [], extendResources: () => {}, reload: async () => {},
};
const cwd = process.argv[2] ?? process.cwd();
const sm = SessionManager.inMemory(cwd);
const { session } = await createAgentSession({ cwd, resourceLoader: loader, sessionManager: sm, tools: ["read","bash","edit","write"],
  settingsManager: SettingsManager.inMemory({ compaction: { enabled: false }, retry: { enabled: true } }) , thinkingLevel: "max"});
console.log("model", session.model?.provider, session.model?.id, session.thinkingLevel);
console.log("SYS:", (session as any).systemPrompt?.slice?.(0, 3000) ?? Object.keys(session));
session.subscribe((e: any) => { if (e.type === "message_end") console.log(JSON.stringify(e.message).slice(0, 600)); });
await session.prompt("Run `ls` with bash then reply 'ok'.");
session.dispose();
