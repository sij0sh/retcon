/** @type {import('dependency-cruiser').IConfiguration} */
module.exports = {
  forbidden: [
    {
      name: "no-dialects-deep-imports",
      severity: "error",
      comment: "Import dialects only through src/dialects/index.ts.",
      from: { path: "^src/", pathNot: "^src/dialects/" },
      to: { path: "^src/dialects/", pathNot: "^src/dialects/index\\.ts$" },
    },
    {
      name: "no-emitters-deep-imports",
      severity: "error",
      comment: "Import emitters only through src/emitters/index.ts.",
      from: { path: "^src/", pathNot: "^src/emitters/" },
      to: { path: "^src/emitters/", pathNot: "^src/emitters/index\\.ts$" },
    },
    {
      name: "no-prod-importing-tests-or-fixtures",
      severity: "error",
      comment: "Production source files must never import test files or fixtures.",
      from: { path: "^src/" },
      to: { path: ["^test/", "\\.(test|spec|fixture)\\.(ts|tsx|js|jsx)$"] },
    },
    {
      name: "errors-is-self-contained",
      severity: "error",
      comment: "errors.ts is the zero-dependency leaf module.",
      from: { path: "^src/errors\\.ts$" },
      to: { path: "^src/" },
    },
    {
      name: "leaf-modules-are-self-contained",
      severity: "error",
      comment: "manifest and historic-contract may only depend on errors.ts.",
      from: { path: "^src/(manifest|historic-contract)\\.ts$" },
      to: { path: "^src/", pathNot: "^src/errors\\.ts$" },
    },
    {
      name: "prune-leaf-dependencies",
      severity: "error",
      comment: "prune.ts may only depend on errors.ts, manifest.ts, and the zero-dep pi-loader.ts.",
      from: { path: "^src/prune\\.ts$" },
      to: { path: "^src/", pathNot: "^src/(errors|manifest|pi-loader)\\.ts$" },
    },
    {
      name: "defaults-depends-only-on-manifest",
      severity: "error",
      comment: "defaults.ts may only depend on manifest.ts types.",
      from: { path: "^src/defaults\\.ts$" },
      to: { path: "^src/", pathNot: "^src/manifest\\.ts$" },
    },
    {
      name: "core-never-imports-entrypoints",
      severity: "error",
      comment: "Core compiler stages must not depend on session/historic/serve/compile/cli/index entrypoints.",
      from: { path: "^src/(defaults|manifest|historic-contract|prune|pi-loader|node-runner|ir|executor|plugins|splice|dialects/|emitters/)" },
      to: { path: "^src/(session|historic|serve|compile|cli|index)\\.ts$" },
    },
    {
      name: "no-circular",
      severity: "error",
      comment: "Disallow circular module graphs across src/.",
      from: { path: "^src/" },
      to: { circular: true },
    },
  ],
  options: {
    doNotFollow: { path: "node_modules" },
    tsPreCompilationDeps: true,
    tsConfig: { fileName: "tsconfig.json" },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default"],
    },
    reporterOptions: { text: { highlightFocused: true } },
  },
};
