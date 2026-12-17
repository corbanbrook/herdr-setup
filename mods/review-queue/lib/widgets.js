import { exec, notify } from "herdr";
import { div, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { modelById } from "./models.js";
import { COLOR, rel, ageOf, agoOf, hueOf, hslHex, initials, threadsOf } from "./pure.js";
export { COLOR, rel, ageOf, agoOf, threadsOf };

export const openUrl = (url) => {
  exec("open", [url]).catch(() => null);
};

export const copyText = (text, title = "Link copied") => {
  exec("sh", ["-c", 'printf %s "$1" | pbcopy', "sh", text])
    .then(() => notify({ title, body: text, level: "success", timeout: 2500 }))
    .catch(() => notify({ title: "Couldn't copy to the clipboard", level: "error" }));
};

export const BADGE = {
  approved: { color: "#5fd75f", label: "approved", bold: true },
  ready: { color: "#5f87ff", label: "ready" },
  draft: { color: "#808080", label: "draft" },
  queued: { color: "#ffd700", label: "queued" },
  failed: { color: COLOR.bad, label: "failed" },
  merged: { color: "#af87ff", label: "merged" },
  closed: { color: "#808080", label: "closed" },
  unknown: { color: "#d7af00", label: "n/a" },
};

export const CHECK = {
  pass: { color: "#5fd75f", glyph: "✓" },
  running: { color: "#d7af00", glyph: "…" },
  fail: { color: COLOR.bad, glyph: "✗" },
  none: { color: "#808080", glyph: "–" },
};

export const avatarOf = (name, size) =>
  div().size(size).flex_none().rounded(size / 2).bg(hslHex(hueOf(name), 0.5, 0.42)).flex().items_center().justify_center()
    .text_size(Math.round(size * 0.4)).font_semibold().text_color("#ffffff").child(initials(name));

export const reviewIcon = (rv, t, size = 13) => {
  if (!rv) return null;
  const wrap = (child, tip) => div().flex_none().tooltip(tip).child(child);
  if (rv.state === "running")
    return wrap(svg("mods/workspace-chrome/spinner.svg").size(size).text_color(t.working).spin(900), `${rv.kind === "fix" ? "Fixing" : "Reviewing"} with ${modelById(rv.model).name} · ${rv.effort}`);
  if (rv.state === "setup")
    return wrap(svg("mods/workspace-chrome/spinner.svg").size(size).text_color(t.working).spin(900), `Setting up ${rv.kind === "fix" ? "fix" : "review"}…`);
  if (rv.state === "failed")
    return wrap(div().size(8).m(2).rounded(4).bg(COLOR.bad), `Couldn't start: ${rv.failed}`);
  if (rv.state === "blocked")
    return wrap(div().size(8).m(2).rounded(4).bg(t.blocked), "The reviewer needs you");
  return wrap(svg("mods/workspace-chrome/check.svg").size(size).text_color(COLOR.good), rv.kind === "fix" ? "Fix finished" : "Review finished");
};

export const btn = (id, label, bg, fg, onClick, border, disabled = false, icon) =>
  h_flex().id(id).h(32).px(14).gap(6).items_center().rounded(8).border_1().border_color(border ?? bg).bg(bg).text_color(fg)
    .when(disabled, (el) => el.opacity(0.45))
    .when(!disabled, (el) => el.cursor_pointer().hover((x) => x.opacity(0.88)).on_click(onClick))
    .when(Boolean(icon), (el) => el.child(svg(icon).size(13).flex_none()))
    .child(label);
