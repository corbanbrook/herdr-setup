import { exec, notify } from "herdr";
import { div, svg } from "gpui-kit";
import { h_flex, Avatar, AvatarImage, AvatarFallback } from "gpui-base";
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

const DARK = "#101114";

export const BADGE = {
  approved: { color: COLOR.open, fg: DARK, label: "open", icon: "git-pull-request" },
  ready: { color: COLOR.open, fg: DARK, label: "open", icon: "git-pull-request" },
  failed: { color: COLOR.open, fg: DARK, label: "open", icon: "git-pull-request" },
  draft: { color: "#808080", fg: "#ffffff", label: "draft", icon: "git-pull-request-draft" },
  queued: { color: "#ffd700", fg: DARK, label: "queued", icon: "clock" },
  merged: { color: "#af87ff", fg: DARK, label: "merged", icon: "git-merge" },
  closed: { color: COLOR.bad, fg: DARK, label: "closed", icon: "git-pull-request-closed" },
  unknown: { color: "#d7af00", fg: DARK, label: "n/a", icon: "circle-help" },
};

export const EXTRA = {
  approved: { label: "Approved", color: COLOR.open, icon: "circle-check" },
  failed: { label: "Checks failing", color: COLOR.bad, icon: "circle-x" },
};

const SIZES = { sm: { h: 20, px: 8, icon: 12, text: 11 }, md: { h: 26, px: 11, icon: 14, text: 12.5 } };

export const extraChip = (status, size = "sm") => {
  const x = EXTRA[status];
  if (!x) return null;
  const z = SIZES[size] ?? SIZES.sm;
  return h_flex().h(z.h).px(z.px - 1).gap(5).flex_none().items_center().rounded(z.h / 2).border_1().border_color(x.color).text_size(z.text).font_semibold().text_color(x.color)
    .child(svg(`mods/review-queue/${x.icon}.svg`).size(z.icon).flex_none())
    .child(x.label);
};

export const statusBadge = (status, size = "sm") => {
  const b = BADGE[status] ?? BADGE.unknown;
  const z = SIZES[size] ?? SIZES.sm;
  return h_flex().h(z.h).px(z.px).gap(5).flex_none().items_center().rounded(z.h / 2).bg(b.color).text_size(z.text).font_semibold().text_color(b.fg)
    .child(svg(`mods/review-queue/${b.icon}.svg`).size(z.icon).flex_none())
    .child(b.label.charAt(0).toUpperCase() + b.label.slice(1));
};

export const CHECK = {
  pass: { color: "#5fd75f", glyph: "✓" },
  running: { color: "#d7af00", glyph: "…" },
  fail: { color: COLOR.bad, glyph: "✗" },
  none: { color: "#808080", glyph: "–" },
};

const radiusOf = (size) => Math.round(size * 0.25);

const initialsAvatar = (name, size) =>
  div().size(size).flex_none().rounded(radiusOf(size)).bg(hslHex(hueOf(name), 0.5, 0.42)).flex().items_center().justify_center()
    .text_size(Math.round(size * 0.4)).font_semibold().text_color("#ffffff").child(initials(name));

export const avatarOf = (name, size, image) =>
  image
    ? Avatar.new().w(size).h(size).flex_none().rounded(radiusOf(size)).overflow_hidden()
        .image(AvatarImage.new(image).size_full().rounded(radiusOf(size)))
        .fallback(AvatarFallback.new().size_full().child(initialsAvatar(name, size)))
    : initialsAvatar(name, size);

export const reviewIcon = (rv, t, size = 13, quiet = false) => {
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
  if (quiet) return null;
  return wrap(svg("mods/workspace-chrome/check.svg").size(size).text_color(COLOR.good), rv.kind === "fix" ? "Fix finished" : "Review finished");
};

export const btn = (id, label, bg, fg, onClick, border, disabled = false, icon) =>
  h_flex().id(id).h(32).px(14).gap(6).items_center().rounded(8).border_1().border_color(border ?? bg).bg(bg).text_color(fg)
    .when(disabled, (el) => el.opacity(0.45))
    .when(!disabled, (el) => el.cursor_pointer().hover((x) => x.opacity(0.88)).on_click(onClick))
    .when(Boolean(icon), (el) => el.child(svg(icon).size(13).flex_none()))
    .child(label);
