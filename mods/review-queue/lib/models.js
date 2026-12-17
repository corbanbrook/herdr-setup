import { shared } from "herdr";
import { cfg } from "./store.js";

export const EFFORTS = ["low", "medium", "high", "xhigh", "max"];

export const CODEX_EFFORTS = ["low", "medium", "high", "xhigh", "max", "ultra"];

export const HARNESSES = { claude: "Claude Code", codex: "Codex" };

export const BUILTIN_MODELS = [
  { harness: "claude", id: "claude-fable-5-2", name: "Fable 5.2", efforts: EFFORTS, def: "high" },
  { harness: "claude", id: "claude-opus-5-5", name: "Opus 5.5", efforts: EFFORTS, def: "medium" },
  { harness: "claude", id: "claude-sonnet-5-5", name: "Sonnet 5.5", efforts: EFFORTS, def: "high" },
  { harness: "claude", id: "claude-haiku-5-5", name: "Haiku 5.5", efforts: EFFORTS, def: "medium" },
  { harness: "codex", id: "gpt-6.3-astra", name: "GPT-6.3 Astra", efforts: [...CODEX_EFFORTS, "persistent"], def: "high" },
  { harness: "codex", id: "gpt-6.2-sol", name: "GPT-6.2 Sol", efforts: CODEX_EFFORTS, def: "medium" },
  { harness: "codex", id: "gpt-6.1-terra", name: "GPT-6.1 Terra", efforts: CODEX_EFFORTS, def: "medium" },
  { harness: "codex", id: "gpt-6-luna", name: "GPT-6 Luna", efforts: EFFORTS, def: "medium" },
];

export const allModels = () => cfg().models ?? BUILTIN_MODELS;

export const modelById = (id) => allModels().find((m) => m.id === id) ?? allModels()[1] ?? allModels()[0];

export const fixToolsList = () => cfg().fixTools ?? FIX_TOOLS;

export const FIX_TOOLS = [
  "Read", "Grep", "Glob", "Edit", "Write",
  "Bash(git:*)", "Bash(gh:*)", "Bash(make:*)", "Bash(pnpm:*)",
];

export const REVIEW_TOOLS = [
  "Read", "Grep", "Glob",
  "Bash(gh pr view:*)", "Bash(gh pr diff:*)", "Bash(gh pr checks:*)", "Bash(gh repo view:*)", "Bash(gh api:*)",
  "Bash(git log:*)", "Bash(git show:*)", "Bash(git diff:*)", "Bash(git blame:*)", "Bash(git status:*)",
];

export const formKey = (mode) => (mode === "fix" ? "rq.fixForm" : "rq.form");

export const formDefault = () => {
  const m = allModels().find((x) => x.id === "claude-opus-5-5") ?? allModels()[0];
  return { model: m.id, effort: m.efforts.includes("high") ? "high" : m.def };
};

export const formState = (mode) => shared(formKey(mode)) ?? formDefault();
