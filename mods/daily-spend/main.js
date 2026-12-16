import { View, div } from "gpui-kit";
import { h_flex } from "gpui-base";
import { props, theme, openOverlay } from "herdr";
import { spendNow, spendColor, usd, refreshSpend, renderSpend, spendPopupHeight, loadSettings, refreshMs, lastAttempt } from "./spend.js";

export default class Spend extends View {
  init(_props, cx) {
    if (props()?.spend) return;
    loadSettings().then(() => refreshSpend());
    cx.timer.every(5_000, () => {
      if (Date.now() - lastAttempt() >= refreshMs()) refreshSpend();
    });
  }

  render() {
    const t = theme();
    if (props()?.spend) return renderSpend(t);
    const s = spendNow();
    return h_flex().size_full().px(6).items_end().justify_center()
      .child(h_flex().h(35).items_center()
        .child(
        h_flex().id("spend-chip").h(28).px(9).items_center().rounded(7).text_size(12.5)
          .accessibility_label("AI spend today").tooltip("AI spend today")
          .text_color(s ? spendColor(s.cost) : t.muted)
          .cursor_pointer().hover((x) => x.bg(t.hover))
          .on_click(() => openOverlay({ mod: "daily-spend", kind: "popup", width: 300, height: spendPopupHeight(), props: { spend: true } }))
          .child(s ? usd(s.cost) : "$–")),
      );
  }
}
