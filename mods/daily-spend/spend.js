import { div } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, shared, setShared, props, closeOverlay, home } from "herdr";

const KEY = "spend.snap";
let busy = false;
let lastTry = 0;
export const lastAttempt = () => Math.max(lastTry, shared(KEY)?.at ?? 0);

export const spendNow = () => shared(KEY) ?? null;
export const usd = (n) => `$${(Number(n) || 0).toFixed(2)}`;

const DEFAULTS = { dailyBudget: 100, refreshSeconds: 60, command: "pnpm dlx codeburn today --format json", shell: "/bin/zsh" };
let settings = { ...DEFAULTS };
const CONFIG_FILE = () => `${home()}/.config/herdr-app/data/daily-spend/config.json`;

export const refreshMs = () => settings.refreshSeconds * 1000;

export async function loadSettings() {
  try {
    const r = await exec("cat", [CONFIG_FILE()], { timeout: 5_000 });
    if (r.code !== 0) {
      await exec("/bin/sh", ["-c", 'mkdir -p "$(dirname "$1")" && printf %s "$2" > "$1"', "sh", CONFIG_FILE(), `${JSON.stringify(DEFAULTS, null, 2)}\n`], { timeout: 5_000 });
      return;
    }
    const c = JSON.parse(r.stdout || "{}");
    const next = { ...DEFAULTS };
    if (typeof c.dailyBudget === "number" && c.dailyBudget > 0) next.dailyBudget = c.dailyBudget;
    if (typeof c.refreshSeconds === "number" && c.refreshSeconds >= 15) next.refreshSeconds = c.refreshSeconds;
    if (typeof c.command === "string" && c.command.trim()) next.command = c.command.trim();
    if (typeof c.shell === "string" && c.shell.trim()) next.shell = c.shell.trim();
    settings = next;
  } catch {}
}

export function spendColor(cost) {
  const f = Math.min(1, Math.max(0, (Number(cost) || 0) / settings.dailyBudget));
  const h = 135 * (1 - f);
  const s = 0.62;
  const l = 0.62;
  const a = s * Math.min(l, 1 - l);
  const k = (n) => (n + h / 30) % 12;
  const ch = (n) => Math.round(255 * (l - a * Math.max(-1, Math.min(k(n) - 3, 9 - k(n), 1))));
  return `#${[0, 8, 4].map((n) => ch(n).toString(16).padStart(2, "0")).join("")}`;
}

export async function refreshSpend() {
  if (busy) return;
  busy = true;
  lastTry = Date.now();
  try {
    const r = await exec(settings.shell, ["-lc", `${settings.command} 2>/dev/null`], { timeout: 90_000 });
    const out = String(r.stdout ?? "");
    const d = JSON.parse(out.slice(out.indexOf("{")));
    setShared(KEY, {
      at: Date.now(),
      period: "Today",
      cost: d.overview?.cost ?? 0,
      calls: d.overview?.calls ?? 0,
      models: (d.models ?? []).map((m) => ({ name: m.name, cost: m.cost, calls: m.calls })).sort((a, b) => b.cost - a.cost),
    });
  } catch {
  } finally {
    busy = false;
  }
}

export const spendPopupHeight = () => Math.min(460, 104 + (spendNow()?.models.length ?? 0) * 40);

export function renderSpend(t) {
  const s = spendNow();
  const close = () => closeOverlay(props().overlay);
  const models = s?.models.filter((m) => m.cost > 0.005) ?? [];
  const top = Math.max(0.0001, ...models.map((m) => m.cost));
  const ago = s ? Math.max(1, Math.round((Date.now() - s.at) / 60_000)) : 0;
  return v_flex().id("spend-menu").w_full().min_h(0).p(14).gap(12).bg(t.popover).text_size(12.5)
    .on_key_down((e, cx) => {
      if (e.key === "escape") { close(); cx.stop_propagation(); }
    })
    .child(
      h_flex().items_end().gap(8)
        .child(div().text_size(22).font_semibold().text_color(s ? spendColor(s.cost) : t.foreground).child(usd(s?.cost)))
        .child(div().flex_1())
        .child(div().pb(3).text_size(11.5).text_color(t.dim).child(s?.period ?? "Today")),
    )
    .child(
      v_flex().gap(10)
        .when(models.length === 0, (el) => el.child(div().text_size(12).text_color(t.dim).child(s ? "No usage yet today" : "Loading…")))
        .children(models.map((m) =>
          v_flex().gap(4)
            .child(
              h_flex().items_center().gap(8)
                .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(m.name))
                .child(div().flex_none().text_color(t.muted).child(usd(m.cost))),
            )
            .child(div().h(4).w_full().rounded(2).bg(t.raised).child(div().h_full().rounded(2).bg(t.accent).w(`${Math.max(2, Math.round((m.cost / top) * 100))}%`))),
        )),
    )
    .when(Boolean(s), (el) => el.child(div().text_size(11).text_color(t.dim).child(`Updated ${ago}m ago`)));
}
