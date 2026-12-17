// Review queue: PRs people asked me to review in Slack ("Others") and my own PRs ("Mine").
// Data comes from the review-queue engine (./engine) through exec:
//   node src/cli.ts refresh          -> JSON snapshot (Slack scan, GitHub status)
//   node src/cli.ts approve <key>    -> approves on GitHub and reacts on Slack
// This mod never talks to Slack or GitHub itself.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Textarea, TextareaState, Select, Popup } from "gpui-base";
import { exec, run, agents, panes, home, checking, theme, props, window, notify, setBadge, openOverlay, closeOverlay, shared, setShared } from "herdr";

const PROJECT = `${home()}/.config/herdr-app/mods/review-queue/engine`;
const CLI = `${PROJECT}/cli.ts`;
const cfg = () => ({
  reposDir: `${home()}/Projects`,
  repoPaths: {},
  worktreesDir: `${home()}/.herdr/worktrees`,
  scanIntervalSeconds: 300,
  refreshIntervalSeconds: 60,
  ...(shared("rq.snap")?.settings ?? {}),
});
const refreshMs = () => Math.max(15, cfg().refreshIntervalSeconds) * 1000;
const scanMs = () => Math.max(60, cfg().scanIntervalSeconds) * 1000;
const repoDirOf = (row) => cfg().repoPaths?.[`${row.owner}/${row.repo}`] ?? `${cfg().reposDir}/${row.repo}`;
const binCache = {};
async function bin(name, override) {
  if (override) return override;
  if (binCache[name]) return binCache[name];
  const r = await exec("/bin/sh", ["-c", `PATH="$PATH:/opt/homebrew/bin:/usr/local/bin:$HOME/.local/bin"; command -v ${name}`], { timeout: 10_000 }).catch(() => null);
  const found = String(r?.stdout ?? "").trim().split("\n")[0];
  return (binCache[name] = found || name);
}
const SNAPSHOT_FILE = `${home()}/.config/herdr-app/data/review-queue/snapshot.json`;

const snapNow = () => shared("rq.snap") ?? null;
const isLoading = () => {
  const v = shared("rq.loading") ?? 0;
  return v > 0 && Date.now() - v < 300_000;
};
function mergeSnap(old, neu) {
  if (!old) return neu;
  const keep = (list, prev) => {
    const m = new Map((prev ?? []).map((r) => [r.key, r]));
    return list.map((r) => {
      const o = m.get(r.key);
      return !r.resolved && o?.resolved ? { ...o, openedAt: r.openedAt, channel: r.channel } : r;
    });
  };
  return { ...neu, others: keep(neu.others, old.others), mine: keep(neu.mine, old.mine) };
}

const BADGE = {
  approved: { color: "#5fd75f", label: "approved", bold: true },
  ready: { color: "#5f87ff", label: "ready" },
  draft: { color: "#808080", label: "draft" },
  queued: { color: "#ffd700", label: "queued" },
  failed: { color: "#ff5f5f", label: "failed" },
  merged: { color: "#af87ff", label: "merged" },
  closed: { color: "#808080", label: "closed" },
  unknown: { color: "#d7af00", label: "n/a" },
};
const CHECK = {
  pass: { color: "#5fd75f", glyph: "✓" },
  running: { color: "#d7af00", glyph: "…" },
  fail: { color: "#ff5f5f", glyph: "✗" },
  none: { color: "#808080", glyph: "–" },
};

const EFFORTS = ["low", "medium", "high", "xhigh", "max"];
const CODEX_EFFORTS = ["low", "medium", "high", "xhigh", "max", "ultra"];
const HARNESSES = { claude: "Claude Code", codex: "Codex" };
const BUILTIN_MODELS = [
  { harness: "claude", id: "claude-fable-5-2", name: "Fable 5.2", efforts: EFFORTS, def: "high" },
  { harness: "claude", id: "claude-opus-5-5", name: "Opus 5.5", efforts: EFFORTS, def: "medium" },
  { harness: "claude", id: "claude-sonnet-5-5", name: "Sonnet 5.5", efforts: EFFORTS, def: "high" },
  { harness: "claude", id: "claude-haiku-5-5", name: "Haiku 5.5", efforts: EFFORTS, def: "medium" },
  { harness: "codex", id: "gpt-6.3-astra", name: "GPT-6.3 Astra", efforts: [...CODEX_EFFORTS, "persistent"], def: "high" },
  { harness: "codex", id: "gpt-6.2-sol", name: "GPT-6.2 Sol", efforts: CODEX_EFFORTS, def: "medium" },
  { harness: "codex", id: "gpt-6.1-terra", name: "GPT-6.1 Terra", efforts: CODEX_EFFORTS, def: "medium" },
  { harness: "codex", id: "gpt-6-luna", name: "GPT-6 Luna", efforts: EFFORTS, def: "medium" },
];
const allModels = () => cfg().models ?? BUILTIN_MODELS;
const modelById = (id) => allModels().find((m) => m.id === id) ?? allModels()[1] ?? allModels()[0];
const fixToolsList = () => cfg().fixTools ?? FIX_TOOLS;
const FIX_TOOLS = [
  "Read", "Grep", "Glob", "Edit", "Write",
  "Bash(git:*)", "Bash(gh:*)", "Bash(make:*)", "Bash(pnpm:*)",
];
const REVIEW_TOOLS = [
  "Read", "Grep", "Glob",
  "Bash(gh pr view:*)", "Bash(gh pr diff:*)", "Bash(gh pr checks:*)", "Bash(gh repo view:*)", "Bash(gh api:*)",
  "Bash(git log:*)", "Bash(git show:*)", "Bash(git diff:*)", "Bash(git blame:*)", "Bash(git status:*)",
];

const reviewsMap = () => shared("rq.reviews") ?? {};
const entriesOf = (key) => {
  const v = reviewsMap()[key];
  return Array.isArray(v) ? v : v ? [v] : [];
};
const setEntries = (key, list) => setShared("rq.reviews", { ...reviewsMap(), [key]: list });

const sweeping = new Set();
async function sweepOne(key, e) {
  let kept = null;
  try {
    if (e.kind === "fix") {
      const st = await exec("git", ["-C", e.worktree, "status", "--porcelain"]).catch(() => ({ stdout: "" }));
      const ahead = await exec("git", ["-C", e.worktree, "rev-list", "--count", `origin/${e.branch}..HEAD`]).catch(() => ({ stdout: "0" }));
      if (String(st.stdout).trim() !== "" || Number(String(ahead.stdout).trim()) > 0) kept = e.worktree;
    }
    if (kept) {
      notify({ title: `Fix worktree kept: ${e.label}`, body: `It has uncommitted or unpushed changes: ${kept}`, level: "info", timeout: 15000 });
    } else {
      await exec("git", ["-C", e.repoDir, "worktree", "remove", "--force", e.worktree], { timeout: 60_000 }).catch(() => null);
      if (e.localBranch) await exec("git", ["-C", e.repoDir, "branch", "-D", e.localBranch]).catch(() => null);
      await exec("git", ["-C", e.repoDir, "worktree", "prune"]).catch(() => null);
    }
  } finally {
    setEntries(key, entriesOf(key).map((x) => (x.worktree === e.worktree ? { ...x, worktree: null, kept } : x)));
    sweeping.delete(e.worktree);
  }
}

const requestText = (title, url) =>
  String(cfg().requestMessage ?? "Please review: `{title}` {url}")
    .replaceAll("{title}", String(title).replace(/[\r\n]+/g, " ").replace(/`/g, "'").trim())
    .replaceAll("{url}", url);

function runOutbox() {
  for (const j of shared("rq.outbox") ?? []) {
    if (j.claimed) continue;
    const mark = (patch) => setShared("rq.outbox", (shared("rq.outbox") ?? []).map((x) => (x.id === j.id ? { ...x, ...patch } : x)));
    const drop = () => setShared("rq.outbox", (shared("rq.outbox") ?? []).filter((x) => x.id !== j.id));
    mark({ claimed: true });
    const aid = j.at ?? Date.now();
    setActions(j.key, [...actionsOf(j.key), { id: aid, kind: "request", at: aid, state: "running" }]);
    exec("node", ["--no-warnings", CLI, "request", j.key, j.title, j.url], { cwd: PROJECT, timeout: 240_000 })
      .then((r) => {
        let out = {};
        try { out = JSON.parse(r.stdout || "{}"); } catch {}
        patchAction(j.key, aid, out.slack ? { state: "done", url: out.url || "", note: `#${out.channel}` } : { state: "failed", note: out.error ?? firstLine(r.stderr) });
        if (out.slack) {
          setShared("rq.requested", { ...(shared("rq.requested") ?? {}), [j.key]: { at: Date.now(), url: out.url || "" } });
          notify({ title: `Review requested: ${j.label}`, body: `Posted to #${out.channel}`, level: "success", timeout: 6000 });
        } else {
          notify({ title: `Couldn't request review: ${j.label}`, body: out.error ?? firstLine(r.stderr), level: "error", timeout: 12000 });
        }
      })
      .catch((e) => { patchAction(j.key, aid, { state: "failed", note: firstLine(e?.message ?? e) }); notify({ title: `Couldn't request review: ${j.label}`, body: firstLine(e?.message ?? e), level: "error", timeout: 12000 }); })
      .finally(drop);
  }
}

const actionsOf = (key) => (shared("rq.actions") ?? {})[key] ?? [];
const setActions = (key, list) => setShared("rq.actions", { ...(shared("rq.actions") ?? {}), [key]: list.slice(-10) });
const patchAction = (key, id, patch) => setActions(key, actionsOf(key).map((a) => (a.id === id ? { ...a, ...patch } : a)));

function runApprovals() {
  for (const j of shared("rq.approveQueue") ?? []) {
    if (j.claimed) continue;
    const drop = () => setShared("rq.approveQueue", (shared("rq.approveQueue") ?? []).filter((x) => x.key !== j.key));
    setShared("rq.approveQueue", (shared("rq.approveQueue") ?? []).map((x) => (x.key === j.key ? { ...x, claimed: true } : x)));
    const id = j.at ?? Date.now();
    setActions(j.key, [...actionsOf(j.key), { id, kind: "approve", at: id, state: "running" }]);
    const finish = (title, body, level) => {
      patchAction(j.key, id, { state: level === "success" ? "done" : level === "warning" ? "partial" : "failed", note: body });
      const { [j.key]: _done, ...left } = shared("rq.approving") ?? {};
      setShared("rq.approving", left);
      drop();
      notify({ title, body, level, timeout: 10000 });
    };
    exec("node", ["--no-warnings", CLI, "approve", j.key], { cwd: PROJECT, timeout: 300_000 })
      .then((r) => {
        let out = {};
        try { out = JSON.parse(r.stdout || "{}"); } catch {}
        if (!out.github) return finish("Approval failed", out.error ?? firstLine(r.stderr), "error");
        setShared("rq.approved", { ...(shared("rq.approved") ?? {}), [j.key]: true });
        if (!out.slack) return finish("Approved on GitHub, Slack reaction failed", out.error ?? "", "warning");
        finish("Approved", `${j.repo} ${j.label}`, "success");
      })
      .catch((e) => finish("Approval failed", firstLine(e?.message ?? e), "error"));
  }
}

function runPendingJobs() {
  for (const [key, v] of Object.entries(reviewsMap())) {
    for (const e of Array.isArray(v) ? v : [v]) {
      if (!e.setup || e.claimed || !e.req) continue;
      setEntries(key, entriesOf(key).map((x) => (x.pid === e.pid ? { ...x, claimed: true } : x)));
      const { row, message } = e.req;
      const title = e.kind === "fix" ? "Fix" : "Review";
      startReview(row, { message, model: e.model, effort: e.effort, mode: e.kind, pid: e.pid })
        .then((out) => {
          notify({
            title: `${title} started: ${row.label}`,
            body: `${modelById(e.model).name} · ${e.effort}. Click to open the agent tab.`,
            level: "success",
            timeout: 8000,
            action: { name: "tab.select", args: { id: out.tab } },
          });
        })
        .catch((err) => {
          const msg = firstLine(err?.message ?? err);
          setEntries(key, entriesOf(key).map((x) => (x.pid === e.pid ? { pid: x.pid, failed: msg, startedAt: x.startedAt, model: x.model, effort: x.effort, label: x.label, kind: x.kind } : x)));
          notify({ title: `${title} failed to start: ${row.label}`, body: msg, level: "error", timeout: 12000 });
        });
    }
  }
}

function sweepWorktrees() {
  const open = new Set(panes().map((p) => p.tab));
  for (const [key, v] of Object.entries(reviewsMap())) {
    for (const e of Array.isArray(v) ? v : [v]) {
      if (!e.worktree || sweeping.has(e.worktree) || open.has(e.tab) || Date.now() - e.startedAt < 60_000) continue;
      if (!e.worktree.startsWith(`${cfg().worktreesDir}/`)) continue;
      sweeping.add(e.worktree);
      sweepOne(key, e);
    }
  }
}

function postSlackReply(row, e) {
  if (cfg().slackReplyOnReview === false || !row.channel || !row.slackTs || e.slackReplied) return;
  const mark = (patch) => setEntries(row.key, entriesOf(row.key).map((x) => (x.reviewUrl === e.reviewUrl ? { ...x, ...patch } : x)));
  mark({ slackReplied: true });
  exec("node", ["--no-warnings", CLI, "reply", row.key, e.reviewUrl], { cwd: PROJECT, timeout: 240_000 })
    .then((r) => {
      let out = {};
      try { out = JSON.parse(r.stdout || "{}"); } catch {}
      if (out.slack) {
        notify({ title: `Review link posted to Slack: ${row.label}`, body: `#${row.channel}`, level: "success", timeout: 5000 });
      } else {
        mark({ slackReplied: false, slackError: out.error ?? firstLine(r.stderr) ?? "unknown" });
        notify({ title: `Couldn't post review link to Slack: ${row.label}`, body: out.error ?? firstLine(r.stderr), level: "warning", timeout: 10000 });
      }
    })
    .catch((err) => {
      mark({ slackReplied: false, slackError: firstLine(err?.message ?? err) });
    });
}

const linkChecked = new Map();
function pollReviewLinks() {
  const snap = shared("rq.snap");
  if (!snap) return;
  const rows = [...(snap.others ?? []), ...(snap.mine ?? [])];
  for (const [key, v] of Object.entries(reviewsMap())) {
    const list = Array.isArray(v) ? v : [v];
    const need = list.some((e) => e.kind !== "fix" && !e.reviewUrl && !e.setup && !e.failed && Date.now() - e.startedAt < 6 * 3600_000);
    if (!need || Date.now() - (linkChecked.get(key) ?? 0) < 20_000) continue;
    const row = rows.find((r) => r.key === key);
    if (!row) continue;
    linkChecked.set(key, Date.now());
    findPostedReview(row);
  }
}

let linkBusy = false;
async function findPostedReview(row) {
  const entries = entriesOf(row.key);
  if (!entries.some((e) => e.kind !== "fix" && !e.reviewUrl) || linkBusy) return;
  const me = shared("rq.snap")?.me?.login;
  if (!me) return;
  linkBusy = true;
  try {
    const r = await exec(await bin("gh", cfg().ghPath), ["api", `repos/${row.owner}/${row.repo}/pulls/${row.number}/reviews`, "--paginate", "--jq", ".[] | [.user.login, .submitted_at, .html_url] | @tsv"], { timeout: 20_000 });
    const mine = String(r.stdout ?? "").trim().split("\n").map((l) => l.split("\t"))
      .filter(([login, , url]) => login === me && url)
      .map(([, at, url]) => ({ at: Date.parse(at), url }))
      .sort((a, b) => a.at - b.at);
    const fresh = entriesOf(row.key);
    const claimed = new Set(fresh.map((e) => e.reviewUrl).filter(Boolean));
    let changed = false;
    const reviewIdx = fresh.map((e, i) => (e.kind === "fix" || e.setup || e.failed ? -1 : i)).filter((i) => i >= 0);
    const next = fresh.map((e, i) => {
      if (e.reviewUrl || e.kind === "fix" || e.setup || e.failed) return e;
      const nextIdx = reviewIdx[reviewIdx.indexOf(i) + 1];
      const from = e.startedAt - 60_000;
      const to = nextIdx !== undefined ? fresh[nextIdx].startedAt - 60_000 : Infinity;
      const hit = mine.filter((m) => m.at >= from && m.at < to && !claimed.has(m.url)).pop();
      if (!hit) return e;
      claimed.add(hit.url);
      changed = true;
      return { ...e, reviewUrl: hit.url };
    });
    if (changed) {
      setEntries(row.key, next);
      for (const e of next) if (e.reviewUrl && !e.slackReplied && e.kind !== "fix") postSlackReply(row, e);
    }
  } catch {
  } finally {
    linkBusy = false;
  }
}

function entryState(e, fallbackByName) {
  if (e.setup || e.failed) {
    if (e.setup && Date.now() - e.startedAt > 180_000) return { ...e, setup: false, failed: "Setup timed out", state: "failed", alive: false };
    return { ...e, state: e.setup ? "setup" : "failed", alive: false };
  }
  const all = agents();
  let a = all.find((x) => x.tab === e.tab);
  if (!a && fallbackByName) {
    const byName = all.filter((x) => x.tab_name === `Review ${e.label}`);
    a = byName.find((x) => x.status === "working") ?? byName[byName.length - 1];
  }
  const young = Date.now() - e.startedAt < 30_000;
  if (!a) {
    if (young) return { ...e, state: "running", alive: true };
    return { ...e, state: "done", alive: panes().some((p) => p.tab === e.tab) };
  }
  const en = { ...e, tab: a.tab, alive: true };
  if (a.status === "blocked") return { ...en, state: "blocked" };
  if (a.status === "working" || (young && a.status === "idle")) return { ...en, state: "running" };
  return { ...en, state: "done" };
}

const reviewList = (key) => {
  const list = entriesOf(key);
  return list.map((e, i) => entryState(e, i === list.length - 1));
};

function reviewState(key) {
  const list = reviewList(key);
  return list.find((x) => x.state === "running" || x.state === "setup") ?? list.find((x) => x.state === "blocked") ?? list.filter((x) => x.alive).pop() ?? null;
}

async function startReview(row, { message, model, effort, mode = "review", pid }) {
  const repoDir = repoDirOf(row);
  const WORKTREES = cfg().worktreesDir;
  const isRepo = (await exec("git", ["-C", repoDir, "rev-parse", "--git-dir"], { timeout: 10_000 }).catch(() => ({ code: 1 }))).code === 0;
  let folder = home();
  let worktree = null;
  let branch = null;
  let localBranch = null;
  const fix = mode === "fix";
  const id = Date.now().toString(36);
  if (fix && !isRepo) throw new Error(`Fix needs a local clone of ${row.repo} at ${repoDir}`);
  if (isRepo) {
    await exec("mkdir", ["-p", `${WORKTREES}/${row.repo}`]);
    if (fix) {
      const info = await exec(await bin("gh", cfg().ghPath), ["pr", "view", row.url, "--json", "headRefName,isCrossRepository,state"], { timeout: 30_000 }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      if (info.code !== 0) throw new Error(`Couldn't read the PR: ${firstLine(info.stderr)}`);
      const pr = JSON.parse(info.stdout);
      if (pr.state !== "OPEN") throw new Error("Fix only works on open pull requests");
      if (pr.isCrossRepository) throw new Error("Fix only works on PRs from a branch in the same repository");
      branch = pr.headRefName;
      localBranch = `herdr-fix-${row.number}-${id}`;
      worktree = `${WORKTREES}/${row.repo}/fix-${row.number}-${id}`;
      const fetched = await exec("git", ["-C", repoDir, "fetch", "origin", branch], { timeout: 120_000 }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      if (fetched.code !== 0) throw new Error(`Couldn't fetch the branch: ${firstLine(fetched.stderr)}`);
      const added = await exec("git", ["-C", repoDir, "worktree", "add", "-b", localBranch, worktree, `origin/${branch}`], { timeout: 120_000 }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      if (added.code !== 0) throw new Error(`Couldn't create the worktree: ${firstLine(added.stderr)}`);
    } else {
      worktree = `${WORKTREES}/${row.repo}/review-${row.number}-${id}`;
      const fetched = await exec("git", ["-C", repoDir, "fetch", "origin", `pull/${row.number}/head`], { timeout: 120_000 }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      if (fetched.code !== 0) throw new Error(`Couldn't fetch the PR: ${firstLine(fetched.stderr)}`);
      const added = await exec("git", ["-C", repoDir, "worktree", "add", "--detach", worktree, "FETCH_HEAD"], { timeout: 120_000 }).catch((e) => ({ code: 1, stderr: String(e?.message ?? e) }));
      if (added.code !== 0) throw new Error(`Couldn't create the review worktree: ${firstLine(added.stderr)}`);
    }
    folder = worktree;
  }
  const slug = `${row.owner}/${row.repo}`;
  const fixPrompt = [
    `Address the review comments on this pull request: ${row.url}`,
    `Title: ${row.title}`,
    "",
    `Your working directory is a git worktree on branch ${localBranch}, created from origin/${branch}, the PR's head branch. Push your commits with: git push origin HEAD:${branch}. Never force-push.`,
    "",
    "Work through the unresolved review threads one at a time:",
    `1. List the threads: gh api graphql -f query='query($o:String!,$r:String!,$n:Int!){repository(owner:$o,name:$r){pullRequest(number:$n){reviewThreads(first:100){nodes{id isResolved isOutdated path line comments(first:50){nodes{databaseId author{login} body url createdAt}}}}}}}' -f o=${row.owner} -f r=${row.repo} -F n=${row.number}. Skip threads that are already resolved.`,
    "2. For each unresolved thread, read the whole thread, including every reply, plus the PR description and conversation and the code it points at. Check the reviewer's claim against the code yourself; do not take it on trust.",
    "3. Decide whether the comment is valid before changing anything. It is not worth fixing if it is a nitpick (style or preference), out of this PR's scope, already discussed with a decision not to change it or to change it a different way (follow that decision), or simply mistaken. If it is valid, fix it.",
    "4. To fix: make the smallest correct change and follow the repo conventions in AGENTS.md and CLAUDE.md. Run the repo's relevant checks the way its docs say to (its make targets or scripts), not ad-hoc tool commands. Commit with a Conventional Commit message, one commit per logical fix, then push. Do not push if checks fail; fix them first.",
    `5. Reply on the thread. After a fix, say which commit fixed it and how, in one or two sentences: gh api repos/${slug}/pulls/${row.number}/comments/<databaseId of the first comment in the thread>/replies -f body="Fixed in <short sha>: <what you changed>". If you are not fixing it, reply with a short, polite reason: which of the cases above applies and why.`,
    "6. Resolve the thread once you have replied: gh api graphql -f query='mutation($id:ID!){resolveReviewThread(input:{threadId:$id}){thread{isResolved}}}' -f id=<thread id>.",
    "",
    "Rules: only reply to and resolve threads you actually handled. If you cannot tell whether a comment is valid, or it needs a product decision, do not guess: leave the thread unresolved and ask me here in the terminal. Never merge, close or approve the PR, never force-push, and do not touch other branches.",
    "When you are done, print a short table of the threads with your decision for each and the commit or reason.",
    cfg().extraFixInstructions ? `\n${cfg().extraFixInstructions}` : "",
    message?.trim() ? `\nExtra context from the person asking for this:\n${message.trim()}` : "",
  ].join("\n");
  const reviewPrompt = [
    `Review this pull request: ${row.url}`,
    `Title: ${row.title}`,
    `Author: ${row.author}`,
    "",
    worktree
      ? "Your working directory is a detached checkout of this PR's head commit, so the files here are the PR's real code. Read them for context and repo conventions (AGENTS.md, CLAUDE.md). Use gh (gh pr view, gh pr diff, gh pr checks) for the PR's metadata and diff."
      : "Read the PR with gh (gh pr view, gh pr diff, gh pr checks). The local checkout may not be on the PR branch, so treat gh as the source of truth for the change and use the checkout only for surrounding context and repo conventions (AGENTS.md, CLAUDE.md).",
    "Only raise findings that matter: correctness bugs, security or data-handling problems, and missing or weak tests for risky behavior. Skip nitpicks: style, naming, formatting, wording, personal preference, and anything a linter or formatter would catch. Every finding must be specific, actionable and worth the author's time. If you find nothing significant, say so and post nothing.",
    "When you have findings, post them to the PR as one review with inline comments, so each one is a resolvable thread on the line it is about. Get the head commit with gh pr view --json headRefOid, then submit with gh api repos/<owner>/<repo>/pulls/<number>/reviews --input - (JSON on stdin) using event COMMENT, a short summary body, and a comments array of {path, line, side: \"RIGHT\", body}. Each comment covers one issue: say what is wrong, why it matters, and a suggested fix. Keep them concise. Never approve and never request changes; use event COMMENT only.",
    "Do not push, edit files, or change anything else on GitHub or in the working tree. When you are done, print a short summary of what you posted (or that you posted nothing) here in the terminal.",
    cfg().extraReviewInstructions ? `\n${cfg().extraReviewInstructions}` : "",
    message?.trim() ? `\nExtra context from the person asking for this review:\n${message.trim()}` : "",
  ].join("\n");
  const prompt = fix ? fixPrompt : reviewPrompt;
  const args = {
    name: `${fix ? "Fix" : "Review"} ${row.label}`,
    folder,
    argv: modelById(model).harness === "codex"
      ? ["codex", "-m", model, "-c", `model_reasoning_effort="${effort}"`, "-s", "workspace-write", "-c", "sandbox_workspace_write.network_access=true", ...(fix ? ["-c", `sandbox_workspace_write.writable_roots=["${repoDir}/.git"]`] : []), "-a", "never"]
      : ["claude", "--allowedTools", (fix ? fixToolsList() : REVIEW_TOOLS).join(","), "--model", model, "--effort", effort],
    task: prompt,
    focus: false,
  };
  const r = await exec(await bin("herdr-app", cfg().herdrPath), ["do", "tab.new", JSON.stringify(args)], { timeout: 30_000 });
  const out = JSON.parse(r.stdout || "{}");
  if (!out.tab) {
    if (worktree) {
      await exec("git", ["-C", repoDir, "worktree", "remove", "--force", worktree]).catch(() => null);
      if (localBranch) await exec("git", ["-C", repoDir, "branch", "-D", localBranch]).catch(() => null);
    }
    throw new Error(firstLine(r.stderr) || "Could not open the reviewer tab");
  }
  const entry = { tab: out.tab, startedAt: Date.now(), model, effort, label: row.label, kind: mode, branch, localBranch, worktree, repoDir: worktree ? repoDir : null };
  const rest = entriesOf(row.key);
  setEntries(row.key, (pid && rest.some((x) => x.pid === pid) ? rest.map((x) => (x.pid === pid ? entry : x)) : [...rest, entry]).slice(-10));
  return out;
}

const rel = (secs) => {
  if (!Number.isFinite(secs)) return "";
  if (secs < 3600) return `${Math.max(1, Math.round(secs / 60))}m`;
  if (secs < 86400) return `${Math.round(secs / 3600)}h`;
  return `${Math.round(secs / 86400)}d`;
};
const ageOf = (epochSec) => rel(Date.now() / 1000 - epochSec);
const agoOf = (iso) => (iso ? rel((Date.now() - Date.parse(iso)) / 1000) : "");

const hueOf = (key) => {
  let h = 2166136261;
  for (const c of String(key)) h = Math.imul(h ^ c.charCodeAt(0), 16777619);
  return ((h >>> 0) * 137.508) % 360;
};
const hslHex = (h, sat, lig) => {
  const a = sat * Math.min(lig, 1 - lig);
  const f = (n) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (lig - a * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, "0");
  };
  return `#${f(0)}${f(8)}${f(4)}`;
};
const initials = (name) => {
  const parts = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  const pick = (w) => ([...w].find((c) => /[\p{L}\p{N}]/u.test(c)) ?? "").toUpperCase();
  return (parts.length > 1 ? pick(parts[0]) + pick(parts[parts.length - 1]) : pick(parts[0] ?? "")) || "?";
};
const avatarOf = (name, size) =>
  div().size(size).flex_none().rounded(size / 2).bg(hslHex(hueOf(name), 0.5, 0.42)).flex().items_center().justify_center()
    .text_size(Math.round(size * 0.4)).font_semibold().text_color("#ffffff").child(initials(name));

const threadsOf = (r) => {
  const total = r.threads ?? 0;
  const open = r.unresolved ?? 0;
  return { total, open, text: `${total - open}/${total}`, color: open > 0 ? "#d9b36c" : "#6fcf8f" };
};

const reviewIcon = (rv, t, size = 13) => {
  if (!rv) return null;
  const wrap = (child, tip) => div().flex_none().tooltip(tip).child(child);
  if (rv.state === "running")
    return wrap(svg("mods/workspace-chrome/spinner.svg").size(size).text_color(t.working).spin(900), `${rv.kind === "fix" ? "Fixing" : "Reviewing"} with ${modelById(rv.model).name} · ${rv.effort}`);
  if (rv.state === "setup")
    return wrap(svg("mods/workspace-chrome/spinner.svg").size(size).text_color(t.working).spin(900), `Setting up ${rv.kind === "fix" ? "fix" : "review"}…`);
  if (rv.state === "failed")
    return wrap(div().size(8).m(2).rounded(4).bg("#ff5f5f"), `Couldn't start: ${rv.failed}`);
  if (rv.state === "blocked")
    return wrap(div().size(8).m(2).rounded(4).bg(t.blocked), "The reviewer needs you");
  return wrap(svg("mods/workspace-chrome/check.svg").size(size).text_color("#6fcf8f"), rv.kind === "fix" ? "Fix finished" : "Review finished");
};

const btn = (id, label, bg, fg, onClick, border, disabled = false, icon) =>
  h_flex().id(id).h(32).px(14).gap(6).items_center().rounded(8).border_1().border_color(border ?? bg).bg(bg).text_color(fg)
    .when(disabled, (el) => el.opacity(0.45))
    .when(!disabled, (el) => el.cursor_pointer().hover((x) => x.opacity(0.88)).on_click(onClick))
    .when(Boolean(icon), (el) => el.child(svg(icon).size(13).flex_none()))
    .child(label);

const formKey = (mode) => (mode === "fix" ? "rq.fixForm" : "rq.form");
const formDefault = () => {
  const m = allModels().find((x) => x.id === "claude-opus-5-5") ?? allModels()[0];
  return { model: m.id, effort: m.efforts.includes("high") ? "high" : m.def };
};
const formState = (mode) => shared(formKey(mode)) ?? formDefault();
const firstLine = (s) => String(s ?? "").trim().split("\n")[0];

export default class ReviewQueue extends View {
  init(_props, cx) {
    this.tab = 0;
    this.menuOpen = false;
    this.wTab = 0;
    this.seen = null;
    this.handle = cx.focus_handle();
    this.selFocus = cx.focus_handle();
    this.fvFocus = cx.focus_handle();
    if (props()?.reviewForm) {
      this.ta = TextareaState.new({ placeholder: props().mode === "fix" ? "Anything the agent should keep in mind? (optional)" : "What should the reviewer focus on? (optional)", rows: 3 });
      setShared(formKey(props().mode), formDefault());
      this.menuOpen = props().openMenu === true;
      this.busy = false;
      this.formError = null;
      this.ta.focus();
      return;
    }
    if (props()?.detail) {
      cx.timer.every(3000, (cx) => cx.notify());
      cx.timer.every(5000, () => findPostedReview(props().detail));
      findPostedReview(props().detail);
    }
    if (props()?.dialog || props()?.requestDialog || props()?.detail || props()?.filterMenu) {
      this.handle.focus();
      return;
    }
    if (checking()) return;
    setShared("rq.approving", {});
    setShared("rq.approveQueue", []);
    setShared("rq.actions", Object.fromEntries(Object.entries(shared("rq.actions") ?? {}).map(([k, l]) => [k, l.map((a) => (a.state === "running" ? { ...a, state: "failed", note: "Interrupted" } : a))])));
    if (!snapNow()) {
      exec("cat", [SNAPSHOT_FILE]).then((r) => {
        if (snapNow() || r.code !== 0) return;
        try { setShared("rq.snap", JSON.parse(r.stdout)); } catch {}
      }).catch(() => null);
    }
    cx.timer.every(3000, (cx) => { if (Object.keys(reviewsMap()).length > 0) { sweepWorktrees(); cx.notify(); } });
    cx.timer.every(500, () => { runPendingJobs(); runOutbox(); runApprovals(); });
    cx.timer.every(5000, () => pollReviewLinks());
    this.refresh(cx);
    cx.timer.every(refreshMs(), (cx) => this.refresh(cx));
  }

  get snap() {
    return snapNow();
  }

  refresh(cx, force = false) {
    if (isLoading()) return;
    if (window()?.visible === false) return;
    const widget = props()?.compact === true;
    if (widget) setShared("rq.widget", Date.now());
    const shd = snapNow();
    if (!widget && !force && shd && Date.now() - Date.parse(shd.generatedAt) < 45_000) return;
    setShared("rq.loading", Date.now());
    const apply = (stdout) => {
      const snap = mergeSnap(snapNow(), JSON.parse(stdout));
      const widgetAlive = Date.now() - (shared("rq.widget") ?? 0) < 150_000;
      if (widget || !widgetAlive) this.announce(snap);
      setShared("rq.snap", snap);
      setShared("rq.error", snap.error ?? null);
      if (widget || !widgetAlive) {
        const waiting = snap.others.filter((x) => x.status === "ready").length;
        setBadge(waiting > 0 ? String(waiting) : null);
      }
    };
    const runCli = async (args) => {
      const r = await exec("node", ["--no-warnings", CLI, "refresh", ...args], { cwd: PROJECT, timeout: 300_000 });
      if (r.code !== 0) throw new Error(firstLine(r.stderr) || `engine exited with ${r.code}`);
      apply(r.stdout);
    };
    cx.spawn(async (cx) => {
      try {
        await runCli(["--no-scan"]);
        const last = Date.parse(snapNow()?.lastScan ?? "") || 0;
        if (force || Date.now() - last > scanMs() - 5_000) await runCli(force ? ["--slack"] : []);
      } catch (e) {
        setShared("rq.error", firstLine(e?.message ?? e));
      }
      setShared("rq.loading", 0);
    });
  }

  announce(snap) {
    const open = snap.others.filter((x) => !x.done);
    const keys = new Set(open.map((x) => x.key));
    if (this.seen) {
      for (const x of open) {
        if (!this.seen.has(x.key) && x.status !== "merged") {
          notify({ title: `Review requested: ${x.label}`, body: `${x.author}: ${x.title}`, level: "info", timeout: 8000 });
        }
      }
    }
    this.seen = keys;
  }

  askApprove(row) {
    openOverlay({
      mod: "review-queue",
      kind: "dialog",
      width: 480,
      height: 380,
      props: { dialog: { key: row.key, label: row.label, repo: `${row.owner}/${row.repo}`, title: row.title, author: row.author, emoji: this.snap?.approveEmoji ?? "github-approve" } },
    });
  }

  render(cx) {
    const p = props() ?? {};
    if (p.reviewForm) return this.renderReviewForm(cx, p.reviewForm);
    if (p.filterMenu) return this.renderFilterMenu();
    if (p.detail) return this.renderDetail(cx, p.detail);
    if (p.dialog) return this.renderDialog(cx, p);
    if (p.requestDialog) return this.renderRequestDialog(cx, p);
    if (p.compact) return this.renderCompact(cx);
    return this.renderFull(cx);
  }

  renderFull(cx) {
    const t = theme();
    const snap = this.snap;
    const mine = this.tab === 1;
    const loading = isLoading();
    const error = shared("rq.error");
    const approved = shared("rq.approved") ?? {};
    const showMerged = shared("rq.showMerged") !== false;
    const others = (snap ? snap.others : []).map((r) => (approved[r.key] && r.status === "ready" ? { ...r, status: "approved" } : r));
    const team = others.filter((r) => showMerged || !r.done);
    const my = (snap ? snap.mine : []).filter((r) => showMerged || r.status !== "merged");
    const list = mine ? my : team;
    const W = { status: 92, checks: 96, threads: 72, ai: 170, opened: 60, updated: 68 };
    const colText = (w, text, color) => div().w(w).flex_none().truncate().text_size(12).text_color(color).child(text);
    const dot = (c) => div().size(7).flex_none().rounded(4).bg(c);
    const CHECK_TEXT = { pass: "Passing", running: "Running", fail: "Failing", none: "No checks" };

    const row = (r) => {
      const b = BADGE[r.status] ?? BADGE.unknown;
      const c = CHECK[r.checks] ?? CHECK.none;
      const th = threadsOf(r);
      const rv = reviewState(r.key);
      const hist = entriesOf(r.key);
      return h_flex().id(`fr-${r.key}`).h(60).pr(12).gap(12).items_center().rounded(8).flex_none().cursor_pointer().opacity(r.done ? 0.6 : 1)
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.openDetail(r, mine))
        .child(div().w(3).h(34).flex_none().rounded(2).bg(b.color))
        .child(avatarOf(r.author, 32))
        .child(
          v_flex().flex_1().min_w(0).gap(3)
            .child(div().truncate().text_size(13).text_color(t.foreground).child(r.resolved ? r.title : "PR details unavailable"))
            .child(
              h_flex().items_center().gap(6).min_w(0).text_size(11.5)
                .child(div().flex_none().text_color(t.accent).child(r.label))
                .child(div().text_color(t.dim).child("·"))
                .child(div().flex_none().text_color(t.muted).child(r.author))
                .child(div().text_color(t.dim).child("·"))
                .child(div().min_w(0).truncate().text_color(t.dim).child(`${r.owner}/${r.repo}`)),
            ),
        )
        .child(
          div().w(W.status).flex_none().flex().items_center()
            .child(h_flex().h(20).px(8).items_center().rounded(10).border_1().border_color(b.color).text_size(11).text_color(b.color).child(b.label)),
        )
        .child(h_flex().w(W.checks).flex_none().items_center().gap(7).child(dot(c.color)).child(div().truncate().text_size(12).text_color(t.muted).child(CHECK_TEXT[r.checks] ?? "No checks")))
        .child(
          h_flex().w(W.threads).flex_none().items_center().gap(5).text_size(12)
            .when(th.total > 0 && r.resolved, (el) => el.child(svg("mods/review-queue/message-square.svg").size(12).text_color(th.color)).child(div().text_color(th.color).child(th.text)))
            .when(!(th.total > 0 && r.resolved), (el) => el.child(div().text_color(t.dim).child("–"))),
        )
        .child(
          h_flex().w(W.ai).flex_none().items_center().gap(7).min_w(0).text_size(12)
            .when(Boolean(rv), (el) =>
              el.child(reviewIcon(rv, t, 13)).child(div().truncate().text_color(t.foreground).child(modelById(rv.model).name))
                .when(hist.length > 1, (x) => x.child(div().flex_none().text_color(t.dim).child(`+${hist.length - 1}`))))
            .when(!rv && hist.length > 0, (el) => el.child(div().truncate().text_color(t.dim).child(`${hist.length} past review${hist.length > 1 ? "s" : ""}`)))
            .when(!rv && hist.length === 0, (el) => el.child(div().text_color(t.dim).child("–"))),
        )
        .child(colText(W.opened, ageOf(r.openedAt), t.muted))
        .child(colText(W.updated, r.updatedAt ? agoOf(r.updatedAt) : "–", t.muted));
    };

    const header = h_flex().h(24).pr(12).gap(12).items_center().flex_none().text_size(10.5).font_semibold().text_color(t.dim)
      .child(div().w(59).flex_none())
      .child(div().flex_1().min_w(0).child("PULL REQUEST"))
      .child(div().w(W.status).flex_none().child("STATUS"))
      .child(div().w(W.checks).flex_none().child("CHECKS"))
      .child(div().w(W.threads).flex_none().child("THREADS"))
      .child(div().w(W.ai).flex_none().child("AI REVIEW"))
      .child(div().w(W.opened).flex_none().child(mine ? "OPENED" : "ASKED"))
      .child(div().w(W.updated).flex_none().child("UPDATED"));

    const ftab = (i, name, n) =>
      h_flex().id(`fv-tab-${i}`).h(28).px(11).gap(6).items_center().rounded(7).cursor_pointer().text_size(12.5)
        .bg(this.tab === i ? t.selected : t.surface)
        .text_color(this.tab === i ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.tab = i; cx.notify(); })
        .child(name)
        .child(div().text_size(11.5).text_color(t.dim).child(String(n)));

    const fTrigger = h_flex().id("fv-filter").track_focus(this.fvFocus).size(28).flex_none().items_center().justify_center().rounded(7).relative().cursor_pointer()
      .text_color(showMerged ? t.dim : t.foreground).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Filter")
      .on_click((_e, cx) => { this.menuOpen = !this.menuOpen; cx.notify(); })
      .child(svg("mods/review-queue/filter.svg").size(15).flex_none())
      .when(!showMerged, (el) => el.child(div().absolute().top(4).right(4).size(6).rounded(3).bg(t.accent)));
    const fMenu = v_flex().id("fv-filter-menu").w(190).p(5).rounded(8).border_1().border_color(t.input).bg(t.popover).text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Show"))
      .child(
        h_flex().id("fv-filter-merged").h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground).cursor_pointer()
          .hover((el) => el.bg(t.hover))
          .on_click(() => setShared("rq.showMerged", !showMerged))
          .child(div().flex_1().child("Merged"))
          .when(showMerged, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground))),
      );
    const filter = Select.new("fv-filter-select").accessibility_label("Filter").track_focus(this.fvFocus).open(this.menuOpen)
      .on_open_change((open, cx) => { this.menuOpen = open; cx.notify(); })
      .child(Popup.new("fv-filter-pop", fTrigger).anchor("bottom_right").when(this.menuOpen, (el) => el.content(fMenu)));

    const stamp = snap ? `Updated ${rel((Date.now() - Date.parse(snap.generatedAt)) / 1000)} ago` : "";
    return v_flex().id("review-queue").size_full().min_h(0).p(16).gap(12).rounded(8).bg(t.popover).text_size(13)
      .child(
        h_flex().items_center().gap(10)
          .child(div().text_size(16).font_semibold().text_color(t.foreground).child("Reviews"))
          .child(div().flex_1())
          .when(loading, (el) =>
            el.child(h_flex().items_center().gap(6).text_size(12).text_color(t.dim)
              .child(svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.dim).spin(900)).child("Updating…")))
          .when(!loading && Boolean(stamp), (el) => el.child(div().text_size(12).text_color(t.dim).child(stamp)))
          .child(
            h_flex().id("fv-refresh").h(28).px(11).items_center().rounded(7).border_1().border_color(t.input).text_size(12)
              .text_color(t.foreground).cursor_pointer().hover((s) => s.bg(t.hover))
              .on_click((_e, cx) => this.refresh(cx, true)).child("Refresh"),
          )
          .child(div().text_size(11).text_color(t.dim).child("Esc")),
      )
      .child(
        h_flex().gap(4).items_center()
          .child(ftab(0, "Team", team.length))
          .child(ftab(1, "Me", my.length))
          .child(div().flex_1())
          .child(filter),
      )
      .when(Boolean(error), (el) => el.child(div().text_size(12).text_color("#ff5f5f").child(`Problem: ${error}`)))
      .child(
        v_flex().flex_1().min_h(0).gap(2)
          .child(header)
          .child(
            v_flex().id("fv-list").flex_1().min_h(0).overflow_y_scrollbar().gap(2)
              .when(list.length === 0, (el) =>
                el.child(div().p(10).text_size(12.5).text_color(t.dim).child(
                  !snap ? "Loading…" : mine ? "No open or recently merged PRs." : "No review requests found.",
                )),
              )
              .children(list.map(row)),
          ),
      );
  }

  openDetail(row, mine = false) {
    openOverlay({ mod: "review-queue", kind: "dialog", width: 600, height: 580, props: { detail: { ...row, approvable: !mine && !row.done && row.resolved && row.status !== "approved", reviewable: !row.done && row.resolved, mine } } });
  }

  openRequest(row) {
    openOverlay({
      mod: "review-queue",
      kind: "dialog",
      width: 480,
      height: 300,
      props: { requestDialog: { key: row.key, label: row.label, title: row.title, url: row.url, channel: cfg().requestChannel ?? "", text: requestText(row.title, row.url) } },
    });
  }

  renderRequestDialog(cx, p) {
    const t = theme();
    const d = p.requestDialog;
    const button = btn;
    const go = () => {
      if (!d.channel || this.posted) return;
      this.posted = true;
      setShared("rq.outbox", [...(shared("rq.outbox") ?? []), { id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, key: d.key, label: d.label, title: d.title, url: d.url, at: Date.now() }]);
      closeOverlay(p.overlay);
    };
    return v_flex().id("rq-request").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "enter") go();
        else if (e.key === "escape") closeOverlay(p.overlay);
        else return;
        cx.stop_propagation();
      })
      .size_full().min_h(0).p(18).gap(10).rounded(8).bg(t.popover).text_size(13)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Request a review?")).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_color(t.muted).text_size(12).child(d.channel ? `This posts a new message in #${d.channel}:` : "Set slackChannels (or requestChannel) in the review-queue config first."))
      .child(div().rounded(8).border_1().border_color(t.input).bg(t.surface).p(10).text_color(t.foreground).child(d.text))
      .child(div().flex_1().min_h(0))
      .child(
        h_flex().justify_end().gap(8).text_size(12).flex_none()
          .child(button("rq-no", "Cancel", t.raised, t.foreground, () => closeOverlay(p.overlay), t.input))
          .child(button("rq-post", "Post", t.solid, t.solid_foreground, go, undefined, !d.channel || this.posted === true)),
      );
  }

  openReviewForm(row, mode = "review") {
    openOverlay({ mod: "review-queue", kind: "dialog", width: 540, height: 500, props: { reviewForm: row, mode } });
  }

  expand() {
    openOverlay({ mod: "review-queue", kind: "dialog", width: 1100, height: 680, props: {} });
  }

  renderCompact(cx) {
    const t = theme();
    const snap = this.snap;
    const mine = this.wTab === 1;
    const cutoff = Date.now() / 1000 - 86400;
    const approved = shared("rq.approved") ?? {};
    const adjust = (r) => (approved[r.key] && r.status === "ready" ? { ...r, status: "approved" } : r);
    const showMerged = shared("rq.showMerged") !== false;
    const team = (snap ? snap.others : []).filter((r) => !r.done && r.openedAt >= cutoff).map(adjust);
    const my = (snap ? snap.mine : []).filter((r) => r.status !== "merged" || (showMerged && Date.parse(r.mergedAt) >= Date.now() - 86_400_000));
    const list = mine ? my : team;
    const row = (r) => {
      const b = BADGE[r.status] ?? BADGE.unknown;
      return h_flex().id(`cw-${r.key}`).h(50).pr(8).gap(9).items_center().rounded(8).flex_none().cursor_pointer().opacity(r.done ? 0.6 : 1)
        .hover((s) => s.bg(t.hover))
        .tooltip(`${r.label} · ${r.author} · ${b.label}${threadsOf(r).total > 0 ? ` · ${threadsOf(r).total - threadsOf(r).open}/${threadsOf(r).total} threads resolved` : ""}\n${r.title}`)
        .on_click(() => this.openDetail(r, mine))
        .child(div().w(3).h(28).flex_none().rounded(2).bg(b.color))
        .child(avatarOf(r.author, 26))
        .child(
          v_flex().flex_1().min_w(0).gap(2)
            .child(
              h_flex().items_center().gap(8).min_w(0)
                .child(div().flex_1().min_w(0).truncate().text_size(12).text_color(t.foreground).child(r.resolved ? r.title : "PR details unavailable"))
                .when(Boolean(reviewState(r.key)), (el) => el.child(reviewIcon(reviewState(r.key), t)))
                .when(threadsOf(r).total > 0, (el) => {
                  const th = threadsOf(r);
                  return el.child(
                    h_flex().flex_none().items_center().gap(4).text_size(11).text_color(th.color)
                      .child(svg("mods/review-queue/message-square.svg").size(12).text_color(th.color))
                      .child(th.text),
                  );
                }),
            )
            .child(
              h_flex().items_center().gap(5).min_w(0).text_size(11)
                .child(div().flex_none().text_color(t.accent).child(r.label))
                .child(div().text_color(t.dim).child("·"))
                .child(div().min_w(0).truncate().text_color(t.dim).child(mine ? (r.status === "merged" && r.mergedAt ? `merged · ${agoOf(r.mergedAt)}` : `${b.label} · ${ageOf(r.openedAt)}`) : `${r.author.split(" ")[0]} · ${ageOf(r.openedAt)}`)),
            ),
        );
    };
    const wtab = (i, name, n) =>
      h_flex().id(`cw-tab-${i}`).h(24).px(8).gap(5).items_center().rounded(6).cursor_pointer().text_size(12)
        .bg(this.wTab === i ? t.selected : t.surface)
        .text_color(this.wTab === i ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.wTab = i; cx.notify(); })
        .child(name)
        .child(div().text_size(11).text_color(t.dim).child(String(n)));
    return v_flex().id("review-widget").size_full().min_h(0).bg(t.surface).text_size(13)
      .child(
        h_flex().h(30).flex_none().mx(8).mt(6).px(8).items_center().justify_between()
          .text_size(11.5).font_medium().text_color(t.dim)
          .child(
            h_flex().gap(6).items_center()
              .child("Reviews")
              .when(isLoading(), (el) => el.child(svg("mods/workspace-chrome/spinner.svg").size(11).flex_none().text_color(t.dim).spin(900))),
          )
          .child(
            h_flex().id("cw-expand").h(26).px(7).gap(6).flex_none().items_center().rounded(7).text_size(11.5).cursor_pointer()
              .text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Open full view")
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click((_e, cx) => this.expand())
              .child(svg("mods/review-queue/maximize.svg").size(15).flex_none())
              .child("Expand"),
          ),
      )
      .child(
        h_flex().px(8).pb(4).gap(4).flex_none().items_center()
          .child(wtab(0, "Team", team.length))
          .child(wtab(1, "Me", my.length))
          .child(div().flex_1())
          .child(
            h_flex().id("cw-filter").size(26).flex_none().items_center().justify_center().rounded(7).relative().cursor_pointer()
              .text_color(showMerged ? t.dim : t.foreground).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Filter")
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click(() => openOverlay({ mod: "review-queue", kind: "popup", width: 190, height: 92, props: { filterMenu: true } }))
              .child(svg("mods/review-queue/filter.svg").size(15).flex_none())
              .when(!showMerged, (el) => el.child(div().absolute().top(3).right(3).size(6).rounded(3).bg(t.accent))),
          ),
      )
      .when(Boolean(shared("rq.error")), (el) => el.child(div().px(12).text_size(11).text_color("#ff5f5f").child(`Problem: ${shared("rq.error")}`)))
      .child(
        v_flex().flex_1().min_h(0).overflow_y_scrollbar().px(8).pb(6).gap(2)
          .when(list.length === 0, (el) => el.child(div().px(8).py(4).text_size(12).text_color(t.dim).child(snap ? (mine ? "No open or recently merged PRs" : "No requests in the last 24h") : "Loading…")))
          .children(list.map(row)),
      );
  }

  renderFilterMenu() {
    const t = theme();
    const on = shared("rq.showMerged") !== false;
    return v_flex().w_full().p(5).bg(t.popover).text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Show"))
      .child(
        h_flex().id("filter-merged").h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground).cursor_pointer()
          .hover((el) => el.bg(t.hover))
          .on_click(() => setShared("rq.showMerged", !on))
          .child(div().flex_1().child("Merged"))
          .when(on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground))),
      );
  }

  renderReviewForm(cx, row) {
    const t = theme();
    const mode = props().mode === "fix" ? "fix" : "review";
    const fs = formState(mode);
    const m = modelById(fs.model);
    const label = (text) => div().text_size(11).text_color(t.dim).child(text);
    const overlay = props().overlay;
    const submit = () => {
      if (this.submitted) return;
      this.submitted = true;
      const message = this.ta.value();
      const { model, effort } = fs;
      const pid = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
      setEntries(row.key, [...entriesOf(row.key), { pid, setup: true, req: { message, row }, startedAt: Date.now(), model, effort, label: row.label, kind: mode }].slice(-10));
      closeOverlay(overlay);
    };
    const chip = (e) => {
      const on = e === fs.effort;
      return h_flex().id(`rv-effort-${e}`).h(30).px(13).items_center().rounded(15).border_1().text_size(12).cursor_pointer()
        .border_color(on ? t.accent : t.input).bg(on ? t.selected : t.surface)
        .text_color(on ? t.foreground : t.muted).hover((s) => s.bg(t.hover))
        .on_click(() => setShared(formKey(mode), { ...fs, effort: e }))
        .child(e);
    };
    const trigger = h_flex().id("rv-model-select").track_focus(this.selFocus).h(36).px(12).gap(8).items_center().rounded(8).border_1().border_color(this.menuOpen ? t.accent : t.input).bg(t.surface)
      .cursor_pointer().hover((el) => el.bg(t.hover))
      .on_click((_e, cx) => { this.menuOpen = !this.menuOpen; cx.notify(); })
      .child(div().flex_1().text_size(13).text_color(t.foreground).child(m.name))
      .child(div().text_size(11).text_color(t.dim).child(HARNESSES[m.harness]))
      .child(svg("mods/workspace-chrome/chevron-down.svg").size(14).flex_none().text_color(t.muted));
    const item = (md) => {
      const on = md.id === fs.model;
      return h_flex().id(`mm-${md.id}`).h(28).px(8).gap(9).rounded(7).items_center().text_color(t.foreground).cursor_pointer()
        .hover((el) => el.bg(t.hover))
        .on_click((_e, cx) => {
          this.menuOpen = false;
          setShared(formKey(mode), { model: md.id, effort: md.efforts.includes(fs.effort) ? fs.effort : md.def });
          cx.notify();
        })
        .child(div().flex_1().child(md.name))
        .when(on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)));
    };
    const menu = v_flex().id("rv-model-menu").w(504).p(5).rounded(8).border_1().border_color(t.input).bg(t.popover)
      .text_size(12.8).children(Object.keys(HARNESSES).filter((h) => allModels().some((md) => md.harness === h)).flatMap((h) => [
        div().px(8).pt(6).pb(4).text_size(11).text_color(t.dim).child(HARNESSES[h]),
        ...allModels().filter((md) => md.harness === h).map(item),
      ]));
    const select = Select.new("rv-model").accessibility_label("Model").track_focus(this.selFocus).open(this.menuOpen)
      .on_open_change((open, cx) => { this.menuOpen = open; cx.notify(); })
      .child(Popup.new("rv-model-list", trigger).anchor("bottom_left").when(this.menuOpen, (el) => el.content(menu)));
    const button = btn;
    return v_flex().id("rq-review-form").size_full().min_h(0).p(18).gap(12).rounded(8).bg(t.popover).text_size(13)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child(mode === "fix" ? "Fix review comments" : "Start a review")).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(
        v_flex().gap(2)
          .child(div().text_size(12).font_semibold().text_color(t.accent).child(row.label))
          .child(div().text_size(12).text_color(t.foreground).child(row.title || "PR details unavailable")),
      )
      .when(mode === "fix", (el) => el.child(div().text_size(12).text_color(t.dim).child("The agent checks each unresolved comment, fixes the valid ones, replies with the commit or its reason, and resolves the thread.")))
      .child(
        v_flex().gap(6)
          .child(label("Additional context (optional)"))
          .child(div().rounded(8).border_1().border_color(t.input).bg(t.surface).p(8).child(Textarea.new(this.ta))),
      )
      .child(v_flex().gap(6).child(label("Model")).child(select))
      .child(
        v_flex().gap(6)
          .child(label(`Effort · default for ${m.name} is ${m.def}`))
          .child(h_flex().gap(6).flex_wrap().children(m.efforts.map(chip))),
      )
      .when(Boolean(this.formError), (el) => el.child(div().text_size(12).text_color("#ff5f5f").child(`Couldn't start the ${mode === "fix" ? "fix" : "review"}: ${this.formError}`)))
      .child(div().flex_1().min_h(0))
      .child(
        h_flex().justify_end().gap(8).text_size(12).flex_none()
          .child(button("rv-cancel", "Cancel", t.raised, t.foreground, () => closeOverlay(overlay), t.input))
          .child(button("rv-go", mode === "fix" ? "Start fix" : "Start review", t.solid, t.solid_foreground, submit, undefined, this.submitted === true)),
      );
  }

  renderDetail(cx, r0) {
    const live = [...(this.snap?.others ?? []), ...(this.snap?.mine ?? [])].find((x) => x.key === r0.key);
    const merged = live ? { ...r0, ...live } : r0;
    const r = (shared("rq.approved") ?? {})[merged.key] && merged.status === "ready" ? { ...merged, status: "approved" } : merged;
    r.approvable = !r.mine && !r.done && r.resolved && r.status !== "approved";
    r.reviewable = !r.done && r.resolved;
    const t = theme();
    const b = BADGE[r.status] ?? BADGE.unknown;
    const th = threadsOf(r);
    const ci = { pass: "Passing", running: "Running", fail: "Failing", none: "No checks" }[r.checks] ?? "No checks";
    const ciColor = (CHECK[r.checks] ?? CHECK.none).color;
    const approved = Boolean((shared("rq.approved") ?? {})[r.key]);
    const approving = Boolean((shared("rq.approving") ?? {})[r.key]);
    const canApprove = r.approvable === true;
    const jobActive = (kind, states) => reviewList(r.key).some((e) => (e.kind ?? "review") === kind && states.includes(e.state));
    const history = [...reviewList(r.key).map((e) => ({ ...e, _t: e.startedAt })), ...actionsOf(r.key).map((a) => ({ ...a, _t: a.at }))].sort((a, b) => b._t - a._t).slice(0, 6);
    const goToReview = (tab) => { run("tab.select", { id: tab }); close(); };
    const button = btn;
    const fact = (name, value, color, withDot) =>
      h_flex().items_center().gap(10).h(28)
        .child(div().w(104).flex_none().text_size(12).text_color(t.dim).child(name))
        .child(
          h_flex().flex_1().min_w(0).items_center().gap(7)
            .when(Boolean(withDot), (el) => el.child(div().size(7).flex_none().rounded(4).bg(color ?? t.dim)))
            .child(div().min_w(0).truncate().text_size(12.5).text_color(color ?? t.foreground).child(value)),
        );
    const close = () => closeOverlay(props().overlay);
    const copyLink = (_e, cx) => {
      exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", r.url])
        .then(() => notify({ title: "Link copied", body: r.url, level: "success", timeout: 2500 }))
        .catch(() => notify({ title: "Couldn't copy the link", level: "error" }));
    };
    const iconBtn = (id, icon, tip, onClick) =>
      h_flex().id(id).size(22).flex_none().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(onClick)
        .child(svg(`mods/review-queue/${icon}.svg`).size(13));
    const mkLinkRow = (id, name, href, text, tip) => h_flex().items_center().gap(10).h(28)
      .child(div().w(104).flex_none().text_size(12).text_color(t.dim).child(name))
      .child(
        h_flex().id(`${id}-open`).min_w(0).gap(5).items_center().cursor_pointer().text_color(t.accent)
          .hover((x) => x.opacity(0.8)).tooltip(tip)
          .on_click(() => { exec("open", [href]).catch(() => null); })
          .child(div().min_w(0).truncate().text_size(12.5).child(text))
          .child(svg("mods/review-queue/external-link.svg").size(12).flex_none()),
      )
      .child(div().flex_1())
      .child(iconBtn(`${id}-copy`, "copy", "Copy link", () => {
        exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", href])
          .then(() => notify({ title: "Link copied", body: href, level: "success", timeout: 2500 }))
          .catch(() => notify({ title: "Couldn't copy the link", level: "error" }));
      }));
    const linkRow = mkLinkRow("rq", "GitHub", r.url, r.url.replace(/^https?:\/\//, ""), "Open on GitHub");
    const reqInfo = (shared("rq.requested") ?? {})[r.key];
    const slackHref = r.slackUrl || (reqInfo && typeof reqInfo === "object" ? reqInfo.url : "") || "";
    const slackRow = slackHref ? mkLinkRow("rq-slack", "Slack", slackHref, r.mine ? "Review request message" : `Request in #${r.channel || "slack"}`, "Open the Slack message") : null;
    const dot = (c) => div().size(7).flex_none().rounded(4).bg(c);
    const statusOf = (h) => h.state === "setup" ? ["Setting up worktree…", t.working] : h.state === "failed" ? [`Couldn't start · ${h.failed}`, "#ff5f5f"] : h.state === "running" ? [h.kind === "fix" ? "Fixing…" : "Reviewing…", t.working] : h.state === "blocked" ? ["Needs you", t.blocked] : ["Finished", "#6fcf8f"];
    const ghost = (id, label, icon, onClick, color) =>
      h_flex().id(id).h(24).px(8).gap(5).flex_none().items_center().rounded(6).text_size(11.5).text_color(color ?? t.foreground)
        .cursor_pointer().hover((x) => x.bg(t.hover)).on_click(onClick)
        .child(label)
        .when(Boolean(icon), (el) => el.child(svg(icon).size(12).flex_none()));
    const actionRow = (h, i) => {
      const req = h.kind === "request";
      const [stText, stColor] = req ? (h.state === "running" ? ["Posting to Slack…", t.working] : h.state === "done" ? [`Posted to ${h.note || "Slack"}`, "#6fcf8f"] : [`Failed${h.note ? ` · ${h.note}` : ""}`, "#ff5f5f"]) : h.state === "running" ? ["Approving…", t.working] : h.state === "done" ? ["Approved on GitHub and Slack", "#6fcf8f"] : h.state === "partial" ? ["Approved on GitHub, Slack reaction failed", t.blocked] : [`Failed${h.note ? ` · ${h.note}` : ""}`, "#ff5f5f"];
      return v_flex()
        .when(i > 0, (el) => el.child(div().h(1).mx(12).bg(t.input).opacity(0.6)))
        .child(
          h_flex().id(`rq-hist-${i}`).h(46).px(12).gap(10).items_center()
            .child(div().w(16).flex_none().flex().items_center().justify_center().child(svg("mods/workspace-chrome/check.svg").size(14).text_color(stColor)))
            .child(
              v_flex().flex_1().min_w(0).gap(1)
                .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(req ? "Request review" : "Approve"))
                .child(
                  h_flex().gap(5).items_center().text_size(11)
                    .child(div().min_w(0).truncate().text_color(stColor).child(stText))
                    .child(div().flex_none().text_color(t.dim).child(`· ${rel((Date.now() - h.at) / 1000)} ago`)),
                ),
            )
            .when(Boolean(h.url), (row) => row.child(ghost(`rq-hist-slack-${i}`, "View in Slack", "mods/review-queue/external-link.svg", () => { exec("open", [h.url]).catch(() => null); }, t.accent))),
        );
    };
    const histRow = (h, i) => {
      if (h.kind === "approve" || h.kind === "request") return actionRow(h, i);
      const [stText, stColor] = statusOf(h);
      return v_flex()
        .when(i > 0, (el) => el.child(div().h(1).mx(12).bg(t.input).opacity(0.6)))
        .child(
          h_flex().id(`rq-hist-${i}`).h(46).px(12).gap(10).items_center()
            .child(div().w(16).flex_none().flex().items_center().justify_center().child(reviewIcon(h, t, 14)))
            .child(
              v_flex().flex_1().min_w(0).gap(1)
                .child(
                  h_flex().gap(6).items_center()
                    .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(modelById(h.model).name))
                    .child(h_flex().h(16).px(6).items_center().rounded(8).border_1().border_color(h.kind === "fix" ? t.accent : t.dim).text_size(10.5).text_color(h.kind === "fix" ? t.accent : t.muted).child(h.kind === "fix" ? "Fix" : "Review"))
                    .child(h_flex().h(16).px(6).items_center().rounded(8).bg(t.selected).text_size(10.5).text_color(t.muted).child(h.effort)),
                )
                .child(
                  h_flex().gap(5).items_center().text_size(11)
                    .child(div().text_color(stColor).child(stText))
                    .child(div().text_color(t.dim).child(`· ${rel((Date.now() - h.startedAt) / 1000)} ago`)),
                ),
            )
            .when(Boolean(h.reviewUrl), (row) =>
              row
                .child(ghost(`rq-hist-link-${i}`, "View review", "mods/review-queue/external-link.svg", () => { exec("open", [h.reviewUrl]).catch(() => null); }, t.accent))
                .child(iconBtn(`rq-hist-copy-${i}`, "copy", "Copy review link", () => {
                  exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", h.reviewUrl])
                    .then(() => notify({ title: "Link copied", body: h.reviewUrl, level: "success", timeout: 2500 }))
                    .catch(() => null);
                })))
            .when(h.state === "failed", (row) =>
              row.child(ghost(`rq-hist-dismiss-${i}`, "Dismiss", null, () => setEntries(r.key, entriesOf(r.key).filter((x) => x.pid !== h.pid)), t.muted)))
            .when(h.alive, (row) =>
              row.child(
                h_flex().id(`rq-hist-go-${i}`).h(26).px(10).gap(5).flex_none().items_center().rounded(7).border_1().border_color(t.input).text_size(11.5).text_color(t.foreground)
                  .cursor_pointer().hover((x) => x.bg(t.hover)).on_click(() => goToReview(h.tab))
                  .child(svg("mods/workspace-chrome/terminal.svg").size(12)).child("Agent"),
              )),
        );
    };
    const factsCard = v_flex().rounded(10).border_1().border_color(t.input).bg(t.surface).px(12).py(6)
      .child(fact(r.mine ? "Opened" : "Asked", `${ageOf(r.openedAt)} ago${!r.mine && r.channel ? ` in #${r.channel}` : ""}`))
      .child(linkRow)
      .when(Boolean(slackRow), (el) => el.child(slackRow))
      .child(fact("Updated", r.updatedAt ? `${agoOf(r.updatedAt)} ago` : "–"))
      .child(fact("Checks", ci, ciColor, true))
      .child(fact("Review threads", th.total > 0 ? `${th.text} resolved` : "None", th.total > 0 ? th.color : t.dim, th.total > 0));
    return v_flex().id("rq-detail").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else return;
        cx.stop_propagation();
      })
      .size_full().min_h(0).p(20).gap(14).rounded(8).bg(t.popover).text_size(13)
      .child(
        v_flex().gap(8)
          .child(
            h_flex().items_center().gap(8)
              .child(div().text_size(13).font_semibold().text_color(t.accent).child(r.label))
              .child(h_flex().h(18).px(8).items_center().rounded(9).border_1().border_color(b.color).text_size(11).text_color(b.color).child(b.label))
              .child(div().flex_1())
              .child(div().text_size(11).text_color(t.dim).child("Esc")),
          )
          .child(div().text_size(16).font_semibold().text_color(t.foreground).child(r.resolved ? r.title : "PR details unavailable"))
          .child(
            h_flex().items_center().gap(8)
              .child(avatarOf(r.author, 22))
              .child(div().text_size(12.5).text_color(t.foreground).child(r.author))
              .child(div().text_size(12).text_color(t.dim).child(`· ${r.owner}/${r.repo}`)),
          ),
      )
      .child(factsCard)
      .when(history.length > 0, (el) =>
        el.child(
          v_flex().gap(6)
            .child(
              h_flex().items_center().gap(6).px(2)
                .child(div().text_size(11).font_semibold().text_color(t.dim).child("History"))
                .child(div().text_size(11).text_color(t.dim).child(String(entriesOf(r.key).length))),
            )
            .child(v_flex().rounded(10).border_1().border_color(t.input).bg(t.surface).children(history.map(histRow))),
        ),
      )
      .child(div().flex_1().min_h(0))
      .child(
        h_flex().justify_end().gap(8).text_size(12).flex_none()
          .when(r.mine === true && !r.done && r.resolved && r.status !== "merged" && Boolean(cfg().requestChannel), (el) => {
            const pending = (shared("rq.outbox") ?? []).some((x) => x.key === r.key);
            const sent = Boolean(reqInfo) || Boolean(r.slackUrl);
            return el.child(button("rq-request", pending ? "Requesting…" : sent ? "Review requested" : "Request review", t.raised, sent ? t.muted : t.foreground, () => this.openRequest(r), t.input, pending || sent, sent && !pending ? "mods/workspace-chrome/check.svg" : undefined));
          })
          .when(r.mine === true && !r.done && r.resolved && r.unresolved > 0, (el) => el.child(button("rq-fix", jobActive("fix", ["setup", "running", "blocked"]) ? "Fixing…" : "Fix", t.raised, t.foreground, () => this.openReviewForm(r, "fix"), t.input, jobActive("fix", ["setup", "running", "blocked"]))))
          .when(r.reviewable === true, (el) => el.child(button("rq-start", "Review", t.raised, t.foreground, () => this.openReviewForm(r), t.input, jobActive("review", ["setup"]))))
          .when(canApprove, (el) => el.child(button("rq-approve", approved ? "Approved" : approving ? "Approving…" : "Approve", t.solid, t.solid_foreground, () => this.askApprove(r), undefined, approved || approving))),
      );
  }

  renderDialog(cx, p) {
    const t = theme();
    const d = p.dialog;
    const button = btn;
    const confirm = () => this.approve();
    return v_flex().id("rq-confirm").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "enter") confirm();
        else if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.stop_propagation();
      })
      .size_full().min_h(0).p(18).gap(10).rounded(8).bg(t.popover).text_size(13)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Approve this pull request?")).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_color(t.accent).child(`${d.repo}${d.label.startsWith("#") ? d.label : ` ${d.label}`}`))
      .child(div().text_color(t.foreground).child(d.title))
      .child(div().text_color(t.muted).text_size(12).child(`by ${d.author}`))
      .child(div().text_color(t.muted).text_size(12).child(`This approves the PR on GitHub and adds :${d.emoji}: to the Slack message.`))
      .child(div().flex_1().min_h(0))
      .child(
        h_flex().justify_end().gap(8).text_size(12).flex_none()
          .child(button("no", "Cancel", t.raised, t.foreground, () => closeOverlay(props().overlay), t.input))
          .child(button("yes", this.busy ? "Approving…" : "Approve", t.solid, t.solid_foreground, confirm, undefined, this.busy === true)),
      );
  }

  approve() {
    if (this.busy) return;
    this.busy = true;
    const p = props();
    const d = p.dialog;
    setShared("rq.approving", { ...(shared("rq.approving") ?? {}), [d.key]: true });
    setShared("rq.approveQueue", [...(shared("rq.approveQueue") ?? []), { key: d.key, repo: d.repo, label: d.label, at: Date.now() }]);
    closeOverlay(p.overlay);
  }
}
