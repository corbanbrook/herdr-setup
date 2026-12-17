import { fixPrompt, reviewPrompt } from "./prompts.js";
import { exec, panes, home, notify } from "herdr";
import { cfg, repoDirOf, bin, reviewsMap, entriesOf, setEntries, firstLine } from "./store.js";
import { modelById, fixToolsList, REVIEW_TOOLS } from "./models.js";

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

export function sweepWorktrees() {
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

export function runPendingJobs() {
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

export async function startReview(row, { message, model, effort, mode = "review", pid }) {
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
  const prompt = fix ? fixPrompt(row, { branch, localBranch, message }) : reviewPrompt(row, { hasWorktree: Boolean(worktree), message });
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
