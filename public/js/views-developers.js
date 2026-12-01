// ডেভেলপারস: registration, API keys, usage and a link to the API docs.
// Desktop-first: the page uses the wide layout and icon buttons.
const ViewsDevelopers = {};

const DEV_ENDPOINT_NAMES = { resources: "/resources", stats_donors: "/stats/donors" };
const DEV_KEY_STATUS = { active: "চালু", disabled: "বন্ধ", retired: "পুরনো (রিজেনারেট হয়েছে)", deleted: "মুছে ফেলা" };
const DEV_LINK_TYPES = [["linkedin", "LinkedIn"], ["github", "GitHub"], ["website", "ওয়েবসাইট"], ["other", "অন্য লিংক"]];

function devLimitText(n) { return n > 0 ? toBnDigits(n) : "আনলিমিটেড"; }

// Round icon-only button with a tooltip.
function iconBtn(name, title, onclick, cls) {
  return h("button", { type: "button", class: "icon-btn" + (cls ? " " + cls : ""), title, "aria-label": title, onclick }, icon(name, "small"));
}

function devBack(view, title) {
  view.innerHTML = "";
  view.classList.add("view--wide");
  view.appendChild(h("a", { href: "/more", "data-link": "", class: "back-link" }, [icon("chevron-left", "small"), " অন্যান্য"]));
  view.appendChild(h("h2", {}, title));
}

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) return navigator.clipboard.writeText(text);
  return new Promise((resolve, reject) => {
    const ta = h("textarea", { style: "position:fixed;opacity:0" });
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    try { document.execCommand("copy") ? resolve() : reject(new Error("copy")); } catch (e) { reject(e); } finally { ta.remove(); }
  });
}

function docsLinkButton() {
  return h("a", { href: "/developers/docs", "data-link": "", class: "btn btn-outline btn-inline" }, [icon("book-open", "small"), "API Docs (English)"]);
}

// ------------------------------------------------------------------ HOME
ViewsDevelopers.home = async function (view) {
  devBack(view, "ডেভেলপারস");
  const box = h("div");
  view.appendChild(box);
  const data = await API.get("/api/developer/me");
  box.appendChild(h("div", { style: "margin-bottom:14px" }, docsLinkButton()));

  if (!data.enabled) { box.appendChild(h("div", { class: "banner" }, "ডেভেলপার সুবিধা এখন বন্ধ আছে।")); refreshIcons(); return; }
  const dev = data.developer;
  if (!dev || dev.status === "rejected") renderDevForm(view, box, data);
  else if (dev.status === "pending") {
    box.appendChild(h("div", { class: "card stack" }, [
      h("b", {}, "আপনার আবেদন অনুমোদনের অপেক্ষায় আছে"),
      h("p", { class: "muted small" }, "অ্যাডমিন অনুমোদন করলে আপনি নোটিফিকেশন পাবেন এবং এখানে আপনার API key দেখা যাবে।"),
    ]));
  } else if (dev.status === "suspended") {
    box.appendChild(h("div", { class: "banner banner-error" }, "আপনার ডেভেলপার একাউন্ট সাময়িকভাবে বন্ধ আছে।"));
  } else renderDevDashboard(view, box, data);
  refreshIcons();
};

function renderDevForm(view, box, data) {
  const dev = data.developer;
  if (dev && dev.status === "rejected") {
    box.appendChild(h("div", { class: "banner banner-error" }, "আপনার আগের আবেদন অনুমোদন হয়নি। কারণ: " + (dev.rejectReason || "-") + " - তথ্য ঠিক করে আবার আবেদন করুন।"));
  }
  const nameF = h("input", { type: "text", maxlength: "80" }); nameF.value = (dev && dev.name) || data.user.name || "";
  const userF = h("input", { type: "text", readonly: "readonly", disabled: "disabled" }); userF.value = data.user.username;
  const mobF = h("input", { type: "tel", maxlength: "11" }); mobF.value = (dev && dev.mobile) || data.user.mobile || "";
  const fbF = h("input", { type: "text", placeholder: "https://facebook.com/..." }); fbF.value = (dev && dev.facebookUrl) || "";
  const otherF = h("input", { type: "text", placeholder: "LinkedIn, GitHub, ওয়েবসাইট ইত্যাদির লিংক" });
  otherF.value = ((dev && dev.otherLinks && dev.otherLinks[0]) || {}).url || "";
  const purposeF = h("textarea", { rows: "4", maxlength: "1000", placeholder: "যেমন: রক্তদাতা খোঁজার একটি মোবাইল অ্যাপে ব্যবহার করব..." }); purposeF.value = (dev && dev.purpose) || "";

  const submitBtn = h("button", { class: "btn btn-primary btn-inline" }, [icon("send", "small"), "আবেদন জমা দিন"]);
  box.appendChild(h("div", { class: "card stack" }, [
    h("p", { class: "muted small" }, "ডেভেলপার হিসেবে রেজিস্ট্রেশন করলে আপনি BloodNet-এর API ব্যবহারের জন্য key পাবেন।"),
    h("div", { class: "dev-form-grid" }, [
      h("div", { class: "field" }, [h("label", {}, "নাম"), nameF]),
      h("div", { class: "field" }, [h("label", { class: "field-lock" }, [icon("lock", "small"), "ইউজারনেম"]), userF]),
      h("div", { class: "field" }, [h("label", {}, "মোবাইল নাম্বার"), mobF]),
      h("div", { class: "field" }, [h("label", {}, "ফেইসবুক একাউন্ট লিংক"), fbF]),
      h("div", { class: "field field--wide" }, [h("label", {}, "অন্য লিংক (ঐচ্ছিক)"), otherF]),
      h("div", { class: "field field--wide" }, [h("label", {}, "API কোথায় ব্যবহার করবেন?"), purposeF]),
    ]),
    h("div", {}, submitBtn),
  ]));
  submitBtn.onclick = async () => {
    submitBtn.disabled = true;
    try {
      const res = await API.post("/api/developer/register", {
        username: data.user.username,
        name: nameF.value, mobile: mobF.value.trim(), facebookUrl: fbF.value, purpose: purposeF.value,
        otherLinks: otherF.value.trim() ? [{ type: "other", url: otherF.value }] : [],
      });
      toast(res.status === "approved" ? "আপনার ডেভেলপার একাউন্ট চালু হয়েছে" : "আবেদন জমা হয়েছে");
      ViewsDevelopers.home(view);
    } catch (e) { toast(e.message); } finally { submitBtn.disabled = false; }
  };
}

function devUsageBar(label, used, limit) {
  const pct = limit > 0 ? Math.min(100, Math.round((used / limit) * 100)) : 0;
  return h("div", { class: "dev-meter" }, [
    h("div", { class: "small" }, `${label}: ${toBnDigits(used)} / ${devLimitText(limit)}`),
    limit > 0 ? h("div", { class: "dev-meter__bar" }, h("div", { class: "dev-meter__fill" + (pct >= 90 ? " dev-meter__fill--hot" : ""), style: `width:${pct}%` })) : null,
  ]);
}

function usageTable(endpointsData, endpoints) {
  const rows = endpoints.map((ep) => {
    const e = endpointsData[ep] || { today: 0, d7: 0, month: 0, total: 0 };
    return h("tr", {}, [
      h("td", {}, DEV_ENDPOINT_NAMES[ep] || ep),
      h("td", {}, toBnDigits(e.today)), h("td", {}, toBnDigits(e.d7)), h("td", {}, toBnDigits(e.month)), h("td", {}, toBnDigits(e.total)),
    ]);
  });
  return h("div", { class: "table-scroll" }, h("table", { class: "dev-table" }, [
    h("thead", {}, h("tr", {}, ["এন্ডপয়েন্ট", "আজ", "৭ দিন", "এই মাস", "মোট"].map((t) => h("th", {}, t)))),
    h("tbody", {}, rows),
  ]));
}

function monthTotalsLine(report) {
  if (!report.months || !report.months.length) return null;
  const byMonth = {};
  report.months.forEach((m) => { byMonth[m.month] = (byMonth[m.month] || 0) + m.count; });
  return h("div", { class: "small muted" }, "মাস অনুযায়ী মোট: " + Object.entries(byMonth).map(([m, c]) => `${m}: ${toBnDigits(c)}`).join(" | "));
}

// Used by the admin popup: developer > key name > per-endpoint numbers.
function renderUsageTree(report, endpoints) {
  const wrap = h("div", { class: "stack" });
  if (!report.keys.length) wrap.appendChild(h("p", { class: "muted small" }, "এখনো কোনো key নেই।"));
  report.keys.forEach((k) => {
    wrap.appendChild(h("div", { class: "dev-usage-key" }, [
      h("div", { class: "res-title" }, [h("b", {}, k.name), h("span", { class: "badge " + (k.status === "active" ? "badge-on" : "badge-off") }, DEV_KEY_STATUS[k.status] || k.status)]),
      usageTable(k.endpoints, endpoints),
    ]));
  });
  const m = monthTotalsLine(report);
  if (m) wrap.appendChild(m);
  return wrap;
}

function simpleModal(title, body, extraActions) {
  const closeBtn = h("button", { class: "btn btn-outline" }, [icon("x", "small"), "বন্ধ করুন"]);
  openModal({ title, body, actions: (extraActions || []).concat([closeBtn]) });
  closeBtn.onclick = closeModal;
}


// On/off switch for a key (replaces a pause/play button).
function keySwitch(k) {
  const cb = h("input", { type: "checkbox" });
  cb.checked = k.status === "active";
  cb.onchange = async () => {
    const want = cb.checked;
    cb.disabled = true;
    try {
      await API.put(`/api/developer/keys/${k.id}`, { status: want ? "active" : "disabled" });
      toast(want ? "key চালু হয়েছে" : "key বন্ধ হয়েছে");
      ViewsDevelopers.home(document.getElementById("view"));
    } catch (e) { cb.checked = !want; toast(e.message); } finally { cb.disabled = false; }
  };
  const sw = h("label", { class: "switch dev-switch", title: "key চালু/বন্ধ" });
  sw.appendChild(cb);
  sw.appendChild(h("span", { class: "track" }));
  return sw;
}

function renderDevDashboard(view, box, data) {
  const reload = () => ViewsDevelopers.home(view);
  const act = (fn) => async () => { try { await fn(); } catch (e) { toast(e.message); } };

  function nameModal(title, initial, okLabel, onSave) {
    const f = h("input", { type: "text", maxlength: "40", placeholder: "যেমন: Mobile app" });
    f.value = initial || "";
    const saveBtn = h("button", { class: "btn btn-primary" }, [icon("check", "small"), okLabel]);
    const cancelBtn = h("button", { class: "btn btn-outline" }, [icon("x", "small"), "বাতিল"]);
    openModal({ title, body: h("div", { class: "field" }, [h("label", {}, "key-এর নাম"), f]), actions: [cancelBtn, saveBtn] });
    cancelBtn.onclick = closeModal;
    enterSubmits([f], saveBtn);
    saveBtn.onclick = async () => {
      saveBtn.disabled = true;
      try { await onSave(f.value); closeModal(); reload(); } catch (e) { toast(e.message); saveBtn.disabled = false; }
    };
    f.focus();
  }

  // ---- keys ----
  const keysCard = h("div", { class: "card stack" }, [
    h("div", { class: "card-head" }, [
      h("h3", {}, `আমার API key (${toBnDigits(data.keys.length)}/${devLimitText(data.maxKeys)})`),
      iconBtn("plus", "নতুন key তৈরি করুন", () => nameModal("নতুন key", "", "তৈরি করুন", (name) => API.post("/api/developer/keys", { name })), "icon-btn--primary"),
    ]),
  ]);
  if (!data.keys.length) keysCard.appendChild(h("p", { class: "muted small" }, "কোনো key নেই। উপরের + বাটন দিয়ে নতুন key তৈরি করুন।"));
  const list = h("div", { class: "dev-key-list" });
  data.keys.forEach((k) => {
    const full = data.report.keys.find((x) => x.id === k.id) || k;
    const active = k.status === "active";
    list.appendChild(h("div", { class: "dev-key-row" }, [
      h("span", { class: "dev-key-row__icon" }, icon("key-round")),
      h("div", { class: "dev-key-row__main" }, [
        h("div", { class: "res-title" }, [h("b", {}, k.name), h("span", { class: "badge " + (active ? "badge-on" : "badge-off") }, DEV_KEY_STATUS[k.status])]),
        h("div", { class: "small muted" }, k.lastUsedAt ? "সর্বশেষ ব্যবহার: " + bnDateTime(k.lastUsedAt) : "এখনো ব্যবহার হয়নি"),
      ]),
      h("div", { class: "dev-key-row__actions" }, [
        keySwitch(k),
        iconBtn("clipboard", "key কপি করুন", act(async () => {
          const r = await API.get(`/api/developer/keys/${k.id}/reveal`);
          try { await copyText(r.key); toast("কপি হয়েছে"); } catch { infoModal("key কপি করে নিন:", { title: k.name, copyValue: r.key }); }
        })),
        iconBtn("refresh-cw", "রিজেনারেট (নতুন key, পুরনোটি বন্ধ)", act(async () => {
          if (!(await confirmModal("নতুন key তৈরি হবে এবং পুরনোটি সাথে সাথে কাজ করা বন্ধ করবে। চালিয়ে যাবেন?", { confirmLabel: "রিজেনারেট" }))) return;
          await API.post(`/api/developer/keys/${k.id}/regenerate`, {}); toast("নতুন key তৈরি হয়েছে"); reload();
        })),
        iconBtn("pencil", "নাম বদলান", () => nameModal("key-এর নাম বদলান", k.name, "সংরক্ষণ", (name) => API.put(`/api/developer/keys/${k.id}`, { name }))),
        iconBtn("bar-chart-3", "এই key-এর ইউসেজ", () => simpleModal(`ইউসেজ - ${k.name}`, usageTable(full.endpoints || {}, data.endpoints))),
        iconBtn("trash-2", "ডিলিট করুন", act(async () => {
          if (!(await confirmModal(`"${k.name}" key ডিলিট করবেন?`))) return;
          await API.del(`/api/developer/keys/${k.id}`); toast("ডিলিট হয়েছে"); reload();
        }), "icon-btn--danger"),
      ]),
    ]));
  });
  keysCard.appendChild(list);
  box.appendChild(keysCard);

  // ---- usage: only the meters; details are one click away ----
  const l = data.limits, u = data.used;
  const meters = h("div", { class: "dev-meters" }, [
    devUsageBar("এই মাসের ব্যবহার", u.month, l.month),
    l.total > 0 ? devUsageBar("মোট ব্যবহার", u.total, l.total) : h("div", { class: "small" }, `মোট ব্যবহার: ${toBnDigits(u.total)}`),
  ]);
  data.endpoints.forEach((ep) => {
    const le = l.perEndpoint[ep];
    if (le.month > 0) meters.appendChild(devUsageBar(`${DEV_ENDPOINT_NAMES[ep]} - এই মাস`, u.perEndpoint[ep].month, le.month));
    if (le.total > 0) meters.appendChild(devUsageBar(`${DEV_ENDPOINT_NAMES[ep]} - মোট`, u.perEndpoint[ep].total, le.total));
  });
  const detailBtn = h("button", { class: "btn btn-outline btn-sm btn-inline" }, [icon("bar-chart-3", "small"), "বিস্তারিত"]);
  detailBtn.onclick = () => {
    // All keys (including deleted and old ones) added together.
    const sum = {};
    data.report.keys.forEach((k) => Object.entries(k.endpoints).forEach(([ep, e]) => {
      const s = sum[ep] || (sum[ep] = { today: 0, d7: 0, month: 0, total: 0 });
      s.today += e.today; s.d7 += e.d7; s.month += e.month; s.total += e.total;
    }));
    const body = h("div", { class: "stack" }, [h("div", { class: "small muted" }, "আপনার সব key মিলিয়ে (মুছে ফেলা ও পুরনো key-সহ)"), usageTable(sum, data.endpoints), monthTotalsLine(data.report)]);
    simpleModal("আমার API ইউসেজ - বিস্তারিত", body);
  };
  box.appendChild(h("div", { class: "card stack" }, [
    h("div", { class: "card-head" }, [h("h3", {}, "আমার API ইউসেজ"), detailBtn]),
    meters,
    h("p", { class: "small muted" }, "মাসিক লিমিট প্রতি মাসের ১ তারিখ (বাংলাদেশ সময়) রাতে নতুন হয়। শুধু সফল কল গণনা হয়।"),
  ]));
}

// ------------------------------------------------------------------ DOCS
// Swagger UI lives in its own static page so the app's styles don't clash.
ViewsDevelopers.docs = function (view) {
  view.innerHTML = "";
  view.classList.add("view--wide");
  if (APP.user) view.appendChild(h("a", { href: "/developers", "data-link": "", class: "back-link" }, [icon("chevron-left", "small"), " Developers"]));
  view.appendChild(h("iframe", { src: "/api-docs.html", class: "dev-docs-frame", title: "BloodNet Developer API" }));
  view.appendChild(h("p", { class: "small muted" }, [
    "OpenAPI file: ", h("a", { href: "/api/v1/openapi.json", target: "_blank", rel: "noopener" }, "/api/v1/openapi.json"),
    " (import it into Postman or other tools).",
  ]));
  refreshIcons();
};
