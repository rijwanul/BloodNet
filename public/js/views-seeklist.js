// Seek LIST view (তালিকা ভিউ): all eligible donors of a blood group, 10 per
// page, so a patient can scan area / last donation / note and pick someone
// close, instead of being shown donors one at a time and skipping the far
// ones. Backend: src/handlers/seeklist.js (read its header for the rules).
//
// Layout: one DOM, two looks. Below 900px each row is a card (name + group,
// area, last donation, note, full-width call button); from 900px up the same
// rows line up as a table (see the .dl-* rules in app.css).
//
// What this file guarantees on the client side:
//  - the list never shows a number; "কল করুন" claims + locks + reveals ONE
//    donor (POST /api/seek/list-claim), then dials
//  - while a call has no status yet, every call button is disabled and the
//    pending call is shown right above the list with the status options
//  - rows only disappear in response to the patient's own action, or while
//    the list is briefly locked (is-busy), so a card never slides out from
//    under a finger and makes someone call the wrong donor
//  - locked donors are simply absent; they are never shown greyed out
//
// Uses (defined elsewhere, resolved at call time): h, icon, toast, toBnDigits,
// bnDate, bnDateTimeLong, setLoading, errorBanner, avatarImg (ui.js);
// backRow, renderBloodGroupStep, startDonorSearch, CANNOT_REASONS,
// NOT_CALLED_REASONS (views-public.js).
const SeekList = {};

const SL_REMOVE_MS = 280;
// If the list has not been refreshed for this long when the patient comes
// back to the tab, re-check which donors are still available.
const SL_STALE_MS = 45000;

// ---------------------------------------------------------------- helpers
function slParseUtc(iso) {
  if (!iso) return NaN;
  return new Date(iso.length === 10 ? iso + "T00:00:00" : iso.replace(" ", "T") + "Z").getTime();
}

// "আজ" / "১২ দিন আগে" / "৩ মাস আগে" / "১ বছর ২ মাস আগে"
function slRelativeDate(iso) {
  const t = slParseUtc(iso);
  if (isNaN(t)) return "";
  const days = Math.floor((Date.now() - t) / 86400000);
  if (days < 1) return "আজ";
  if (days < 30) return `${toBnDigits(days)} দিন আগে`;
  if (days < 365) return `${toBnDigits(Math.floor(days / 30))} মাস আগে`;
  const years = Math.floor(days / 365);
  const months = Math.floor((days - years * 365) / 30);
  return months ? `${toBnDigits(years)} বছর ${toBnDigits(months)} মাস আগে` : `${toBnDigits(years)} বছর আগে`;
}

function slLastDonationText(d) {
  if (!d.lastDonationDate) return "";
  const rel = slRelativeDate(d.lastDonationDate);
  return rel ? `${rel} (${bnDate(d.lastDonationDate)})` : bnDate(d.lastDonationDate);
}

// "কল ধরেননি। (10:08pm; ১০ জুন)" - year only when it is not the current one.
function slLastCallText(d) {
  const c = d.lastCall;
  if (!c || !c.at) return "";
  const t = slParseUtc(c.at);
  if (isNaN(t)) return c.text;
  const dt = new Date(t);
  let hr = dt.getHours();
  const ampm = hr >= 12 ? "pm" : "am";
  hr = hr % 12 || 12;
  const time = `${hr}:${String(dt.getMinutes()).padStart(2, "0")}${ampm}`;
  let date = `${toBnDigits(dt.getDate())} ${BN_MONTHS[dt.getMonth()]}`;
  if (dt.getFullYear() !== new Date().getFullYear()) date += `, ${toBnDigits(dt.getFullYear())}`;
  return `${c.text}। (${time}; ${date})`;
}

function slSecondsUntilStatusReady(call) {
  const timer = (APP.settings && APP.settings.callStatusTimerSeconds) || 20;
  const t = slParseUtc(call.createdAt);
  if (isNaN(t)) return 0;
  return Math.max(0, Math.ceil(timer - (Date.now() - t) / 1000));
}

function slCallButton(extraClass) {
  const label = h("span", { class: "dl-btn-text" }, "কল করুন");
  return { btn: h("button", { type: "button", class: "btn btn-primary btn-sm dl-call-btn " + (extraClass || "") }, [icon("phone", "small"), label]), label };
}

// ------------------------------------------------------------------ sheet
// A bottom sheet on phones, a centered panel on desktop (CSS). Used for the
// donor info (name tap) and for the status question after a call, so the
// patient never loses their place in the list.
function slCloseSheet() {
  const r = document.getElementById("sheetRoot");
  if (r) r.remove();
  document.removeEventListener("keydown", slSheetKeydown);
}
function slSheetKeydown(e) {
  if (e.key === "Escape") slCloseSheet();
}
function slOpenSheet(title, bodyEl) {
  slCloseSheet();
  const root = h("div", { id: "sheetRoot", class: "sheet-root" });
  const sheet = h("div", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-label": title });
  sheet.appendChild(h("div", { class: "sheet__grab" }));
  sheet.appendChild(h("div", { class: "sheet__header" }, [
    h("h3", {}, title),
    h("button", { type: "button", class: "modal-close", "aria-label": "বন্ধ করুন", onclick: slCloseSheet }, icon("x")),
  ]));
  sheet.appendChild(h("div", { class: "sheet__body" }, bodyEl));
  root.appendChild(sheet);
  root.addEventListener("click", (e) => { if (e.target === root) slCloseSheet(); });
  document.addEventListener("keydown", slSheetKeydown);
  document.body.appendChild(root);
  return root;
}

// ----------------------------------------------------------------- banner
function slShowBanner(ctx, text, kind) {
  const box = ctx.els.banner;
  box.innerHTML = "";
  if (!text) return;
  const dismiss = h("button", { type: "button", class: "banner__dismiss", "aria-label": "বন্ধ করুন", onclick: () => (box.innerHTML = "") }, icon("x", "small"));
  box.appendChild(h("div", { class: "banner banner--dismissible " + (kind === "ok" ? "banner-ok" : "banner-error") }, [h("span", {}, text), dismiss]));
}

// ------------------------------------------------------------------ START
SeekList.start = async function (view, bloodGroup) {
  view.classList.add("view--wide");
  view.innerHTML = "";
  const root = h("div", { class: "seeklist" });
  view.appendChild(root);

  const ctx = {
    view, root, bloodGroup,
    page: 1, totalPages: 1,
    rows: new Map(),          // donor id -> { donor, el, btn }
    pending: [],              // calls with no status yet: { id, donorId, label, createdAt, bloodGroup }
    maxPending: 1,
    justCalled: {},           // call id -> { mobile } (number only known in this page load)
    calling: false, loading: false,
    lastFetchAt: 0,
    wasHidden: false, sheetOnReturn: null,
    els: {},
  };

  root.appendChild(backRow(() => {
    view.classList.remove("view--wide");
    renderBloodGroupStep(view, bloodGroup);
  }));

  const head = h("div", { class: "card seeklist__head stack" });
  head.appendChild(h("h2", { style: "margin:0" }, `${bloodGroup} রক্তদাতা`));
  head.appendChild(h("p", { class: "muted small", style: "margin:0" }, "কাছের ও উপযুক্ত ডোনারকে বেছে নিয়ে কল করুন। কল করার পর ষ্ট্যাটাস জানাতে হবে।"));
  const oneByOne = h("a", {
    href: "#", class: "small",
    onclick: (e) => { e.preventDefault(); view.classList.remove("view--wide"); startDonorSearch(view, bloodGroup); },
  }, "এক এক করে দেখুন");
  head.appendChild(h("div", {}, oneByOne));
  root.appendChild(head);

  ctx.els.head = head;
  ctx.els.banner = h("div", { class: "seeklist__banner" });
  ctx.els.pending = h("div", { class: "seeklist__pending-box" });
  ctx.els.rows = h("div", { class: "dl", role: "table", "aria-label": "ডোনার তালিকা" });
  ctx.els.pager = h("div", { class: "seeklist__pager" });
  [ctx.els.banner, ctx.els.pending, ctx.els.rows, ctx.els.pager].forEach((el) => root.appendChild(el));

  slInstallVisibilityHandler(ctx);
  await slLoadPage(ctx, 1);
};

// ------------------------------------------------------------- load page
async function slLoadPage(ctx, page, opts = {}) {
  if (ctx.loading) return;
  ctx.loading = true;
  ctx.els.banner.innerHTML = "";
  setLoading(ctx.els.rows);
  try {
    const res = await API.post("/api/seek/list", { bloodGroup: ctx.bloodGroup, page });
    slApplyPage(ctx, res);
    if (opts.scroll) ctx.els.head.scrollIntoView({ behavior: "smooth", block: "start" });
  } catch (e) {
    slShowLoadError(ctx, e);
  } finally {
    ctx.loading = false;
  }
}

function slShowLoadError(ctx, e) {
  const box = ctx.els.rows;
  box.innerHTML = "";
  if (e.status === 401) {
    toast("রক্তদাতা খুঁজতে লগইন প্রয়োজন");
    navigate("/login");
    return;
  }
  const code = e.data && e.data.code;
  if (code === "list_disabled") {
    const card = h("div", { class: "card center stack" }, [h("p", {}, e.message)]);
    const btn = h("button", { class: "btn btn-primary" }, [icon("eye", "small"), "এক এক করে দেখুন"]);
    btn.onclick = () => { ctx.view.classList.remove("view--wide"); startDonorSearch(ctx.view, ctx.bloodGroup); };
    card.appendChild(btn);
    box.appendChild(card);
    return;
  }
  const card = h("div", { class: "card center stack" }, [e.status === 429 ? icon("timer") : null, h("p", {}, e.message)]);
  const retry = h("button", { class: "btn btn-outline" }, [icon("refresh-cw", "small"), "আবার চেষ্টা করুন"]);
  retry.onclick = () => slLoadPage(ctx, ctx.page);
  card.appendChild(retry);
  box.appendChild(card);
}

function slApplyPage(ctx, res) {
  ctx.page = res.page || 1;
  ctx.totalPages = res.totalPages || 1;
  ctx.pending = res.pending || [];
  ctx.maxPending = res.maxPending || 1;
  ctx.lastFetchAt = Date.now();
  slRenderRows(ctx, res);
  slRenderPager(ctx);
  slRenderPending(ctx);
  slUpdateCallGate(ctx);
}

// ------------------------------------------------------------------- rows
function slRenderRows(ctx, res) {
  const box = ctx.els.rows;
  box.innerHTML = "";
  ctx.rows.clear();
  const donors = res.donors || [];
  if (!donors.length) {
    box.appendChild(slEmptyCard(ctx, res.externalSources));
    return;
  }
  const head = h("div", { class: "dl-head", role: "row" }, ["ডোনার", "গ্রুপ", "সংক্ষিপ্ত ঠিকানা", "সর্বশেষ রক্তদান", "সর্বশেষ কল", "নোট", ""].map((t) => h("div", { role: "columnheader" }, t)));
  box.appendChild(head);
  donors.forEach((d) => slAppendRow(ctx, d));
}

function slEmptyCard(ctx, externalSources) {
  const card = h("div", { class: "card center stack" });
  card.appendChild(h("p", {}, "এই মুহূর্তে তালিকায় কোনো এভেইলেবল ডোনার নেই। কিছুক্ষণ পর আবার দেখুন অথবা নিচের মাধ্যমগুলোতে চেষ্টা করুন…"));
  const list = h("div", { class: "link-list" });
  (externalSources || []).forEach((s) => list.appendChild(h("a", { href: s.url, target: "_blank", rel: "noopener" }, s.name)));
  card.appendChild(list);
  const again = h("button", { class: "btn btn-outline" }, [icon("refresh-cw", "small"), " তালিকা হালনাগাদ করুন"]);
  again.onclick = () => slLoadPage(ctx, 1);
  card.appendChild(again);
  return card;
}

function slAppendRow(ctx, d) {
  const box = ctx.els.rows;
  // Backfilled rows can arrive after the table header was never created (all
  // rows had been removed); the empty-state card is replaced in that case.
  if (!box.querySelector(".dl-head")) {
    box.innerHTML = "";
    box.appendChild(h("div", { class: "dl-head", role: "row" }, ["ডোনার", "গ্রুপ", "সংক্ষিপ্ত ঠিকানা", "সর্বশেষ রক্তদান", "সর্বশেষ কল", "নোট", ""].map((t) => h("div", { role: "columnheader" }, t))));
  }
  const row = h("div", { class: "dl-row", role: "row", "data-id": String(d.id) });

  const nameLink = h("a", { href: "#", class: "dl-name__link", onclick: (e) => { e.preventDefault(); slOpenDonorSheet(ctx, d); } }, d.name);
  row.appendChild(h("div", { class: "dl-cell dl-cell--name", role: "cell" }, [
    avatarImg(d, { class: "dl-avatar", loading: "lazy" }),
    h("div", { class: "dl-name" }, [nameLink, d.totalDonations > 0 ? h("div", { class: "small muted" }, `${toBnDigits(d.totalDonations)} বার রক্তদান`) : null]),
  ]));
  row.appendChild(h("div", { class: "dl-cell dl-cell--group", role: "cell" }, h("span", { class: "badge badge-bg" }, d.bloodGroup)));

  const textCell = (cls, label, text) => {
    const empty = !text;
    return h("div", { class: `dl-cell dl-cell--${cls}${empty ? " is-empty" : ""}`, role: "cell", "data-label": label }, h("span", { class: "dl-clamp" }, empty ? "-" : text));
  };
  row.appendChild(textCell("address", "সংক্ষিপ্ত ঠিকানা", d.addressSummary));
  row.appendChild(textCell("last", "সর্বশেষ রক্তদান", slLastDonationText(d)));
  const lastCallText = slLastCallText(d);
  const callCell = textCell("lastcall", "সর্বশেষ কল", lastCallText);
  if (lastCallText && d.username) {
    const clamp = callCell.firstChild;
    clamp.textContent = "";
    clamp.appendChild(h("a", { href: `/${d.username}#calls`, "data-link": "", class: "dl-lastcall__link" }, lastCallText));
  }
  row.appendChild(callCell);
  row.appendChild(textCell("note", "নোট", d.note));

  const { btn, label } = slCallButton();
  btn.onclick = () => slHandleCall(ctx, d, btn, label);
  row.appendChild(h("div", { class: "dl-cell dl-cell--action", role: "cell" }, btn));

  box.appendChild(row);
  ctx.rows.set(d.id, { donor: d, el: row, btn });
  btn.disabled = slCallsBlocked(ctx) || ctx.calling;
}

// Removes one row with a short collapse. Never called from a timer: only as
// the direct result of the patient's own tap, or from slRecheck while the
// whole list is locked (is-busy).
function slCollapseRow(ctx, id) {
  const entry = ctx.rows.get(id);
  if (!entry) return;
  ctx.rows.delete(id);
  const el = entry.el;
  el.style.maxHeight = el.offsetHeight + "px";
  void el.offsetHeight;
  el.classList.add("is-removing");
  setTimeout(() => {
    el.remove();
    if (!ctx.rows.size && ctx.root.isConnected) slShowNoRowsLeft(ctx);
  }, SL_REMOVE_MS);
}

// Every row on this page is gone (called, or no longer available): offer a
// refresh instead of leaving an empty page. Not reloaded automatically, so a
// page view is only ever spent on purpose.
function slShowNoRowsLeft(ctx) {
  const box = ctx.els.rows;
  if (box.querySelector(".dl-row")) return;
  box.innerHTML = "";
  const card = h("div", { class: "card center stack" }, h("p", {}, "এই পৃষ্ঠার ডোনারদের তালিকা শেষ।"));
  const again = h("button", { class: "btn btn-outline" }, [icon("refresh-cw", "small"), " তালিকা হালনাগাদ করুন"]);
  again.onclick = () => slLoadPage(ctx, ctx.page > ctx.totalPages ? ctx.totalPages : ctx.page);
  card.appendChild(again);
  box.appendChild(card);
}

// ------------------------------------------------------------------ pager
function slRenderPager(ctx) {
  const box = ctx.els.pager;
  box.innerHTML = "";
  if (ctx.totalPages <= 1) return;
  const prev = h("button", { type: "button", class: "btn btn-outline btn-sm", onclick: () => slLoadPage(ctx, ctx.page - 1, { scroll: true }) }, [icon("chevron-left", "small"), " আগের"]);
  const next = h("button", { type: "button", class: "btn btn-outline btn-sm", onclick: () => slLoadPage(ctx, ctx.page + 1, { scroll: true }) }, ["পরের ", icon("chevron-right", "small")]);
  if (ctx.page <= 1) prev.disabled = true;
  if (ctx.page >= ctx.totalPages) next.disabled = true;
  box.appendChild(prev);
  box.appendChild(h("span", { class: "small muted" }, `পৃষ্ঠা ${toBnDigits(ctx.page)}/${toBnDigits(ctx.totalPages)}`));
  box.appendChild(next);
}

// ------------------------------------------------------- call gate (pending)
function slCallsBlocked(ctx) {
  return ctx.pending.length >= ctx.maxPending;
}

function slUpdateCallGate(ctx) {
  const blocked = slCallsBlocked(ctx);
  ctx.rows.forEach((entry) => { entry.btn.disabled = blocked || ctx.calling; });
  ctx.els.rows.classList.toggle("is-gated", blocked);
}

// ----------------------------------------------------------------- recheck
// Silent re-check of what is on screen: drops donors who are no longer
// available (with a collapse) and appends replacements at the BOTTOM. The
// list is locked (is-busy) meanwhile so a tap cannot land on a card that is
// about to move. Returns how many cards were removed.
async function slRecheck(ctx) {
  const have = [...ctx.rows.keys()];
  if (!have.length || ctx.loading) return 0;
  const box = ctx.els.rows;
  box.classList.add("is-busy");
  let removed = 0;
  try {
    const res = await API.post("/api/seek/list", { bloodGroup: ctx.bloodGroup, page: ctx.page, have });
    if (res.mode !== "recheck") {
      // Nothing left (or the saved list had expired): the server sent a full page.
      slApplyPage(ctx, res);
      return 0;
    }
    const keep = new Set(res.keep);
    have.forEach((id) => { if (!keep.has(id)) { slCollapseRow(ctx, id); removed++; } });
    (res.backfill || []).forEach((d) => slAppendRow(ctx, d));
    ctx.totalPages = res.totalPages || ctx.totalPages;
    ctx.pending = res.pending || ctx.pending;
    ctx.maxPending = res.maxPending || ctx.maxPending;
    ctx.lastFetchAt = Date.now();
    slRenderPager(ctx);
    slRenderPending(ctx);
    slUpdateCallGate(ctx);
  } catch {
    /* silent: the next tap re-validates on the server anyway */
  } finally {
    setTimeout(() => box.classList.remove("is-busy"), removed ? SL_REMOVE_MS + 60 : 80);
  }
  return removed;
}

function slInstallVisibilityHandler(ctx) {
  const onVis = () => {
    if (!ctx.root.isConnected) { document.removeEventListener("visibilitychange", onVis); return; }
    if (document.hidden) { ctx.wasHidden = true; return; }
    if (!ctx.wasHidden) return;
    ctx.wasHidden = false;
    // Back from the dialer: ask for the status right away.
    if (ctx.sheetOnReturn) {
      const call = ctx.pending.find((c) => c.id === ctx.sheetOnReturn);
      ctx.sheetOnReturn = null;
      if (call && !document.getElementById("sheetRoot")) { slOpenStatusSheet(ctx, call); return; }
    }
    if (Date.now() - ctx.lastFetchAt > SL_STALE_MS && !document.getElementById("sheetRoot")) slRecheck(ctx);
  };
  document.addEventListener("visibilitychange", onVis);
}

// --------------------------------------------------------------- call flow
async function slHandleCall(ctx, donor, btn, label) {
  if (ctx.calling) return;
  if (slCallsBlocked(ctx)) {
    slShowBanner(ctx, "আগের কলের ষ্ট্যাটাস আপডেট করুন, তারপর পরের ডোনারকে কল করতে পারবেন।", "error");
    ctx.els.pending.scrollIntoView({ behavior: "smooth", block: "start" });
    return;
  }
  ctx.calling = true;
  slUpdateCallGate(ctx);
  ctx.els.banner.innerHTML = "";
  const originalText = label.textContent;
  label.textContent = "অপেক্ষা করুন…";

  let res;
  try {
    res = await API.post("/api/seek/list-claim", { bloodGroup: ctx.bloodGroup, donorId: donor.id });
  } catch (e) {
    ctx.calling = false;
    label.textContent = originalText;
    await slOnClaimError(ctx, donor, e);
    slUpdateCallGate(ctx);
    return;
  }
  ctx.calling = false;
  label.textContent = originalText;

  const call = {
    id: res.callId, donorId: donor.id, bloodGroup: ctx.bloodGroup, createdAt: res.createdAt,
    label: `${donor.name} (${donor.mobileMasked})`,
  };
  ctx.pending.unshift(call);
  ctx.justCalled[call.id] = { mobile: res.mobile };
  ctx.sheetOnReturn = call.id;
  slCloseSheet();
  slCollapseRow(ctx, donor.id);
  slRenderPending(ctx);
  slUpdateCallGate(ctx);
  ctx.els.pending.scrollIntoView({ behavior: "smooth", block: "start" });
  window.location.href = `tel:${res.mobile}`;
}

async function slOnClaimError(ctx, donor, e) {
  const code = e.data && e.data.code;
  if (e.status === 401) { toast("রক্তদাতা খুঁজতে লগইন প্রয়োজন"); navigate("/login"); return; }
  if (code === "unavailable" || code === "not_in_list") {
    // Someone else got there first (or the saved list moved on). Remove this
    // card, then ONE re-check of the whole page, so the patient does not hit
    // the same wall on the next few cards one by one.
    slCollapseRow(ctx, donor.id);
    slShowBanner(ctx, e.message, "error");
    const removed = await slRecheck(ctx);
    if (removed > 0) slShowBanner(ctx, `${e.message} তালিকা হালনাগাদ করা হয়েছে, আরও ${toBnDigits(removed)} জন ডোনার এখন এভেইলেবল নেই।`, "error");
    return;
  }
  if (code === "pending_calls") {
    ctx.pending = e.data.pending || ctx.pending;
    slRenderPending(ctx);
    slShowBanner(ctx, e.message, "error");
    return;
  }
  const retry = e.data && e.data.retryAfterSeconds;
  slShowBanner(ctx, retry ? `${e.message} (প্রায় ${toBnDigits(Math.ceil(retry / 60))} মিনিট পর)` : e.message, "error");
}

// ---------------------------------------------------------- pending calls
function slRenderPending(ctx) {
  const box = ctx.els.pending;
  box.innerHTML = "";
  if (!ctx.pending.length) return;
  const card = h("div", { class: "card seeklist__pending stack" });
  card.appendChild(h("h3", { style: "margin:0" }, ctx.pending.length > 1 ? "আগের কলগুলোর ষ্ট্যাটাস বাকি" : "আগের কলের ষ্ট্যাটাস বাকি"));
  ctx.pending.forEach((call) => card.appendChild(slPendingItem(ctx, call)));
  if (slCallsBlocked(ctx)) card.appendChild(h("p", { class: "small muted", style: "margin:0" }, "ষ্ট্যাটাস দিলে পরের ডোনারকে কল করতে পারবেন।"));
  box.appendChild(card);
}

function slPendingItem(ctx, call) {
  const item = h("div", { class: "pending-item stack", "data-call": String(call.id) });
  item.appendChild(h("div", {}, [h("b", {}, call.label), h("div", { class: "small muted" }, bnDateTimeLong(call.createdAt))]));
  const known = ctx.justCalled[call.id];
  if (known && known.mobile) {
    const row = h("div", { class: "btn-row" });
    row.appendChild(h("a", { class: "btn btn-outline btn-sm", href: `tel:${known.mobile}` }, [icon("phone", "small"), ` আবার কল করুন (${known.mobile})`]));
    const template = (APP.settings && APP.settings.whatsappSeekMessage) || "আসসালামুআলাইকুম। আশা করি ভালো আছেন। {bloodGroup} রক্তদাতা খুঁজছিলাম। আপনি কি এভেইলেবল আছেন?";
    const wa = `https://wa.me/880${known.mobile.replace(/^0/, "")}?text=${encodeURIComponent(template.replace(/\{bloodGroup\}/g, ctx.bloodGroup))}`;
    row.appendChild(h("a", { class: "btn btn-whatsapp btn-sm", href: wa, target: "_blank", rel: "noopener" }, [icon("message-square", "small"), " হোয়াটসঅ্যাপ"]));
    item.appendChild(row);
  }
  const host = h("div", { class: "stack" });
  item.appendChild(host);
  slMountStatusUI(ctx, call, host);
  return item;
}

function slOpenStatusSheet(ctx, call) {
  const host = h("div", { class: "stack" });
  const body = h("div", { class: "stack" }, [h("div", {}, h("b", {}, call.label)), host]);
  slOpenSheet("কলের ষ্ট্যাটাস জানান", body);
  slMountStatusUI(ctx, call, host);
}

// Waits out the call_status_timer_seconds (same friction as the one-by-one
// flow, so nobody can mark a call "done" the instant the number appears),
// then shows the status options.
function slMountStatusUI(ctx, call, host) {
  host.innerHTML = "";
  const remaining = slSecondsUntilStatusReady(call);
  if (remaining <= 0) { slRenderStatusOptions(ctx, call, host); return; }
  const line = h("p", { class: "center small muted", style: "margin:0" }, `${toBnDigits(remaining)} সেকেন্ড পর ষ্ট্যাটাস আপডেট করতে পারবেন…`);
  host.appendChild(line);
  const timer = setInterval(() => {
    if (!host.isConnected) { clearInterval(timer); return; }
    const left = slSecondsUntilStatusReady(call);
    if (left <= 0) { clearInterval(timer); slRenderStatusOptions(ctx, call, host); }
    else line.textContent = `${toBnDigits(left)} সেকেন্ড পর ষ্ট্যাটাস আপডেট করতে পারবেন…`;
  }, 1000);
}

const SL_STATUS_OPTIONS = [
  { key: "not_called", label: "কল করিনি" },
  { key: "no_answer", label: "কল যাচ্ছে না" },
  { key: "not_picked_up", label: "কল ধরেনি" },
  { key: "can_donate", label: "রক্ত দিতে পারবে", tone: "btn-good" },
  { key: "cannot_donate", label: "রক্ত দিতে পারবে না", tone: "btn-bad" },
];

function slRenderStatusOptions(ctx, call, host) {
  host.innerHTML = "";
  host.appendChild(h("p", { class: "small muted", style: "margin:0" }, "কলের পর ষ্ট্যাটাস জানান:"));
  SL_STATUS_OPTIONS.forEach((opt) => {
    host.appendChild(h("button", { type: "button", class: "btn btn-outline" + (opt.tone ? " " + opt.tone : ""), onclick: () => slStatusStep(ctx, call, host, opt.key) }, [icon(statusIcon(opt.key), "small"), opt.label]));
  });
  host.appendChild(h("p", { class: "small muted", style: "margin:0" }, "আপনার প্রদত্ত ষ্ট্যাটাস এর মাধ্যমে সিদ্ধান্ত নেয়া হবে এই ডোনারের তথ্য অন্যান্য সিকারদের কাছে দেখানো হবে কি না"));
}

function slStatusStep(ctx, call, host, status) {
  if (status === "cannot_donate") {
    host.innerHTML = "";
    host.appendChild(h("h4", { style: "margin:0" }, "ডোনার কেন রক্ত দিতে পারবেন না?"));
    CANNOT_REASONS.forEach((r) => host.appendChild(h("button", { type: "button", class: "btn btn-outline", onclick: () => slSubmitStatus(ctx, call, host, status, r.key) }, r.label)));
    return;
  }
  if (status === "not_called") {
    host.innerHTML = "";
    host.appendChild(h("h4", { style: "margin:0" }, "কেন কল করেননি?"));
    NOT_CALLED_REASONS.forEach((r) => host.appendChild(h("button", { type: "button", class: "btn btn-outline", onclick: () => slSubmitStatus(ctx, call, host, status, r.key) }, r.label)));
    const customField = h("input", { type: "text", maxlength: "100", placeholder: "নিজে লিখুন", style: "display:none" });
    const customSubmit = h("button", { type: "button", class: "btn btn-primary", style: "display:none", onclick: () => {
      const text = customField.value.trim();
      if (!text) { toast("লিখুন"); return; }
      slSubmitStatus(ctx, call, host, status, text);
    } }, [icon("send", "small"), "সাবমিট করুন"]);
    customField.oninput = () => { customSubmit.style.display = customField.value.trim() ? "block" : "none"; };
    host.appendChild(h("button", { type: "button", class: "btn btn-outline", onclick: () => { customField.style.display = "block"; customField.focus(); } }, [icon("message-square-text", "small"), "কাষ্টম ব্যখ্যা"]));
    host.appendChild(customField);
    host.appendChild(customSubmit);
    return;
  }
  slSubmitStatus(ctx, call, host, status, null);
}

// Always by call id (never by donor id): the call row already exists, so this
// updates exactly that call even when the donor's lock has long expired, and
// can never create a second row for the same call.
async function slSubmitStatus(ctx, call, host, status, cannotReason) {
  if (host.dataset.busy) return;
  host.dataset.busy = "1";
  try {
    await API.post("/api/seek/call-status", { callId: call.id, status, cannotReason });
  } catch (e) {
    delete host.dataset.busy;
    toast(e.message);
    return;
  }
  toast("ষ্ট্যাটাস সংরক্ষণ করা হয়েছে");
  ctx.pending = ctx.pending.filter((c) => c.id !== call.id);
  delete ctx.justCalled[call.id];
  if (ctx.sheetOnReturn === call.id) ctx.sheetOnReturn = null;
  slCloseSheet();
  slRenderPending(ctx);
  slUpdateCallGate(ctx);
  if (status === "can_donate") slShowBanner(ctx, "আলহামদুলিল্লাহ। রক্ত ম্যানেজ হয়েছে।", "ok");
  // The donor's state may have changed (paused, moved down the order), and
  // call buttons just unlocked: refresh what is on screen.
  if (ctx.rows.size) slRecheck(ctx);
  else slShowNoRowsLeft(ctx);
}

// ------------------------------------------------------------- donor sheet
function slOpenDonorSheet(ctx, d) {
  const body = h("div", { class: "stack" });
  body.appendChild(h("div", { class: "center" }, [
    avatarImg(d, { class: "donor-card__pic" }),
    h("div", { class: "donor-card__name" }, d.name),
    h("div", { class: "donor-card__meta" }, d.totalDonations > 0 ? `${d.bloodGroup} (${toBnDigits(d.totalDonations)} বার রক্তদান)` : d.bloodGroup),
  ]));
  const details = h("div", { class: "donor-card__details stack" });
  if (d.addressSummary) details.appendChild(h("div", {}, [h("b", {}, "সংক্ষিপ্ত ঠিকানা: "), d.addressSummary]));
  const last = slLastDonationText(d);
  if (last) details.appendChild(h("div", {}, [h("b", {}, "সর্বশেষ রক্তদান: "), last]));
  body.appendChild(details);
  if (d.note) body.appendChild(h("div", { class: "donor-card__note" }, `নোট: ${d.note}`));
  if (d.username) body.appendChild(h("div", { class: "center small" }, h("a", { href: "/" + d.username, target: "_blank", rel: "noopener" }, "পূর্ণ প্রোফাইল দেখুন (নতুন ট্যাবে)")));

  const { btn, label } = slCallButton("dl-call-btn--sheet");
  btn.onclick = () => slHandleCall(ctx, d, btn, label);
  btn.disabled = slCallsBlocked(ctx) || ctx.calling;
  body.appendChild(btn);
  if (slCallsBlocked(ctx)) body.appendChild(h("p", { class: "small muted center", style: "margin:0" }, "আগের কলের ষ্ট্যাটাস দিলে কল করতে পারবেন।"));
  slOpenSheet(d.name, body);
}
