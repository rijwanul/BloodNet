// Admin: ডেভেলপারস (approvals, all developers, API usage, limits, settings).

const DEV_STATUS_LABELS = { pending: "অপেক্ষমান", approved: "চালু", rejected: "বাতিল", suspended: "সাসপেন্ড" };

ViewsAdmin.developers = async function (view) {
  const content = adminPage(view, "ডেভেলপারস", "/admin/developers");
  const tabsBar = h("div", { class: "tabs" });
  const area = h("div");
  content.appendChild(tabsBar);
  content.appendChild(area);

  let tab = "pending";
  const TABS = [["pending", "অপেক্ষমান"], ["all", "সব ডেভেলপার"], ["settings", "সেটিংস"]];

  function renderTabs(pendingCount) {
    tabsBar.innerHTML = "";
    TABS.forEach(([key, label]) => {
      const text = key === "pending" && pendingCount ? `${label} (${toBnDigits(pendingCount)})` : label;
      tabsBar.appendChild(h("button", { type: "button", class: key === tab ? "active" : "", onclick: () => { tab = key; show(); } }, text));
    });
  }

  async function show() {
    area.innerHTML = "";
    setLoading(area);
    try {
      const data = await API.get(`/api/admin/developers?filter=${tab === "pending" ? "pending" : "all"}`);
      renderTabs(data.pendingCount);
      area.innerHTML = "";
      if (tab === "settings") renderSettings(area, data);
      else renderList(area, data);
    } catch (e) { area.innerHTML = ""; area.appendChild(errorBanner(e.message)); }
    refreshIcons();
  }

  function limitInput(value, placeholder) {
    const f = h("input", { type: "number", min: "0", placeholder: placeholder || "" });
    f.value = value === null || value === undefined ? "" : value;
    return f;
  }

  // ---- popups ----
  async function openUsage(d) {
    let data;
    try { data = await API.get(`/api/admin/developers/${d.id}/usage`); } catch (e) { return toast(e.message); }
    const l = data.limits, u = data.used;
    const body = h("div", { class: "stack" }, [
      h("div", { class: "small" }, `এই মাস: ${toBnDigits(u.month)} / ${devLimitText(l.month)} - মোট: ${toBnDigits(u.total)} / ${devLimitText(l.total)}`),
      h("div", { class: "small muted" }, "ডেভেলপার > key-এর নাম > ব্যবহার। মুছে ফেলা ও পুরনো key-এর হিসাবও থাকে।"),
      renderUsageTree(data.report, data.endpoints),
    ]);
    const closeBtn = h("button", { class: "btn btn-outline" }, [icon("x", "small"), "বন্ধ করুন"]);
    openModal({ title: `API ইউসেজ - ${d.name}`, body, actions: [closeBtn] });
    closeBtn.onclick = closeModal;
  }

  function openLimits(d, data) {
    const s = data.settings;
    const maxF = limitInput(d.maxKeys, `ডিফল্ট: ${s.maxKeys}`);
    const monthF = limitInput(d.limitMonth, `ডিফল্ট: ${s.limitMonth}`);
    const totalF = limitInput(d.limitTotal, `ডিফল্ট: ${s.limitTotal}`);
    const epFields = {};
    const body = h("div", { class: "stack" }, [
      h("p", { class: "small muted" }, "ফাঁকা রাখলে সাইটের ডিফল্ট প্রযোজ্য হবে। ০ মানে আনলিমিটেড।"),
      h("div", { class: "field" }, [h("label", {}, "সর্বোচ্চ key সংখ্যা"), maxF]),
      h("div", { class: "field" }, [h("label", {}, "মাসিক লিমিট (সব এন্ডপয়েন্ট মিলিয়ে)"), monthF]),
      h("div", { class: "field" }, [h("label", {}, "মোট লিমিট (সব সময়, সব এন্ডপয়েন্ট মিলিয়ে)"), totalF]),
    ]);
    data.endpoints.forEach((ep) => {
      const o = d.endpointLimits[ep] || {};
      const m = limitInput(o.month, `ডিফল্ট: ${s.endpointMonth}`);
      const t = limitInput(o.total, `ডিফল্ট: ${s.endpointTotal}`);
      epFields[ep] = { m, t };
      body.appendChild(h("div", { class: "field" }, [h("label", {}, `${DEV_ENDPOINT_NAMES[ep]} - মাসিক / মোট`), h("div", { class: "dev-link-row" }, [m, t])]));
    });
    const saveBtn = h("button", { class: "btn btn-primary" }, [icon("save", "small"), "সংরক্ষণ করুন"]);
    const cancelBtn = h("button", { class: "btn btn-outline" }, [icon("x", "small"), "বন্ধ করুন"]);
    openModal({ title: `লিমিট - ${d.name}`, body, actions: [cancelBtn, saveBtn] });
    cancelBtn.onclick = closeModal;
    saveBtn.onclick = async () => {
      saveBtn.disabled = true;
      try {
        const endpointLimits = {};
        Object.entries(epFields).forEach(([ep, f]) => { endpointLimits[ep] = { month: f.m.value, total: f.t.value }; });
        await API.put(`/api/admin/developers/${d.id}/limits`, { maxKeys: maxF.value, limitMonth: monthF.value, limitTotal: totalF.value, endpointLimits });
        toast("সংরক্ষিত হয়েছে"); closeModal(); show();
      } catch (e) { toast(e.message); saveBtn.disabled = false; }
    };
  }

  function rejectFlow(d) {
    const reasonF = h("textarea", { rows: "3", maxlength: "200", placeholder: "বাতিলের কারণ লিখুন (ইউজার নোটিফিকেশনে দেখবেন)" });
    const okBtn = h("button", { class: "btn btn-danger" }, [icon("x", "small"), "বাতিল করুন"]);
    const noBtn = h("button", { class: "btn btn-outline" }, [icon("arrow-left", "small"), "ফিরে যান"]);
    openModal({ title: "বাতিলের কারণ", body: h("div", { class: "field" }, reasonF), actions: [noBtn, okBtn] });
    noBtn.onclick = closeModal;
    okBtn.onclick = async () => {
      okBtn.disabled = true;
      try { await API.post(`/api/admin/developers/${d.id}/reject`, { reason: reasonF.value }); toast("বাতিল হয়েছে"); closeModal(); show(); }
      catch (e) { toast(e.message); okBtn.disabled = false; }
    };
  }

  const act = (fn) => async () => { try { await fn(); show(); } catch (e) { toast(e.message); } };

  // ---- list ----
  function renderList(box, data) {
    if (!data.developers.length) { box.appendChild(h("p", { class: "muted" }, tab === "pending" ? "অনুমোদনের অপেক্ষায় কিছু নেই।" : "এখনো কোনো ডেভেলপার নেই।")); return; }
    data.developers.forEach((d) => {
      const userLink = d.username ? h("a", { href: "/" + d.username, "data-link": "" }, "@" + d.username) : h("span", {}, d.userDeleted ? d.accountName : "-");
      const details = h("div", { class: "stack small" }, [
        h("div", {}, ["মোবাইল: ", d.mobile]),
        h("div", {}, ["ফেইসবুক: ", h("a", { href: d.facebookUrl, target: "_blank", rel: "noopener noreferrer" }, d.facebookUrl)]),
        ...d.otherLinks.map((l) => h("div", {}, [(DEV_LINK_TYPES.find((t) => t[0] === l.type) || [0, "লিংক"])[1] + ": ", h("a", { href: l.url, target: "_blank", rel: "noopener noreferrer" }, l.url)])),
        h("div", {}, ["ব্যবহার: ", d.purpose]),
        d.rejectReason ? h("div", { style: "color:var(--danger)" }, "বাতিলের কারণ: " + d.rejectReason) : null,
      ]);
      const buttons = [];
      if (d.status === "pending" || d.status === "rejected") buttons.push(h("button", { class: "btn btn-sm btn-primary", onclick: act(() => API.post(`/api/admin/developers/${d.id}/approve`, {})) }, [icon("check", "small"), "অনুমোদন"]));
      if (d.status === "pending") buttons.push(h("button", { class: "btn btn-sm btn-danger", onclick: () => rejectFlow(d) }, [icon("x", "small"), "বাতিল"]));
      if (d.status === "approved") buttons.push(h("button", { class: "btn btn-sm btn-outline", onclick: act(() => API.post(`/api/admin/developers/${d.id}/suspend`, {})) }, [icon("pause", "small"), "সাসপেন্ড"]));
      if (d.status === "suspended") buttons.push(h("button", { class: "btn btn-sm btn-outline", onclick: act(() => API.post(`/api/admin/developers/${d.id}/unsuspend`, {})) }, [icon("play", "small"), "আবার চালু করুন"]));
      buttons.push(h("button", { class: "btn btn-sm btn-outline", onclick: () => openUsage(d) }, [icon("bar-chart-3", "small"), "API ইউসেজ"]));
      buttons.push(h("button", { class: "btn btn-sm btn-outline", onclick: () => openLimits(d, data) }, [icon("sliders-horizontal", "small"), "লিমিট"]));
      box.appendChild(h("div", { class: "card stack" }, [
        h("div", { class: "res-title" }, [
          h("b", {}, d.name),
          h("span", { class: "badge " + (d.status === "approved" ? "badge-on" : d.status === "pending" ? "badge-snoozed" : "badge-off") }, DEV_STATUS_LABELS[d.status] || d.status),
        ]),
        h("div", { class: "small muted" }, [userLink, ` - key: ${toBnDigits(d.keyCount)}টি - মোট হিট: ${toBnDigits(d.totalHits)}`]),
        h("details", {}, [h("summary", { class: "small" }, "আবেদনের তথ্য"), details]),
        h("div", { class: "btn-row", style: "flex-wrap:wrap" }, buttons),
      ]));
    });
  }

  // ---- settings ----
  function renderSettings(box, data) {
    const s = data.settings;
    const enabledCb = h("input", { type: "checkbox", id: "devEnabledCb" }); enabledCb.checked = s.enabled;
    const autoCb = h("input", { type: "checkbox", id: "devAutoCb" }); autoCb.checked = s.autoApprove;
    const maxF = limitInput(s.maxKeys), monthF = limitInput(s.limitMonth), totalF = limitInput(s.limitTotal);
    const epMonthF = limitInput(s.endpointMonth), epTotalF = limitInput(s.endpointTotal);
    const saveBtn = h("button", { class: "btn btn-primary" }, [icon("save", "small"), "সংরক্ষণ করুন"]);
    box.appendChild(h("div", { class: "card stack" }, [
      h("label", { class: "checkbox-row", for: "devEnabledCb" }, [enabledCb, h("span", { class: "lbl" }, "ডেভেলপার সুবিধা চালু (বন্ধ করলে সব API কল বন্ধ হবে)")]),
      h("label", { class: "checkbox-row", for: "devAutoCb" }, [autoCb, h("span", { class: "lbl" }, "স্বয়ংক্রিয় অনুমোদন (বন্ধ থাকলে অ্যাডমিন অনুমোদন করতে হবে)")]),
      h("p", { class: "small muted" }, "নিচের মানগুলো সব ডেভেলপারের ডিফল্ট। ০ মানে আনলিমিটেড। মাসিক লিমিট প্রতি মাসের ১ তারিখ রাতে (বাংলাদেশ সময়) নতুন হয়। কাউকে আলাদা লিমিট দিতে তার কার্ডের \"লিমিট\" বাটন ব্যবহার করুন।"),
      h("div", { class: "field" }, [h("label", {}, "সর্বোচ্চ key সংখ্যা"), maxF]),
      h("div", { class: "field" }, [h("label", {}, "মাসিক লিমিট (সব এন্ডপয়েন্ট মিলিয়ে)"), monthF]),
      h("div", { class: "field" }, [h("label", {}, "মোট লিমিট (সব সময়, সব এন্ডপয়েন্ট মিলিয়ে)"), totalF]),
      h("div", { class: "field" }, [h("label", {}, "প্রতি এন্ডপয়েন্টের মাসিক লিমিট"), epMonthF]),
      h("div", { class: "field" }, [h("label", {}, "প্রতি এন্ডপয়েন্টের মোট লিমিট"), epTotalF]),
      saveBtn,
    ]));
    saveBtn.onclick = async () => {
      saveBtn.disabled = true;
      try {
        await API.put("/api/admin/developers/settings", {
          enabled: enabledCb.checked, autoApprove: autoCb.checked, maxKeys: maxF.value, limitMonth: monthF.value,
          limitTotal: totalF.value, endpointMonth: epMonthF.value, endpointTotal: epTotalF.value,
        });
        toast("সংরক্ষিত হয়েছে"); show();
      } catch (e) { toast(e.message); } finally { saveBtn.disabled = false; }
    };
  }

  await show();
};
