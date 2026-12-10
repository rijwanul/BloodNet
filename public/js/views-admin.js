const ViewsAdmin = {};

const ADMIN_NAV_ITEMS = [
  ["/admin", "layout-dashboard", "এনালিটিক্স"],
  ["/admin/users", "users", "ইউজার লিষ্ট"],
  ["/admin/resources", "external-link", "রিসোর্সেস"],
  ["/admin/developers", "code", "ডেভেলপারস"],
  ["/admin/activity-log", "history", "এক্টিভিটি লগ"],
  ["/admin/sms", "message-square", "এসএমএস সেটিংস"],
  ["/admin/bulk-sms", "send", "বাল্ক এসএমএস"],
  ["/admin/sms-analytics", "bar-chart-3", "এসএমএস এনালিটিক্স"],
  ["/admin/site-apis", "key", "সাইট এপিআই"],
  ["/admin/site-settings", "settings-2", "সাইট সেটিংস"],
  ["/admin/multisite-branding", "globe", "মাল্টিসাইট ব্র্যান্ডিং"],
  ["/admin/locations", "map-pin", "লোকেশন"],
  ["/admin/telegram-bots", "bot", "বটস"],
  ["/admin/telegram-messages", "message-square-text", "টেলিগ্রাম মেসেজ"],
  ["/admin/telegram-log", "message-circle", "টেলিগ্রাম লগ"],
  ["/admin/help", "help-circle", "সহায়িকা"],
];

function adminNav(active) {
  const nav = h("div", { class: "admin-nav" });
  ADMIN_NAV_ITEMS.forEach(([path, iconName, label]) => {
    const a = h("a", { href: path, "data-link": "" }, [icon(iconName, "small"), h("span", {}, label)]);
    if (path === active) a.classList.add("active");
    a.dataset.path = path;
    nav.appendChild(a);
  });
  // Pending counts next to the items that need an admin's attention.
  API.get("/api/admin/pending-counts").then((c) => {
    const map = { "/admin/resources": c.resources, "/admin/developers": c.developers };
    nav.querySelectorAll("a[data-path]").forEach((a) => {
      const n = map[a.dataset.path];
      if (n > 0) a.appendChild(h("span", { class: "badge badge-bg nav-badge" }, toBnDigits(n)));
    });
  }).catch(() => {});
  return nav;
}

// Every admin page shares this shell: a heading, the nav (sidebar on
// desktop via .admin-layout/.admin-content flex, a horizontal scroller on
// mobile), and a content area callers append their page-specific UI into.
// Wires a checkbox to save immediately on change, via whichever settings
// endpoint the caller specifies - toggle switches across the admin panel
// no longer require a separate "সংরক্ষণ করুন" click, per spec. Reverts the
// checkbox and shows the error if the save fails, so the UI never shows a
// state that wasn't actually persisted.
function wireInstantToggle(checkbox, putFn, key) {
  checkbox.onchange = async () => {
    const newValue = checkbox.checked;
    checkbox.disabled = true;
    try {
      await putFn({ [key]: newValue });
    } catch (e) {
      checkbox.checked = !newValue;
      toast(e.message);
    } finally {
      checkbox.disabled = false;
    }
  };
}

function adminPage(view, title, activePath) {
  view.innerHTML = "";
  view.appendChild(h("h2", {}, title));
  const layout = h("div", { class: "admin-layout" });
  layout.appendChild(adminNav(activePath));
  const content = h("div", { class: "admin-content" });
  layout.appendChild(content);
  view.appendChild(layout);
  return content;
}

// Bengali labels for calls.status, matching the labels shown to donors on
// the call-status buttons in views-public.js (renderCallStatusButtons) -
// kept in sync manually since there's no shared constants module between
// the public and admin JS bundles. 'pending' is the only status never
// chosen by a donor (see schema.sql's comment on calls.status) - it just
// means no outcome has been reported yet for that call.
const CALL_STATUS_LABELS = {
  pending: "অপেক্ষমাণ (কোনো ষ্ট্যাটাস দেওয়া হয়নি)",
  no_answer: "কল যাচ্ছে না",
  not_picked_up: "কল ধরেনি",
  cannot_donate: "রক্ত দিতে পারবে না",
  can_donate: "রক্ত দিতে পারবে",
  not_called: "কল করিনি",
  skipped: "স্কিপ করেছেন",
};

// Small self-contained horizontal bar chart, built as inline SVG - the app
// has no charting library, and this dataset (a handful of call-status
// counts) doesn't warrant adding one.
function horizontalBarChart(rows) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  const rowH = 30, gap = 8, labelW = 180, chartW = 320, width = labelW + chartW + 50;
  const height = rows.length * (rowH + gap);
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);
  svg.setAttribute("width", "100%");
  svg.setAttribute("style", `max-width:${width}px`);
  rows.forEach((r, i) => {
    const y = i * (rowH + gap);
    const barW = (r.value / max) * chartW;
    const label = document.createElementNS(svg.namespaceURI, "text");
    label.setAttribute("x", labelW - 8);
    label.setAttribute("y", y + rowH / 2 + 4);
    label.setAttribute("text-anchor", "end");
    label.setAttribute("font-size", "12");
    label.setAttribute("fill", "var(--ink-soft)");
    label.textContent = r.label;
    svg.appendChild(label);
    const bar = document.createElementNS(svg.namespaceURI, "rect");
    bar.setAttribute("x", labelW);
    bar.setAttribute("y", y);
    bar.setAttribute("width", String(Math.max(2, barW)));
    bar.setAttribute("height", String(rowH));
    bar.setAttribute("rx", "5");
    bar.setAttribute("fill", "var(--primary)");
    svg.appendChild(bar);
    const val = document.createElementNS(svg.namespaceURI, "text");
    val.setAttribute("x", labelW + barW + 8);
    val.setAttribute("y", y + rowH / 2 + 4);
    val.setAttribute("font-size", "12");
    val.setAttribute("font-weight", "700");
    val.setAttribute("fill", "var(--ink)");
    val.textContent = String(r.value);
    svg.appendChild(val);
  });
  return svg;
}

// -------------------------------------------------------------- DASHBOARD
ViewsAdmin.dashboard = async function (view) {
  const content = adminPage(view, "এডমিন প্যানেল", "/admin");
  const stats = await API.get("/api/admin/analytics");

  // Only these three surface up top per spec - everything else lives
  // behind the "See more" section below.
  const grid = h("div", { class: "stat-grid" });
  const primaryCards = [
    ["মোট ইউজার", stats.totalUsers],
    ["এভেইলেবল ডোনার", stats.totalAvailable],
    ["রক্ত ম্যানেজ হয়েছে", stats.totalManaged],
  ];
  primaryCards.forEach(([label, num]) => grid.appendChild(h("div", { class: "stat-card" }, [h("div", { class: "num" }, String(num)), h("div", { class: "label" }, label)])));
  content.appendChild(grid);

  const moreDetails = h("details", { class: "card stat-see-more-card" });
  moreDetails.appendChild(h("summary", { class: "stat-see-more-toggle" }, " আরো দেখুন"));
  const moreGrid = h("div", { class: "stat-grid", style: "margin-top:14px" });
  const secondaryCards = [
    ["কলের ষ্ট্যাটাস আপডেট করা হয়েছে", stats.totalStatusUpdated],
    ["মোট সিকার", stats.totalSeekers],
    ["মোট ডোনার", stats.totalDonors],
    ["ষ্ট্যাটাস বন্ধ, সর্বশেষ রক্তদানের তারিখ দেয়া নেই", stats.totalOffNoDonation],
    ["সময় হয়েছে, কিন্তু ষ্ট্যাটাস বন্ধ", stats.totalOffPastWait],
    ["রক্ত দেওয়ার সময় হয়নি", stats.totalWaitingAfterDonation],
    ["সাময়িক স্থগিত", stats.totalSnoozed],
    ["মোট কল করা হয়েছে", stats.totalCallsMade],
  ];
  secondaryCards.forEach(([label, num]) => moreGrid.appendChild(h("div", { class: "stat-card" }, [h("div", { class: "num" }, String(num)), h("div", { class: "label" }, label)])));
  moreDetails.appendChild(moreGrid);
  content.appendChild(moreDetails);

  const groupCard = h("div", { class: "card" });
  groupCard.appendChild(h("h3", {}, "রক্তের গ্রুপ অনুযায়ী"));
  const table = h("table");
  table.appendChild(h("tr", {}, [h("th", {}, "গ্রুপ"), h("th", {}, "মোট"), h("th", {}, "এভেইলেবল")]));
  (stats.byGroup || []).forEach((g) => table.appendChild(h("tr", {}, [h("td", {}, g.blood_group), h("td", {}, String(g.total)), h("td", {}, String(g.eligible || 0))])));
  groupCard.appendChild(h("div", { class: "table-wrap" }, table));
  content.appendChild(groupCard);

  const callStatusCard = h("div", { class: "card" });
  callStatusCard.appendChild(h("h3", {}, "কল স্ট্যাটাস অনুযায়ী"));
  const statusRows = (stats.byCallStatus || [])
    .map((r) => ({ key: r.status, label: CALL_STATUS_LABELS[r.status] || r.status, value: r.total }))
    .sort((a, b) => b.value - a.value);
  if (statusRows.length) {
    callStatusCard.appendChild(h("div", { style: "overflow-x:auto" }, horizontalBarChart(statusRows)));
    const statusTable = h("table");
    statusTable.appendChild(h("tr", {}, [h("th", {}, "স্ট্যাটাস"), h("th", {}, "সংখ্যা")]));
    statusRows.forEach((r) => statusTable.appendChild(h("tr", {}, [h("td", {}, r.label), h("td", {}, String(r.value))])));
    callStatusCard.appendChild(h("div", { class: "table-wrap", style: "margin-top:14px" }, statusTable));
  } else {
    callStatusCard.appendChild(h("p", { class: "muted" }, "এখনো কোনো কল হয়নি।"));
  }
  content.appendChild(callStatusCard);

  // ---- তালিকা ভিউ (seek list view), last 7 days ----
  const listCard = h("div", { class: "card" });
  listCard.appendChild(h("h3", {}, "তালিকা ভিউ (গত ৭ দিন)"));
  const ls = stats.listStats;
  if (!ls) {
    listCard.appendChild(h("p", { class: "muted small" }, "কাউন্টার এখনো চালু হয়নি। চালু করতে arc/migration_seek_list_view.sql ডাটাবেসে একবার রান করুন।"));
  } else {
    const n = (k) => ls[k] || 0;
    const ok = n("list_claim_ok");
    const unavailable = n("list_claim_unavailable");
    const attempts = ok + unavailable;
    const pct = attempts ? Math.round((unavailable / attempts) * 100) : 0;
    const t = h("table");
    t.appendChild(h("tr", {}, [h("th", {}, "ঘটনা"), h("th", {}, "সংখ্যা")]));
    [
      ["তালিকার পেইজ দেখা হয়েছে", n("list_view")],
      ["কল করা হয়েছে (নাম্বার দেখা)", ok],
      [`কল চাপার পর ডোনার এভেইলেবল ছিল না (${pct}%)`, unavailable],
      ["আগের কলের ষ্ট্যাটাস বাকি থাকায় আটকানো হয়েছে", n("list_claim_pending_block")],
      ["লিমিটের কারণে আটকানো হয়েছে", n("list_claim_limited")],
    ].forEach(([label, val]) => t.appendChild(h("tr", {}, [h("td", {}, label), h("td", {}, String(val))])));
    listCard.appendChild(h("div", { class: "table-wrap" }, t));

    const byGroup = Object.keys(ls).filter((k) => k.startsWith("list_unavailable:")).sort();
    if (byGroup.length) {
      listCard.appendChild(h("p", { class: "small muted", style: "margin-top:12px" }, "ডোনার এভেইলেবল ছিল না - গ্রুপ অনুযায়ী (বারবার হলে সেই গ্রুপে ডোনার কম বা একসাথে অনেকে খুঁজছেন):"));
      const gt = h("table");
      gt.appendChild(h("tr", {}, [h("th", {}, "গ্রুপ"), h("th", {}, "সংখ্যা")]));
      byGroup.forEach((k) => gt.appendChild(h("tr", {}, [h("td", {}, k.split(":")[1]), h("td", {}, String(ls[k]))])));
      listCard.appendChild(h("div", { class: "table-wrap" }, gt));
    }
  }
  content.appendChild(listCard);

  // ---- accounts worth a look (calls left without a status / too-fast statuses) ----
  const flagCard = h("div", { class: "card" });
  flagCard.appendChild(h("h3", {}, "লক্ষ্য রাখার মতো অ্যাকাউন্ট (গত ৭ দিন)"));
  flagCard.appendChild(h("p", { class: "muted small" }, "যারা ৩টি বা বেশি কলের ষ্ট্যাটাস ১ ঘন্টার বেশি সময় ধরে দেননি, অথবা ৫টি বা বেশি কলের ষ্ট্যাটাস নাম্বার দেখার ১-৯ সেকেন্ডের মধ্যে দিয়েছেন (এত কম সময়ে কল করা সম্ভব নয়)।"));
  const flagged = stats.flaggedRequesters || [];
  if (!flagged.length) {
    flagCard.appendChild(h("p", { class: "muted" }, "এখন কোনো অ্যাকাউন্ট নেই।"));
  } else {
    const ft = h("table");
    ft.appendChild(h("tr", {}, [h("th", {}, "ইউজার"), h("th", {}, "মোট কল"), h("th", {}, "ষ্ট্যাটাস বাকি"), h("th", {}, "অতি দ্রুত ষ্ট্যাটাস")]));
    flagged.forEach((f) => ft.appendChild(h("tr", {}, [
      h("td", {}, [f.label ? h("div", {}, f.label) : null, h("div", { class: "small muted" }, f.mobile)]),
      h("td", {}, String(f.totalCalls)), h("td", {}, String(f.stalePending)), h("td", {}, String(f.fastStatus)),
    ])));
    flagCard.appendChild(h("div", { class: "table-wrap" }, ft));
  }
  content.appendChild(flagCard);
};

// ------------------------------------------------------------------ USERS
ViewsAdmin.users = async function (view) {
  const content = adminPage(view, "ইউজার লিষ্ট", "/admin/users");

  const toolbar = h("div", { class: "row", style: "margin-bottom:12px;flex-wrap:wrap" });
  const searchField = h("input", { type: "text", placeholder: "মোবাইল/নাম দিয়ে খুঁজুন", style: "flex:1;min-width:160px" });
  const searchBtn = h("button", { class: "btn btn-sm btn-outline" }, [icon("search", "small"), " খুঁজুন"]);
  const addBtn = h("button", { class: "btn btn-sm btn-primary" }, [icon("user-plus", "small"), " নতুন ইউজার"]);
  const importBtn = h("button", { class: "btn btn-sm btn-outline" }, [icon("upload", "small"), " CSV ইম্পোর্ট"]);
  const exportBtn = h("button", { class: "btn btn-sm btn-outline" }, [icon("download", "small"), " CSV এক্সপোর্ট"]);
  toolbar.appendChild(searchField); toolbar.appendChild(searchBtn); toolbar.appendChild(addBtn); toolbar.appendChild(importBtn); toolbar.appendChild(exportBtn);
  content.appendChild(toolbar);
  enterSubmits(searchField, searchBtn);

  const formArea = h("div");
  content.appendChild(formArea);
  const listArea = h("div");
  content.appendChild(listArea);

  addBtn.onclick = () => renderUserCreateForm(formArea, () => loadUsers());
  importBtn.onclick = () => renderUserImportForm(formArea, () => loadUsers());
  exportBtn.onclick = () => { window.open("/api/admin/users/export", "_blank"); };
  searchBtn.onclick = () => loadUsers();

  async function loadUsers() {
    formArea.innerHTML = "";
    listArea.innerHTML = "";
    setLoading(listArea);
    const q = encodeURIComponent(searchField.value.trim());
    const { users } = await API.get(`/api/admin/users?q=${q}`);
    listArea.innerHTML = "";
    if (!users.length) { listArea.appendChild(h("p", { class: "muted" }, "কোনো ইউজার পাওয়া যায়নি")); return; }

    // Bulk actions: one selection shared by the table (desktop) and the cards
    // (phones); ticking a user in either place ticks it in both.
    const bulkBar = h("div", { class: "bulk-bar" });
    const selectAll = h("input", { type: "checkbox" });
    const countLabel = h("span", { class: "small muted" }, "");
    const bulkSelect = h("select");
    [["disable", "নিষ্ক্রিয় করুন"], ["enable", "সক্রিয় করুন"], ["reset_password", "পাসওয়ার্ড রিসেট"], ["sms_limit", "এসএমএস লিমিট পরিবর্তন"], ["delete", "ডিলিট"]]
      .forEach(([v, l]) => bulkSelect.appendChild(h("option", { value: v }, l)));
    const bulkBtn = h("button", { class: "btn btn-sm btn-outline" }, [icon("check", "small"), "প্রয়োগ করুন"]);
    bulkBar.appendChild(h("div", { class: "bulk-bar__top" }, [h("label", { class: "bulk-bar__all" }, [selectAll, " সব নির্বাচন"]), countLabel]));
    bulkBar.appendChild(h("div", { class: "bulk-bar__actions" }, [bulkSelect, bulkBtn]));
    listArea.appendChild(bulkBar);

    const boxes = new Map(); // id -> [checkbox in the table, checkbox in the card]
    const selectedIds = () => [...boxes].filter(([, pair]) => pair[0].checked).map(([id]) => id);
    const syncCount = () => {
      const n = selectedIds().length;
      countLabel.textContent = n ? `${toBnDigits(n)} জন নির্বাচিত` : "";
      selectAll.checked = n > 0 && n === users.length;
    };
    const makeBox = (id) => {
      const cb = h("input", { type: "checkbox" });
      cb.onchange = () => { boxes.get(id).forEach((o) => (o.checked = cb.checked)); syncCount(); };
      return cb;
    };

    const table = h("table", { class: "user-table-el" });
    table.appendChild(h("tr", {}, ["", "মোবাইল", "নাম", "রোল", "ডোনার", "একাউন্ট ষ্ট্যাটাস", ""].map((t) => h("th", {}, t))));
    const cards = h("div", { class: "user-cards" });
    users.forEach((u) => {
      const tableCb = makeBox(u.id);
      const cardCb = makeBox(u.id);
      boxes.set(u.id, [tableCb, cardCb]);
      const roleLabel = u.is_root_admin ? "রুট এডমিন" : u.is_admin ? "এডমিন" : "সাধারণ";
      // Active accounts show nothing; only a blocked one is marked.
      const statusLabel = u.disabled ? "নিষ্ক্রিয় (Blocked)" : "";
      const donorLabel = u.is_donor ? "হ্যাঁ" : "না";
      // A fresh element each time: the same node cannot sit in the table and the card.
      const editBtn = () => h("button", { class: "btn btn-sm btn-outline", onclick: () => renderUserEditForm(formArea, u, loadUsers) }, [icon("pencil", "small"), " এডিট"]);
      const detailsBtn = () => (canViewDetails() ? h("button", { class: "btn btn-sm btn-outline", onclick: () => openUserDetails(u.id, { onChanged: loadUsers }) }, [icon("info", "small"), " বিস্তারিত"]) : null);
      const mobileCell = () => (u.username_display ? h("a", { href: "/" + u.username_display, "data-link": "" }, u.mobile) : h("span", {}, u.mobile));
      table.appendChild(h("tr", {}, [
        h("td", {}, tableCb), h("td", {}, mobileCell()), h("td", {}, u.name || "-"), h("td", {}, roleLabel),
        h("td", {}, donorLabel), h("td", { class: u.disabled ? "user-card__off" : "" }, statusLabel), h("td", { class: "user-actions" }, [detailsBtn(), editBtn()]),
      ]));
      cards.appendChild(h("div", { class: "user-card" }, [
        h("div", { class: "user-card__top" }, [
          cardCb,
          h("div", { class: "user-card__name" }, u.name || u.username_display || "নাম নেই"),
        ]),
        h("div", { class: "user-card__meta" }, [
          mobileCell(),
          h("span", { class: "badge badge-bg" }, roleLabel),
          h("span", {}, "ডোনার: " + donorLabel),
          u.disabled ? h("span", { class: "user-card__off" }, "একাউন্ট ষ্ট্যাটাস: " + statusLabel) : null,
        ]),
        h("div", { class: "user-actions" }, [detailsBtn(), editBtn()]),
      ]));
    });
    listArea.appendChild(h("div", { class: "table-wrap user-table" }, table));
    listArea.appendChild(cards);
    refreshIcons();
    selectAll.onchange = () => { boxes.forEach((pair) => pair.forEach((cb) => (cb.checked = selectAll.checked))); syncCount(); };
    bulkBtn.onclick = async () => {
      const ids = selectedIds();
      if (!ids.length) return toast("ইউজার নির্বাচন করুন");
      if (bulkSelect.value === "reset_password") {
        return renderBulkResetPasswordModal(ids, loadUsers);
      }
      if (bulkSelect.value === "sms_limit") {
        return renderSmsLimitOverrideModal(ids, loadUsers);
      }
      const label = bulkSelect.options[bulkSelect.selectedIndex].textContent;
      const sure = await confirmModal(`${ids.length} জন ইউজারে "${label}" প্রয়োগ করবেন?`, { title: "নিশ্চিত করুন" });
      if (!sure) return;
      try { await API.post("/api/admin/users/bulk", { ids, action: bulkSelect.value }); toast("সম্পন্ন হয়েছে"); loadUsers(); }
      catch (e) { toast(e.message); }
    };
  }
  loadUsers();
};

// ----------------------------------------------------- USER DETAILS POPUP
// "বিস্তারিত": everything about one user in one popup, including what they
// keep hidden from the public. Needs the view_user_details permission (the
// server checks it, this only decides whether to show the button).
function adminHasPerm(key) {
  const me = (typeof APP !== "undefined" && APP.user) || null;
  return !!(me && (me.isRootAdmin || (me.permissions || []).includes(key)));
}
const canViewDetails = () => adminHasPerm("view_user_details");

const DETAIL_VIS_LABELS = { public: "সবাই দেখতে পারবে", login: "লগইন করা যে কেউ", patients_only: "শুধু রক্ত খুঁজছেন এমন ব্যক্তি", hidden: "কেউ দেখতে পারবে না" };
const DETAIL_VIS_FIELDS = {
  mobile: "মোবাইল নাম্বার", address_summary: "ঠিকানা", location: "এলাকা", last_donation_date: "শেষ রক্তদানের তারিখ", total_donations: "মোট রক্তদান",
  donation_history_tab: "রক্তদানের তালিকা", call_history_tab: "কল হিষ্ট্রি", eligibility_status: "এভেইলেবিলিটি", note: "নোট",
};
const DETAIL_TG_LABELS = {
  call_status: "কল ষ্ট্যাটাস", donation_reminder: "রক্তদান রিমাইন্ডার", eligibility_reopened: "ON করার রিমাইন্ডার", eligibility_unknown_date: "তারিখ আপডেট রিমাইন্ডার",
  call_alert: "কল এলার্ট", availability_changed: "এভেইলেবিলিটি পরিবর্তন", password_changed: "পাসওয়ার্ড পরিবর্তন",
};
const DETAIL_ELIG = { on: "চালু", off: "বন্ধ", snoozed: "সাময়িক বন্ধ" };

let lastDetailsTab = "overview"; // the open tab is kept while moving between users

async function openUserDetails(id, opts = {}) {
  let d;
  try { d = await API.get(`/api/admin/users/${id}/details`); } catch (e) { toast(e.message); return; }
  const u = d.user;
  const body = h("div", { class: "dt" });
  const kv = (label, value) => h("div", { class: "dt-row" }, [h("span", { class: "dt-k" }, label), h("span", { class: "dt-v" }, value === null || value === undefined || value === "" ? "-" : value instanceof Node ? value : String(value))]);
  const yn = (b) => (b ? "হ্যাঁ" : "না");
  const block = (title, nodes) => h("div", { class: "dt-block" }, [h("h4", {}, title), h("div", { class: "dt-body" }, nodes)]);
  const list = (items, render, empty = "কিছু নেই") => (items.length ? items.map(render) : [h("p", { class: "small muted" }, empty)]);

  if (d.restricted) {
    body.appendChild(h("div", { class: "dt-body" }, [
      kv("নাম", u.name), kv("ইউজারনেইম", u.username), kv("রোল", "রুট এডমিন"),
      h("p", { class: "small muted" }, "রুট এডমিনের বিস্তারিত তথ্য শুধু রুট এডমিন দেখতে পারেন।"),
    ]));
  } else {
    const hist = u.mobileHistory || [];
    const dn = u.donor;
    const c = u.counters;
    const sm = u.sms;
    const tg = u.telegram;
    const callItem = (r) => h("div", { class: "dt-item" }, [h("div", { class: "small muted" }, `${bnDateTime(r.createdAt)} · ${r.bloodGroup}`), h("div", {}, `${r.other} - ${r.status}`)]);

    // [key, tab label, count shown on the tab, content]
    const tabs = [
      ["overview", "পরিচিতি", null, [
        block("একাউন্ট", [
          kv("আইডি", u.id), kv("নাম", u.name), kv("ইউজারনেইম", u.username), kv("মোবাইল (বর্তমান)", u.mobile),
          ...(hist.length ? hist.map((m, i) => kv(i === 0 ? "আগের নাম্বার" : "তার আগের নাম্বার", `${m.mobile} - ${bnDateTime(m.changedAt)} (${m.by === "admin" ? "এডমিন" + (m.byName ? ": " + m.byName : "") : "নিজে"})`)) : [kv("আগের নাম্বার", "নেই")]),
          kv("রোল", u.isRootAdmin ? "রুট এডমিন" : u.isAdmin ? "এডমিন" : "সাধারণ"),
          ...(u.isAdmin && !u.isRootAdmin ? [kv("অনুমতি", u.permissions.length ? u.permissions.map((p) => p.label).join("; ") : "নেই")] : []),
          ...(u.disabled ? [kv("একাউন্ট ষ্ট্যাটাস", "নিষ্ক্রিয় (Blocked)")] : []), kv("নতুন পাসওয়ার্ড বাধ্যতামূলক", yn(u.mustChangePassword)),
          kv("যোগ দিয়েছেন", bnDateTime(u.createdAt)), kv("শেষ আপডেট", bnDateTime(u.updatedAt)),
        ]),
        block("পরিসংখ্যান", [
          kv("কল করেছেন", c.callsMade), kv("কল পেয়েছেন", c.callsReceived), kv("ম্যানেজ করা ডোনার", c.donorsManaged),
          kv("রক্তদান (তালিকায়)", c.donations), kv("মনে নেই এমন রক্তদান", c.extraDonations),
        ]),
      ]],
      ["donor", "ডোনার", null, [
        block("ডোনার তথ্য", dn.isDonor ? [
          kv("রক্তের গ্রুপ", dn.bloodGroup),
          kv("এভেইলেবিলিটি", (DETAIL_ELIG[dn.eligibilityStatus] || dn.eligibilityStatus) + (dn.eligibilityStatus === "snoozed" && dn.snoozeUntil ? ` (${bnDateTime(dn.snoozeUntil)} পর্যন্ত)` : "")),
          kv("বিরতির কারণ", dn.snoozeReason), kv("OFF হয়েছে", dn.offSince ? bnDateTime(dn.offSince) : ""),
          kv("শেষ রক্তদান", dn.lastDonationDate), kv("পরবর্তী রক্তদানের ইচ্ছা", dn.nextIntendedDonationDate),
          kv("এলাকা", dn.location), kv("ঠিকানা", dn.address), kv("নোট", dn.note), kv("শেষ এভেইলেবিলিটি নোট", dn.lastEligibilityChangeNote),
        ] : [h("p", { class: "small muted" }, "ডোনার মোড বন্ধ আছে।")]),
        block("গোপনীয়তা (কে কী দেখতে পারবে)", [
          ...Object.keys(DETAIL_VIS_FIELDS).map((k) => kv(DETAIL_VIS_FIELDS[k], DETAIL_VIS_LABELS[u.privacy.visibility[k]] || u.privacy.visibility[k])),
          kv("পাবলিক প্রোফাইলের ধরন", u.privacy.publicProfileView === "list" ? "লিস্ট" : "ট্যাব"),
        ]),
      ]],
      ["contact", "যোগাযোগ", null, [
        block("এসএমএস", [
          kv("সব এসএমএস বন্ধ রেখেছেন", yn(sm.allOff)), kv("বন্ধ রাখা ধরন", sm.off.length ? sm.off.join(", ") : "নেই"),
          kv("আজকের ইউজার-উদ্যোগী SMS", `${sm.userInitiatedToday} / ${sm.userLimitOverride ?? sm.defaultUserLimit}${sm.userLimitOverride !== null && sm.userLimitOverride !== undefined ? " (বিশেষ লিমিট)" : ""}`),
          kv("আজকের সিস্টেম SMS", `${sm.systemToday} / ${sm.systemLimitOverride ?? sm.defaultSystemLimit}${sm.systemLimitOverride !== null && sm.systemLimitOverride !== undefined ? " (বিশেষ লিমিট)" : ""}`),
          kv("মোট এসএমএস পেয়েছেন", sm.totalSent), kv("নোটিফিকেশন SMS (স্টপ নোটিশের হিসাব)", sm.total),
        ]),
        block("টেলিগ্রাম", tg.connected ? [
          kv("কানেক্টেড", "হ্যাঁ"), kv("টেলিগ্রাম আইডি", tg.telegramId), kv("ইউজারনেইম", tg.username ? "@" + tg.username : ""),
          kv("বট", tg.bot ? `${tg.bot.name}${tg.bot.username ? " (@" + tg.bot.username + ")" : ""}` : ""), kv("কানেক্ট করেছেন", bnDateTime(tg.connectedAt)),
          kv("সব টেলিগ্রাম মেসেজ বন্ধ", yn(tg.allOff)), kv("বন্ধ রাখা ধরন", tg.off.length ? tg.off.map((k) => DETAIL_TG_LABELS[k] || k).join(", ") : "নেই"),
        ] : [h("p", { class: "small muted" }, "টেলিগ্রাম কানেক্ট করা নেই।")]),
        block("নোটিফিকেশন (সর্বশেষ ১০)", list(d.notifications, (n) => h("div", { class: "dt-item" }, [
          h("div", { class: "small muted" }, `${bnDateTime(n.createdAt)} · ${n.kind}${n.dismissed ? " · বন্ধ করা" : ""}`), h("div", {}, n.text),
        ]), "কোনো নোটিফিকেশন নেই")),
      ]],
      ["tglog", "টেলিগ্রাম লগ", d.telegramLog.length, [
        block("বটের সাথে মেসেজ (সর্বশেষ ৫০)", list(d.telegramLog, (m) => h("div", { class: "dt-item" }, [
          h("div", { class: "small muted" }, `${bnDateTime(m.createdAt)} · ${m.chatType} · ${m.trigger}`), h("div", {}, m.text),
          m.reply ? h("div", { class: "small muted" }, "বটের উত্তর: " + m.reply) : null,
        ]), "কোনো মেসেজ নেই")),
      ]],
      ["activity", "এক্টিভিটি", d.activity.length, [
        block("এক্টিভিটি লগ (সর্বশেষ ৫০)", list(d.activity, (a) => h("div", { class: "dt-item" }, [
          h("div", { class: "small muted" }, `${bnDateTime(a.createdAt)} · ${a.category}`), h("div", {}, a.text),
        ]), "কোনো এক্টিভিটি নেই")),
      ]],
      ["calls", "কল ও রক্তদান", null, [
        block("কল করেছেন (সর্বশেষ ১০)", list(d.callsMade, callItem, "কোনো কল নেই")),
        block("কল পেয়েছেন (সর্বশেষ ১০)", list(d.callsReceived, callItem, "কোনো কল নেই")),
        block("রক্তদানের তালিকা (সর্বশেষ ১০)", list(d.donations, (x) => h("div", { class: "dt-item" }, `${x.date || "তারিখ মনে নেই"}${x.hospital ? " - " + x.hospital : ""}`), "কোনো এন্ট্রি নেই")),
      ]],
    ];

    // "অ্যাকশন" tab: everything an admin can do to this user, in one place.
    // The server checks every one of these again (permissions, root rules).
    if (adminHasPerm("manage_users")) {
      const me = (typeof APP !== "undefined" && APP.user) || {};
      const isSelf = me.id === u.id;
      const adminLocked = u.isAdmin && !isSelf && !me.isRootAdmin; // only root manages another admin's password
      const reopen = () => { lastDetailsTab = "actions"; if (opts.onChanged) opts.onChanged(); openUserDetails(id, opts); };
      const run = async (fn, okMsg) => { try { await fn(); toast(okMsg); reopen(); } catch (e) { toast(e.message); } };
      const actBtn = (iconName, label, onclick, cls = "btn btn-outline btn-sm") => { const b = h("button", { type: "button", class: cls }, [icon(iconName, "small"), " " + label]); b.onclick = onclick; return b; };
      const post = (path, payload) => API.post(`/api/admin/users/${id}/${path}`, payload);
      const todayIso = new Date().toISOString().slice(0, 10);
      const nodes = [];

      if (dn.isDonor) {
        const snoozeDate = h("input", { type: "date" });
        snoozeDate.min = new Date(Date.now() + 86400000).toISOString().slice(0, 10);
        nodes.push(block("এভেইলেবিলিটি", [
          kv("বর্তমান", (DETAIL_ELIG[dn.eligibilityStatus] || dn.eligibilityStatus) + (dn.eligibilityStatus === "snoozed" && dn.snoozeUntil ? ` (${bnDateTime(dn.snoozeUntil)} পর্যন্ত)` : "")),
          h("div", { class: "user-actions" }, [
            actBtn("power", "ON করুন", () => run(() => post("availability", { action: "on" }), "চালু করা হয়েছে")),
            actBtn("power-off", "অনির্দিষ্টকালের জন্য OFF", async () => {
              if (await confirmModal("ডোনারের এভেইলেবিলিটি অনির্দিষ্টকালের জন্য বন্ধ করবেন? তিনি নিজে আবার চালু করতে পারবেন।", { title: "এভেইলেবিলিটি বন্ধ" })) run(() => post("availability", { action: "off" }), "বন্ধ করা হয়েছে");
            }),
          ]),
          h("div", { class: "dt-inline" }, [snoozeDate, actBtn("clock", "এই তারিখ পর্যন্ত স্থগিত", () => {
            if (!snoozeDate.value) return toast("তারিখ বেছে নিন");
            run(() => post("availability", { action: "snooze", until: snoozeDate.value }), "স্থগিত করা হয়েছে");
          })]),
          h("p", { class: "small muted" }, "পরিবর্তন করলে ডোনারকে অ্যাপে একটি নোটিশ দেখানো হয় এবং এক্টিভিটি লগে লেখা থাকে।"),
        ]));
      }

      const lastDate = h("input", { type: "date" });
      lastDate.max = todayIso;
      if (/^\d{4}-\d{2}-\d{2}$/.test(dn.lastDonationDate || "")) lastDate.value = dn.lastDonationDate;
      nodes.push(block("শেষ রক্তদানের তারিখ", [
        kv("বর্তমান", dn.lastDonationDate),
        h("div", { class: "dt-inline" }, [
          lastDate,
          actBtn("save", "সংরক্ষণ", () => { if (!lastDate.value) return toast("তারিখ বেছে নিন"); run(() => post("last-donation", { date: lastDate.value }), "তারিখ সংরক্ষণ হয়েছে"); }),
          actBtn("eraser", "তারিখ মুছুন", async () => { if (await confirmModal("শেষ রক্তদানের তারিখ মুছে ফেলবেন?", { title: "তারিখ মুছুন" })) run(() => post("last-donation", { date: null }), "তারিখ মুছে ফেলা হয়েছে"); }),
        ]),
      ]));

      const account = [
        actBtn("pencil", "এডিট", () => renderUserEditForm(null, {
          id: u.id, mobile: u.mobile, name: u.name, username_display: u.username, is_donor: dn.isDonor ? 1 : 0, blood_group: dn.bloodGroup,
          eligibility_status: dn.eligibilityStatus, is_admin: u.isAdmin ? 1 : 0, is_root_admin: u.isRootAdmin ? 1 : 0,
          permissions_json: JSON.stringify((u.permissions || []).map((p) => p.key)), disabled: u.disabled ? 1 : 0,
        }, opts.onChanged || (() => {}))),
        actBtn("message-square", "এসএমএস লিমিট", () => renderSmsLimitOverrideModal([id], () => reopen())),
      ];
      if (!adminLocked && !u.isRootAdmin) account.push(actBtn("key-round", "পাসওয়ার্ড রিসেট", () => renderBulkResetPasswordModal([id], () => reopen())));
      if (!u.isRootAdmin && !isSelf) {
        account.push(actBtn(u.disabled ? "user-check" : "user-x", u.disabled ? "সক্রিয় করুন" : "নিষ্ক্রিয় করুন", async () => {
          if (await confirmModal(u.disabled ? "একাউন্টটি আবার সক্রিয় করবেন?" : "একাউন্টটি নিষ্ক্রিয় করবেন? তিনি লগইন করতে পারবেন না।", { title: "নিশ্চিত করুন" })) {
            run(() => API.post("/api/admin/users/bulk", { ids: [id], action: u.disabled ? "enable" : "disable" }), "সম্পন্ন হয়েছে");
          }
        }));
        account.push(actBtn("trash-2", "ডিলিট", async () => {
          if (!(await confirmModal("এই একাউন্ট ডিলিট করবেন? এটি ফেরানো যাবে না।", { title: "ডিলিট", confirmLabel: "হ্যাঁ, ডিলিট করুন" }))) return;
          try { await API.del(`/api/admin/users/${id}`); toast("ডিলিট হয়েছে"); closeModal(); if (opts.onChanged) opts.onChanged(); } catch (e) { toast(e.message); }
        }, "btn btn-outline btn-sm user-actions__danger"));
      }
      nodes.push(block("একাউন্ট", [h("div", { class: "user-actions" }, account)]));

      if (!adminLocked && !u.isRootAdmin && !isSelf) {
        const rb = u.passwordRollback || {};
        const openRollback = () => {
          const forceCb = h("input", { type: "checkbox" });
          const body2 = h("div", { class: "stack" }, [
            h("p", {}, "ইউজারের আগের পাসওয়ার্ডটি ফিরিয়ে দেওয়া হবে এবং সব ডিভাইসে তিনি লগআউট হয়ে যাবেন। তাকে এসএমএস দিয়ে জানানো হবে। এটি একবারই করা যায়।"),
            h("p", { class: "banner banner-error" }, "সতর্কতা: কেউ একাউন্ট হাইজ্যাক করে পাসওয়ার্ড বদলে থাকলে আগের পাসওয়ার্ড ফিরিয়ে দেওয়া ঠিক নয়, কারণ সেটি আক্রমণকারীর জানা থাকতে পারে। সেক্ষেত্রে নতুন পাসওয়ার্ড দিয়ে রিসেট করুন।"),
            h("div", { class: "checkbox-row" }, [forceCb, h("span", { class: "lbl" }, "ফেরানোর পর নিজের নতুন পাসওয়ার্ড দিতে বাধ্য করুন")]),
          ]);
          const yes = h("button", { class: "btn btn-primary" }, [icon("rotate-ccw", "small"), "ফিরিয়ে দিন"]);
          const no = h("button", { class: "btn btn-outline" }, [icon("x", "small"), "বাতিল"]);
          openModal({ title: "পাসওয়ার্ড রোলব্যাক", body: body2, actions: [no, yes] });
          no.onclick = () => reopen();
          yes.onclick = async () => {
            yes.disabled = true;
            try { await post("password-rollback", { requireChange: forceCb.checked }); toast("আগের পাসওয়ার্ড ফিরিয়ে দেওয়া হয়েছে"); reopen(); } catch (e) { toast(e.message); yes.disabled = false; }
          };
        };
        nodes.push(block("পাসওয়ার্ড রোলব্যাক", rb.available ? [
          h("p", { class: "small muted" }, `এই ইউজারের পাসওয়ার্ড ${bnDateTime(rb.changedAt)} এ পরিবর্তন হয়েছে। এর আগের পাসওয়ার্ডটি একবার ফিরিয়ে দেওয়া যাবে (পরিবর্তনের ${toBnDigits(rb.days)} দিনের মধ্যে)।`),
          h("div", { class: "user-actions" }, [actBtn("rotate-ccw", "আগের পাসওয়ার্ডে ফিরিয়ে দিন", openRollback)]),
        ] : [h("p", { class: "small muted" }, `ফিরিয়ে দেওয়ার মতো কোনো পরিবর্তন নেই। পাসওয়ার্ড পরিবর্তনের পর ${toBnDigits(rb.days || 7)} দিনের মধ্যে, একবারই ফেরানো যায়।`)]));
      }
      tabs.push(["actions", "অ্যাকশন", null, nodes]);
    }

    // Tab bar (scrolls sideways on a phone) + one panel shown at a time.
    const bar = h("div", { class: "dt-tabs", role: "tablist" });
    const buttons = {};
    const panels = {};
    const select = (key, focus) => {
      lastDetailsTab = key;
      tabs.forEach(([k]) => {
        const on = k === key;
        buttons[k].classList.toggle("active", on);
        buttons[k].setAttribute("aria-selected", on ? "true" : "false");
        buttons[k].tabIndex = on ? 0 : -1;
        panels[k].style.display = on ? "" : "none";
      });
      if (focus) buttons[key].focus();
      buttons[key].scrollIntoView({ inline: "center", block: "nearest" });
    };
    tabs.forEach(([key, label, count, nodes]) => {
      const btn = h("button", { type: "button", class: "dt-tab", role: "tab" }, count ? [label, h("span", { class: "dt-count" }, toBnDigits(count))] : label);
      btn.onclick = () => select(key);
      buttons[key] = btn;
      bar.appendChild(btn);
      panels[key] = h("div", { class: "dt-panel", role: "tabpanel" }, nodes);
    });
    bar.onkeydown = (ev) => {
      const keys = tabs.map(([k]) => k);
      const i = keys.indexOf(lastDetailsTab);
      if (ev.key === "ArrowRight") { ev.preventDefault(); select(keys[(i + 1) % keys.length], true); }
      if (ev.key === "ArrowLeft") { ev.preventDefault(); select(keys[(i - 1 + keys.length) % keys.length], true); }
    };
    body.appendChild(bar);
    tabs.forEach(([k]) => body.appendChild(panels[k]));
    body._startTab = tabs.some(([k]) => k === lastDetailsTab) ? lastDetailsTab : "overview";
    body._select = select;
  }

  const closeBtn = h("button", { class: "btn btn-outline" }, [icon("x", "small"), "বন্ধ করুন"]);
  const actions = [closeBtn];
  if (u.username) {
    const profBtn = h("button", { class: "btn btn-outline" }, [icon("user", "small"), "পাবলিক প্রোফাইল"]);
    profBtn.onclick = () => { closeModal(); navigate("/" + u.username); };
    actions.unshift(profBtn);
  }
  if (!d.restricted && adminHasPerm("manage_users")) {
    const editBtn = h("button", { class: "btn btn-primary" }, [icon("pencil", "small"), "এডিট"]);
    editBtn.onclick = () => renderUserEditForm(null, {
      id: u.id, mobile: u.mobile, name: u.name, username_display: u.username, is_donor: u.donor.isDonor ? 1 : 0, blood_group: u.donor.bloodGroup,
      eligibility_status: u.donor.eligibilityStatus, is_admin: u.isAdmin ? 1 : 0, is_root_admin: u.isRootAdmin ? 1 : 0,
      permissions_json: JSON.stringify((u.permissions || []).map((p) => p.key)), disabled: u.disabled ? 1 : 0,
    }, opts.onChanged || (() => {}));
    actions.push(editBtn);
  }
  const root = openModal({ title: u.label || "ইউজারের বিস্তারিত", body, actions });
  const box = root.querySelector(".modal-box");
  if (box) box.style.maxWidth = "720px"; // roomier than the default on a desktop
  closeBtn.onclick = closeModal;
  if (body._select) body._select(body._startTab);
  refreshIcons();
}

// Admin-initiated password reset: admin can either type a password manually
// or leave it blank to auto-generate one. Either way the affected account
// holder(s) get notified by SMS, and if a password was auto-generated the
// admin sees it here (since they'd otherwise have no way to know it).
function renderBulkResetPasswordModal(ids, onDone) {
  const pwWrap = passwordField("খালি রাখলে স্বয়ংক্রিয় পাসওয়ার্ড তৈরি হবে");
  const pwField = pwWrap.querySelector("input");
  const mustChangeCb = h("input", { type: "checkbox" }); mustChangeCb.checked = true;
  const body = h("div", { class: "stack" }, [
    h("p", { class: "small muted" }, `${ids.length} জন ইউজারের পাসওয়ার্ড রিসেট হবে। একাউন্ট হোল্ডারদের এসএমএস দিয়ে জানানো হবে।`),
    h("div", { class: "field" }, [h("label", {}, "নতুন পাসওয়ার্ড (ঐচ্ছিক)"), pwWrap]),
    h("div", { class: "checkbox-row" }, [mustChangeCb, h("span", { class: "lbl" }, "পরের লগইনে নিজের পাসওয়ার্ড দিতে বাধ্য করুন (সুপারিশকৃত)")]),
  ]);
  const confirmBtn = h("button", { class: "btn btn-primary" }, [icon("rotate-ccw", "small"), "রিসেট করুন"]);
  const cancelBtn = h("button", { class: "btn btn-outline" }, [icon("x", "small"), "বাতিল"]);
  openModal({ title: "পাসওয়ার্ড রিসেট", body, actions: [cancelBtn, confirmBtn] });
  cancelBtn.onclick = closeModal;
  confirmBtn.onclick = async () => {
    confirmBtn.disabled = true;
    try {
      const res = await API.post("/api/admin/users/bulk", { ids, action: "reset_password", newPassword: pwField.value.trim() || undefined, requireChangeOnLogin: mustChangeCb.checked });
      closeModal();
      // People who turned SMS off do not get the new password by SMS.
      const smsOffNote = (res.smsOffCount > 0 ? ` সতর্কতা: ${res.smsOffCount} জন ইউজার এসএমএস বন্ধ রেখেছেন, তাঁরা নতুন পাসওয়ার্ড এসএমএসে পাবেন না। অন্যভাবে জানিয়ে দিন।` : "")
        + (res.skippedAdmins > 0 ? ` ${res.skippedAdmins} জন এডমিনের পাসওয়ার্ড রিসেট হয়নি (শুধু রুট এডমিন পারবেন)।` : "");
      if (res.generatedPassword) {
        infoModal(`নতুন পাসওয়ার্ড স্বয়ংক্রিয়ভাবে তৈরি হয়েছে:${smsOffNote}`, { title: "পাসওয়ার্ড রিসেট হয়েছে", copyValue: res.generatedPassword });
      } else if (smsOffNote) {
        infoModal(`পাসওয়ার্ড রিসেট হয়েছে।${smsOffNote}`, { title: "পাসওয়ার্ড রিসেট হয়েছে" });
      } else {
        toast("পাসওয়ার্ড রিসেট হয়েছে");
      }
      onDone();
    } catch (e) { toast(e.message); confirmBtn.disabled = false; }
  };
}

// Bulk (or single-user, called with a one-element array) SMS daily limit
// override - leaving a field blank means "don't change that one", so an
// admin can bump just the user-initiated limit without touching the
// system limit, or vice versa, in one shot for many users at once without
// a full site settings save.
function renderSmsLimitOverrideModal(ids, onDone) {
  const userField = h("input", { type: "number", min: "0", placeholder: "অপরিবর্তিত রাখতে খালি রাখুন" });
  const systemField = h("input", { type: "number", min: "0", placeholder: "অপরিবর্তিত রাখতে খালি রাখুন" });
  const body = h("div", { class: "stack" }, [
    h("p", { class: "small muted" }, `${ids.length} জন ইউজারের জন্য প্রযোজ্য হবে। সাইট-ওয়াইড ডিফল্ট সেটিংস পরিবর্তন হবে না।`),
    h("div", { class: "field" }, [h("label", {}, "ইউজার-উদ্যোগী এসএমএস দৈনিক লিমিট"), userField]),
    h("div", { class: "field" }, [h("label", {}, "সিস্টেম এসএমএস দৈনিক লিমিট"), systemField]),
  ]);
  const confirmBtn = h("button", { class: "btn btn-primary" }, [icon("check", "small"), "প্রয়োগ করুন"]);
  const cancelBtn = h("button", { class: "btn btn-outline" }, [icon("x", "small"), "বাতিল"]);
  openModal({ title: "এসএমএস লিমিট পরিবর্তন", body, actions: [cancelBtn, confirmBtn] });
  cancelBtn.onclick = closeModal;
  confirmBtn.onclick = async () => {
    const payload = { ids };
    if (userField.value !== "") payload.userInitiatedLimit = parseInt(userField.value, 10);
    if (systemField.value !== "") payload.systemLimit = parseInt(systemField.value, 10);
    if (payload.userInitiatedLimit === undefined && payload.systemLimit === undefined) return toast("অন্তত একটি ফিল্ড পূরণ করুন");
    confirmBtn.disabled = true;
    try {
      await API.post("/api/admin/sms-limit-override", payload);
      toast("সংরক্ষণ করা হয়েছে");
      closeModal();
      onDone();
    } catch (e) { toast(e.message); confirmBtn.disabled = false; }
  };
}

// "নতুন ইউজার" and "CSV ইম্পোর্ট" open as popups (like the edit form), not
// inside the page. `area` is kept only so the callers stay unchanged.
function renderUserCreateForm(area, onDone) {
  const body = h("div", { class: "stack" });
  const mobile = h("input", { type: "tel", placeholder: "মোবাইল নাম্বার" });
  const name = h("input", { type: "text", placeholder: "নাম (ঐচ্ছিক)" });
  const pwWrap = passwordField("পাসওয়ার্ড (খালি রাখলে অটো তৈরি হবে)");
  const password = pwWrap.querySelector("input");
  password.type = "text"; // admin is creating this on someone's behalf; show plainly by default
  pwWrap.querySelector(".eye-toggle").click(); // sync icon state with the text-by-default choice above
  const changeReq = h("input", { type: "checkbox" });
  body.appendChild(h("div", { class: "field" }, [h("label", {}, "মোবাইল নাম্বার"), mobile]));
  body.appendChild(h("div", { class: "field" }, [h("label", {}, "নাম"), name]));
  body.appendChild(h("div", { class: "field" }, [h("label", {}, "পাসওয়ার্ড"), pwWrap]));
  body.appendChild(h("div", { class: "checkbox-row" }, [changeReq, h("span", { class: "lbl" }, "প্রথম লগইনে পাসওয়ার্ড পরিবর্তন বাধ্যতামূলক")]));
  const saveBtn = h("button", { class: "btn btn-primary" }, [icon("plus", "small"), "তৈরি করুন"]);
  const cancelBtn = h("button", { class: "btn btn-outline" }, [icon("x", "small"), "বাতিল"]);
  openModal({ title: "নতুন ইউজার", body, actions: [cancelBtn, saveBtn] });
  cancelBtn.onclick = closeModal;
  enterSubmits([mobile, name, password], saveBtn);
  refreshIcons();
  mobile.focus();
  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    try {
      const res = await API.post("/api/admin/users", { mobile: mobile.value.trim(), name: name.value, password: password.value || undefined, requireChangeOnLogin: changeReq.checked });
      closeModal();
      if (res.generatedPassword) {
        infoModal("নতুন ইউজারের জন্য স্বয়ংক্রিয়ভাবে পাসওয়ার্ড তৈরি হয়েছে:", { title: "ইউজার তৈরি হয়েছে", copyValue: res.generatedPassword });
      } else {
        toast("ইউজার তৈরি হয়েছে");
      }
      onDone();
    } catch (e) { toast(e.message); saveBtn.disabled = false; }
  };
}

async function renderUserImportForm(area, onDone) {
  const body = h("div", { class: "stack" });
  body.appendChild(h("p", { class: "small muted" }, "কলাম: mobile, name, password, bloodGroup, isDonor"));
  const textarea = h("textarea", { placeholder: "mobile,name,password,bloodGroup,isDonor", rows: "8" });
  const changeReq = h("input", { type: "checkbox" });
  body.appendChild(h("div", { class: "field" }, textarea));
  body.appendChild(h("div", { class: "checkbox-row" }, [changeReq, h("span", { class: "lbl" }, "প্রথম লগইনে পাসওয়ার্ড পরিবর্তন বাধ্যতামূলক (ডিফল্ট বন্ধ)")]));
  const btn = h("button", { class: "btn btn-primary" }, [icon("upload", "small"), "ইম্পোর্ট করুন"]);
  const cancelBtn = h("button", { class: "btn btn-outline" }, [icon("x", "small"), "বাতিল"]);
  openModal({ title: "CSV ইম্পোর্ট", body, actions: [cancelBtn, btn] });
  cancelBtn.onclick = closeModal;
  refreshIcons();
  textarea.focus();
  btn.onclick = async () => {
    btn.disabled = true;
    try {
      const res = await API.post("/api/admin/users/import", { csv: textarea.value, requireChangeOnLogin: changeReq.checked });
      closeModal();
      if (res.errors.length) {
        infoModal(`${res.created} জন তৈরি হয়েছে।\n\nত্রুটি:\n${res.errors.join("\n")}`, { title: "ইম্পোর্ট সম্পন্ন" });
      } else {
        toast(`${res.created} জন তৈরি হয়েছে`);
      }
      onDone();
    } catch (e) { toast(e.message); btn.disabled = false; }
  };
}

async function renderUserEditForm(area, u, onDone) {
  const body = h("div", { class: "stack" });

  // Only the root admin can change another admin's number or reset their
  // password (the server enforces this too).
  const meUser = (typeof APP !== "undefined" && APP.user) || {};
  const adminLockedForMe = !!u.is_admin && meUser.id !== u.id && !meUser.isRootAdmin;
  const mobileField = h("input", { type: "text" }); mobileField.value = u.mobile;
  const editingSelf = meUser.id === u.id;
  if (adminLockedForMe || editingSelf) mobileField.readOnly = true;
  body.appendChild(h("div", { class: "field" }, [h("label", {}, "মোবাইল"), mobileField,
    adminLockedForMe ? h("div", { class: "field-hint" }, "অন্য এডমিনের মোবাইল নাম্বার ও পাসওয়ার্ড শুধু রুট এডমিন পরিবর্তন করতে পারবেন।")
      : editingSelf ? h("div", { class: "field-hint" }, "নিজের মোবাইল নাম্বার প্রোফাইল পেজ থেকে পরিবর্তন করুন (পাসওয়ার্ড লাগবে)।")
      : null]));

  const usernameField = h("input", { type: "text" }); usernameField.value = u.username_display || "";
  body.appendChild(h("div", { class: "field" }, [h("label", {}, "ইউজারনেইম"), usernameField]));

  const name = h("input", { type: "text" }); name.value = u.name || "";
  body.appendChild(h("div", { class: "field" }, [h("label", {}, "নাম"), name]));

  const isDonorCb = h("input", { type: "checkbox" }); isDonorCb.checked = !!u.is_donor;
  body.appendChild(h("div", { class: "checkbox-row" }, [isDonorCb, h("span", { class: "lbl" }, "ডোনার")]));

  let bloodGroup = u.blood_group;
  const bgWrap = h("div", { style: "display:" + (u.is_donor ? "block" : "none") });
  bgWrap.appendChild(h("div", { class: "field" }, [h("label", {}, "রক্তের গ্রুপ"), bloodGroupGrid(bloodGroup, (g) => (bloodGroup = g))]));
  const eligSelect = h("select");
  [["on", "চালু"], ["snoozed", "স্থগিত"], ["off", "বন্ধ"]].forEach(([v, l]) => eligSelect.appendChild(h("option", { value: v, selected: u.eligibility_status === v ? "" : null }, l)));
  bgWrap.appendChild(h("div", { class: "field" }, [h("label", {}, "এলিজিবিলিটি (এভেইলেবিলিটি)"), eligSelect]));
  body.appendChild(bgWrap);
  isDonorCb.onchange = () => (bgWrap.style.display = isDonorCb.checked ? "block" : "none");

  // Your own admin status and permissions can't be changed by you, and a
  // non-root admin can only tick/untick permissions they hold themselves
  // (the server enforces both; this just shows it).
  const me = (typeof APP !== "undefined" && APP.user) || {};
  const isSelf = me.id === u.id;
  const myPerms = new Set(me.permissions || []);
  let currentPerms = [];
  try { currentPerms = JSON.parse(u.permissions_json || "[]"); } catch { currentPerms = []; }
  const isAdmin = h("input", { type: "checkbox" }); isAdmin.checked = !!u.is_admin; isAdmin.disabled = !!u.is_root_admin || isSelf;
  body.appendChild(h("div", { class: "checkbox-row" }, [isAdmin, h("span", { class: "lbl" }, "এডমিন")]));
  if (isSelf) body.appendChild(h("p", { class: "small muted" }, "নিজের এডমিন স্ট্যাটাস বা অনুমতি নিজে পরিবর্তন করা যায় না।"));

  const permsWrap = h("div", { style: "display:" + (u.is_admin ? "block" : "none") });
  const { permissions } = await API.get("/api/admin/permissions");
  const permChecks = permissions.map((p) => {
    const cb = h("input", { type: "checkbox", value: p.key });
    cb.checked = currentPerms.includes(p.key);
    cb.disabled = isSelf || !!u.is_root_admin || (!me.isRootAdmin && !myPerms.has(p.key));
    permsWrap.appendChild(h("div", { class: "checkbox-row" }, [cb, h("span", { class: "lbl" }, p.label)]));
    return [cb, p.key];
  });
  body.appendChild(permsWrap);
  isAdmin.onchange = () => (permsWrap.style.display = isAdmin.checked ? "block" : "none");

  const resetBtn = h("button", { class: "btn btn-outline btn-sm" }, [icon("key-round", "small"), " পাসওয়ার্ড রিসেট"]);
  const disableBtn = h("button", { class: "btn btn-outline btn-sm" }, [icon(u.disabled ? "user-check" : "user-x", "small"), u.disabled ? "সক্রিয় করুন" : "নিষ্ক্রিয় করুন"]);
  const deleteBtn = h("button", { class: "btn btn-outline btn-sm", style: "color:var(--primary)" }, [icon("trash-2", "small"), "ডিলিট"]);
  body.appendChild(h("div", { class: "row", style: "flex-wrap:wrap;margin-top:6px" }, [adminLockedForMe ? null : resetBtn, disableBtn, deleteBtn]));

  const saveBtn = h("button", { class: "btn btn-primary" }, [icon("save", "small"), "সংরক্ষণ করুন"]);
  const cancelBtn = h("button", { class: "btn btn-outline" }, [icon("x", "small"), "বাতিল"]);
  openModal({ title: `এডিট: ${u.mobile}`, body, actions: [cancelBtn, saveBtn] });
  cancelBtn.onclick = closeModal;
  refreshIcons();

  saveBtn.onclick = async () => {
    const perms = permChecks.filter(([cb]) => cb.checked).map(([, key]) => key);
    const payload = {
      name: name.value,
      isDonor: isDonorCb.checked, mobile: mobileField.value.trim(), username: usernameField.value.trim(),
    };
    if (!isSelf && !u.is_root_admin) { payload.isAdmin = isAdmin.checked; payload.permissions = perms; }
    if (isDonorCb.checked) { payload.bloodGroup = bloodGroup; payload.eligibilityStatus = eligSelect.value; }
    try {
      await API.put(`/api/admin/users/${u.id}`, payload);
      toast("আপডেট হয়েছে"); closeModal(); onDone();
    } catch (e) { toast(e.message); }
  };
  resetBtn.onclick = () => { closeModal(); renderBulkResetPasswordModal([u.id], onDone); };
  disableBtn.onclick = async () => {
    try { await API.post("/api/admin/users/bulk", { ids: [u.id], action: u.disabled ? "enable" : "disable" }); toast("আপডেট হয়েছে"); closeModal(); onDone(); }
    catch (e) { toast(e.message); }
  };
  deleteBtn.onclick = async () => {
    const sure = await confirmModal("নিশ্চিতভাবে ডিলিট করবেন?", { title: "ইউজার ডিলিট" });
    if (!sure) return;
    try { await API.del(`/api/admin/users/${u.id}`); toast("ডিলিট হয়েছে"); closeModal(); onDone(); }
    catch (e) { toast(e.message); }
  };
}

// -------------------------------------------------------------- TELEGRAM BOTS
ViewsAdmin.telegramBots = async function (view) {
  const content = adminPage(view, "টেলিগ্রাম বটস", "/admin/telegram-bots");

  content.appendChild(h("div", { class: "banner", style: "margin-bottom:12px" },
    "নতুন বট যোগ করার আগে @BotFather দিয়ে ম্যানুয়ালি করে নিন: Privacy Mode বন্ধ (গ্রুপে মেনশন ছাড়াই রিপ্লাইয়ের জন্য) ও Guest Mode চালু (বট গ্রুপে অ্যাড না করেই মেনশন করে ব্যবহারের জন্য)। এই সেটিংস এই প্যানেল থেকে করা যায় না - শুধু টোকেন/ওয়েবহুক/অন-অফ এখান থেকে ম্যানেজ হয়।"
  ));

  const listArea = h("div");

  function openBotForm(existing) {
    const nameF = h("input", { type: "text", placeholder: "বটের নাম" });
    if (existing) nameF.value = existing.name;
    const tokenWrap = passwordField(existing ? "রাখতে চাইলে খালি রাখুন" : "টেলিগ্রাম বট এপিআই কী");
    const tokenF = tokenWrap.querySelector("input");
    const dmF = h("input", { type: "checkbox" }); dmF.checked = existing ? !!existing.enabledDm : true;
    const groupsF = h("input", { type: "checkbox" }); groupsF.checked = existing ? !!existing.enabledGroups : true;

    const body = h("div", { class: "stack" }, [
      h("div", { class: "field" }, [h("label", {}, "বটের নাম"), nameF]),
      h("div", { class: "field" }, [h("label", {}, "টেলিগ্রাম বট এপিআই কী"), tokenWrap]),
      h("div", { class: "row", style: "gap:18px;margin-top:6px" }, [
        h("label", { class: "row", style: "gap:6px;align-items:center" }, [dmF, "পার্সোনাল ডিএম"]),
        h("label", { class: "row", style: "gap:6px;align-items:center" }, [groupsF, "গ্রুপস"]),
      ]),
    ]);

    const saveBtn = h("button", { class: "btn btn-primary" }, [icon("save", "small"), "সংরক্ষণ"]);
    const cancelBtn = h("button", { class: "btn btn-outline" }, [icon("x", "small"), "বাতিল"]);
    openModal({ title: existing ? "বট এডিট" : "নতুন বট", body, actions: [cancelBtn, saveBtn] });
    cancelBtn.onclick = closeModal;
    enterSubmits([nameF, tokenF], saveBtn);
    saveBtn.onclick = async () => {
      saveBtn.disabled = true;
      try {
        const payload = { name: nameF.value, botToken: tokenF.value, enabledDm: dmF.checked, enabledGroups: groupsF.checked };
        if (existing) await API.put(`/api/admin/telegram-bots/${existing.id}`, payload);
        else await API.post("/api/admin/telegram-bots", payload);
        toast(existing ? "আপডেট হয়েছে" : "যোগ হয়েছে");
        closeModal();
        load();
      } catch (e) {
        toast(e.message);
      } finally {
        saveBtn.disabled = false;
      }
    };
  }

  async function load() {
    listArea.innerHTML = "";
    setLoading(listArea);
    const { bots } = await API.get("/api/admin/telegram-bots");
    listArea.innerHTML = "";
    if (!bots.length) { listArea.appendChild(h("p", { class: "muted" }, "কোনো বট যোগ করা হয়নি")); return; }
    bots.forEach((b) => {
      const dmToggle = h("input", { type: "checkbox" }); dmToggle.checked = !!b.enabledDm;
      const groupsToggle = h("input", { type: "checkbox" }); groupsToggle.checked = !!b.enabledGroups;
      const activeToggle = h("input", { type: "checkbox" }); activeToggle.checked = !!b.isActive;
      wireInstantToggle(dmToggle, (body) => API.put(`/api/admin/telegram-bots/${b.id}`, body), "enabledDm");
      wireInstantToggle(groupsToggle, (body) => API.put(`/api/admin/telegram-bots/${b.id}`, body), "enabledGroups");
      wireInstantToggle(activeToggle, (body) => API.put(`/api/admin/telegram-bots/${b.id}`, body), "isActive");

      listArea.appendChild(h("div", { class: "card stack" }, [
        h("div", { class: "row", style: "justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px" }, [
          h("div", {}, [
            h("strong", {}, [b.name, b.isPrimary ? h("span", { class: "badge-primary" }, " · প্রাইমারি") : ""]),
            h("div", { class: "small muted" }, `@${b.botUsername || "?"} · ${b.tokenMasked}`),
          ]),
          h("div", { class: "btn-row" }, [
            h("button", { class: "btn btn-sm btn-outline", title: "এই বটে ইউজাররা একাউন্ট কানেক্ট করবেন ও আপডেট পাবেন। চাপলে ওয়েবহুকও নতুন করে রেজিস্টার হয়।", onclick: async () => {
              try { await API.put(`/api/admin/telegram-bots/${b.id}`, { isPrimary: true }); toast(b.isPrimary ? "ওয়েবহুক আপডেট হয়েছে" : "প্রাইমারি করা হয়েছে"); load(); } catch (e) { toast(e.message); }
            } }, [icon(b.isPrimary ? "refresh-cw" : "star", "small"), b.isPrimary ? "ওয়েবহুক আপডেট" : "প্রাইমারি করুন"]),
            h("button", { class: "btn btn-sm btn-outline", onclick: () => openBotForm(b) }, [icon("pencil", "small"), "এডিট"]),
            h("button", { class: "btn btn-sm btn-danger", onclick: async () => {
              const sure = await confirmModal(`"${b.name}" বটটি ডিলিট করবেন? এটি টেলিগ্রাম থেকেও আনরেজিস্টার হয়ে যাবে।`);
              if (!sure) return;
              try {
                await API.del(`/api/admin/telegram-bots/${b.id}`);
                toast("ডিলিট হয়েছে");
                load();
              } catch (e) {
                toast(e.message);
              }
            } }, [icon("trash-2", "small"), "ডিলিট"]),
          ]),
        ]),
        h("div", { class: "row", style: "gap:18px;flex-wrap:wrap" }, [
          h("label", { class: "row", style: "gap:6px;align-items:center" }, [dmToggle, "পার্সোনাল ডিএম"]),
          h("label", { class: "row", style: "gap:6px;align-items:center" }, [groupsToggle, "গ্রুপস"]),
          h("label", { class: "row", style: "gap:6px;align-items:center" }, [activeToggle, "একটিভ"]),
        ]),
      ]));
    });
  }

  const addBtn = h("button", { class: "btn btn-primary", style: "margin-bottom:12px" }, [icon("plus", "small"), "নতুন বট"]);
  addBtn.onclick = () => openBotForm(null);
  content.appendChild(addBtn);
  content.appendChild(listArea);
  await load();
};

// -------------------------------------------------------------- TELEGRAM LOG
ViewsAdmin.telegramLog = async function (view) {
  const content = adminPage(view, "টেলিগ্রাম লগ", "/admin/telegram-log");

  const listArea = h("div");
  content.appendChild(listArea);
  const pagerArea = h("div", { class: "row", style: "justify-content:center;gap:10px;margin-top:12px" });
  content.appendChild(pagerArea);

  const TIER_LABELS = {
    group_button: "গ্রুপ · বাটন", group_plain_url: "গ্রুপ · লিংক", group_delinked_url: "গ্রুপ · টেক্সট",
    summary_button: "সামারি · বাটন", summary_plain_url: "সামারি · লিংক", summary_delinked_url: "সামারি · টেক্সট",
    zero_donor_links: "শূন্য ডোনার · লিংক", zero_donor_delinked: "শূন্য ডোনার · টেক্সট",
    usage_hint: "ইউজেস হিন্ট", account: "একাউন্ট কমান্ড", none: "কোনো রিপ্লাই না",
  };
  const TRIGGER_LABELS = {
    account: "একাউন্ট", command: "কমান্ড", mention: "মেনশন", freeform: "ফ্রিফর্ম", guest_mention: "গেস্ট মেনশন", reply_fallback: "প্যারেন্ট রিপ্লাই",
  };

  async function load(page = 1) {
    listArea.innerHTML = "";
    setLoading(listArea);
    const { entries, totalPages, total } = await API.get(`/api/admin/telegram-messages?page=${page}`);
    listArea.innerHTML = "";
    if (!entries.length) { listArea.appendChild(h("p", { class: "muted" }, "কোনো লগ পাওয়া যায়নি")); pagerArea.innerHTML = ""; return; }

    entries.forEach((e) => {
      const expandBtn = h("button", { class: "btn btn-sm btn-outline" }, [icon("eye", "small"), "দেখুন"]);
      const deleteBtn = e.outbound_message_id && !e.deleted_at
        ? h("button", { class: "btn btn-sm btn-danger", onclick: async () => {
            const sure = await confirmModal("টেলিগ্রামে পাঠানো এই রিপ্লাইটি ডিলিট করবেন?");
            if (!sure) return;
            try { await API.del(`/api/admin/telegram-messages/${e.id}`); toast("ডিলিট হয়েছে"); load(page); }
            catch (err) { toast(err.message); }
          } }, [icon("trash-2", "small"), "রিপ্লাই মুছুন"])
        : null;

      const row = h("div", { class: "card stack" }, [
        h("div", { class: "row", style: "justify-content:space-between;align-items:flex-start;flex-wrap:wrap;gap:8px" }, [
          h("div", {}, [
            h("div", { class: "small muted" }, bnDateTime(e.created_at)),
            h("div", {}, [
              h("strong", {}, e.bot_name || "(বট ডিলিট করা হয়েছে)"),
              " · ",
              h("span", { class: "small muted" }, e.chat_title || (e.chat_type === "private" ? "ব্যক্তিগত DM" : e.chat_type)),
            ]),
            h("div", { class: "small muted" }, `${e.from_display_name || "?"}${e.from_username ? " (@" + e.from_username + ")" : ""}`),
          ]),
          h("div", { class: "btn-row" }, [expandBtn, deleteBtn].filter(Boolean)),
        ]),
        h("div", { class: "row", style: "gap:8px;flex-wrap:wrap" }, [
          h("span", { class: "badge badge-bg" }, TRIGGER_LABELS[e.trigger_type] || e.trigger_type),
          e.matched_blood_group ? h("span", { class: "badge badge-bg" }, e.matched_blood_group) : null,
          h("span", { class: "badge badge-bg" }, TIER_LABELS[e.reply_tier] || e.reply_tier || "none"),
          e.deleted_at ? h("span", { class: "badge badge-bg", style: "color:var(--primary)" }, "রিপ্লাই ডিলিট করা হয়েছে") : null,
        ].filter(Boolean)),
      ]);

      const detail = h("div", { class: "small", style: "display:none;white-space:pre-wrap;margin-top:8px;padding-top:8px;border-top:1px solid var(--border)" }, [
        h("div", {}, [h("strong", {}, "মেসেজ: "), e.message_text]),
        e.reply_text ? h("div", { style: "margin-top:6px" }, [h("strong", {}, "রিপ্লাই: "), e.reply_text]) : null,
      ].filter(Boolean));
      expandBtn.onclick = () => { detail.style.display = detail.style.display === "none" ? "block" : "none"; };
      row.appendChild(detail);

      listArea.appendChild(row);
    });

    pagerArea.innerHTML = "";
    if (totalPages > 1) {
      const prevBtn = h("button", { class: "btn btn-sm btn-outline", disabled: page <= 1 }, [icon("chevron-left", "small"), "আগের"]);
      const pageLabel = h("span", { class: "small muted" }, `${toBnDigits(page)} / ${toBnDigits(totalPages)} (মোট ${toBnDigits(total)})`);
      const nextBtn = h("button", { class: "btn btn-sm btn-outline", disabled: page >= totalPages }, ["পরের", icon("chevron-right", "small")]);
      prevBtn.onclick = () => load(page - 1);
      nextBtn.onclick = () => load(page + 1);
      pagerArea.appendChild(prevBtn); pagerArea.appendChild(pageLabel); pagerArea.appendChild(nextBtn);
    }
  }
  await load(1);
};

// -------------------------------------------------------------- ACTIVITY LOG
ViewsAdmin.activityLog = async function (view) {
  const content = adminPage(view, "এক্টিভিটি লগ", "/admin/activity-log");

  const toolbar = h("div", { class: "log-toolbar" });
  const whoField = h("input", { type: "text", placeholder: "কে (নাম/মোবাইল)", class: "log-toolbar__who" });
  const catSelect = h("select");
  [["", "সব ক্যাটাগরি"], ["account", "Account"], ["settings", "Settings"], ["call", "Call"], ["donation", "Donation"], ["admin", "Admin"], ["system", "System"]]
    .forEach(([v, l]) => catSelect.appendChild(h("option", { value: v }, l)));
  const dateFromField = h("input", { type: "date", title: "শুরুর তারিখ" });
  const dateToField = h("input", { type: "date", title: "শেষ তারিখ" });
  const filterBtn = h("button", { class: "btn btn-sm btn-outline" }, [icon("filter", "small"), "ফিল্টার"]);
  const refreshBtn = h("button", { class: "btn btn-sm btn-primary" }, [icon("refresh-cw", "small")]);
  const purgeBtn = h("button", { class: "btn btn-sm btn-outline", style: "color:var(--primary)" }, [icon("eraser", "small"), "পার্জ"]);
  const logBtns = h("div", { class: "log-toolbar__btns" }, [filterBtn, refreshBtn, purgeBtn]);
  [whoField, catSelect, dateFromField, dateToField, logBtns].forEach((el) => toolbar.appendChild(el));
  content.appendChild(toolbar);
  enterSubmits(whoField, filterBtn);

  const listArea = h("div");
  content.appendChild(listArea);
  const pagerArea = h("div", { class: "row", style: "justify-content:center;gap:10px;margin-top:12px" });
  content.appendChild(pagerArea);

  let currentPage = 1;

  async function load(page = 1) {
    currentPage = page;
    listArea.innerHTML = "";
    setLoading(listArea);
    const params = { who: whoField.value.trim(), category: catSelect.value, page: String(page) };
    if (dateFromField.value) params.dateFrom = dateFromField.value;
    if (dateToField.value) params.dateTo = dateToField.value;
    const q = new URLSearchParams(params).toString();
    const { entries, totalPages, total, mentions, refs } = await API.get(`/api/admin/activity-log?${q}`);
    listArea.innerHTML = "";
    if (!entries.length) { listArea.appendChild(h("p", { class: "muted" }, "কোনো লগ পাওয়া যায়নি")); pagerArea.innerHTML = ""; return; }

    // A person in the log: opens the "বিস্তারিত" popup for admins who may see it,
    // otherwise goes to their public profile (plain text when they have none).
    const canOpen = canViewDetails();
    const userLink = (uid, label, username) => {
      if (!(canOpen && uid) && !username) return h("span", {}, label);
      return h("a", {
        href: username ? "/" + username : "#",
        ...(username ? { "data-link": "" } : {}),
        onclick: (ev) => { if (canOpen && uid) { ev.preventDefault(); ev.stopPropagation(); openUserDetails(uid); } },
      }, label);
    };
    const actorEl = (e) => (e.actor_user_id || e.actor_username
      ? userLink(e.actor_user_id, e.actor_label || e.actor_username, e.actor_username)
      : h("span", {}, e.actor_label || "সিস্টেম"));
    // {{u:ID}} markers (written by the app) and old-style mobile numbers
    // inside a description both become links to that person.
    const describe = (text) => {
      const out = [];
      let last = 0;
      const t = String(text || "");
      t.replace(/\{\{u:(\d+)\}\}|\b01[3-9]\d{8}\b/g, (m, uid, idx) => {
        let node = null;
        if (uid) {
          const r = refs && refs[uid];
          node = !r ? h("span", {}, "অজানা ইউজার") : r.deleted ? h("span", {}, r.label) : userLink(Number(uid), r.label, r.username);
        } else if (mentions && mentions[m]) {
          node = userLink(mentions[m].id, m, mentions[m].username);
        }
        if (!node) return m;
        if (idx > last) out.push(t.slice(last, idx));
        out.push(node);
        last = idx + m.length;
        return m;
      });
      if (last < t.length) out.push(t.slice(last));
      return out;
    };

    // Desktop: a table. Phones: one card per entry (see .log-table / .log-cards in the CSS).
    const table = h("table", { class: "activity-log-table log-table" });
    table.appendChild(h("thead", {}, h("tr", {}, [
      h("th", {}, "সময়"), h("th", {}, "কে"), h("th", {}, "ক্যাটাগরি"), h("th", {}, "বিবরণ"),
    ])));
    const tbody = h("tbody");
    const cards = h("div", { class: "log-cards" });
    entries.forEach((e) => {
      tbody.appendChild(h("tr", {}, [
        h("td", { class: "small muted" }, bnDateTime(e.created_at)),
        h("td", {}, actorEl(e)),
        h("td", {}, h("span", { class: "badge badge-bg" }, e.category)),
        h("td", {}, describe(e.action_text)),
      ]));
      cards.appendChild(h("div", { class: "log-card" }, [
        h("div", { class: "log-card__top" }, [
          h("span", { class: "badge badge-bg" }, e.category),
          h("span", { class: "small muted" }, bnDateTime(e.created_at)),
        ]),
        h("div", { class: "log-card__who" }, [icon("user", "small"), actorEl(e)]),
        h("div", { class: "log-card__text" }, describe(e.action_text)),
      ]));
    });
    table.appendChild(tbody);
    listArea.appendChild(table);
    listArea.appendChild(cards);
    refreshIcons();

    pagerArea.innerHTML = "";
    if (totalPages > 1) {
      const prevBtn = h("button", { class: "btn btn-sm btn-outline log-pager-btn", disabled: page <= 1 }, [icon("chevron-left", "small"), "আগের"]);
      const pageLabel = h("span", { class: "small muted" }, `${toBnDigits(page)} / ${toBnDigits(totalPages)} (মোট ${toBnDigits(total)})`);
      const nextBtn = h("button", { class: "btn btn-sm btn-outline log-pager-btn", disabled: page >= totalPages }, ["পরের", icon("chevron-right", "small")]);
      prevBtn.onclick = () => load(page - 1);
      nextBtn.onclick = () => load(page + 1);
      pagerArea.appendChild(prevBtn); pagerArea.appendChild(pageLabel); pagerArea.appendChild(nextBtn);
    }
  }

  filterBtn.onclick = () => load(1);
  refreshBtn.onclick = () => load(currentPage);
  purgeBtn.onclick = () => openPurgeModal(load, currentPage);
  await load(1);
};

function openPurgeModal(reload, currentPage) {
  const body = h("div", { class: "stack" });
  const allBtn = h("button", { class: "btn btn-outline", style: "color:var(--primary)" }, [icon("trash-2", "small"), "সম্পূর্ণ লগ ডিলিট করুন"]);
  const orField = h("input", { type: "number", min: "1", placeholder: "যেমন: ৩০" });
  const olderBtn = h("button", { class: "btn btn-outline" }, [icon("trash-2", "small"), "এর চেয়ে পুরনো এন্ট্রি ডিলিট করুন (দিন)"]);
  body.appendChild(h("p", { class: "small muted" }, "এই কাজটি ফিরিয়ে আনা যাবে না।"));
  body.appendChild(allBtn);
  body.appendChild(h("div", { class: "field" }, [h("label", {}, "কতদিনের পুরনো এন্ট্রি ডিলিট করবেন?"), orField]));
  body.appendChild(olderBtn);

  // Auto-purge schedule, shown in the same modal since it's the same
  // concern - lets the admin set-and-forget instead of manually purging.
  body.appendChild(h("hr", {}));
  const autoRow = h("div", { class: "toggle-row" });
  const autoCb = h("input", { type: "checkbox" });
  const autoSw = h("label", { class: "switch" }); autoSw.appendChild(autoCb); autoSw.appendChild(h("span", { class: "track" }));
  autoRow.appendChild(h("div", {}, [h("b", {}, "স্বয়ংক্রিয় পার্জ চালু রাখুন")]));
  autoRow.appendChild(autoSw);
  body.appendChild(autoRow);
  const autoDaysField = h("input", { type: "number", min: "1", placeholder: "৩০" });
  body.appendChild(h("div", { class: "field" }, [h("label", {}, "প্রতি কতদিন পর পুরনো এন্ট্রি স্বয়ংক্রিয়ভাবে ডিলিট হবে?"), autoDaysField]));
  // Toggling this applies instantly (sends the currently-shown day count
  // alongside it, since the endpoint expects both together) - the days
  // field itself still needs the explicit সংরক্ষণ করুন button below since
  // changing a number mid-typing shouldn't fire a save on every keystroke.
  autoCb.onchange = async () => {
    autoCb.disabled = true;
    try {
      const days = parseInt(autoDaysField.value, 10) || 30;
      await API.put("/api/admin/activity-log/auto-purge", { enabled: autoCb.checked, olderThanDays: days });
      toast("সংরক্ষণ করা হয়েছে");
    } catch (e) { autoCb.checked = !autoCb.checked; toast(e.message); }
    finally { autoCb.disabled = false; }
  };
  const saveAutoBtn = h("button", { class: "btn btn-outline btn-sm" }, [icon("save", "small"), "সংরক্ষণ করুন"]);
  body.appendChild(saveAutoBtn);

  API.get("/api/admin/activity-log/auto-purge").then((s) => {
    autoCb.checked = s.enabled;
    autoDaysField.value = s.olderThanDays;
  }).catch(() => {});

  saveAutoBtn.onclick = async () => {
    const days = parseInt(autoDaysField.value, 10);
    if (!Number.isFinite(days) || days < 1) return toast("সঠিক সংখ্যক দিন দিন");
    try {
      await API.put("/api/admin/activity-log/auto-purge", { enabled: autoCb.checked, olderThanDays: days });
      toast("সংরক্ষণ করা হয়েছে");
    } catch (e) { toast(e.message); }
  };

  const cancelBtn = h("button", { class: "btn btn-outline" }, [icon("x", "small"), "বাতিল"]);
  openModal({ title: "এক্টিভিটি লগ পার্জ", body, actions: [cancelBtn] });
  cancelBtn.onclick = closeModal;

  allBtn.onclick = async () => {
    if (!confirm("সম্পূর্ণ এক্টিভিটি লগ ডিলিট করতে চান? এটি ফিরিয়ে আনা যাবে না।")) return;
    try {
      await API.post("/api/admin/activity-log/purge", {});
      toast("লগ পার্জ করা হয়েছে");
      closeModal();
      reload(1);
    } catch (e) { toast(e.message); }
  };
  olderBtn.onclick = async () => {
    const days = parseInt(orField.value, 10);
    if (!Number.isFinite(days) || days < 1) return toast("সঠিক সংখ্যক দিন দিন");
    try {
      await API.post("/api/admin/activity-log/purge", { olderThanDays: days });
      toast("পার্জ সম্পন্ন হয়েছে");
      closeModal();
      reload(currentPage);
    } catch (e) { toast(e.message); }
  };
}

// -------------------------------------------------------------- SMS SETTINGS
ViewsAdmin.smsSettings = async function (view) {
  const content = adminPage(view, "এসএমএস সেটিংস", "/admin/sms");
  const s = await API.get("/api/admin/sms-settings");

  const card = h("div", { class: "card stack" });
  const apiKeyField = h("input", { type: "text" }); apiKeyField.value = s.greensms_api_key || "";
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "GreenSMS API Key (token)"), apiKeyField]));

  const manualOtp = h("input", { type: "text", placeholder: "খালি রাখলে স্বয়ংক্রিয় OTP ব্যবহৃত হবে" }); manualOtp.value = s.manual_otp || "";
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "ম্যানুয়াল OTP (ফিক্সড কোড)"), manualOtp, h("div", { class: "field-hint" }, "সেট করা থাকলে এটিই সব জায়গায় OTP হিসেবে কাজ করবে")]));

  const testModeRow = h("div", { class: "toggle-row" });
  const testModeCb = h("input", { type: "checkbox" }); testModeCb.checked = !!s.otp_test_mode;
  wireInstantToggle(testModeCb, (p) => API.put("/api/admin/sms-settings", p), "otp_test_mode");
  testModeRow.appendChild(h("div", {}, [h("b", {}, "OTP টেস্ট মোড"), h("div", { class: "small muted" }, "এক্টিভ থাকলে ম্যানুয়াল OTP খালি হলে OTP এসএমএস না পাঠিয়ে এক্টিভিটি লগে দেখাবে")]));
  const sw = h("label", { class: "switch" }); sw.appendChild(testModeCb); sw.appendChild(h("span", { class: "track" }));
  testModeRow.appendChild(sw);
  card.appendChild(testModeRow);
  content.appendChild(card);

  // ---- daily SMS limits ----
  const limitCard = h("div", { class: "card stack" });
  limitCard.appendChild(h("h3", {}, "দৈনিক এসএমএস লিমিট"));
  const userLimitField = h("input", { type: "number", min: "0" }); userLimitField.value = s.sms_daily_limit_user_initiated || "3";
  limitCard.appendChild(h("div", { class: "field" }, [h("label", {}, "ইউজার-উদ্যোগী এসএমএস (দৈনিক, প্রতি নাম্বার)"), userLimitField]));
  const systemLimitField = h("input", { type: "number", min: "0" }); systemLimitField.value = s.sms_daily_limit_system || "3";
  limitCard.appendChild(h("div", { class: "field" }, [h("label", {}, "সিস্টেম এসএমএস (দৈনিক, প্রতি নাম্বার)"), systemLimitField]));
  const overLimitMsgField = h("textarea", {}); overLimitMsgField.value = s.sms_over_limit_otp_message || "";
  limitCard.appendChild(h("div", { class: "field" }, [h("label", {}, "লিমিট শেষ হলে OTP পেজে যে মেসেজ দেখানো হবে"), overLimitMsgField]));
  content.appendChild(limitCard);

  // ---- OTP send limits (apply to every number, registered or not) ----
  const otpLimCard = h("div", { class: "card stack" });
  otpLimCard.appendChild(h("h3", {}, "OTP পাঠানোর লিমিট"));
  otpLimCard.appendChild(h("p", { class: "small muted" }, "কেউ যেন বারবার OTP চেয়ে কোনো নাম্বারে এসএমএস পাঠাতে বা এসএমএস ব্যালেন্স শেষ করতে না পারে। রেজিস্টার্ড বা নতুন, সব নাম্বারে প্রযোজ্য।"));
  const otpNum = (key, def) => { const f = h("input", { type: "number", min: "0" }); f.value = s[key] || def; return f; };
  const otpGapField = otpNum("otp_min_gap_seconds", "60");
  const otpNumHourField = otpNum("otp_limit_per_number_hour", "3");
  const otpNumDayField = otpNum("otp_limit_per_number_day", "5");
  const otpIpHourField = otpNum("otp_limit_per_ip_hour", "20");
  const otpGlobalDayField = otpNum("otp_limit_global_day", "300");
  otpLimCard.appendChild(h("div", { class: "field" }, [h("label", {}, "একই নাম্বারে দুইটি OTP এর মাঝে কমপক্ষে (সেকেন্ড)"), otpGapField]));
  // These caps have no "off" value: 0 means no OTP is sent at all, so warn
  // as soon as 0 is typed.
  const zeroBlocksNotice = (field, text) => {
    const note = h("div", { class: "field-error small", style: "display:none" }, text);
    const check = () => { note.style.display = String(field.value).trim() === "0" ? "block" : "none"; };
    field.addEventListener("input", check);
    check();
    return note;
  };
  const perNumberZeroText = "সতর্কতা: ০ দিলে কোনো নাম্বারেই OTP যাবে না, ফলে কেউ রেজিস্টার বা পাসওয়ার্ড রিসেট করতে পারবে না।";
  otpLimCard.appendChild(h("div", { class: "field" }, [h("label", {}, "প্রতি নাম্বারে সর্বোচ্চ OTP (প্রতি ঘণ্টা)"), otpNumHourField, zeroBlocksNotice(otpNumHourField, perNumberZeroText)]));
  otpLimCard.appendChild(h("div", { class: "field" }, [h("label", {}, "প্রতি নাম্বারে সর্বোচ্চ OTP (২৪ ঘণ্টায়)"), otpNumDayField, zeroBlocksNotice(otpNumDayField, perNumberZeroText)]));
  otpLimCard.appendChild(h("div", { class: "field" }, [h("label", {}, "একই ইন্টারনেট সংযোগ (IP) থেকে নতুন নাম্বারে সর্বোচ্চ OTP (প্রতি ঘণ্টা)"), otpIpHourField,
    h("div", { class: "field-hint" }, "শুধু রেজিস্ট্রেশন ও নাম্বার পরিবর্তনের OTP গোনা হয় (পাসওয়ার্ড রিসেট নয়)। মোবাইল ডাটায় অনেকে একই IP ব্যবহার করেন, তাই খুব কম রাখবেন না। ০ দিলে IP লিমিট বন্ধ।")]));
  otpLimCard.appendChild(h("div", { class: "field" }, [h("label", {}, "পুরো সাইটে সর্বোচ্চ OTP (২৪ ঘণ্টায়)"), otpGlobalDayField, h("div", { class: "field-hint" }, "এটি পূর্ণ হলে এক্টিভিটি লগে সতর্কতা দেখাবে এবং ২৪ ঘণ্টা পর্যন্ত নতুন OTP যাবে না।"), zeroBlocksNotice(otpGlobalDayField, "সতর্কতা: ০ দিলে পুরো সাইটে কোনো OTP যাবে না।")]));
  content.appendChild(otpLimCard);

  // ---- reminders to OFF donors ----
  const remCard = h("div", { class: "card stack" });
  remCard.appendChild(h("h3", {}, "OFF ডোনারদের রিমাইন্ডার"));
  remCard.appendChild(h("p", { class: "small muted" }, "যে ডোনার নিজে OFF রেখেছেন (অথবা নতুন যোগ হয়ে এখনো ON করেননি), তাদের ON করার জন্য মনে করিয়ে দেওয়া হয়। শেষ রক্তদানের পর নির্ধারিত সময় (সাইট সেটিংসের এলিজিবিলিটি সময়) পার হলে তবেই রিমাইন্ডার যায়।"));
  const remDelay = h("input", { type: "number", min: "0" }); remDelay.value = s.eligibility_reopen_delay_days || "15";
  remCard.appendChild(h("div", { class: "field" }, [h("label", {}, "OFF করার কত দিন পর প্রথম রিমাইন্ডার"), remDelay]));
  const remRepeat = h("input", { type: "number", min: "0" }); remRepeat.value = s.eligibility_reopen_repeat_days || "15";
  remCard.appendChild(h("div", { class: "field" }, [h("label", {}, "এরপর কত দিন পর পর আবার"), remRepeat]));
  const remMax = h("input", { type: "number", min: "0" }); remMax.value = s.eligibility_reminder_max || "3";
  remCard.appendChild(h("div", { class: "field" }, [h("label", {}, "সর্বোচ্চ কতবার রিমাইন্ডার"), remMax, h("div", { class: "field-hint" }, "একটানা OFF থাকার সময়ে এতবার যাওয়ার পর আর যাবে না। ডোনার ON করলে বা নতুন করে OFF করলে গোনা আবার ০ থেকে শুরু হয়। ০ দিলে রিমাইন্ডার বন্ধ।")]));
  const remBatch = h("input", { type: "number", min: "1", max: "30" }); remBatch.value = s.sms_batch_per_run || "4";
  remCard.appendChild(h("div", { class: "field" }, [h("label", {}, "প্রতি ৫ মিনিটে সর্বোচ্চ কতজনকে এই ধরনের এসএমএস"), remBatch, h("div", { class: "field-hint" }, "Cloudflare ফ্রি প্ল্যানের সীমার জন্য ছোট রাখা ভালো (ডিফল্ট ৪)। বেশি জমে গেলে পরের রানগুলোতে ধীরে ধীরে চলে যাবে।")]));
  content.appendChild(remCard);

  // ---- "still ON" reminders ----
  const stillCard = h("div", { class: "card stack" });
  stillCard.appendChild(h("h3", {}, "ON ডোনারদের \"এখনো ON আছেন\" রিমাইন্ডার"));
  stillCard.appendChild(h("p", { class: "small muted" }, "যে ডোনার অনেকদিন ধরে একটানা ON আছেন, তাঁকে মনে করিয়ে দেওয়া হয় যে প্রস্তুত না থাকলে OFF করে দিতে পারেন। এই সুবিধা চালু করলে সবার জন্য গোনা তখন থেকেই শুরু হয়, তাই একসাথে অনেকজনকে এসএমএস যায় না।"));
  const stillGap = h("input", { type: "number", min: "1" }); stillGap.value = s.still_on_reminder_gap_days || "30";
  stillCard.appendChild(h("div", { class: "field" }, [h("label", {}, "কত দিন পর পর রিমাইন্ডার"), stillGap]));
  const stillMax = h("input", { type: "number", min: "0" }); stillMax.value = s.still_on_reminder_max || "5";
  stillCard.appendChild(h("div", { class: "field" }, [h("label", {}, "সর্বোচ্চ কতবার রিমাইন্ডার"), stillMax, h("div", { class: "field-hint" }, "একটানা ON থাকার সময়ে এতবার যাওয়ার পর আর যাবে না। ডোনার OFF করলে বা এভেইলেবিলিটি বদলালে গোনা আবার ০ থেকে শুরু হয়। ০ দিলে রিমাইন্ডার বন্ধ।")]));
  content.appendChild(stillCard);

  // ---- stop-SMS notice ----
  const stopCard = h("div", { class: "card stack" });
  stopCard.appendChild(h("h3", {}, "এসএমএস বন্ধের নোটিশ"));
  stopCard.appendChild(h("p", { class: "small muted" }, "প্রতিটি ইউজার কতগুলো এসএমএস পেয়েছেন তা গোনা হয় (OTP বাদে)। এই সংখ্যায় পৌঁছালে তাদের একটি আলাদা এসএমএসে সকল এসএমএস বন্ধ করার লিংক পাঠানো হয়। এরপর আবার একই সংখ্যক এসএমএস গেলে (যেমন ২০, ৪০, ৬০) আবার যায়। নোটিশটি নিজে গোনায় ধরা হয় না। ০ দিলে নোটিশ বন্ধ।"));
  const stopThreshold = h("input", { type: "number", min: "0" }); stopThreshold.value = s.sms_stop_notice_threshold || "20";
  stopCard.appendChild(h("div", { class: "field" }, [h("label", {}, "কতগুলো এসএমএসের পর নোটিশ যাবে"), stopThreshold]));
  content.appendChild(stopCard);

  // ---- per-type on/off toggles ----
  const toggleCard = h("div", { class: "card stack" });
  toggleCard.appendChild(h("h3", {}, "কোন এসএমএস পাঠানো হবে"));
  const TOGGLE_TYPES = [
    ["sms_enabled_account_created_self", "একাউন্ট তৈরি (নিজে)"],
    ["sms_enabled_account_created_import", "একাউন্ট তৈরি (এডমিন কর্তৃক ইম্পোর্ট)"],
    ["sms_enabled_otp", "OTP"],
    ["sms_enabled_password_reset", "এডমিন কর্তৃক পাসওয়ার্ড রিসেট"],
    ["sms_enabled_eligibility_change_by_call", "কলের কারণে এলিজিবিলিটি পরিবর্তন"],
    ["sms_enabled_donation_reminder", "৪৮ ঘন্টা পর রক্তদান রিমাইন্ডার"],
    ["sms_enabled_eligibility_reopened", "ON করার রিমাইন্ডার (স্থগিত শেষ হয়ে ON হলে, অথবা OFF ডোনারকে)"],
    ["sms_enabled_eligibility_unknown_date", "রক্তদানের তারিখ জানা নেই এমন OFF ডোনারকে রিমাইন্ডার (ডিফল্ট বন্ধ)"],
    ["sms_enabled_still_on_reminder", "অনেকদিন ধরে ON থাকা ডোনারকে \"এখনো ON আছেন\" রিমাইন্ডার"],
    ["sms_enabled_stop_notice", "সকল এসএমএস বন্ধ করার লিংক সহ নোটিশ (নির্দিষ্ট সংখ্যক এসএমএসের পর)"],
    ["sms_enabled_promotional", "প্রোমোশনাল এসএমএস (বাল্ক এসএমএস পাঠানো ও ইউজারের প্রেফারেন্সে দেখানো)"],
  ];
  const toggleChecks = {};
  TOGGLE_TYPES.forEach(([key, label]) => {
    const row = h("div", { class: "toggle-row" });
    const cb = h("input", { type: "checkbox" }); cb.checked = s[key] !== false;
    toggleChecks[key] = cb;
    wireInstantToggle(cb, (p) => API.put("/api/admin/sms-settings", p), key);
    const tsw = h("label", { class: "switch" }); tsw.appendChild(cb); tsw.appendChild(h("span", { class: "track" }));
    row.appendChild(h("div", {}, label));
    row.appendChild(tsw);
    toggleCard.appendChild(row);
  });
  content.appendChild(toggleCard);

  // ---- variables (the same set works in EVERY template below) ----
  // Keep in sync with SMS_VARIABLES / buildSmsVars in src/lib/sms.js.
  const SMS_VARIABLES = [
    ["siteTitle", "সাইটের নাম। সবসময় মান থাকে।"],
    ["state", "ডোনারের বর্তমান ডোনেশন status: ON অথবা OFF। যিনি ডোনার নন তাঁর জন্য ফাঁকা।"],
    ["toggle", "state-এর উল্টো: state ON হলে OFF, OFF হলে ON। যেমন \"ডোনেশন status: {state}। {toggle} করতে ভিজিট-…\""],
    ["otp", "OTP কোড। শুধু OTP মেসেজে মান থাকে, অন্য মেসেজে ফাঁকা।"],
    ["password", "নতুন পাসওয়ার্ড। শুধু একাউন্ট তৈরি (ইম্পোর্ট) আর পাসওয়ার্ড রিসেট মেসেজে মান থাকে, অন্যগুলোতে ফাঁকা।"],
    ["status", "কলের ষ্ট্যাটাস (যেমন \"রক্ত দিতে পারবেন\")। শুধু কলের কারণে এলিজিবিলিটি পরিবর্তন মেসেজে মান থাকে, অন্যগুলোতে ফাঁকা।"],
  ];
  const varsCard = h("div", { class: "card stack" });
  varsCard.appendChild(h("h3", {}, "এসএমএসে ব্যবহারযোগ্য ভ্যারিয়েবল"));
  varsCard.appendChild(h("p", { class: "small muted" }, "নিচের যেকোনো মেসেজে যেকোনো ভ্যারিয়েবল লেখা যায়। যে মেসেজে ভ্যারিয়েবলটির মান নেই, সেখানে সেটা ফাঁকা হয়ে যায় (কখনো {…} সহ দেখায় না)। বানান ভুল করলে (যেমন {stat}) সেটা হুবহু {stat} হয়েই যাবে, তাই টেস্ট এসএমএস পাঠিয়ে দেখে নিন।"));
  SMS_VARIABLES.forEach(([name, desc]) => {
    varsCard.appendChild(h("div", { class: "small" }, [h("b", {}, "{" + name + "}"), " - " + desc]));
  });
  content.appendChild(varsCard);

  // ---- templates ----
  const templatesCard = h("div", { class: "card stack" });
  const templates = [
    ["sms_account_created_self", "একাউন্ট তৈরি (নিজে)"],
    ["sms_account_created_import", "একাউন্ট তৈরি (ইম্পোর্ট করা)"],
    ["sms_otp", "OTP মেসেজ"],
    ["sms_password_reset_by_admin", "এডমিন কর্তৃক পাসওয়ার্ড রিসেট"],
    ["sms_eligibility_change_by_call", "কলের কারণে এলিজিবিলিটি পরিবর্তন"],
    ["sms_donation_reminder", "৪৮ ঘন্টা পর রক্তদান রিমাইন্ডার"],
    ["sms_eligibility_reopened", "ON করার রিমাইন্ডার (স্থগিত শেষ হয়ে ON হলে, এবং শেষ তারিখ জানা OFF ডোনারদের রিমাইন্ডার)"],
    ["sms_eligibility_unknown_date", "রক্তদানের তারিখ জানা নেই এমন OFF ডোনারদের রিমাইন্ডার"],
    ["sms_still_on_reminder", "অনেকদিন ধরে ON থাকা ডোনারদের \"এখনো ON আছেন\" রিমাইন্ডার"],
    ["sms_stop_notice", "সকল এসএমএস বন্ধ করার নোটিশ (লিংক সহ)"],
    ["sms_mobile_changed", "মোবাইল নাম্বার পরিবর্তনের নোটিশ (পুরনো নাম্বারে যায়, বন্ধ করা যায় না)"],
  ];
  const varsHint = "ভ্যারিয়েবল (সব মেসেজে ব্যবহার করা যায়): " + SMS_VARIABLES.map(([name]) => "{" + name + "}").join(", ");
  const fields = {};
  templates.forEach(([key, label]) => {
    const f = h("textarea", {}); f.value = s[key] || "";
    fields[key] = f;
    templatesCard.appendChild(h("div", { class: "field" }, [h("label", {}, label), f, h("div", { class: "field-hint" }, varsHint)]));
  });
  content.appendChild(templatesCard);

  const saveBtn = h("button", { class: "btn btn-primary" }, [icon("save", "small"), "সংরক্ষণ করুন"]);
  content.appendChild(saveBtn);

  saveBtn.onclick = async () => {
    const payload = {
      greensms_api_key: apiKeyField.value, manual_otp: manualOtp.value, otp_test_mode: testModeCb.checked,
      sms_daily_limit_user_initiated: userLimitField.value, sms_daily_limit_system: systemLimitField.value,
      sms_over_limit_otp_message: overLimitMsgField.value,
      otp_min_gap_seconds: otpGapField.value, otp_limit_per_number_hour: otpNumHourField.value, otp_limit_per_number_day: otpNumDayField.value,
      otp_limit_per_ip_hour: otpIpHourField.value, otp_limit_global_day: otpGlobalDayField.value,
      eligibility_reopen_delay_days: remDelay.value, eligibility_reopen_repeat_days: remRepeat.value,
      eligibility_reminder_max: remMax.value, sms_batch_per_run: remBatch.value,
      still_on_reminder_gap_days: stillGap.value, still_on_reminder_max: stillMax.value,
      sms_stop_notice_threshold: stopThreshold.value,
    };
    Object.entries(fields).forEach(([k, f]) => (payload[k] = f.value));
    Object.entries(toggleChecks).forEach(([k, cb]) => (payload[k] = cb.checked));
    try { await API.put("/api/admin/sms-settings", payload); toast("সংরক্ষণ করা হয়েছে"); }
    catch (e) { toast(e.message); }
  };

  // ---- SMS tester ----
  const testCard = h("div", { class: "card stack" });
  testCard.appendChild(h("h3", {}, "টেস্ট এসএমএস পাঠান"));
  const testMobile = h("input", { type: "tel", maxlength: "11", placeholder: "01XXXXXXXXX" });
  const testTemplate = h("select");
  templates.forEach(([key, label]) => testTemplate.appendChild(h("option", { value: key }, label)));
  testCard.appendChild(h("div", { class: "field" }, [h("label", {}, "মোবাইল নাম্বার"), testMobile]));
  testCard.appendChild(h("div", { class: "field" }, [h("label", {}, "টেমপ্লেট নির্বাচন করুন"), testTemplate]));
  const testResult = h("div", { class: "field-hint" });
  const testBtn = h("button", { class: "btn btn-accent" }, [icon("send", "small"), " টেস্ট পাঠান"]);
  testCard.appendChild(testBtn);
  testCard.appendChild(testResult);
  content.appendChild(testCard);
  enterSubmits(testMobile, testBtn);

  testBtn.onclick = async () => {
    testResult.textContent = "পাঠানো হচ্ছে…";
    testBtn.disabled = true;
    try {
      const res = await API.post("/api/admin/sms-settings/test", { mobile: testMobile.value.trim(), templateKey: testTemplate.value });
      testResult.className = "field-hint";
      testResult.textContent = `পাঠানো হয়েছে: "${res.message}"` + (res.gatewayResponse ? ` — গেটওয়ে রেসপন্স: ${res.gatewayResponse}` : "");
      toast("টেস্ট এসএমএস পাঠানো হয়েছে");
    } catch (e) {
      testResult.className = "field-error";
      testResult.textContent = e.message;
    } finally { testBtn.disabled = false; }
  };
};

// ---------------------------------------------------------------- SITE APIS
// Only actual third-party credentials live here now - /seek system tuning
// (call limits, lock time, OTP-for-number-change) moved to Site Settings.
ViewsAdmin.smsAnalytics = async function (view) {
  const content = adminPage(view, "এসএমএস এনালিটিক্স", "/admin/sms-analytics");
  const d = await API.get("/api/admin/sms-analytics");

  const TYPE_LABELS = {
    otp: "OTP", account_created_self: "একাউন্ট তৈরি (নিজে)", account_created_import: "একাউন্ট তৈরি (ইম্পোর্ট)", password_reset: "পাসওয়ার্ড রিসেট",
    eligibility_change_by_call: "কলের কারণে এলিজিবিলিটি পরিবর্তন", donation_reminder: "রক্তদান রিমাইন্ডার", eligibility_reopened: "ON করার রিমাইন্ডার",
    eligibility_unknown_date: "তারিখ আপডেট রিমাইন্ডার", still_on_reminder: "এখনো ON আছেন রিমাইন্ডার", stop_notice: "এসএমএস বন্ধের নোটিশ",
    promotional: "প্রোমোশনাল (বাল্ক)", mobile_changed: "মোবাইল পরিবর্তনের নোটিশ", other: "অন্যান্য",
  };
  // day -> { sent, failed, types: { type: sent } } from the daily counters
  const days = {};
  const typeTotals = {};
  d.counters.forEach((r) => {
    const day = (days[r.day] = days[r.day] || { sent: 0, failed: 0 });
    if (r.key === "sms_sent") day.sent += r.count;
    else if (r.key === "sms_failed") day.failed += r.count;
    else if (r.key.startsWith("sms_sent:")) {
      const t = r.key.slice(9);
      const tt = (typeTotals[t] = typeTotals[t] || { d1: 0, d7: 0, d30: 0 });
      const age = Math.floor((Date.now() - new Date(r.day + "T00:00:00Z").getTime()) / 86400000);
      tt.d30 += r.count; if (age < 7) tt.d7 += r.count; if (age < 1) tt.d1 += r.count;
    }
  });
  const dayKey = (offset) => new Date(Date.now() - offset * 86400000).toISOString().slice(0, 10);
  const sumDays = (n, f) => { let t = 0; for (let i = 0; i < n; i++) t += (days[dayKey(i)] || { sent: 0, failed: 0 })[f]; return t; };

  // ---- summary
  const sumCard = h("div", { class: "card stack" });
  sumCard.appendChild(h("h3", {}, "মোট এসএমএস"));
  const grid = h("div", { class: "stat-grid" });
  [["আজ", 1], ["গত ৭ দিন", 7], ["গত ৩০ দিন", 30]].forEach(([label, n]) => {
    const failed = sumDays(n, "failed");
    grid.appendChild(h("div", { class: "stat-card" }, [h("div", { class: "num" }, toBnDigits(sumDays(n, "sent"))), h("div", { class: "label" }, label + (failed ? ` (ব্যর্থ ${toBnDigits(failed)})` : ""))]));
  });
  grid.appendChild(h("div", { class: "stat-card" }, [h("div", { class: "num" }, toBnDigits(d.total)), h("div", { class: "label" }, "সর্বকালের মোট")]));
  sumCard.appendChild(grid);
  sumCard.appendChild(h("p", { class: "small muted", style: "margin:0" }, "আজ, ৭ ও ৩০ দিনের হিসাব শুরু হয়েছে এই সুবিধা চালুর দিন থেকে। সর্বকালের মোটে আগের এসএমএসের আনুমানিক হিসাবও ধরা আছে।"));
  content.appendChild(sumCard);

  // ---- last 30 days bars
  const trendCard = h("div", { class: "card stack" });
  trendCard.appendChild(h("h3", {}, "গত ৩০ দিনের এসএমএস"));
  const list = [];
  for (let i = 29; i >= 0; i--) list.push([dayKey(i), (days[dayKey(i)] || { sent: 0 }).sent]);
  const max = Math.max(1, ...list.map((x) => x[1]));
  const bars = h("div", { style: "display:flex;align-items:flex-end;gap:2px;height:90px" });
  list.forEach(([day, n]) => bars.appendChild(h("div", { title: `${bnDate(day)}: ${toBnDigits(n)} টি`, style: `flex:1;background:var(--primary);border-radius:2px 2px 0 0;opacity:${n ? 1 : 0.15};height:${Math.max(3, Math.round((n / max) * 90))}px` })));
  trendCard.appendChild(bars);
  trendCard.appendChild(h("div", { class: "small muted" }, `সর্বোচ্চ এক দিনে: ${toBnDigits(max === 1 && !list.some((x) => x[1]) ? 0 : max)} টি`));
  content.appendChild(trendCard);

  // ---- by type
  const typeCard = h("div", { class: "card stack" });
  typeCard.appendChild(h("h3", {}, "ধরন অনুযায়ী"));
  const types = Object.entries(typeTotals).sort((a, b) => b[1].d30 - a[1].d30);
  if (!types.length) typeCard.appendChild(h("p", { class: "muted" }, "এখনো কোনো রেকর্ড নেই"));
  else {
    typeCard.appendChild(h("div", { class: "list-item" }, [h("b", {}, "ধরন"), h("span", { class: "muted" }, "আজ / ৭ দিন / ৩০ দিন")]));
    types.forEach(([t, v]) => typeCard.appendChild(h("div", { class: "list-item" }, [h("span", {}, TYPE_LABELS[t] || t), h("span", { class: "muted" }, `${toBnDigits(v.d1)} / ${toBnDigits(v.d7)} / ${toBnDigits(v.d30)}`)])));
  }
  content.appendChild(typeCard);

  // ---- top receivers
  const topCard = h("div", { class: "card stack" });
  topCard.appendChild(h("h3", {}, "সবচেয়ে বেশি এসএমএস পেয়েছেন (সর্বকালে)"));
  if (!d.top.length) topCard.appendChild(h("p", { class: "muted" }, "এখনো কোনো রেকর্ড নেই"));
  d.top.forEach((u, i) => {
    const link = h("a", { href: "#", onclick: (e) => { e.preventDefault(); openUserDetails(u.id); } }, u.name || u.mobile);
    topCard.appendChild(h("div", { class: "list-item" }, [h("span", {}, [`${toBnDigits(i + 1)}. `, link, ` (${u.mobile})`]), h("span", { class: "muted" }, `${toBnDigits(u.sms_total_sent)} টি`)]));
  });
  content.appendChild(topCard);

  // ---- opt-outs
  const optCard = h("div", { class: "card stack" });
  optCard.appendChild(h("h3", {}, "এসএমএস বন্ধ রেখেছেন"));
  optCard.appendChild(h("div", { class: "list-item" }, [h("span", {}, "সকল এসএমএস বন্ধ"), h("span", { class: "muted" }, `${toBnDigits(d.optedOutAll)} জন`)]));
  optCard.appendChild(h("div", { class: "list-item" }, [h("span", {}, "শুধু প্রোমোশনাল বন্ধ"), h("span", { class: "muted" }, `${toBnDigits(d.promoOff)} জন`)]));
  content.appendChild(optCard);
};

// ------------------------------------------------------------- BULK SMS
// Pick people with filters, see how many are selected, send one promotional
// message. Sending is done here in chunks of 90 (one gateway call each) so a
// big list never hits a single request's limits.
ViewsAdmin.bulkSms = async function (view) {
  const content = adminPage(view, "বাল্ক এসএমএস", "/admin/bulk-sms");
  const CHUNK = 90;
  const filters = { role: "all", bloodGroups: [], eligibility: [], locationId: "", onDays: "", onMode: "atleast" };
  const sel = { mode: "all", excluded: new Set(), included: new Set() };   // all = everyone matching minus excluded; ids = only the ones ticked
  let info = { total: 0, optedOut: 0, sendable: 0, users: [], hasMore: false, promotionalEnabled: true };
  let offset = 0;

  // ---- filters
  const fCard = h("div", { class: "card stack" });
  fCard.appendChild(h("h3", {}, "কাদের পাঠাবেন"));
  fCard.appendChild(h("p", { class: "small muted" }, "যে ইউজার প্রোমোশনাল SMS (বা সকল SMS) বন্ধ রেখেছেন, তাদের কখনো পাঠানো হয় না। তাই তালিকায় শুধু প্রোমোশনাল SMS চালু আছে এমন ইউজার দেখায়।"));
  const select = (label, key, options) => {
    const el = h("select", {}, options.map(([v, t]) => h("option", { value: v }, t)));
    el.value = filters[key];
    el.onchange = () => { filters[key] = el.value; reload(); };
    fCard.appendChild(h("div", { class: "field" }, [h("label", {}, label), el]));
    return el;
  };
  select("ইউজারের ধরন", "role", [["all", "সবাই"], ["donor", "শুধু ডোনার"], ["nondonor", "ডোনার নন (রোগী/অনুরোধকারী)"]]);
  const multi = (label, key, options, cols) => {
    const grid = h("div", { class: "choice-grid", style: `grid-template-columns:repeat(${cols},1fr)` });
    options.forEach(([v, t]) => {
      const b = h("button", { type: "button" }, t);
      b.onclick = () => {
        const i = filters[key].indexOf(v);
        if (i >= 0) filters[key].splice(i, 1); else filters[key].push(v);
        b.classList.toggle("selected", i < 0);
        reload();
      };
      grid.appendChild(b);
    });
    fCard.appendChild(h("div", { class: "field" }, [h("label", {}, label), grid, h("div", { class: "field-hint" }, "কিছু নির্বাচন না করলে সব")]));
  };
  multi("রক্তের গ্রুপ", "bloodGroups", ["A+", "A-", "B+", "B-", "O+", "O-", "AB+", "AB-"].map((g) => [g, g]), 4);
  multi("এলিজিবিলিটি (ডোনারদের)", "eligibility", [["on", "ON"], ["snoozed", "সাময়িক বন্ধ"], ["off", "OFF"]], 3);
  // Shown only while "ON" is ticked above.
  const onDaysInput = h("input", { type: "number", min: "1", max: "3650", placeholder: "যেমন ৩০", style: "max-width:110px" });
  const onModeSel = h("select", {}, [h("option", { value: "atleast" }, "কমপক্ষে এত দিন ধরে ON আছেন"), h("option", { value: "within" }, "গত এত দিনের মধ্যে ON হয়েছেন")]);
  onDaysInput.oninput = () => { filters.onDays = onDaysInput.value; clearTimeout(onDaysInput._t); onDaysInput._t = setTimeout(reload, 400); };
  onModeSel.onchange = () => { filters.onMode = onModeSel.value; if (filters.onDays) reload(); };
  const onRow = h("div", { class: "field", style: "display:none" }, [
    h("label", {}, "ON থাকার সময়"),
    h("div", { class: "row", style: "gap:8px;flex-wrap:wrap;align-items:center" }, [onModeSel, onDaysInput, h("span", {}, "দিন")]),
    h("div", { class: "field-hint" }, "ফাঁকা রাখলে সময় ধরা হবে না। শুধু এই সুবিধা চালুর পর থেকে ON থাকার সময় গোনা হয়েছে।"),
  ]);
  fCard.appendChild(onRow);
  const syncOnRow = () => { onRow.style.display = filters.eligibility.includes("on") ? "" : "none"; };
  fCard.querySelectorAll(".choice-grid").forEach((g) => { if (g.textContent.includes("সাময়িক বন্ধ")) g.addEventListener("click", syncOnRow); });
  const locSelect = h("select", {}, [h("option", { value: "" }, "সব এলাকা")]);
  locSelect.onchange = () => { filters.locationId = locSelect.value; reload(); };
  fCard.appendChild(h("div", { class: "field" }, [h("label", {}, "এলাকা (এর অধীনের এলাকাসহ)"), locSelect]));
  content.appendChild(fCard);
  API.get("/api/locations").then(({ locations }) => {
    locations.filter((l) => !l.parent_id).forEach((p) => {
      locSelect.appendChild(h("option", { value: p.id }, p.name));
      locations.filter((c) => c.parent_id === p.id).forEach((c) => locSelect.appendChild(h("option", { value: c.id }, "   - " + c.name)));
    });
  }).catch(() => {});

  // ---- selected count + list
  const sCard = h("div", { class: "card stack" });
  const countBig = h("div", { class: "bulk-count" });
  const countNote = h("div", { class: "small muted" });
  const toolbar = h("div", { class: "row" });
  const allBtn = h("button", { type: "button", class: "btn btn-outline btn-sm" }, [icon("check-check", "small"), "সবাইকে নির্বাচন"]);
  const noneBtn = h("button", { type: "button", class: "btn btn-outline btn-sm" }, [icon("x", "small"), "কাউকে নয়"]);
  toolbar.appendChild(allBtn); toolbar.appendChild(noneBtn);
  const listBox = h("div", { class: "bulk-list" });
  const moreBtn = h("button", { type: "button", class: "btn btn-outline btn-sm" }, [icon("chevrons-down", "small"), "আরও দেখুন"]);
  sCard.appendChild(countBig); sCard.appendChild(countNote); sCard.appendChild(toolbar); sCard.appendChild(listBox); sCard.appendChild(moreBtn);
  content.appendChild(sCard);

  const selectedCount = () => (sel.mode === "all" ? info.sendable - sel.excluded.size : sel.included.size);
  const isChecked = (u) => !u.optedOut && (sel.mode === "all" ? !sel.excluded.has(u.id) : sel.included.has(u.id));
  const refreshCount = () => {
    countBig.textContent = `নির্বাচিত: ${toBnDigits(selectedCount())} জন`;
    countNote.textContent = `ফিল্টারে মিলেছে ${toBnDigits(info.total)} জন` + (info.optedOut ? `, তাঁদের মধ্যে ${toBnDigits(info.optedOut)} জন প্রোমোশনাল SMS বন্ধ রেখেছেন (তাঁদের বাদ দেওয়া হয়েছে)` : "");
    sendBtn.disabled = busy || selectedCount() <= 0 || !msgBox.value.trim() || !info.promotionalEnabled;
  };
  const addRows = (users) => users.forEach((u) => {
    const cb = h("input", { type: "checkbox" }); cb.checked = isChecked(u); cb.disabled = u.optedOut;
    cb.onchange = () => {
      if (sel.mode === "all") { if (cb.checked) sel.excluded.delete(u.id); else sel.excluded.add(u.id); }
      else if (cb.checked) sel.included.add(u.id); else sel.included.delete(u.id);
      refreshCount();
    };
    const elig = u.eligibility ? { on: "ON", snoozed: "সাময়িক বন্ধ", off: "OFF" }[u.eligibility] : "ডোনার নন";
    listBox.appendChild(h("label", { class: "bulk-row" + (u.optedOut ? " bulk-row--off" : "") }, [
      cb,
      h("span", { class: "bulk-row__main" }, [h("b", {}, u.name || "নাম নেই"), h("span", { class: "small muted" }, `${u.mobileMasked}${u.bloodGroup ? " · " + u.bloodGroup : ""} · ${elig}${u.optedOut ? " · SMS বন্ধ রেখেছেন" : ""}`)]),
    ]));
  });
  const reload = async () => {
    offset = 0; sel.mode = "all"; sel.excluded = new Set(); sel.included = new Set();
    try {
      info = await API.post("/api/admin/bulk-sms/preview", { filters, offset: 0 });
    } catch (e) { toast(e.message); return; }
    listBox.innerHTML = ""; addRows(info.users);
    moreBtn.style.display = info.hasMore ? "" : "none";
    promoWarn.style.display = info.promotionalEnabled ? "none" : "";
    refreshCount();
  };
  moreBtn.onclick = async () => {
    offset += 50;
    try { const r = await API.post("/api/admin/bulk-sms/preview", { filters, offset }); addRows(r.users); moreBtn.style.display = r.hasMore ? "" : "none"; } catch (e) { toast(e.message); }
  };
  allBtn.onclick = () => { sel.mode = "all"; sel.excluded = new Set(); listBox.innerHTML = ""; addRows(info.users); refreshCount(); };
  noneBtn.onclick = () => { sel.mode = "ids"; sel.included = new Set(); [...listBox.querySelectorAll("input")].forEach((c) => (c.checked = false)); refreshCount(); };

  // ---- message + send
  const mCard = h("div", { class: "card stack" });
  mCard.appendChild(h("h3", {}, "মেসেজ"));
  const promoWarn = h("div", { class: "banner banner-error", style: "display:none" }, "প্রোমোশনাল এসএমএস এসএমএস সেটিংসে বন্ধ করা আছে, তাই পাঠানো যাবে না।");
  mCard.appendChild(promoWarn);
  const msgBox = h("textarea", { rows: "5", maxlength: "600", placeholder: "এখানে মেসেজ লিখুন" });
  const msgInfo = h("div", { class: "field-hint" });
  mCard.appendChild(h("div", { class: "field" }, [msgBox, msgInfo, h("div", { class: "field-hint" }, "{siteTitle} লিখলে সাইটের নাম বসে যাবে। সবার কাছে একই মেসেজ যাবে।")]));
  const updMsgInfo = () => {
    const n = msgBox.value.length;
    const unicode = /[^\x00-\x7F]/.test(msgBox.value);
    const per = unicode ? 70 : 160;
    msgInfo.textContent = `${toBnDigits(n)} অক্ষর, প্রায় ${toBnDigits(Math.max(1, Math.ceil(n / per)))}টি SMS (প্রতিজনের জন্য)`;
  };
  msgBox.oninput = () => { updMsgInfo(); refreshCount(); };
  updMsgInfo();
  const sendBtn = h("button", { class: "btn btn-primary" }, [icon("send", "small"), " SMS পাঠান"]);
  const stopBtn = h("button", { class: "btn btn-outline", style: "display:none" }, [icon("x", "small"), "বন্ধ করুন"]);
  const progress = h("div", { class: "small" });
  const result = h("div", { class: "stack" });
  mCard.appendChild(sendBtn); mCard.appendChild(stopBtn); mCard.appendChild(progress); mCard.appendChild(result);
  content.appendChild(mCard);

  let busy = false, cancel = false;
  stopBtn.onclick = () => { cancel = true; stopBtn.disabled = true; };
  sendBtn.onclick = async () => {
    const n = selectedCount();
    const yes = await confirmModal(`${toBnDigits(n)} জনকে এই SMS পাঠানো হবে। নিশ্চিত?`, { title: "বাল্ক এসএমএস", confirmLabel: "হ্যাঁ, পাঠান", cancelLabel: "না" });
    if (!yes) return;
    busy = true; cancel = false; sendBtn.disabled = true; stopBtn.style.display = ""; stopBtn.disabled = false; result.innerHTML = "";
    let ids;
    try {
      if (sel.mode === "all") ids = (await API.post("/api/admin/bulk-sms/ids", { filters })).ids.filter((id) => !sel.excluded.has(id));
      else ids = [...sel.included];
    } catch (e) { toast(e.message); busy = false; stopBtn.style.display = "none"; refreshCount(); return; }
    const total = { sent: 0, optedOut: 0, failed: 0, done: 0, errors: [] };
    for (let i = 0; i < ids.length && !cancel; i += CHUNK) {
      try {
        const r = await API.post("/api/admin/bulk-sms/send", { ids: ids.slice(i, i + CHUNK), message: msgBox.value });
        total.sent += r.sent; total.optedOut += r.optedOut; total.failed += r.failed; total.errors.push(...r.errors);
      } catch (e) { total.errors.push(e.message); total.failed += Math.min(CHUNK, ids.length - i); }
      total.done = Math.min(ids.length, i + CHUNK);
      progress.textContent = `${toBnDigits(total.done)}/${toBnDigits(ids.length)} জনের প্রক্রিয়া শেষ…`;
    }
    busy = false; stopBtn.style.display = "none"; progress.textContent = "";
    const card = h("div", { class: "banner " + (total.failed ? "banner-error" : "banner-ok") },
      `${cancel ? "বন্ধ করা হয়েছে। " : "সম্পন্ন। "}পাঠানো হয়েছে ${toBnDigits(total.sent)} জনকে` + (total.optedOut ? `, বন্ধ রেখেছেন ${toBnDigits(total.optedOut)} জন` : "") + (total.failed ? `, যায়নি ${toBnDigits(total.failed)} জনকে` : "") + "।");
    result.appendChild(card);
    if (total.errors.length) result.appendChild(h("div", { class: "small muted" }, total.errors.slice(0, 8).join(" | ")));
    refreshCount();
  };

  await reload();
};

// ------------------------------------------------------- TELEGRAM MESSAGES
// Messages sent to a connected person's own Telegram chat: one switch and one text each.
ViewsAdmin.telegramMessages = async function (view) {
  const content = adminPage(view, "টেলিগ্রাম মেসেজ", "/admin/telegram-messages");
  const s = await API.get("/api/admin/telegram-texts");

  const mainCard = h("div", { class: "card stack" });
  mainCard.appendChild(h("p", { class: "small muted" }, "ইউজাররা “অন্যান্য > টেলিগ্রাম” থেকে নিজের একাউন্ট প্রাইমারি বটের সাথে কানেক্ট করেন। কানেক্টেড ইউজারকে নিচের মেসেজগুলো টেলিগ্রামে পাঠানো হয়। OTP ও পাসওয়ার্ড কখনো টেলিগ্রামে পাঠানো হয় না। এসএমএসের দৈনিক লিমিট বা SMS API কী এখানে লাগে না।"));
  const connRow = h("div", { class: "toggle-row" });
  const connCb = h("input", { type: "checkbox" }); connCb.checked = !!s.connectEnabled;
  wireInstantToggle(connCb, (p) => API.put("/api/admin/telegram-texts", p), "connectEnabled");
  const connSw = h("label", { class: "switch" }); connSw.appendChild(connCb); connSw.appendChild(h("span", { class: "track" }));
  connRow.appendChild(h("div", {}, [h("b", {}, "টেলিগ্রাম একাউন্ট কানেকশন"), h("div", { class: "small muted" }, "বন্ধ করলে কানেক্ট করা, বটের একাউন্ট কমান্ড ও এই মেসেজগুলো বন্ধ হয়ে যায়। (বটের ব্লাড গ্রুপ রিপ্লাই আগের মতোই চলে।)")]));
  connRow.appendChild(connSw);
  mainCard.appendChild(connRow);
  content.appendChild(mainCard);

  const varsCard = h("div", { class: "card stack" });
  varsCard.appendChild(h("h3", {}, "ব্যবহারযোগ্য ভ্যারিয়েবল"));
  varsCard.appendChild(h("p", { class: "small muted" }, "SMS এর মতোই: " + s.variables.map((v) => "{" + v + "}").join(", ") + "। এর মধ্যে {caller} শুধু “কল আসছে” মেসেজে মান পায় (কলারের নাম ও ঢাকা নাম্বার, যেমন রহিম (019****44))। যে মেসেজে মান নেই সেখানে ফাঁকা হয়ে যায়।"));
  content.appendChild(varsCard);

  const fields = {};
  const checks = {};
  s.types.forEach((t) => {
    const card = h("div", { class: "card stack" });
    const row = h("div", { class: "toggle-row" });
    const cb = h("input", { type: "checkbox" }); cb.checked = !!t.enabled; checks[t.key] = cb;
    wireInstantToggle(cb, (p) => API.put("/api/admin/telegram-texts", { types: { [t.key]: { enabled: p[t.key] } } }), t.key);
    const sw = h("label", { class: "switch" }); sw.appendChild(cb); sw.appendChild(h("span", { class: "track" }));
    row.appendChild(h("div", {}, [h("b", {}, t.label), h("div", { class: "small muted" }, t.userControlled ? "ইউজার নিজেও বন্ধ করতে পারেন" : "শুধু ইউজারের “সকল টেলিগ্রাম মেসেজ” সুইচ মানে")]));
    row.appendChild(sw);
    card.appendChild(row);
    const f = h("textarea", { rows: "3" }); f.value = t.text; fields[t.key] = f;
    card.appendChild(f);
    content.appendChild(card);
  });
  const save = h("button", { class: "btn btn-primary" }, [icon("save", "small"), "সংরক্ষণ করুন"]);
  save.onclick = async () => {
    const types = {};
    Object.entries(fields).forEach(([k, f]) => (types[k] = { text: f.value }));
    try { await API.put("/api/admin/telegram-texts", { types }); toast("সংরক্ষণ করা হয়েছে"); } catch (e) { toast(e.message); }
  };
  content.appendChild(save);
};

ViewsAdmin.siteApis = async function (view) {
  const content = adminPage(view, "সাইট এপিআই", "/admin/site-apis");
  const s = await API.get("/api/admin/site-apis");

  const card = h("div", { class: "card stack" });
  const imgbb = h("input", { type: "text" }); imgbb.value = s.imgbb_api_key || "";
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "ImgBB API Key"), imgbb]));

  const donorbdKey = h("input", { type: "text" }); donorbdKey.value = s.donorbd_api_key || "";
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "DonorBD API Key"), donorbdKey]));
  const donorbdUrl = h("input", { type: "text", placeholder: "https://donor.bd" }); donorbdUrl.value = s.donorbd_base_url || "";
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "DonorBD Base URL"), donorbdUrl]));

  const checkRow = h("div", { class: "toggle-row" });
  const checkCb = h("input", { type: "checkbox" }); checkCb.checked = !!s.donorbd_check_before_claim;
  wireInstantToggle(checkCb, (p) => API.put("/api/admin/site-apis", p), "donorbd_check_before_claim");
  const checkSw = h("label", { class: "switch" }); checkSw.appendChild(checkCb); checkSw.appendChild(h("span", { class: "track" }));
  checkRow.appendChild(h("div", {}, [h("b", {}, "ইউজারনেইম ক্লেইমের আগে DonorBD ক্রসচেক প্রয়োজন?")]));
  checkRow.appendChild(checkSw);
  card.appendChild(checkRow);

  const saveBtn = h("button", { class: "btn btn-primary" }, [icon("save", "small"), "সংরক্ষণ করুন"]);
  card.appendChild(saveBtn);
  content.appendChild(card);

  saveBtn.onclick = async () => {
    try {
      await API.put("/api/admin/site-apis", {
        imgbb_api_key: imgbb.value, donorbd_api_key: donorbdKey.value, donorbd_base_url: donorbdUrl.value,
        donorbd_check_before_claim: checkCb.checked,
      });
      toast("সংরক্ষণ করা হয়েছে");
    } catch (e) { toast(e.message); }
  };

  // Sweep: claims a donor.bd entry for every account whose username_slug
  // is missing or was never successfully registered there
  // (donorbd_slug_registered = 0) - reuses their existing slug if it's
  // still free on donor.bd, otherwise generates and claims a new random
  // one. Separate card since it's an action, not a settings field.
  const sweepCard = h("div", { class: "card stack" });
  sweepCard.appendChild(h("h3", {}, "আনরেজিস্টার্ড ইউজারনেইম ক্লেইম করুন"));
  sweepCard.appendChild(h("p", { class: "small muted" }, "যেসব ইউজারের ইউজারনেইম এখনো donor.bd তে রেজিস্টার্ড হয়নি, তাদের জন্য এখনকার ইউজারনেইম (যদি এভেইলেবল থাকে) অথবা নতুন র‍্যান্ডম ইউজারনেইম ক্লেইম করা হবে।"));
  const sweepBtn = h("button", { class: "btn btn-outline" }, [icon("check", "small"), "ক্লেইম করুন"]);
  const sweepResult = h("div", { style: "margin-top:10px" });
  sweepCard.appendChild(sweepBtn);
  sweepCard.appendChild(sweepResult);
  content.appendChild(sweepCard);

  sweepBtn.onclick = async () => {
    sweepBtn.disabled = true;
    sweepResult.innerHTML = "";
    setLoading(sweepResult);
    try {
      const res = await API.post("/api/admin/claim-unregistered-donorbd-slugs", {});
      sweepResult.innerHTML = "";
      sweepResult.appendChild(h("p", {}, `${toBnDigits(res.fixed)}টি সফল, ${toBnDigits(res.failed)}টি ব্যর্থ।`));
      if (res.details.length) {
        const list = h("div", { class: "stack" });
        res.details.forEach((d) => {
          list.appendChild(h("div", { class: "list-item" }, [
            h("span", {}, d.mobile), h("span", { class: d.ok ? "muted" : "field-error" }, d.ok ? `→ ${d.slug}` : `${d.slug} - ব্যর্থ`),
          ]));
        });
        sweepResult.appendChild(list);
      }
    } catch (e) {
      sweepResult.innerHTML = "";
      toast(e.message);
    } finally {
      sweepBtn.disabled = false;
    }
  };
};

// ------------------------------------------------------------ SITE SETTINGS
ViewsAdmin.siteSettings = async function (view) {
  const content = adminPage(view, "সাইট সেটিংস", "/admin/site-settings");
  const s = await API.get("/api/admin/site-settings");

  const card = h("div", { class: "card stack" });
  const fieldsMap = [
    ["site_title", "সাইট টাইটেল"], ["logo_url", "লোগো URL"], ["favicon_url", "ফেভিকন URL"],
    ["social_preview_url", "সোশ্যাল প্রিভিউ ছবি URL"], ["theme_color", "থিম কালার (hex)"],
    ["welcome_heading", "ওয়েলকাম হেডিং"], ["welcome_subheading", "ওয়েলকাম সাবহেডিং"], ["welcome_small_text", "ছোট লেখা"],
  ];
  const fields = {};
  fieldsMap.forEach(([key, label]) => {
    const f = h("input", { type: "text" }); f.value = s[key] || "";
    fields[key] = f;
    card.appendChild(h("div", { class: "field" }, [h("label", {}, label), f]));
  });

  const shareBaseField = h("input", { type: "text", placeholder: `খালি রাখলে ${location.origin} ব্যবহৃত হবে` });
  shareBaseField.value = s.profile_share_base_url || "";
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "প্রোফাইল শেয়ার URL এর বেস (যেমনঃ নিজস্ব শর্টলিংক ডোমেইন)"), shareBaseField]));

  const waitMonths = h("input", { type: "number", min: "0" }); waitMonths.value = s.eligibility_wait_months;
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "এলিজিবিলিটি টাইমলাইন (মাস, ০ = ম্যানুয়াল)"), waitMonths]));

  const whatsappMsgField = h("textarea", {});
  whatsappMsgField.value = s.whatsapp_seek_message || "";
  card.appendChild(h("div", { class: "field" }, [
    h("label", {}, "রক্ত দরকার পেজে হোয়াটসঅ্যাপ মেসেজ (ব্যবহারযোগ্য: {bloodGroup})"),
    whatsappMsgField,
  ]));

  const sessionDays = h("input", { type: "number", min: "1" }); sessionDays.value = s.session_days || "90";
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "লগইন সেশন কতদিন মনে রাখবে (দিন)"), sessionDays]));

  // ---- login protection (wrong-password limits) ----
  const loginAcct = h("input", { type: "number", min: "1" }); loginAcct.value = s.login_fail_limit_account || "5";
  const loginWindow = h("input", { type: "number", min: "1" }); loginWindow.value = s.login_fail_window_minutes || "15";
  const loginIp = h("input", { type: "number", min: "0" }); loginIp.value = s.login_fail_limit_ip || "50";
  card.appendChild(h("h4", {}, "লগইন সুরক্ষা"));
  card.appendChild(h("p", { class: "small muted" }, "অনেকবার ভুল পাসওয়ার্ড দিলে কিছুক্ষণের জন্য লগইন বন্ধ থাকে, যাতে কেউ পাসওয়ার্ড অনুমান করতে না পারে। পাসওয়ার্ড রিসেট তখনও কাজ করে।"));
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "একই নাম্বারে সর্বোচ্চ ভুল পাসওয়ার্ড"), loginAcct]));
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "কত মিনিটের মধ্যে (এবং কত মিনিট বন্ধ থাকবে)"), loginWindow]));
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "একই ইন্টারনেট সংযোগ (IP) থেকে সর্বোচ্চ ভুল পাসওয়ার্ড (প্রতি ঘণ্টা)"), loginIp,
    h("div", { class: "field-hint" }, "মোবাইল ডাটায় অনেকে একই IP ব্যবহার করেন, তাই খুব কম রাখবেন না। ০ দিলে IP লিমিট বন্ধ।")]));
  const checkMobileIp = h("input", { type: "number", min: "0" }); checkMobileIp.value = s.check_mobile_limit_ip || "60";
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "একই IP থেকে \"নাম্বারে একাউন্ট আছে কিনা\" যাচাই (প্রতি ঘণ্টা)"), checkMobileIp,
    h("div", { class: "field-hint" }, "লগইন পেজে নাম্বার দিলে এটি যাচাই হয়। কেউ যেন অনেক নাম্বার যাচাই করে রেজিস্টার্ড নাম্বারের তালিকা বানাতে না পারে। ০ দিলে লিমিট বন্ধ।")]));

  const delRow = h("div", { class: "toggle-row" });
  const delCb = h("input", { type: "checkbox" }); delCb.checked = !!s.self_deletion_enabled;
  wireInstantToggle(delCb, (p) => API.put("/api/admin/site-settings", p), "self_deletion_enabled");
  const delSw = h("label", { class: "switch" }); delSw.appendChild(delCb); delSw.appendChild(h("span", { class: "track" }));
  delRow.appendChild(h("div", {}, [h("b", {}, "ইউজার নিজে প্রোফাইল ডিলেট করতে পারবে?")]));
  delRow.appendChild(delSw);
  card.appendChild(delRow);

  const seekRow = h("div", { class: "toggle-row" });
  const seekCb = h("input", { type: "checkbox" }); seekCb.checked = !!s.show_seek_option;
  wireInstantToggle(seekCb, (p) => API.put("/api/admin/site-settings", p), "show_seek_option");
  const seekSw = h("label", { class: "switch" }); seekSw.appendChild(seekCb); seekSw.appendChild(h("span", { class: "track" }));
  seekRow.appendChild(h("div", {}, [h("b", {}, "হোমপেজে \"রক্ত দরকার\" দেখানো হবে?")]));
  seekRow.appendChild(seekSw);
  card.appendChild(seekRow);

  const joinRow = h("div", { class: "toggle-row" });
  const joinCb = h("input", { type: "checkbox" }); joinCb.checked = !!s.show_join_option;
  wireInstantToggle(joinCb, (p) => API.put("/api/admin/site-settings", p), "show_join_option");
  const joinSw = h("label", { class: "switch" }); joinSw.appendChild(joinCb); joinSw.appendChild(h("span", { class: "track" }));
  joinRow.appendChild(h("div", {}, [h("b", {}, "হোমপেজে \"রক্ত দিতে প্রস্তুত\" দেখানো হবে?")]));
  joinRow.appendChild(joinSw);
  card.appendChild(joinRow);

  const logoutRow = h("div", { class: "toggle-row" });
  const logoutCb = h("input", { type: "checkbox" }); logoutCb.checked = !!s.show_logout_button;
  wireInstantToggle(logoutCb, (p) => API.put("/api/admin/site-settings", p), "show_logout_button");
  const logoutSw = h("label", { class: "switch" }); logoutSw.appendChild(logoutCb); logoutSw.appendChild(h("span", { class: "track" }));
  logoutRow.appendChild(h("div", {}, [h("b", {}, "উপরে ডানদিকে লগআউট বাটন দেখানো হবে?"), h("div", { class: "small muted" }, "ডিফল্ট: বন্ধ - সেটিংস পেজেও লগআউট করা যায়")]));
  logoutRow.appendChild(logoutSw);
  card.appendChild(logoutRow);

  content.appendChild(card);

  // ---- seek সিষ্টেম subheading ----
  const seekCard = h("div", { class: "card stack" });
  seekCard.appendChild(h("h3", {}, "সিক সিষ্টেম (/seek)"));

  const otpRow = h("div", { class: "toggle-row" });
  const otpCb = h("input", { type: "checkbox" }); otpCb.checked = !!s.otp_required_for_number_change;
  wireInstantToggle(otpCb, (p) => API.put("/api/admin/site-settings", p), "otp_required_for_number_change");
  const otpSw = h("label", { class: "switch" }); otpSw.appendChild(otpCb); otpSw.appendChild(h("span", { class: "track" }));
  otpRow.appendChild(h("div", {}, [h("b", {}, "মোবাইল পরিবর্তনে OTP আবশ্যক?")]));
  otpRow.appendChild(otpSw);
  seekCard.appendChild(otpRow);

  const callLimitCount = h("input", { type: "number" }); callLimitCount.value = s.call_limit_count;
  const callLimitMinutes = h("input", { type: "number" }); callLimitMinutes.value = s.call_limit_minutes;
  const lockMinutes = h("input", { type: "number" }); lockMinutes.value = s.donor_lock_minutes;
  const timerSeconds = h("input", { type: "number", min: "1" }); timerSeconds.value = s.call_status_timer_seconds || "20";
  seekCard.appendChild(h("div", { class: "field" }, [h("label", {}, "কল লিমিট (সংখ্যা)"), callLimitCount]));
  seekCard.appendChild(h("div", { class: "field" }, [h("label", {}, "কল লিমিট (মিনিট)"), callLimitMinutes]));
  seekCard.appendChild(h("div", { class: "field" }, [h("label", {}, "ডোনার লক সময় (মিনিট)"), lockMinutes]));
  seekCard.appendChild(h("div", { class: "field" }, [h("label", {}, "কল ষ্ট্যাটাস টাইমার (সেকেন্ড)"), timerSeconds]));
  const revealCap = h("input", { type: "number", min: "0" }); revealCap.value = s.seek_daily_reveal_cap || "40";
  seekCard.appendChild(h("div", { class: "field" }, [h("label", {}, "একজন ২৪ ঘণ্টায় সর্বোচ্চ কতজন ডোনারের নাম্বার দেখতে পারবেন"), revealCap,
    h("div", { class: "field-hint" }, "এক-এক করে খোঁজা ও তালিকা, দুইভাবে দেখা নাম্বার মিলিয়ে গোনা হয়। কেউ যেন ডোনারদের নাম্বার জমা করতে না পারে। সীমা পূর্ণ হলে এক্টিভিটি লগে দেখাবে। ০ দিলে সীমা নেই।")]));
  const maskDigits = h("input", { type: "number", min: "2", max: "8" }); maskDigits.value = s.mask_visible_digits || "4";
  seekCard.appendChild(h("div", { class: "field" }, [h("label", {}, "মোবাইল নাম্বার মাস্কে কতটি সংখ্যা দেখানো হবে (শুরুতে)"), maskDigits]));
  content.appendChild(seekCard);

  // ---- তালিকা ভিউ (seek list view) ----
  // The list shows up to (পৃষ্ঠা সংখ্যা x ১০) donors at once; a number is only
  // revealed, and one donor locked, when "কল করুন" is tapped on that row.
  // These limits apply to the list view only - the one-by-one flow above keeps
  // its own limits (কল লিমিট).
  const listCard = h("div", { class: "card stack" });
  listCard.appendChild(h("h3", {}, "তালিকা ভিউ (সিক পেইজে)"));
  listCard.appendChild(h("p", { class: "small muted" }, "রক্তের গ্রুপ বাছাইয়ের পর ডোনারদের একসাথে তালিকা আকারে দেখার সুবিধা। নাম্বার তালিকায় দেখানো হয় না - কল করুন চাপলে শুধু সেই ডোনার লক হয় ও নাম্বার দেখা যায়। নিচের লিমিটগুলো শুধু এই তালিকা ভিউয়ের জন্য।"));
  const listEnabledRow = h("div", { class: "toggle-row" });
  const listEnabledCb = h("input", { type: "checkbox" }); listEnabledCb.checked = s.seek_list_enabled !== false;
  wireInstantToggle(listEnabledCb, (p) => API.put("/api/admin/site-settings", p), "seek_list_enabled");
  const listEnabledSw = h("label", { class: "switch" }); listEnabledSw.appendChild(listEnabledCb); listEnabledSw.appendChild(h("span", { class: "track" }));
  listEnabledRow.appendChild(h("div", {}, [h("b", {}, "তালিকা ভিউ চালু থাকবে?"), h("div", { class: "small muted" }, "বন্ধ করলে শুধু এক এক করে দেখার অপশন থাকবে")]));
  listEnabledRow.appendChild(listEnabledSw);
  listCard.appendChild(listEnabledRow);
  const listFieldDefs = [
    ["list_view_limit_count", "তালিকা পেইজ দেখার লিমিট (কল লিমিটের মিনিটের মধ্যে)", "12", s.list_view_limit_count],
    ["list_call_limit_count", "তালিকা থেকে কল লিমিট (কল লিমিটের মিনিটের মধ্যে)", "10", s.list_call_limit_count],
    ["list_daily_call_cap", "তালিকা থেকে দৈনিক কল লিমিট (২৪ ঘন্টায়)", "30", s.list_daily_call_cap],
    ["list_max_pages", "সর্বোচ্চ পৃষ্ঠা সংখ্যা (প্রতি পৃষ্ঠায় ১০ জন)", "3", s.list_max_pages],
    ["max_pending_calls", "ষ্ট্যাটাস বাকি থাকা সর্বোচ্চ কল (এর বেশি হলে নতুন কল বন্ধ)", "1", s.max_pending_calls],
    ["pending_block_hours", "ষ্ট্যাটাস বাকি কল কত ঘন্টা পর্যন্ত নতুন কল আটকাবে", "24", s.pending_block_hours],
  ];
  const listInputs = {};
  listFieldDefs.forEach(([key, label, def, val]) => {
    const input = h("input", { type: "number", min: "1" });
    input.value = val || def;
    listInputs[key] = input;
    listCard.appendChild(h("div", { class: "field" }, [h("label", {}, label), input]));
  });
  content.appendChild(listCard);

  // ---- reserved usernames ----
  const reservedCard = h("div", { class: "card stack" });
  reservedCard.appendChild(h("h3", {}, "রিজার্ভড ইউজারনেইম"));
  reservedCard.appendChild(h("p", { class: "small muted" }, "কমা দিয়ে আলাদা করুন। সাইটের গুরুত্বপূর্ণ পাথ (যেমন seek, admin) সবসময় রিজার্ভড থাকে - এখানে শুধু অতিরিক্ত নাম যোগ করুন।"));
  const reservedField = h("input", { type: "text", placeholder: "যেমনঃ support, help, official" });
  reservedField.value = s.reserved_usernames || "";
  reservedCard.appendChild(h("div", { class: "field" }, reservedField));
  content.appendChild(reservedCard);

  // ---- default avatars ----
  const avatarCard = h("div", { class: "card stack" });
  avatarCard.appendChild(h("h3", {}, "ডিফল্ট এভাটার"));
  avatarCard.appendChild(h("p", { class: "small muted" }, "প্রোফাইল ছবি ছাড়া ইউজাররা এখান থেকে একটি করে এভাটার পাবেন - একই ইউজার সবসময় একই এভাটার দেখবেন। প্রতি লাইনে একটি ছবির URL দিন। ফাঁকা রাখলে picsum.photos থেকে প্রকৃতির ছবি ব্যবহৃত হবে।"));
  let avatars = [];
  try { avatars = JSON.parse(s.default_avatars_json || "[]"); } catch { avatars = []; }
  const avatarsField = h("textarea", { placeholder: "https://.../avatar1.png" });
  avatarsField.value = avatars.join("\n");
  avatarCard.appendChild(h("div", { class: "field" }, avatarsField));
  content.appendChild(avatarCard);

  const saveBtn = h("button", { class: "btn btn-primary" }, [icon("save", "small"), "সংরক্ষণ করুন"]);
  content.appendChild(saveBtn);

  saveBtn.onclick = async () => {
    const avatarList = avatarsField.value.split("\n").map((s) => s.trim()).filter(Boolean);
    const payload = {
      eligibility_wait_months: waitMonths.value,
      whatsapp_seek_message: whatsappMsgField.value,
      self_deletion_enabled: delCb.checked, session_days: sessionDays.value,
      login_fail_limit_account: loginAcct.value, login_fail_window_minutes: loginWindow.value, login_fail_limit_ip: loginIp.value, check_mobile_limit_ip: checkMobileIp.value,
      show_seek_option: seekCb.checked, show_join_option: joinCb.checked, show_logout_button: logoutCb.checked, profile_share_base_url: shareBaseField.value,
      otp_required_for_number_change: otpCb.checked, call_limit_count: callLimitCount.value, call_limit_minutes: callLimitMinutes.value, seek_daily_reveal_cap: revealCap.value,
      donor_lock_minutes: lockMinutes.value, call_status_timer_seconds: timerSeconds.value, mask_visible_digits: maskDigits.value,
      reserved_usernames: reservedField.value,
      default_avatars_json: JSON.stringify(avatarList),
    };
    Object.entries(fields).forEach(([k, f]) => (payload[k] = f.value));
    Object.entries(listInputs).forEach(([k, f]) => (payload[k] = f.value));
    try {
      await API.put("/api/admin/site-settings", payload);
      toast("সংরক্ষণ করা হয়েছে");
      const settingsRes = await API.get("/api/settings/public");
      APP.settings = settingsRes; applyBranding(); renderTopbar();
    } catch (e) { toast(e.message); }
  };
};

// ----------------------------------------------------- MULTISITE BRANDING
// (মাল্টিসাইট ব্র্যান্ডিং) - lets the admin show a different site title,
// favicon and logo depending on which domain/subdomain a visitor is on
// (e.g. dhaka.example.com vs chittagong.example.com vs the bare default
// domain). OFF by default (existing single-brand behavior unchanged) -
// the master switch at the top must be turned on before any per-domain
// entry actually takes effect (see getBrandForHostname in admin.js /
// handlePublicSettings). The list here intentionally shows ONLY the
// domain name per row - tapping a row opens a popup (openModal) with the
// editable title/logo/favicon fields, rather than expanding inline, per
// spec ("শুধু ডোমেইনের তালিকা... ক্লিক করলে পপআপ").
ViewsAdmin.multisiteBranding = async function (view) {
  const content = adminPage(view, "মাল্টিসাইট ব্র্যান্ডিং", "/admin/multisite-branding");

  const introCard = h("div", { class: "card" });
  introCard.appendChild(h("p", { class: "muted" }, "একই সাইট ভিন্ন ভিন্ন ডোমেইন/সাবডোমেইনে ভিন্ন সাইট টাইটেল, ফেভিকন ও লোগো দিয়ে দেখানোর জন্য। বন্ধ থাকলে সব ডোমেইনে সাইট সেটিংস পেইজের ডিফল্ট টাইটেল/লোগো/ফেভিকন দেখানো হবে।"));
  const toggleRow = h("div", { class: "toggle-row" });
  const enabledCb = h("input", { type: "checkbox" });
  toggleRow.appendChild(h("div", {}, [h("b", {}, "মাল্টিসাইট ব্র্যান্ডিং চালু করুন"), h("div", { class: "small muted" }, "বন্ধ থাকলে নিচের তালিকা সংরক্ষিত থাকবে কিন্তু কার্যকর হবে না")]));
  const sw = h("label", { class: "switch" }); sw.appendChild(enabledCb); sw.appendChild(h("span", { class: "track" }));
  toggleRow.appendChild(sw);
  introCard.appendChild(toggleRow);
  content.appendChild(introCard);

  const listArea = h("div");
  content.appendChild(listArea);

  const addBtn = h("button", { class: "btn btn-primary", style: "margin-top:12px" }, [icon("plus", "small"), " নতুন ডোমেইন যোগ করুন"]);
  content.appendChild(addBtn);

  async function load() {
    const { enabled, brands } = await API.get("/api/admin/multisite-branding");
    enabledCb.checked = enabled;
    enabledCb.onchange = async () => {
      const newValue = enabledCb.checked;
      enabledCb.disabled = true;
      try { await API.post("/api/admin/multisite-branding/toggle", { enabled: newValue }); }
      catch (e) { enabledCb.checked = !newValue; toast(e.message); }
      finally { enabledCb.disabled = false; }
    };

    listArea.innerHTML = "";
    if (!brands.length) {
      listArea.appendChild(h("div", { class: "card center muted" }, "এখনো কোনো ডোমেইন যোগ করা হয়নি।"));
      return;
    }
    brands.forEach((b) => {
      const row = h("div", { class: "card card--clickable row", style: "justify-content:space-between;align-items:center" });
      row.appendChild(h("div", {}, [
        h("div", { class: "res-title" }, [h("b", {}, b.domain), b.is_primary ? h("span", { class: "badge badge-on" }, "প্রাইমারি") : null]),
        h("div", { class: "small muted" }, b.site_title || "(ডিফল্ট টাইটেল ব্যবহৃত হবে)"),
      ]));
      row.appendChild(icon("chevron-right", "small"));
      row.onclick = () => openBrandModal(b);
      listArea.appendChild(row);
    });
  }

  function openBrandModal(existing) {
    const isNew = !existing;
    const domainF = h("input", { type: "text", placeholder: "যেমনঃ dhaka.example.com" });
    domainF.value = existing ? existing.domain : "";
    const titleF = h("input", { type: "text", placeholder: "খালি রাখলে ডিফল্ট সাইট টাইটেল ব্যবহৃত হবে" });
    titleF.value = existing ? (existing.site_title || "") : "";
    const logoF = h("input", { type: "text", placeholder: "খালি রাখলে ডিফল্ট লোগো ব্যবহৃত হবে (URL)" });
    logoF.value = existing ? (existing.logo_url || "") : "";
    const faviconF = h("input", { type: "text", placeholder: "খালি রাখলে ডিফল্ট ফেভিকন ব্যবহৃত হবে (URL)" });
    faviconF.value = existing ? (existing.favicon_url || "") : "";

    // Footer / About page details of this site.
    const ex = existing || {};
    let socialData = {};
    try { socialData = JSON.parse(ex.social_json || "{}") || {}; } catch { socialData = {}; }
    const SOCIAL_FIELDS = [["facebook", "Facebook পেইজ"], ["facebook_group", "Facebook গ্রুপ"], ["telegram", "Telegram"], ["whatsapp", "WhatsApp"], ["youtube", "YouTube"], ["instagram", "Instagram"], ["x", "X (Twitter)"], ["linkedin", "LinkedIn"], ["github", "GitHub"], ["website", "ওয়েবসাইট"]];
    const socialFs = {};
    const socialBox = h("div", { class: "stack" });
    SOCIAL_FIELDS.forEach(([k, label]) => {
      const f = h("input", { type: "text", placeholder: "https://..." }); f.value = socialData[k] || "";
      socialFs[k] = f;
      socialBox.appendChild(h("div", { class: "field" }, [h("label", {}, label), f]));
    });
    const email1F = h("input", { type: "text", placeholder: "খালি রাখলে প্রাইমারি সাইটের ইমেইল দেখাবে" }); email1F.value = ex.email1 || "";
    const email2F = h("input", { type: "text", placeholder: "ঐচ্ছিক" }); email2F.value = ex.email2 || "";
    const descF = h("textarea", { rows: "2", maxlength: "200", placeholder: "আমাদের সম্পর্কে পেইজের পার্টনার কার্ডে দেখাবে (ঐচ্ছিক)" }); descF.value = ex.description || "";
    const primaryCb = h("input", { type: "checkbox", id: "msPrimaryCb" }); primaryCb.checked = !!ex.is_primary;
    const aboutCb = h("input", { type: "checkbox", id: "msAboutCb" }); aboutCb.checked = existing ? ex.show_in_about !== 0 : true;

    const body = h("div", { class: "stack" }, [
      h("div", { class: "field" }, [h("label", {}, "ডোমেইন / সাবডোমেইন"), domainF, h("div", { class: "field-hint" }, "ঠিক যেভাবে ব্রাউজারের URL বারে দেখা যায় (http:// ছাড়া) - যেমনঃ dhaka.example.com")]),
      h("div", { class: "field" }, [h("label", {}, "সাইট টাইটেল"), titleF]),
      h("div", { class: "field" }, [h("label", {}, "লোগো URL"), logoF]),
      h("div", { class: "field" }, [h("label", {}, "ফেভিকন URL"), faviconF]),
      h("h4", {}, "ফুটার ও আমাদের সম্পর্কে পেইজ"),
      h("label", { class: "checkbox-row", for: "msPrimaryCb" }, [primaryCb, h("span", { class: "lbl" }, "প্রাইমারি সাইট (ইমেইল না থাকলে সবাই এই সাইটের ইমেইল দেখাবে; তালিকার বাইরের ডোমেইনেও এর ফুটার দেখাবে)")]),
      h("label", { class: "checkbox-row", for: "msAboutCb" }, [aboutCb, h("span", { class: "lbl" }, "আমাদের সম্পর্কে পেইজের পার্টনার তালিকায় দেখান")]),
      h("div", { class: "field" }, [h("label", {}, "সংক্ষিপ্ত বিবরণ"), descF]),
      h("div", { class: "field" }, [h("label", {}, "যোগাযোগের ইমেইল ১"), email1F]),
      h("div", { class: "field" }, [h("label", {}, "যোগাযোগের ইমেইল ২"), email2F]),
      h("label", {}, "সোশ্যাল মিডিয়া লিংক (খালি থাকলে দেখাবে না)"),
      socialBox,
    ]);

    const saveBtn = h("button", { class: "btn btn-primary" }, [icon("save", "small"), "সংরক্ষণ"]);
    const actions = [h("button", { class: "btn btn-outline", onclick: closeModal }, [icon("x", "small"), "বাতিল"])];
    if (!isNew) {
      actions.push(h("button", {
        class: "btn btn-danger",
        onclick: async () => {
          const sure = await confirmModal(`"${existing.domain}" ডিলিট করবেন?`);
          if (!sure) return;
          try { await API.del(`/api/admin/multisite-branding/${existing.id}`); closeModal(); toast("ডিলিট হয়েছে"); load(); }
          catch (e) { toast(e.message); }
        },
      }, "ডিলিট"));
    }
    actions.push(saveBtn);

    saveBtn.onclick = async () => {
      if (!domainF.value.trim()) { toast("ডোমেইন দিন"); return; }
      const social = {};
      Object.entries(socialFs).forEach(([k, f]) => { social[k] = f.value; });
      const payload = {
        domain: domainF.value, siteTitle: titleF.value, logoUrl: logoF.value, faviconUrl: faviconF.value,
        isPrimary: primaryCb.checked, showInAbout: aboutCb.checked, description: descF.value,
        email1: email1F.value, email2: email2F.value, social,
      };
      try {
        if (isNew) await API.post("/api/admin/multisite-branding", payload);
        else await API.put(`/api/admin/multisite-branding/${existing.id}`, payload);
        closeModal();
        toast("সংরক্ষণ হয়েছে");
        load();
      } catch (e) { toast(e.message); }
    };

    openModal({ title: isNew ? "নতুন ডোমেইন" : existing.domain, body, actions });
  }

  addBtn.onclick = () => openBrandModal(null);

  // Text of the public "আমাদের সম্পর্কে" page (Bengali and English).
  const aboutCard = h("div", { class: "card stack", style: "margin-top:20px" });
  content.appendChild(aboutCard);
  async function loadAbout() {
    const { texts } = await API.get("/api/admin/about-text");
    const mk = (label, key, rows) => {
      const f = h("textarea", { rows: String(rows), maxlength: "4000" }); f.value = texts[key];
      aboutCard.appendChild(h("div", { class: "field" }, [h("label", {}, label), f]));
      return f;
    };
    aboutCard.appendChild(h("h3", {}, "আমাদের সম্পর্কে পেইজের লেখা"));
    aboutCard.appendChild(h("p", { class: "small muted" }, "অনুচ্ছেদ আলাদা করতে মাঝে একটি ফাঁকা লাইন দিন। পার্টনার ইনিশিয়েটিভস তালিকা উপরের ডোমেইনগুলো থেকে নিজে থেকেই আসে।"));
    const fs = {
      about_intro_bn: mk("পরিচিতি (বাংলা)", "about_intro_bn", 8),
      about_intro_en: mk("পরিচিতি (English)", "about_intro_en", 8),
      about_bloodbag_bn: mk("অনুপ্রেরণা - BloodBag (বাংলা)", "about_bloodbag_bn", 3),
      about_bloodbag_en: mk("অনুপ্রেরণা - BloodBag (English)", "about_bloodbag_en", 3),
    };
    const saveBtn = h("button", { class: "btn btn-primary btn-inline" }, [icon("save", "small"), "সংরক্ষণ করুন"]);
    aboutCard.appendChild(saveBtn);
    saveBtn.onclick = async () => {
      saveBtn.disabled = true;
      try {
        const payload = {};
        Object.entries(fs).forEach(([k, f]) => { payload[k] = f.value; });
        await API.put("/api/admin/about-text", payload);
        toast("সংরক্ষিত হয়েছে");
      } catch (e) { toast(e.message); } finally { saveBtn.disabled = false; }
    };
  }

  await load();
  await loadAbout();
  refreshIcons();
};

ViewsAdmin.locations = async function (view) {
  const content = adminPage(view, "লোকেশন লিস্ট", "/admin/locations");
  const listArea = h("div");
  content.appendChild(listArea);

  async function load() {
    listArea.innerHTML = "";
    const { locations } = await API.get("/api/admin/locations");
    const top = locations.filter((l) => !l.parent_id);
    top.forEach((t) => {
      const row = h("div", { class: "card stack" });
      const nameF = h("input", { type: "text" }); nameF.value = t.name;
      row.appendChild(h("div", { class: "row" }, [
        nameF,
        h("button", { class: "icon-btn", title: "সংরক্ষণ", "aria-label": "সংরক্ষণ", onclick: async () => { await API.put(`/api/admin/locations/${t.id}`, { name: nameF.value, parentId: null, sortOrder: t.sort_order }); toast("আপডেট হয়েছে"); } }, icon("save", "small")),
        h("button", { class: "icon-btn icon-btn--danger", title: "ডিলিট", "aria-label": "ডিলিট", onclick: async () => { const sure = await confirmModal("ডিলিট করবেন?"); if (sure) { await API.del(`/api/admin/locations/${t.id}`); load(); } } }, icon("trash-2", "small")),
      ]));
      const children = locations.filter((c) => c.parent_id === t.id);
      children.forEach((c) => {
        const cf = h("input", { type: "text" }); cf.value = c.name;
        row.appendChild(h("div", { class: "row", style: "margin-left:16px" }, [
          h("span", { class: "muted" }, "— "), cf,
          h("button", { class: "icon-btn", title: "সংরক্ষণ", "aria-label": "সংরক্ষণ", onclick: async () => { await API.put(`/api/admin/locations/${c.id}`, { name: cf.value, parentId: t.id, sortOrder: c.sort_order }); toast("আপডেট হয়েছে"); } }, icon("save", "small")),
          h("button", { class: "icon-btn icon-btn--danger", title: "ডিলিট", "aria-label": "ডিলিট", onclick: async () => { const sure = await confirmModal("ডিলিট করবেন?"); if (sure) { await API.del(`/api/admin/locations/${c.id}`); load(); } } }, icon("trash-2", "small")),
        ]));
      });
      const newChild = h("input", { type: "text", placeholder: "নতুন উপ-এলাকা" });
      const addChildBtn = h("button", { class: "btn btn-sm btn-outline", onclick: async () => { if (!newChild.value) return; await API.post("/api/admin/locations", { name: newChild.value, parentId: t.id }); load(); } }, [icon("plus", "small"), "যোগ করুন"]);
      row.appendChild(h("div", { class: "row", style: "margin-left:16px" }, [newChild, addChildBtn]));
      listArea.appendChild(row);
    });
  }
  await load();

  const addCard = h("div", { class: "card stack" });
  addCard.appendChild(h("h3", {}, "নতুন এলাকা"));
  const newName = h("input", { type: "text", placeholder: "যেমনঃ ঢাকা শহর" });
  addCard.appendChild(h("div", { class: "field" }, newName));
  const addBtn = h("button", { class: "btn btn-primary" }, [icon("plus", "small"), "যোগ করুন"]);
  addCard.appendChild(addBtn);
  enterSubmits(newName, addBtn);
  addBtn.onclick = async () => {
    if (!newName.value) return;
    try { await API.post("/api/admin/locations", { name: newName.value }); newName.value = ""; toast("যোগ হয়েছে"); load(); }
    catch (e) { toast(e.message); }
  };
  content.appendChild(addCard);
};
