import { exec, notify, shared } from "herdr";
import { cfg, bin, reviewsMap, entriesOf, setEntries, actionsOf, setActions, patchAction, firstLine, approvedMap, approvingMap, requestedMap, outbox, approveQueue, mergingMap, mergeQueue, cliJson, runQueue } from "./store.js";

const errText = (e) => firstLine(e?.message ?? e);

export function runOutbox() {
  runQueue(outbox, (j, drop) => {
    const aid = j.at ?? Date.now();
    setActions(j.key, [...actionsOf(j.key), { id: aid, kind: "request", at: aid, state: "running" }]);
    const fail = (error) => {
      patchAction(j.key, aid, { state: "failed", note: error });
      notify({ title: `Couldn't request review: ${j.label}`, body: error, level: "error", timeout: 12000 });
    };
    cliJson(["request", j.key, j.title, j.url, ...(j.text ? [j.text] : [])])
      .then((out) => {
        if (!out.slack) return fail(out.error ?? "unknown error");
        patchAction(j.key, aid, { state: "done", url: out.url || "", note: `#${out.channel}` });
        requestedMap.set(j.key, { at: Date.now(), url: out.url || "" });
        notify({ title: `Review requested: ${j.label}`, body: `Posted to #${out.channel}`, level: "success", timeout: 6000 });
      })
      .catch((e) => fail(errText(e)))
      .finally(drop);
  });
}

export function runApprovals(after) {
  runQueue(approveQueue, (j, drop) => {
    const aid = j.at ?? Date.now();
    setActions(j.key, [...actionsOf(j.key), { id: aid, kind: "approve", at: aid, state: "running" }]);
    const finish = (title, body, state) => {
      patchAction(j.key, aid, { state, note: body });
      approvingMap.remove(j.key);
      drop();
      if (state !== "failed") after?.(j.key);
      notify({ title, body, level: state === "done" ? "success" : "error", timeout: 12000 });
    };
    cliJson(["approve", j.key, ...(j.text ? [j.text] : [])], 300_000)
      .then((out) => {
        if (!out.github) return finish("Approval failed", out.error ?? "unknown error", "failed");
        approvedMap.set(j.key, true);
        if (!out.slack) return finish("Approved on GitHub, nothing posted to Slack", out.error ?? "", "partial");
        finish("Approved", `${j.repo} ${j.label}`, "done");
      })
      .catch((e) => finish("Approval failed", errText(e), "failed"));
  });
}

export function runMerges(after) {
  runQueue(mergeQueue, (j, drop) => {
    const aid = j.at ?? Date.now();
    setActions(j.key, [...actionsOf(j.key), { id: aid, kind: "merge", at: aid, state: "running" }]);
    const finish = (title, body, state) => {
      patchAction(j.key, aid, { state, note: body });
      mergingMap.remove(j.key);
      drop();
      after?.(j.key);
      notify({ title, body, level: state === "done" ? "success" : "error", timeout: 12000 });
    };
    cliJson(["merge", j.key], 300_000)
      .then((out) => (out.merged ? finish("Merged", `${j.repo} ${j.label}${out.note ? ` · ${out.note}` : ""}`, "done") : finish("Merge failed", out.error ?? "unknown error", "failed")))
      .catch((e) => finish("Merge failed", errText(e), "failed"));
  });
}

export function postSlackReply(row, e) {
  if (cfg().slackReplyOnReview === false || !row.channel || !row.slackTs || e.slackReplied) return;
  const mark = (patch) => setEntries(row.key, entriesOf(row.key).map((x) => (x.reviewUrl === e.reviewUrl ? { ...x, ...patch } : x)));
  mark({ slackReplied: true });
  cliJson(["reply", row.key, e.reviewUrl])
    .then((out) => {
      if (out.slack) return notify({ title: `Review link posted to Slack: ${row.label}`, body: `#${row.channel}`, level: "success", timeout: 5000 });
      mark({ slackReplied: false, slackError: out.error ?? "unknown" });
      notify({ title: `Couldn't post review link to Slack: ${row.label}`, body: out.error ?? "", level: "error", timeout: 12000 });
    })
    .catch((err) => mark({ slackReplied: false, slackError: errText(err) }));
}

const linkChecked = new Map();

export function pollReviewLinks() {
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

export async function findPostedReview(row) {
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
