import { agents, panes } from "herdr";
import { entriesOf } from "./store.js";

export function entryState(e, fallbackByName) {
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

export const reviewList = (key) => {
  const list = entriesOf(key);
  return list.map((e, i) => entryState(e, i === list.length - 1));
};

export function reviewState(key) {
  const list = reviewList(key);
  return list.find((x) => x.state === "running" || x.state === "setup") ?? list.find((x) => x.state === "blocked") ?? list.filter((x) => x.alive).pop() ?? null;
}
