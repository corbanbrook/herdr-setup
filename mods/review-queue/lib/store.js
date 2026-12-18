import { exec, home, shared, setShared } from "herdr";
import { mergeSnap } from "./pure.js";
export { mergeSnap };

export const sharedMap = (name) => ({
  all: () => shared(name) ?? {},
  get: (k) => (shared(name) ?? {})[k],
  set: (k, v) => setShared(name, { ...(shared(name) ?? {}), [k]: v }),
  remove: (k) => {
    const { [k]: _gone, ...rest } = shared(name) ?? {};
    setShared(name, rest);
  },
  clear: () => setShared(name, {}),
});

export const sharedList = (name) => ({
  all: () => shared(name) ?? [],
  add: (item) => setShared(name, [...(shared(name) ?? []), item]),
  patch: (id, patch) => setShared(name, (shared(name) ?? []).map((x) => (x.id === id ? { ...x, ...patch } : x))),
  remove: (id) => setShared(name, (shared(name) ?? []).filter((x) => x.id !== id)),
  clear: () => setShared(name, []),
});

export const PROJECT = `${home()}/.config/herdr-app/mods/review-queue/engine`;

export const CLI = `${PROJECT}/cli.ts`;

export const cfg = () => ({
  reposDir: `${home()}/Projects`,
  repoPaths: {},
  worktreesDir: `${home()}/.herdr/worktrees`,
  scanIntervalSeconds: 300,
  refreshIntervalSeconds: 60,
  ...(shared("rq.snap")?.settings ?? {}),
});

export const refreshMs = () => Math.max(15, cfg().refreshIntervalSeconds) * 1000;

export const scanMs = () => Math.max(60, cfg().scanIntervalSeconds) * 1000;

export const repoDirOf = (row) => cfg().repoPaths?.[`${row.owner}/${row.repo}`] ?? `${cfg().reposDir}/${row.repo}`;

const binCache = {};

export async function bin(name, override) {
  if (override) return override;
  if (binCache[name]) return binCache[name];
  const r = await exec("/bin/sh", ["-c", `PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"; command -v ${name}`], { timeout: 10_000 }).catch(() => null);
  const found = String(r?.stdout ?? "").trim().split("\n")[0];
  return (binCache[name] = found || name);
}

export const SNAPSHOT_FILE = `${home()}/.config/herdr-app/data/review-queue/snapshot.json`;

export const snapNow = () => shared("rq.snap") ?? null;

export const isLoading = () => {
  const v = shared("rq.loading") ?? 0;
  return v > 0 && Date.now() - v < 300_000;
};

const reviewsStore = sharedMap("rq.reviews");
export const reviewsMap = reviewsStore.all;

export const entriesOf = (key) => {
  const v = reviewsMap()[key];
  return Array.isArray(v) ? v : v ? [v] : [];
};

export const setEntries = reviewsStore.set;

const actionsMap = sharedMap("rq.actions");
export const actionsOf = (key) => actionsMap.get(key) ?? [];

export const setActions = (key, list) => actionsMap.set(key, list.slice(-10));

export const patchAction = (key, id, patch) => setActions(key, actionsOf(key).map((a) => (a.id === id ? { ...a, ...patch } : a)));

export const requestText = (title, url) =>
  String(cfg().requestMessage ?? "Please review: `{title}` {url}")
    .replaceAll("{title}", String(title).replace(/[\r\n]+/g, " ").replace(/`/g, "'").trim())
    .replaceAll("{url}", url);

export const firstLine = (s) => String(s ?? "").trim().split("\n")[0];

export const approvedMap = sharedMap("rq.approved");
export const approvingMap = sharedMap("rq.approving");
export const requestedMap = sharedMap("rq.requested");
export const outbox = sharedList("rq.outbox");
export const approveQueue = sharedList("rq.approveQueue");
export const mergingMap = sharedMap("rq.merging");
export const mergeQueue = sharedList("rq.mergeQueue");

export async function cliJson(args, timeout = 240_000) {
  const r = await exec("node", ["--no-warnings", CLI, ...args], { cwd: PROJECT, timeout });
  let out;
  try {
    out = JSON.parse(r.stdout || "{}");
  } catch {
    out = { error: `Unreadable engine output: ${firstLine(r.stdout) || firstLine(r.stderr) || "empty"}` };
  }
  if (!out.error && r.code !== 0 && !out.slack && !out.github) out.error = firstLine(r.stderr) || `engine exited with ${r.code}`;
  return out;
}

export function runQueue(list, handler) {
  for (const j of list.all()) {
    if (j.claimed) continue;
    list.patch(j.id, { claimed: true });
    handler(j, () => list.remove(j.id));
  }
}

export const patchRow = (key, fields) => {
  const snap = snapNow();
  if (!snap) return;
  const apply = (list) => list.map((r) => (r.key === key ? { ...r, ...fields } : r));
  setShared("rq.snap", { ...snap, others: apply(snap.others), mine: apply(snap.mine) });
};
