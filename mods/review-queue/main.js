// Review queue: PRs people asked me to review in Slack ("Others") and my own PRs ("Mine").
// Data comes from the review-queue engine (./engine) through exec:
//   node src/cli.ts refresh          -> JSON snapshot (Slack scan, GitHub status)
//   node src/cli.ts approve <key>    -> approves on GitHub and reacts on Slack
// This mod never talks to Slack or GitHub itself.

import { View, div, svg } from "gpui-kit";
import { v_flex, h_flex, Textarea, TextareaState, Select, Popup } from "gpui-base";
import { exec, run, checking, theme, props, window, notify, setBadge, openOverlay, closeOverlay, shared, setShared } from "herdr";
import { PROJECT, CLI, cfg, refreshMs, scanMs, SNAPSHOT_FILE, snapNow, isLoading, mergeSnap, reviewsMap, entriesOf, setEntries, actionsOf, requestText, firstLine, approvedMap, approvingMap, requestedMap, outbox, approveQueue, mergingMap, mergeQueue, patchRow, cliJson } from "./lib/store.js";
import { HARNESSES, allModels, modelById, formKey, formDefault, formState } from "./lib/models.js";
import { reviewList, reviewState } from "./lib/review-state.js";
import { sweepWorktrees, runPendingJobs } from "./lib/jobs.js";
import { runOutbox, runApprovals, runMerges, pollReviewLinks, findPostedReview } from "./lib/queues.js";
import { BADGE, CHECK, COLOR, EXTRA, extraChip, statusBadge, ageOf, agoOf, avatarOf, btn, copyText, openUrl, rel, reviewIcon, threadsOf } from "./lib/widgets.js";

export default class ReviewQueue extends View {
  init(_props, cx) {
    this.tab = props()?.tab === 1 ? 1 : 0;
    this.menuOpen = false;
    this.wTab = 0;
    this.seen = null;
    this.refreshKeys = new Set();
    this.followUps = [];
    this.handle = cx.focus_handle();
    this.selFocus = cx.focus_handle();
    this.fvFocus = cx.focus_handle();
    if (props()?.reviewForm) {
      this.ta = TextareaState.new({ placeholder: props().mode === "fix" ? "Anything the agent should keep in mind? (optional)" : "What should the reviewer focus on? (optional)", rows: 3 });
      setShared(formKey(props().mode), formDefault());
      this.menuOpen = props().openMenu === true;
      this.sent = false;
      this.formError = null;
      this.ta.focus();
      return;
    }
    if (props()?.detail) {
      cx.timer.every(3000, (cx) => cx.notify());
      cx.timer.every(5000, () => findPostedReview(props().detail));
      findPostedReview(props().detail);
    }
    if (props()?.requestDialog || props()?.dialog) {
      const d = props().requestDialog ?? props().dialog;
      this.ta = TextareaState.new({ placeholder: "Message", rows: props().dialog ? 3 : 4 });
      this.ta.set_value(d.text);
      this.sent = false;
      this.ta.focus();
      return;
    }
    if (props()?.dialog || props()?.requestDialog || props()?.mergeDialog || props()?.detail || props()?.filterMenu) {
      this.handle.focus();
      return;
    }
    if (checking()) return;
    approvingMap.clear();
    approveQueue.clear();
    mergingMap.clear();
    mergeQueue.clear();
    setShared("rq.actions", Object.fromEntries(Object.entries(shared("rq.actions") ?? {}).map(([k, l]) => [k, l.map((a) => (a.state === "running" ? { ...a, state: "failed", note: "Interrupted" } : a))])));
    if (!snapNow()) {
      exec("cat", [SNAPSHOT_FILE]).then((r) => {
        if (snapNow() || r.code !== 0) return;
        try { setShared("rq.snap", JSON.parse(r.stdout)); } catch {}
      }).catch(() => null);
    }
    cx.timer.every(3000, (cx) => { if (Object.keys(reviewsMap()).length > 0) { sweepWorktrees(); cx.notify(); } });
    const afterAction = (key) => {
      this.refreshKeys.add(key);
      this.followUps.push({ key, at: Date.now() + 8000 });
    };
    cx.timer.every(500, () => {
      runPendingJobs();
      runOutbox();
      runApprovals(afterAction);
      runMerges(afterAction);
      const due = this.followUps.filter((f) => Date.now() >= f.at);
      if (due.length > 0) {
        this.followUps = this.followUps.filter((f) => !due.includes(f));
        due.forEach((f) => this.refreshKeys.add(f.key));
      }
      for (const key of this.refreshKeys) this.refreshOne(key);
      this.refreshKeys.clear();
    });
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

  refreshOne(key) {
    cliJson(["pr", key], 60_000)
      .then((out) => { if (out.ok) patchRow(key, out.row); })
      .catch(() => null);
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

  askMerge(row) {
    openOverlay({
      mod: "review-queue",
      kind: "dialog",
      width: 480,
      height: 250,
      props: { mergeDialog: { key: row.key, label: row.label, repo: `${row.owner}/${row.repo}`, title: row.title, checks: row.checks } },
    });
  }

  askApprove(row) {
    openOverlay({
      mod: "review-queue",
      kind: "dialog",
      width: 480,
      height: 430,
      props: { dialog: { key: row.key, label: row.label, repo: `${row.owner}/${row.repo}`, title: row.title, author: row.author, emoji: this.snap?.approveEmoji ?? "github-approve", text: String(cfg().approveReplyText ?? "Approved #{number}").replaceAll("{number}", String(row.number)) } },
    });
  }

  render(cx) {
    const p = props() ?? {};
    if (p.reviewForm) return this.renderReviewForm(cx, p.reviewForm);
    if (p.filterMenu) return this.renderFilterMenu();
    if (p.detail) return this.renderDetail(cx, p.detail);
    if (p.dialog) return this.renderDialog(cx, p);
    if (p.mergeDialog) return this.renderMergeDialog(cx, p);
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
    const approved = approvedMap.all();
    const showMerged = shared("rq.showMerged") !== false;
    const showDrafts = shared("rq.showDrafts") !== false;
    const others = (snap ? snap.others : []).map((r) => (approved[r.key] && r.status === "ready" ? { ...r, status: "approved" } : r));
    const keep = (r) => (showMerged || r.status !== "merged") && (showDrafts || r.status !== "draft");
    const team = others.filter((r) => (showMerged || !r.done) && keep(r));
    const my = (snap ? snap.mine : []).filter(keep);
    const list = mine ? my : team;
    const W = { status: 170, checks: 96, threads: 72, ai: 170, opened: 60, updated: 68 };
    const colText = (w, text, color) => div().w(w).flex_none().truncate().text_size(12).text_color(color).child(text);
    const dot = (c) => div().size(7).flex_none().rounded(4).bg(c);
    const CHECK_TEXT = { pass: "Passing", running: "Running", fail: "Failing", none: "No checks" };

    const row = (r) => {
      const b = BADGE[r.status] ?? BADGE.unknown;
      const c = CHECK[r.checks] ?? CHECK.none;
      const th = threadsOf(r);
      const rv = reviewState(r.key);
      const hist = entriesOf(r.key);
      return h_flex().id(`fr-${r.key}`).h(60).pl(8).pr(12).gap(12).items_center().rounded(8).flex_none().cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_click(() => this.openDetail(r, mine))
        .child(div().w(3).h(34).flex_none().rounded(2).bg(b.color))
        .child(avatarOf(r.author, 32, r.avatar))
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
            .child(h_flex().items_center().gap(6).child(statusBadge(r.status, "sm")).when(Boolean(EXTRA[r.status]), (el) => el.child(extraChip(r.status, "sm")))),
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

    const header = h_flex().h(24).pr(12).gap(12).items_center().flex_none().text_size(11.5).font_semibold().text_color(t.dim)
      .child(div().w(59).flex_none())
      .child(div().flex_1().min_w(0).child("Pull request"))
      .child(div().w(W.status).flex_none().child("Status"))
      .child(div().w(W.checks).flex_none().child("Checks"))
      .child(div().w(W.threads).flex_none().child("Threads"))
      .child(div().w(W.ai).flex_none().child("AI review"))
      .child(div().w(W.opened).flex_none().child(mine ? "Opened" : "Asked"))
      .child(div().w(W.updated).flex_none().child("Updated"));

    const ftab = (i, name, n) =>
      h_flex().id(`fv-tab-${i}`).h(28).px(11).gap(6).items_center().rounded(7).cursor_pointer().text_size(12.5)
        .bg(this.tab === i ? t.selected : t.surface)
        .text_color(this.tab === i ? t.foreground : t.muted)
        .hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => { this.tab = i; cx.notify(); })
        .child(name)
        .child(div().text_size(11.5).text_color(t.dim).child(String(n)));

    const fTrigger = h_flex().id("fv-filter").track_focus(this.fvFocus).size(28).flex_none().items_center().justify_center().rounded(7).relative().cursor_pointer()
      .text_color(showMerged && showDrafts ? t.dim : t.foreground).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Filter")
      .on_click((_e, cx) => { this.menuOpen = !this.menuOpen; cx.notify(); })
      .child(svg("mods/review-queue/filter.svg").size(15).flex_none())
      .when(!showMerged || !showDrafts, (el) => el.child(div().absolute().top(4).right(4).size(6).rounded(3).bg(t.accent)));
    const fMenu = v_flex().id("fv-filter-menu").w(190).p(5).rounded(8).border_1().border_color(t.input).bg(t.popover).text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Show"))
      .child(this.filterToggle("fv-filter-merged", "Merged", "rq.showMerged"))
      .child(this.filterToggle("fv-filter-drafts", "Drafts", "rq.showDrafts"));
    const filter = Select.new("fv-filter-select").accessibility_label("Filter").track_focus(this.fvFocus).open(this.menuOpen)
      .on_open_change((open, cx) => { this.menuOpen = open; cx.notify(); })
      .child(Popup.new("fv-filter-pop", fTrigger).anchor("bottom_right").when(this.menuOpen, (el) => el.content(fMenu)));

    const stamp = snap ? `Updated ${rel((Date.now() - Date.parse(snap.generatedAt)) / 1000)} ago` : "";
    return v_flex().id("review-queue").size_full().min_h(0).rounded(8).overflow_hidden().bg(t.popover).text_size(13)
      .child(
        v_flex().flex_none().p(16).pb(12).gap(12)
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
        .when(Boolean(error), (el) => el.child(div().text_size(12).text_color(COLOR.bad).child(`Problem: ${error}`)))
      )
      .child(
        v_flex().flex_1().min_h(0).bg("#00000059")
          .child(v_flex().flex_none().px(16).pt(10).child(header))
          .child(
            v_flex().id("fv-list").flex_1().min_h(0).overflow_y_scrollbar().gap(2).px(16).pt(4).pb(8)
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
    openOverlay({ mod: "review-queue", kind: "dialog", width: 680, height: 620, props: { detail: { ...row, approvable: !mine && !row.done && row.resolved && row.status !== "approved", reviewable: !row.done && row.resolved, mine } } });
  }

  openRequest(row) {
    openOverlay({
      mod: "review-queue",
      kind: "dialog",
      width: 480,
      height: 340,
      props: { requestDialog: { key: row.key, label: row.label, title: row.title, url: row.url, channel: cfg().requestChannel ?? "", text: requestText(row.title, row.url) } },
    });
  }

  renderRequestDialog(cx, p) {
    const t = theme();
    const d = p.requestDialog;
    const button = btn;
    const go = () => {
      const text = this.ta.value().replace(/\s+/g, " ").trim();
      if (!d.channel || this.sent || !text.includes(d.url)) return;
      this.sent = true;
      outbox.add({ id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, key: d.key, label: d.label, title: d.title, url: d.url, text, at: Date.now() });
      closeOverlay(p.overlay);
    };
    return v_flex().id("rq-request").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(p.overlay);
        else return;
        cx.stop_propagation();
      })
      .size_full().min_h(0).p(18).gap(10).rounded(8).bg(t.popover).text_size(13)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Request a review?")).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_color(t.muted).text_size(12).child(d.channel ? `This posts a new message in #${d.channel}. Edit it if you like; keep the PR link:` : "Set slackChannels (or requestChannel) in the review-queue config first."))
      .child(div().rounded(8).border_1().border_color(t.input).bg(t.surface).p(8).child(Textarea.new(this.ta)))
      .child(div().flex_1().min_h(0))
      .child(
        h_flex().justify_end().gap(8).text_size(12).flex_none()
          .child(button("rq-no", "Cancel", t.raised, t.foreground, () => closeOverlay(p.overlay), t.input))
          .child(button("rq-post", "Post", t.solid, t.solid_foreground, go, undefined, !d.channel || this.sent === true)),
      );
  }

  openReviewForm(row, mode = "review") {
    openOverlay({ mod: "review-queue", kind: "dialog", width: 540, height: 500, props: { reviewForm: row, mode } });
  }

  expand() {
    openOverlay({ mod: "review-queue", kind: "dialog", width: 1100, height: 680, props: { tab: this.wTab } });
  }

  renderCompact(cx) {
    const t = theme();
    const snap = this.snap;
    const mine = this.wTab === 1;
    const cutoff = Date.now() / 1000 - 86400;
    const approved = approvedMap.all();
    const adjust = (r) => (approved[r.key] && r.status === "ready" ? { ...r, status: "approved" } : r);
    const showMerged = shared("rq.showMerged") !== false;
    const mergedSince = Date.now() - 86_400_000;
    const recentlyMerged = (r) => showMerged && r.status === "merged" && Date.parse(r.mergedAt) >= mergedSince;
    const showDrafts = shared("rq.showDrafts") !== false;
    const team = (snap ? snap.others : []).filter((r) => ((!r.done && r.openedAt >= cutoff) || recentlyMerged(r)) && (showDrafts || r.status !== "draft")).map(adjust);
    const my = (snap ? snap.mine : []).filter((r) => (r.status !== "merged" || recentlyMerged(r)) && (showDrafts || r.status !== "draft"));
    const list = mine ? my : team;
    const row = (r) => {
      const b = BADGE[r.status] ?? BADGE.unknown;
      return h_flex().id(`cw-${r.key}`).h(50).pl(6).pr(8).gap(9).items_center().rounded(8).flex_none().cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .tooltip(`${r.label} · ${r.author} · ${EXTRA[r.status]?.label ?? b.label}${threadsOf(r).total > 0 ? ` · ${threadsOf(r).total - threadsOf(r).open}/${threadsOf(r).total} threads resolved` : ""}\n${r.title}`)
        .on_click(() => this.openDetail(r, mine))
        .child(div().w(3).h(28).flex_none().rounded(2).bg(b.color))
        .child(avatarOf(r.author, 26, r.avatar))
        .child(
          v_flex().flex_1().min_w(0).gap(2)
            .child(
              h_flex().items_center().gap(8).min_w(0)
                .child(
                  h_flex().flex_1().min_w(0).items_baseline().gap(5).text_size(12)
                    .child(div().flex_none().text_color(t.accent).child(r.label))
                    .child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(r.resolved ? r.title : "PR details unavailable")),
                )
                .when(Boolean(reviewState(r.key)), (el) => { const ic = reviewIcon(reviewState(r.key), t, 13, true); return ic ? el.child(ic) : el; })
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
                .when(Boolean(EXTRA[r.status]), (el) => el.child(div().flex_none().text_color(EXTRA[r.status].color).child(EXTRA[r.status].label)).child(div().text_color(t.dim).child("·")))
                .child(div().min_w(0).truncate().text_color(t.dim).child(r.status === "merged" && r.mergedAt ? `${mine ? "" : `${r.author.split(" ")[0]} · `}merged ${agoOf(r.mergedAt)} ago` : mine ? ageOf(r.openedAt) : `${r.author.split(" ")[0]} · ${ageOf(r.openedAt)}`)),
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
              .child("Expand")
              .child(svg("mods/review-queue/maximize.svg").size(12).flex_none()),
          ),
      )
      .child(
        h_flex().px(8).pb(4).gap(4).flex_none().items_center()
          .child(wtab(0, "Team", team.length))
          .child(wtab(1, "Me", my.length))
          .child(div().flex_1())
          .child(
            h_flex().id("cw-filter").size(26).flex_none().items_center().justify_center().rounded(7).relative().cursor_pointer()
              .text_color(showMerged && showDrafts ? t.dim : t.foreground).hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip("Filter")
              .on_mouse_down("left", (_e, cx) => cx.stop_propagation())
              .on_click(() => openOverlay({ mod: "review-queue", kind: "popup", width: 190, height: 123, props: { filterMenu: true } }))
              .child(svg("mods/review-queue/filter.svg").size(15).flex_none())
              .when(!showMerged || !showDrafts, (el) => el.child(div().absolute().top(3).right(3).size(6).rounded(3).bg(t.accent))),
          ),
      )
      .when(Boolean(shared("rq.error")), (el) => el.child(div().px(12).text_size(11).text_color(COLOR.bad).child(`Problem: ${shared("rq.error")}`)))
      .child(
        v_flex().flex_1().min_h(0).overflow_y_scrollbar().px(8).pb(6).gap(2)
          .when(list.length === 0, (el) => el.child(div().px(8).py(4).text_size(12).text_color(t.dim).child(snap ? (mine ? "No open or recently merged PRs" : "No requests in the last 24h") : "Loading…")))
          .children(list.map(row)),
      );
  }

  filterToggle(id, label, key) {
    const t = theme();
    const on = shared(key) !== false;
    return h_flex().id(id).h(31).px(8).gap(9).rounded(7).items_center().text_color(t.foreground).cursor_pointer()
      .hover((el) => el.bg(t.hover))
      .on_click(() => setShared(key, !on))
      .child(div().flex_1().child(label))
      .when(on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)));
  }

  renderFilterMenu() {
    const t = theme();
    return v_flex().w_full().p(5).bg(t.popover).text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Show"))
      .child(this.filterToggle("filter-merged", "Merged", "rq.showMerged"))
      .child(this.filterToggle("filter-drafts", "Drafts", "rq.showDrafts"));
  }

  renderReviewForm(cx, row) {
    const t = theme();
    const mode = props().mode === "fix" ? "fix" : "review";
    const fs = formState(mode);
    const m = modelById(fs.model);
    const label = (text) => div().text_size(11).text_color(t.dim).child(text);
    const overlay = props().overlay;
    const submit = () => {
      if (this.sent) return;
      this.sent = true;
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
      .when(Boolean(this.formError), (el) => el.child(div().text_size(12).text_color(COLOR.bad).child(`Couldn't start the ${mode === "fix" ? "fix" : "review"}: ${this.formError}`)))
      .child(div().flex_1().min_h(0))
      .child(
        h_flex().justify_end().gap(8).text_size(12).flex_none()
          .child(button("rv-cancel", "Cancel", t.raised, t.foreground, () => closeOverlay(overlay), t.input))
          .child(button("rv-go", mode === "fix" ? "Start fix" : "Start review", t.solid, t.solid_foreground, submit, undefined, this.sent === true)),
      );
  }

  renderDetail(cx, r0) {
    const live = [...(this.snap?.others ?? []), ...(this.snap?.mine ?? [])].find((x) => x.key === r0.key);
    const merged = live ? { ...r0, ...live } : r0;
    const r = approvedMap.get(merged.key) && merged.status === "ready" ? { ...merged, status: "approved" } : merged;
    r.approvable = !r.mine && !r.done && r.resolved && r.status !== "approved";
    r.reviewable = !r.done && r.resolved;
    const t = theme();
    const b = BADGE[r.status] ?? BADGE.unknown;
    const th = threadsOf(r);
    const ci = { pass: "Passing", running: "Running", fail: "Failing", none: "No checks" }[r.checks] ?? "No checks";
    const ciColor = (CHECK[r.checks] ?? CHECK.none).color;
    const approved = Boolean(approvedMap.get(r.key));
    const approving = Boolean(approvingMap.get(r.key));
    const canApprove = r.approvable === true;
    const jobActive = (kind, states) => reviewList(r.key).some((e) => (e.kind ?? "review") === kind && states.includes(e.state));
    const history = [...reviewList(r.key).map((e) => ({ ...e, _t: e.startedAt })), ...actionsOf(r.key).map((a) => ({ ...a, _t: a.at }))].sort((a, b) => b._t - a._t).slice(0, 6);
    const goToReview = (tab) => { run("tab.select", { id: tab }); close(); };
    const button = btn;
    const fact = (name, value, color, withDot, icon) =>
      h_flex().items_center().gap(10).h(28)
        .child(div().w(104).flex_none().text_size(12).text_color(t.dim).child(name))
        .child(
          h_flex().flex_1().min_w(0).items_center().gap(7)
            .when(Boolean(withDot), (el) => el.child(div().size(7).flex_none().rounded(4).bg(color ?? t.dim)))
            .when(Boolean(icon), (el) => el.child(svg(icon).size(13).flex_none().text_color(color ?? t.dim)))
            .child(div().min_w(0).truncate().text_size(12.5).text_color(color ?? t.foreground).child(value)),
        );
    const close = () => closeOverlay(props().overlay);
    const iconBtn = (id, icon, tip, onClick) =>
      h_flex().id(id).size(22).flex_none().items_center().justify_center().rounded(6).cursor_pointer().text_color(t.muted)
        .hover((s) => s.bg(t.hover).text_color(t.foreground)).tooltip(tip).on_click(onClick)
        .child(svg(`mods/review-queue/${icon}.svg`).size(13));
    const mkLinkRow = (id, name, href, text, tip) => h_flex().items_center().gap(10).h(28)
      .child(div().w(104).flex_none().text_size(12).text_color(t.dim).child(name))
      .child(
        h_flex().id(`${id}-open`).min_w(0).gap(5).items_center().cursor_pointer().text_color(t.accent)
          .hover((x) => x.opacity(0.8)).tooltip(tip)
          .on_click(() => openUrl(href))
          .child(div().min_w(0).truncate().text_size(12.5).child(text))
          .child(svg("mods/review-queue/external-link.svg").size(12).flex_none()),
      )
      .child(div().flex_1())
      .child(iconBtn(`${id}-copy`, "copy", "Copy link", () => copyText(href)));
    const linkRow = mkLinkRow("rq", "GitHub", r.url, r.url.replace(/^https?:\/\//, ""), "Open on GitHub");
    const reqInfo = requestedMap.get(r.key);
    const slackHref = r.slackUrl || (reqInfo && typeof reqInfo === "object" ? reqInfo.url : "") || "";
    const askedAgo = r.mine ? (reqInfo && typeof reqInfo === "object" && reqInfo.at ? `${rel((Date.now() - reqInfo.at) / 1000)} ago` : "") : `${ageOf(r.openedAt)} ago`;
    const askedWhere = r.mine ? cfg().requestChannel : r.channel;
    const askedText = [askedAgo, askedWhere ? `${askedAgo ? "in " : ""}#${askedWhere}` : ""].filter(Boolean).join(" ") || "Slack message";
    const slackRow = slackHref ? mkLinkRow("rq-slack", r.mine ? "Requested" : "Asked", slackHref, askedText, "Open the Slack message") : null;
    const dot = (c) => div().size(7).flex_none().rounded(4).bg(c);
    const statusOf = (h) => h.state === "setup" ? ["Setting up worktree…", t.working] : h.state === "failed" ? [`Couldn't start · ${h.failed}`, COLOR.bad] : h.state === "running" ? [h.kind === "fix" ? "Fixing…" : "Reviewing…", t.working] : h.state === "blocked" ? ["Needs you", t.blocked] : ["Finished", COLOR.good];
    const ghost = (id, label, icon, onClick, color) =>
      h_flex().id(id).h(24).px(8).gap(5).flex_none().items_center().rounded(6).text_size(11.5).text_color(color ?? t.foreground)
        .cursor_pointer().hover((x) => x.bg(t.hover)).on_click(onClick)
        .child(label)
        .when(Boolean(icon), (el) => el.child(svg(icon).size(12).flex_none()));
    const actionRow = (h, i) => {
      const req = h.kind === "request";
      const mrg = h.kind === "merge";
      const [stText, stColor] = mrg ? (h.state === "running" ? ["Merging…", t.working] : h.state === "done" ? [`Merged${h.note ? ` · ${h.note}` : ""}`, COLOR.good] : [`Failed${h.note ? ` · ${h.note}` : ""}`, COLOR.bad]) : req ? (h.state === "running" ? ["Posting to Slack…", t.working] : h.state === "done" ? [`Posted to ${h.note || "Slack"}`, COLOR.good] : [`Failed${h.note ? ` · ${h.note}` : ""}`, COLOR.bad]) : h.state === "running" ? ["Approving…", t.working] : h.state === "done" ? ["Approved on GitHub, Slack thread updated", COLOR.good] : h.state === "partial" ? ["Approved on GitHub, nothing posted to Slack", t.blocked] : [`Failed${h.note ? ` · ${h.note}` : ""}`, COLOR.bad];
      return v_flex()
        .when(i > 0, (el) => el.child(div().h(1).mx(12).bg(t.input).opacity(0.6)))
        .child(
          h_flex().id(`rq-hist-${i}`).h(46).px(12).gap(10).items_center()
            .child(div().w(16).flex_none().flex().items_center().justify_center().child(h.state === "running" ? svg("mods/workspace-chrome/spinner.svg").size(14).text_color(stColor).spin(900) : svg("mods/workspace-chrome/check.svg").size(14).text_color(stColor)))
            .child(
              v_flex().flex_1().min_w(0).gap(1)
                .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(mrg ? "Merge" : req ? "Request review" : "Approve"))
                .child(
                  h_flex().gap(5).items_center().text_size(11)
                    .child(div().min_w(0).truncate().text_color(stColor).child(stText))
                    .child(div().flex_none().text_color(t.dim).child(`· ${rel((Date.now() - h.at) / 1000)} ago`)),
                ),
            )
            .when(Boolean(h.url), (row) => row.child(ghost(`rq-hist-slack-${i}`, "View in Slack", "mods/review-queue/external-link.svg", () => openUrl(h.url), t.accent))),
        );
    };
    const histRow = (h, i) => {
      if (h.kind === "approve" || h.kind === "request" || h.kind === "merge") return actionRow(h, i);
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
                .child(ghost(`rq-hist-link-${i}`, "View review", "mods/review-queue/external-link.svg", () => openUrl(h.reviewUrl), t.accent))
                .child(iconBtn(`rq-hist-copy-${i}`, "copy", "Copy review link", () => copyText(h.reviewUrl))))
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
    const factsCard = v_flex().px(2)
      .when(!r.mine && !slackRow, (el) => el.child(fact("Asked", `${ageOf(r.openedAt)} ago${r.channel ? ` in #${r.channel}` : ""}`)))
      .child(linkRow)
      .when(Boolean(slackRow), (el) => el.child(slackRow))
      .child(fact("Updated", r.updatedAt ? `${agoOf(r.updatedAt)} ago` : "–"))
      .child(fact("Review threads", th.total > 0 ? `${th.text} resolved` : "None", th.total > 0 ? th.color : t.dim, false, "mods/review-queue/message-square.svg"));
    const chip = (id, text) =>
      h_flex().id(id).h(22).px(9).gap(6).items_center().rounded(11).bg(t.selected).text_size(11.5).text_color(t.accent).cursor_pointer()
        .hover((x) => x.opacity(0.8)).tooltip("Copy branch name").on_click(() => copyText(text, "Branch name copied"))
        .child(div().max_w(190).truncate().child(text))
        .child(svg("mods/review-queue/copy.svg").size(11).flex_none());
    const opened = r.createdAt ? `${agoOf(r.createdAt)} ago` : `${ageOf(r.openedAt)} ago`;
    const blocks = r.additions + r.deletions > 0 ? Math.max(r.additions > 0 ? 1 : 0, Math.min(5 - (r.deletions > 0 ? 1 : 0), Math.round((5 * r.additions) / (r.additions + r.deletions)))) : 0;
    const diffStat = h_flex().items_center().gap(7).text_size(12)
      .child(div().text_color(COLOR.good).font_semibold().child(`+${r.additions}`))
      .child(div().text_color(COLOR.bad).font_semibold().child(`\u2212${r.deletions}`))
      .child(h_flex().gap(2).children([0, 1, 2, 3, 4].map((i) => div().size(8).rounded(2).bg(i < blocks ? COLOR.good : COLOR.bad).opacity(i < blocks || i < 5 ? 1 : 0.3))));
    const tab = (id, label, opts = {}) => {
      const active = opts.active === true;
      return v_flex().id(id).flex_none().cursor_pointer().when(!active, (el) => el.hover((x) => x.opacity(0.8)).on_click(() => openUrl(opts.href))).tooltip(active ? label : `Open ${label.toLowerCase()} on GitHub`)
        .child(
          h_flex().h(32).px(2).gap(7).items_center().text_size(12.5).text_color(active ? t.foreground : t.muted).when(active, (el) => el.font_semibold())
            .child(label)
            .when(opts.count > 0, (el) => el.child(div().h(17).px(7).flex().items_center().rounded(9).bg(t.selected).text_size(11).text_color(t.muted).child(String(opts.count))))
            .when(Boolean(opts.dot), (el) => el.child(h_flex().items_center().gap(5).text_size(11.5).text_color(opts.dot).child(dot(opts.dot)).child(opts.dotText))),
        )
        .child(div().h(2).rounded(1).bg(active ? t.accent : "#00000000"));
    };
    const tabs = r.resolved
      ? v_flex()
          .child(
            h_flex().gap(18).items_end()
              .child(tab("rq-tab-overview", "Overview", { active: true }))
              .child(tab("rq-tab-commits", "Commits", { href: `${r.url}/commits`, count: r.commitCount }))
              .child(tab("rq-tab-checks", "Checks", { href: `${r.url}/checks`, dot: ciColor, dotText: ci }))
              .child(tab("rq-tab-files", "Files changed", { href: `${r.url}/files`, count: r.changedFiles })),
          )
          .child(div().h(1).bg(t.input))
      : null;
    return v_flex().id("rq-detail").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") close();
        else return;
        cx.stop_propagation();
      })
      .size_full().min_h(0).p(20).gap(14).rounded(8).bg(t.popover).text_size(13)
      .child(
        v_flex().gap(10)
          .child(
            h_flex().items_center().gap(8)
              .child(div().text_size(12).text_color(t.dim).child(`${r.owner}/${r.repo}`))
              .child(div().flex_1())
              .child(div().text_size(11).text_color(t.dim).child("Esc")),
          )
          .child(
            h_flex().flex_wrap().items_baseline().gap_x(6).gap_y(2).text_size(19)
              .child(div().text_color(t.accent).child(`#${r.number}`))
              .children((r.resolved ? r.title : "PR details unavailable").split(/\s+/).filter(Boolean).map((w) => div().font_semibold().text_color(t.foreground).child(w))),
          )
          .child(
            h_flex().items_center().gap(10).flex_wrap()
              .child(statusBadge(r.status, "md"))
              .when(Boolean(EXTRA[r.status]), (el) => el.child(extraChip(r.status, "md")))
              .child(
                h_flex().items_center().gap(7)
                  .child(avatarOf(r.author, 22, r.avatar))
                  .child(div().text_size(12.5).font_semibold().text_color(t.foreground).child(r.author))
                  .child(div().text_size(12.5).text_color(t.muted).child(`opened ${opened}`)),
              )
              .when(Boolean(r.baseRef && r.headRef), (el) =>
                el.child(
                  h_flex().items_center().gap(7)
                    .child(chip("rq-base", r.baseRef))
                    .child(div().text_size(12).text_color(t.dim).child("\u2190"))
                    .child(chip("rq-head", r.headRef)),
                ))
              .when(r.resolved && r.additions + r.deletions > 0, (el) => el.child(diffStat)),
          ),
      )
      .when(Boolean(tabs), (el) => el.child(tabs))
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
            const pending = outbox.all().some((x) => x.key === r.key);
            const sent = Boolean(reqInfo) || Boolean(r.slackUrl);
            return el.child(button("rq-request", pending ? "Requesting…" : sent ? "Review requested" : "Request review", t.raised, sent ? t.muted : t.foreground, () => this.openRequest(r), t.input, pending || sent, sent && !pending ? "mods/workspace-chrome/check.svg" : undefined));
          })
          .when(r.mine === true && !r.done && r.resolved && r.unresolved > 0, (el) => el.child(button("rq-fix", jobActive("fix", ["setup", "running", "blocked"]) ? "Fixing…" : "Fix", t.raised, t.foreground, () => this.openReviewForm(r, "fix"), t.input, jobActive("fix", ["setup", "running", "blocked"]))))
          .when(r.reviewable === true, (el) => el.child(button("rq-start", "Review", t.raised, t.foreground, () => this.openReviewForm(r), t.input, jobActive("review", ["setup"]))))
          .when(r.mine === true && !r.done && r.resolved && r.status === "approved", (el) => {
            const merging = Boolean(mergingMap.get(r.key));
            return el.child(button("rq-merge", merging ? "Merging…" : "Merge", t.solid, t.solid_foreground, () => this.askMerge(r), undefined, merging, "mods/review-queue/git-merge.svg"));
          })
          .when(canApprove, (el) => el.child(button("rq-approve", approved ? "Approved" : approving ? "Approving…" : "Approve", t.solid, t.solid_foreground, () => this.askApprove(r), undefined, approved || approving))),
      );
  }

  renderDialog(cx, p) {
    const t = theme();
    const d = p.dialog;
    const button = btn;
    const confirm = () => this.approve();
    const emptyMsg = this.ta.value().trim() === "";
    return v_flex().id("rq-confirm").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "escape") closeOverlay(props().overlay);
        else return;
        cx.stop_propagation();
      })
      .size_full().min_h(0).p(18).gap(10).rounded(8).bg(t.popover).text_size(13)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Approve this pull request?")).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_color(t.accent).child(`${d.repo}${d.label.startsWith("#") ? d.label : ` ${d.label}`}`))
      .child(div().text_color(t.foreground).child(d.title))
      .child(div().text_color(t.muted).text_size(12).child(`by ${d.author}`))
      .child(div().text_color(t.muted).text_size(12).child(`This approves the PR on GitHub, adds :${d.emoji}: to the Slack message and replies in its thread:`))
      .child(div().rounded(8).border_1().border_color(t.input).bg(t.surface).p(8).child(Textarea.new(this.ta)))
      .child(div().flex_1().min_h(0))
      .child(
        h_flex().justify_end().gap(8).text_size(12).flex_none()
          .child(button("no", "Cancel", t.raised, t.foreground, () => closeOverlay(props().overlay), t.input))
          .child(button("yes", this.sent ? "Approving…" : "Approve", t.solid, t.solid_foreground, confirm, undefined, this.sent === true || emptyMsg)),
      );
  }

  merge() {
    if (this.sent) return;
    this.sent = true;
    const p = props();
    const d = p.mergeDialog;
    mergingMap.set(d.key, true);
    mergeQueue.add({ id: d.key, key: d.key, repo: d.repo, label: d.label, at: Date.now() });
    closeOverlay(p.overlay);
  }

  renderMergeDialog(cx, p) {
    const t = theme();
    const d = p.mergeDialog;
    const go = () => this.merge();
    const checksNote = d.checks === "pass" ? "" : d.checks === "fail" ? " Checks are failing, so GitHub may refuse." : " Checks have not all passed, so GitHub may refuse or queue it.";
    return v_flex().id("rq-merge").track_focus(this.handle)
      .on_key_down((e, cx) => {
        if (e.key === "enter") go();
        else if (e.key === "escape") closeOverlay(p.overlay);
        else return;
        cx.stop_propagation();
      })
      .size_full().min_h(0).p(18).gap(10).rounded(8).bg(t.popover).text_size(13)
      .child(h_flex().items_center().child(div().flex_1().text_size(15).font_semibold().text_color(t.foreground).child("Merge this pull request?")).child(div().text_size(11).text_color(t.dim).child("Esc")))
      .child(div().text_color(t.accent).child(`${d.repo}${d.label.startsWith("#") ? d.label : ` ${d.label}`}`))
      .child(div().text_color(t.foreground).child(d.title))
      .child(div().text_color(t.muted).text_size(12).child(`This merges the PR on GitHub, using the repository's merge method (or adds it to the merge queue).${checksNote}`))
      .child(div().flex_1().min_h(0))
      .child(
        h_flex().justify_end().gap(8).text_size(12).flex_none()
          .child(btn("rq-merge-no", "Cancel", t.raised, t.foreground, () => closeOverlay(p.overlay), t.input))
          .child(btn("rq-merge-yes", this.sent ? "Merging…" : "Merge", t.solid, t.solid_foreground, go, undefined, this.sent === true)),
      );
  }

  approve() {
    if (this.sent || this.ta.value().trim() === "") return;
    this.sent = true;
    const p = props();
    const d = p.dialog;
    approvingMap.set(d.key, true);
    approveQueue.add({ id: d.key, key: d.key, repo: d.repo, label: d.label, text: this.ta.value().replace(/\s+/g, " ").trim(), at: Date.now() });
    closeOverlay(p.overlay);
  }
}
