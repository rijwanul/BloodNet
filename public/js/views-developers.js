// ডেভেলপারস: registration, API keys, usage and a link to the API docs.
const ViewsDevelopers = {};

const DEV_ENDPOINT_NAMES = { resources: "/resources", stats_donors: "/stats/donors" };
const DEV_KEY_STATUS = { active: "চালু", disabled: "বন্ধ", retired: "পুরনো (রিজেনারেট হয়েছে)", deleted: "মুছে ফেলা" };
const DEV_LINK_TYPES = [["linkedin", "LinkedIn"], ["github", "GitHub"], ["website", "ওয়েবসাইট"], ["other", "অন্যান্য"]];

function devLimitText(n) { return n > 0 ? toBnDigits(n) : "আনলিমিটেড"; }

function devBack(view, title) {
  view.innerHTML = "";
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
  return h("a", { href: "/developers/docs", "data-link": "", class: "btn btn-outline" }, "API Docs (English)");
}

// ------------------------------------------------------------------ HOME
ViewsDevelopers.home = async function (view) {
  devBack(view, "ডেভেলপারস");
  const box = h("div");
  view.appendChild(box);
  const data = await API.get("/api/developer/me");
  box.appendChild(h("div", { class: "btn-row", style: "margin-bottom:12px" }, [docsLinkButton()]));

  if (!data.enabled) { box.appendChild(h("div", { class: "banner" }, "ডেভেলপার সুবিধা এখন বন্ধ আছে।")); return; }
  const dev = data.developer;
  if (!dev || dev.status === "rejected") return renderDevForm(view, box, data);
  if (dev.status === "pending") {
    box.appendChild(h("div", { class: "card stack" }, [
      h("b", {}, "আপনার আবেদন অনুমোদনের অপেক্ষায় আছে"),
      h("p", { class: "muted small" }, "অ্যাডমিন অনুমোদন করলে আপনি নোটিফিকেশন পাবেন এবং এখানে আপনার API কী দেখা যাবে।"),
    ]));
    return;
  }
  if (dev.status === "suspended") {
    box.appendChild(h("div", { class: "banner banner-error" }, "আপনার ডেভেলপার একাউন্ট সাময়িকভাবে বন্ধ আছে।"));
    return;
  }
  renderDevDashboard(view, box, data);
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
  const purposeF = h("textarea", { rows: "4", maxlength: "1000", placeholder: "যেমন: রক্তদাতা খোঁজার একটি মোবাইল অ্যাপে ব্যবহার করব..." }); purposeF.value = (dev && dev.purpose) || "";

  const linkRows = h("div", { class: "stack" });
  const links = [];
  function addLinkRow(type, url) {
    const typeSel = resSelect(DEV_LINK_TYPES, type || "github");
    const urlF = h("input", { type: "text", placeholder: "https://..." }); urlF.value = url || "";
    const row = h("div", { class: "dev-link-row" }, [typeSel, urlF]);
    links.push({ typeSel, urlF });
    linkRows.appendChild(row);
  }
  ((dev && dev.otherLinks) || []).forEach((l) => addLinkRow(l.type, l.url));
  if (!links.length) addLinkRow("github", "");
  const addLinkBtn = h("button", { type: "button", class: "btn btn-sm btn-outline", onclick: () => { if (links.length < 4) addLinkRow("website", ""); } }, "আরো লিংক যোগ করুন");

  const submitBtn = h("button", { class: "btn btn-primary" }, "আবেদন জমা দিন");
  const card = h("div", { class: "card stack" }, [
    h("p", { class: "muted small" }, "ডেভেলপার হিসেবে রেজিস্ট্রেশন করলে আপনি BloodNet-এর API ব্যবহারের জন্য কী পাবেন।"),
    h("div", { class: "field" }, [h("label", {}, "নাম"), nameF]),
    h("div", { class: "field" }, [h("label", {}, "ইউজারনেম"), userF]),
    h("div", { class: "field" }, [h("label", {}, "মোবাইল নাম্বার"), mobF]),
    h("div", { class: "field" }, [h("label", {}, "ফেইসবুক একাউন্ট লিংক"), fbF]),
    h("div", { class: "field" }, [h("label", {}, "অন্য লিংক (ঐচ্ছিক)"), linkRows, addLinkBtn]),
    h("div", { class: "field" }, [h("label", {}, "API কোথায় ব্যবহার করবেন?"), purposeF]),
    submitBtn,
  ]);
  box.appendChild(card);
  submitBtn.onclick = async () => {
    submitBtn.disabled = true;
    try {
      const res = await API.post("/api/developer/register", {
        username: data.user.username,
        name: nameF.value, mobile: mobF.value.trim(), facebookUrl: fbF.value, purpose: purposeF.value,
        otherLinks: links.map((l) => ({ type: l.typeSel.value, url: l.urlF.value })),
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

// Shared usage tables: developer > key name > per-endpoint numbers.
function renderUsageTree(report, endpoints) {
  const wrap = h("div", { class: "stack" });
  if (!report.keys.length) wrap.appendChild(h("p", { class: "muted small" }, "এখনো কোনো কী নেই।"));
  report.keys.forEach((k) => {
    const rows = endpoints.map((ep) => {
      const e = k.endpoints[ep] || { today: 0, d7: 0, month: 0, total: 0 };
      return h("tr", {}, [
        h("td", {}, DEV_ENDPOINT_NAMES[ep] || ep),
        h("td", {}, toBnDigits(e.today)), h("td", {}, toBnDigits(e.d7)), h("td", {}, toBnDigits(e.month)), h("td", {}, toBnDigits(e.total)),
      ]);
    });
    wrap.appendChild(h("div", { class: "dev-usage-key" }, [
      h("div", { class: "res-title" }, [h("b", {}, k.name), h("span", { class: "badge " + (k.status === "active" ? "badge-on" : "badge-off") }, DEV_KEY_STATUS[k.status] || k.status)]),
      h("div", { class: "table-scroll" }, h("table", { class: "dev-table" }, [
        h("thead", {}, h("tr", {}, ["এন্ডপয়েন্ট", "আজ", "৭ দিন", "এই মাস", "মোট"].map((t) => h("th", {}, t)))),
        h("tbody", {}, rows),
      ])),
    ]));
  });
  if (report.months && report.months.length) {
    const byMonth = {};
    report.months.forEach((m) => { byMonth[m.month] = (byMonth[m.month] || 0) + m.count; });
    wrap.appendChild(h("div", { class: "small muted" }, "মাস অনুযায়ী মোট: " + Object.entries(byMonth).map(([m, c]) => `${m}: ${toBnDigits(c)}`).join(" | ")));
  }
  return wrap;
}

function renderDevDashboard(view, box, data) {
  const reload = () => ViewsDevelopers.home(view);

  // ---- keys ----
  const keysCard = h("div", { class: "card stack" }, [h("h3", {}, `আমার API কী (${toBnDigits(data.keys.length)}/${devLimitText(data.maxKeys)})`)]);
  if (!data.keys.length) keysCard.appendChild(h("p", { class: "muted small" }, "কোনো কী নেই। নিচে থেকে নতুন কী তৈরি করুন।"));
  data.keys.forEach((k) => {
    const nameF = h("input", { type: "text", maxlength: "40" }); nameF.value = k.name;
    const shown = h("code", { class: "dev-key", style: "display:none" });
    const act = (fn) => async () => { try { await fn(); } catch (e) { toast(e.message); } };
    const row = h("div", { class: "dev-key-card" }, [
      h("div", { class: "res-title" }, [
        h("b", {}, k.name),
        h("span", { class: "badge " + (k.status === "active" ? "badge-on" : "badge-off") }, DEV_KEY_STATUS[k.status]),
      ]),
      h("div", { class: "small muted" }, k.lastUsedAt ? "সর্বশেষ ব্যবহার: " + bnDateTime(k.lastUsedAt) : "এখনো ব্যবহার হয়নি"),
      shown,
      h("div", { class: "btn-row dev-key-actions" }, [
        h("button", { class: "btn btn-sm btn-primary", onclick: act(async () => {
          const r = await API.get(`/api/developer/keys/${k.id}/reveal`);
          shown.textContent = r.key; shown.style.display = "block";
          await copyText(r.key).then(() => toast("কপি হয়েছে")).catch(() => toast("কী নিচে দেখানো হয়েছে, কপি করে নিন"));
        }) }, "কী কপি"),
        h("button", { class: "btn btn-sm btn-outline", onclick: act(async () => {
          await API.put(`/api/developer/keys/${k.id}`, { status: k.status === "active" ? "disabled" : "active" }); reload();
        }) }, k.status === "active" ? "বন্ধ করুন" : "চালু করুন"),
        h("button", { class: "btn btn-sm btn-outline", onclick: act(async () => {
          if (!(await confirmModal("নতুন কী তৈরি হবে এবং পুরনোটি সাথে সাথে কাজ করা বন্ধ করবে। চালিয়ে যাবেন?", { confirmLabel: "রিজেনারেট" }))) return;
          await API.post(`/api/developer/keys/${k.id}/regenerate`, {}); toast("নতুন কী তৈরি হয়েছে"); reload();
        }) }, "রিজেনারেট"),
        h("button", { class: "btn btn-sm btn-danger", onclick: act(async () => {
          if (!(await confirmModal(`"${k.name}" কী ডিলিট করবেন?`))) return;
          await API.del(`/api/developer/keys/${k.id}`); toast("ডিলিট হয়েছে"); reload();
        }) }, "ডিলিট"),
      ]),
      h("div", { class: "dev-rename" }, [nameF, h("button", { class: "btn btn-sm btn-outline", onclick: act(async () => {
        await API.put(`/api/developer/keys/${k.id}`, { name: nameF.value }); toast("নাম বদলেছে"); reload();
      }) }, "নাম বদলান")]),
    ]);
    keysCard.appendChild(row);
  });
  const newName = h("input", { type: "text", maxlength: "40", placeholder: "নতুন কী-এর নাম (যেমন: Mobile app)" });
  const newBtn = h("button", { class: "btn btn-primary" }, "কী তৈরি করুন");
  keysCard.appendChild(h("div", { class: "field" }, [newName]));
  keysCard.appendChild(newBtn);
  enterSubmits([newName], newBtn);
  newBtn.onclick = async () => {
    try { await API.post("/api/developer/keys", { name: newName.value }); toast("কী তৈরি হয়েছে"); reload(); } catch (e) { toast(e.message); }
  };
  box.appendChild(keysCard);

  // ---- usage ----
  const l = data.limits, u = data.used;
  const usageCard = h("div", { class: "card stack" }, [
    h("h3", {}, "আমার API ইউসেজ"),
    devUsageBar("এই মাসের ব্যবহার", u.month, l.month),
    l.total > 0 ? devUsageBar("মোট ব্যবহার", u.total, l.total) : h("div", { class: "small" }, `মোট ব্যবহার: ${toBnDigits(u.total)}`),
  ]);
  data.endpoints.forEach((ep) => {
    const le = l.perEndpoint[ep];
    if (le.month > 0) usageCard.appendChild(devUsageBar(`${DEV_ENDPOINT_NAMES[ep]} - এই মাস`, u.perEndpoint[ep].month, le.month));
    if (le.total > 0) usageCard.appendChild(devUsageBar(`${DEV_ENDPOINT_NAMES[ep]} - মোট`, u.perEndpoint[ep].total, le.total));
  });
  usageCard.appendChild(h("p", { class: "small muted" }, "মাসিক লিমিট প্রতি মাসের ১ তারিখ (বাংলাদেশ সময়) রাতে নতুন হয়। শুধু সফল কল গণনা হয়।"));
  usageCard.appendChild(renderUsageTree(data.report, data.endpoints));
  box.appendChild(usageCard);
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
};
