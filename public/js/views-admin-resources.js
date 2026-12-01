// Admin: রিসোর্সেস (approvals, all resources, categories, settings).

// Drag-and-drop reordering (mouse + touch) for a container whose children
// carry data-id and contain a .drag-handle. Calls onDone(idsInNewOrder).
function makeSortable(container, onDone) {
  container.addEventListener("pointerdown", (e) => {
    const handle = e.target.closest(".drag-handle");
    if (!handle) return;
    const item = handle.closest("[data-id]");
    if (!item || item.parentElement !== container) return;
    e.preventDefault();
    handle.setPointerCapture(e.pointerId);
    item.classList.add("dragging");
    const move = (ev) => {
      const y = ev.clientY;
      let before = null;
      for (const sib of container.children) {
        if (sib === item || !sib.dataset.id) continue;
        const r = sib.getBoundingClientRect();
        if (y < r.top + r.height / 2) { before = sib; break; }
      }
      if (before) container.insertBefore(item, before); else container.appendChild(item);
    };
    const up = () => {
      handle.removeEventListener("pointermove", move);
      handle.removeEventListener("pointerup", up);
      handle.removeEventListener("pointercancel", up);
      item.classList.remove("dragging");
      onDone([...container.children].map((c) => c.dataset.id).filter(Boolean));
    };
    handle.addEventListener("pointermove", move);
    handle.addEventListener("pointerup", up);
    handle.addEventListener("pointercancel", up);
  });
}

const RES_FIELD_LABELS = { name: "নাম", url: "লিংক", description: "বিবরণ", logo_url: "লোগো", category_id: "ক্যাটাগরি", division: "বিভাগ", area: "এলাকা" };

ViewsAdmin.resources = async function (view) {
  const content = adminPage(view, "রিসোর্সেস", "/admin/resources");
  const tabsBar = h("div", { class: "tabs" });
  const area = h("div");
  content.appendChild(tabsBar);
  content.appendChild(area);

  let tab = "pending";
  const TABS = [["pending", "অপেক্ষমান"], ["all", "সব রিসোর্স"], ["categories", "ক্যাটাগরি"], ["settings", "সেটিংস"]];

  function renderTabs(pendingCount) {
    tabsBar.innerHTML = "";
    TABS.forEach(([key, label]) => {
      const text = key === "pending" && pendingCount ? `${label} (${toBnDigits(pendingCount)})` : label;
      const b = h("button", { type: "button", class: key === tab ? "active" : "", onclick: () => { tab = key; show(); } }, text);
      tabsBar.appendChild(b);
    });
  }

  async function show() {
    area.innerHTML = "";
    setLoading(area);
    try {
      const data = await API.get(`/api/admin/resources?filter=${tab === "pending" ? "pending" : "all"}`);
      renderTabs(data.pendingCount);
      area.innerHTML = "";
      if (tab === "pending") renderPending(area, data);
      else if (tab === "all") renderAll(area, data);
      else if (tab === "categories") renderCategories(area, data);
      else renderSettings(area, data);
    } catch (e) { area.innerHTML = ""; area.appendChild(errorBanner(e.message)); }
    refreshIcons();
  }

  // ---- shared edit form (a modal) ----
  function openEditor(r, data, opts) {
    const o = opts || {};
    const p = r && r.pendingEdit ? r.pendingEdit : {};
    const v = (js, db) => (p[db] !== undefined ? p[db] : r ? r[js] : "");
    const changed = (db) => p[db] !== undefined;
    const mark = (db, el) => {
      const wrap = h("div", { class: "field" + (changed(db) ? " res-changed" : "") }, [h("label", {}, RES_FIELD_LABELS[db] + (changed(db) ? " (এডিট করা হয়েছে)" : "")), el]);
      return wrap;
    };
    const nameF = h("input", { type: "text" }); nameF.value = v("name", "name") || "";
    const urlF = h("input", { type: "text" }); urlF.value = v("url", "url") || "";
    const descF = h("textarea", { rows: "3" }); descF.value = v("description", "description") || "";
    const img = resImageField(v("logoUrl", "logo_url") || "");
    const catSel = resSelect(data.categories.map((c) => [c.id, c.name]), v("categoryId", "category_id") || "", "ক্যাটাগরি বেছে নিন");
    const divSel = resSelect(data.divisions.map((d) => [d, d]), v("division", "division") || "", "বিভাগ বেছে নিন");
    const areaF = h("input", { type: "text" }); areaF.value = v("area", "area") || "";
    const seekCb = h("input", { type: "checkbox", id: "resSeekCb" }); seekCb.checked = r ? r.showInSeek : false;

    const body = h("div", { class: "stack" }, [
      mark("name", nameF), mark("url", urlF), mark("description", descF), mark("logo_url", img.el),
      mark("category_id", catSel), mark("division", divSel), mark("area", areaF),
      h("label", { class: "checkbox-row", for: "resSeekCb" }, [seekCb, h("span", { class: "lbl" }, "\"রক্ত দরকার\" পেজে দেখান (ডোনার না থাকলে)")]),
    ]);
    const saveBtn = h("button", { class: "btn btn-primary" }, [icon(o.approve ? "check" : (r ? "save" : "plus"), "small"), o.approve ? "অনুমোদন করুন" : (r ? "সংরক্ষণ" : "যোগ করুন")]);
    const cancelBtn = h("button", { class: "btn btn-outline" }, [icon("x", "small"), "বন্ধ করুন"]);
    openModal({ title: r ? "রিসোর্স এডিট" : "নতুন রিসোর্স", body, actions: [cancelBtn, saveBtn] });
    cancelBtn.onclick = closeModal;
    saveBtn.onclick = async () => {
      saveBtn.disabled = true;
      try {
        const payload = {
          name: nameF.value, url: urlF.value, description: descF.value, categoryId: catSel.value,
          division: divSel.value, area: areaF.value, showInSeek: seekCb.checked, ...img.getPayload(),
        };
        if (o.approve) payload.approve = true;
        if (r) await API.put(`/api/admin/resources/${r.id}`, payload);
        else await API.post("/api/admin/resources", payload);
        toast("সংরক্ষিত হয়েছে");
        closeModal();
        show();
      } catch (e) { toast(e.message); } finally { saveBtn.disabled = false; }
    };
  }

  async function rejectFlow(r) {
    const reasonF = h("textarea", { rows: "3", maxlength: "200", placeholder: "বাতিলের কারণ লিখুন (ইউজার নোটিফিকেশনে দেখবেন)" });
    const okBtn = h("button", { class: "btn btn-danger" }, [icon("x", "small"), "বাতিল করুন"]);
    const noBtn = h("button", { class: "btn btn-outline" }, [icon("arrow-left", "small"), "ফিরে যান"]);
    openModal({ title: "বাতিলের কারণ", body: h("div", { class: "field" }, reasonF), actions: [noBtn, okBtn] });
    noBtn.onclick = closeModal;
    okBtn.onclick = async () => {
      okBtn.disabled = true;
      try { await API.post(`/api/admin/resources/${r.id}/reject`, { reason: reasonF.value }); toast("বাতিল হয়েছে"); closeModal(); show(); }
      catch (e) { toast(e.message); okBtn.disabled = false; }
    };
  }

  function contributorText(r) {
    if (!r.contributor) return "অ্যাডমিন";
    const c = r.contributor;
    return [c.name, c.username ? "@" + c.username : "", c.mobile].filter(Boolean).join(" - ");
  }

  // ---- pending tab ----
  function renderPending(box, data) {
    if (!data.resources.length) { box.appendChild(h("p", { class: "muted" }, "অনুমোদনের অপেক্ষায় কিছু নেই।")); return; }
    data.resources.forEach((r) => {
      const isEdit = !!r.pendingEdit && r.status === "approved";
      const tag = isEdit
        ? h("span", { class: "badge badge-snoozed" }, "এডিট - আগে অনুমোদিত ছিল")
        : h("span", { class: "badge badge-bg" }, "নতুন সাবমিশন");
      const card = h("div", { class: "card stack" }, [
        h("div", { class: "res-title" }, [h("b", {}, r.name), tag]),
        h("div", { class: "small muted" }, "জমা দিয়েছেন: " + contributorText(r)),
      ]);
      if (isEdit) {
        const diff = h("div", { class: "res-diff" });
        Object.keys(r.pendingEdit).forEach((f) => {
          const cur = fieldDisplay(f, r[fieldKey(f)], data);
          const nxt = fieldDisplay(f, r.pendingEdit[f], data);
          diff.appendChild(h("div", { class: "res-diff__row" }, [
            h("div", { class: "small muted" }, RES_FIELD_LABELS[f] || f),
            h("div", { class: "res-diff__old" }, cur || "(খালি)"),
            h("div", { class: "res-diff__new" }, nxt || "(খালি)"),
          ]));
        });
        card.appendChild(diff);
      } else {
        card.appendChild(h("a", { href: r.url, target: "_blank", rel: "noopener noreferrer", class: "small res-url" }, r.url));
        if (r.description) card.appendChild(h("div", { class: "small" }, r.description));
        card.appendChild(h("div", { class: "small muted" }, [r.categoryName, r.division, r.area].filter(Boolean).join(" - ")));
      }
      card.appendChild(h("div", { class: "btn-row" }, [
        h("button", { class: "btn btn-sm btn-primary", onclick: () => openEditor(r, data, { approve: true }) }, [icon("check", "small"), "দেখুন ও অনুমোদন"]),
        h("button", { class: "btn btn-sm btn-danger", onclick: () => rejectFlow(r) }, [icon("x", "small"), "বাতিল"]),
      ]));
      box.appendChild(card);
    });
  }

  function fieldKey(dbKey) {
    return { name: "name", url: "url", description: "description", logo_url: "logoUrl", category_id: "categoryId", division: "division", area: "area" }[dbKey];
  }
  function fieldDisplay(dbKey, value, data) {
    if (dbKey === "category_id") { const c = data.categories.find((x) => x.id === Number(value)); return c ? c.name : ""; }
    return value == null ? "" : String(value);
  }

  // ---- all tab ----
  function renderAll(box, data) {
    box.appendChild(h("div", { class: "btn-row", style: "margin-bottom:12px" }, [
      h("button", { class: "btn btn-primary", onclick: () => openEditor(null, data) }, [icon("plus", "small"), "নতুন রিসোর্স যোগ করুন"]),
    ]));
    box.appendChild(h("p", { class: "small muted" }, "ক্রম বদলাতে বাম পাশের হ্যান্ডেল ধরে টেনে নামান। \"অ্যাডমিনের সাজানো\" সর্টিং বেছে নিলে এই ক্রম ব্যবহার হবে।"));
    const list = h("div", { class: "res-admin-list" });
    data.resources.forEach((r) => {
      const statusText = r.status === "pending" ? "অপেক্ষমান" : r.status === "rejected" ? "বাতিল" : (r.pendingEdit ? "এডিট অপেক্ষমান" : "অনুমোদিত");
      const delBtn = h("button", { class: "btn btn-sm btn-danger" }, [icon("trash-2", "small"), "ডিলিট"]);
      delBtn.onclick = async () => {
        if (!(await confirmModal(`"${r.name}" ডিলিট করবেন?`))) return;
        try { await API.del(`/api/admin/resources/${r.id}`); toast("ডিলিট হয়েছে"); show(); } catch (e) { toast(e.message); }
      };
      const row = h("div", { class: "card res-admin-row", "data-id": String(r.id) }, [
        h("span", { class: "drag-handle", title: "টেনে সাজান" }, icon("grip-vertical")),
        h("div", { class: "res-admin-row__main" }, [
          h("b", {}, r.name),
          h("div", { class: "small muted" }, [r.categoryName, r.division, statusText, r.showInSeek ? "রক্ত দরকার পেজে দেখায়" : "", r.contributor ? "কন্ট্রিবিউটর: " + contributorText(r) : ""].filter(Boolean).join(" - ")),
        ]),
        h("div", { class: "btn-row res-admin-row__actions" }, [
          h("button", { class: "btn btn-sm btn-outline", onclick: () => openEditor(r, data, { approve: r.status !== "approved" || !!r.pendingEdit }) }, [icon("pencil", "small"), "এডিট"]),
          delBtn,
        ]),
      ]);
      list.appendChild(row);
    });
    box.appendChild(list);
    makeSortable(list, async (ids) => {
      try { await API.post("/api/admin/resources/reorder", { ids }); toast("ক্রম সংরক্ষিত হয়েছে"); } catch (e) { toast(e.message); show(); }
    });
  }

  // ---- categories tab ----
  function renderCategories(box, data) {
    const list = h("div", { class: "res-admin-list" });
    data.categories.forEach((c) => {
      const nameF = h("input", { type: "text", maxlength: "40" }); nameF.value = c.name;
      const isOthers = c.name === "অন্যান্য";
      const row = h("div", { class: "card res-admin-row", "data-id": String(c.id) }, [
        h("span", { class: "drag-handle", title: "টেনে সাজান" }, icon("grip-vertical")),
        h("div", { class: "res-admin-row__main" }, nameF),
        h("div", { class: "btn-row res-admin-row__actions" }, [
          h("button", { class: "icon-btn", title: "সংরক্ষণ", "aria-label": "সংরক্ষণ", onclick: async () => { try { await API.put(`/api/admin/resource-categories/${c.id}`, { name: nameF.value }); toast("আপডেট হয়েছে"); } catch (e) { toast(e.message); } } }, icon("save", "small")),
          isOthers ? null : h("button", { class: "icon-btn icon-btn--danger", title: "ডিলিট", "aria-label": "ডিলিট", onclick: async () => {
            if (!(await confirmModal(`"${c.name}" ডিলিট করবেন? এই ক্যাটাগরির রিসোর্স "অন্যান্য"-তে চলে যাবে।`))) return;
            try { await API.del(`/api/admin/resource-categories/${c.id}`); toast("ডিলিট হয়েছে"); show(); } catch (e) { toast(e.message); }
          } }, icon("trash-2", "small")),
        ]),
      ]);
      list.appendChild(row);
    });
    box.appendChild(list);
    makeSortable(list, async (ids) => {
      try { await API.post("/api/admin/resource-categories/reorder", { ids }); toast("ক্রম সংরক্ষিত হয়েছে"); } catch (e) { toast(e.message); show(); }
    });
    const newF = h("input", { type: "text", maxlength: "40", placeholder: "নতুন ক্যাটাগরির নাম" });
    const addBtn = h("button", { class: "btn btn-primary" }, [icon("plus", "small"), "যোগ করুন"]);
    box.appendChild(h("div", { class: "card stack" }, [h("h3", {}, "নতুন ক্যাটাগরি"), h("div", { class: "field" }, newF), addBtn]));
    enterSubmits([newF], addBtn);
    addBtn.onclick = async () => {
      try { await API.post("/api/admin/resource-categories", { name: newF.value }); toast("যোগ হয়েছে"); show(); } catch (e) { toast(e.message); }
    };
  }

  // ---- settings tab ----
  function renderSettings(box, data) {
    const s = data.settings;
    const daysF = h("input", { type: "number", min: "0", max: "365" }); daysF.value = s.newDays;
    const sortSel = resSelect(Object.entries(RES_SORT_LABELS), s.defaultSort);
    const img = resImageField(s.defaultImage, { base64: "defaultImageBase64", url: "defaultImageUrl" });
    const saveBtn = h("button", { class: "btn btn-primary" }, [icon("save", "small"), "সংরক্ষণ করুন"]);
    box.appendChild(h("div", { class: "card stack" }, [
      h("div", { class: "field" }, [h("label", {}, "কত দিন পর্যন্ত \"নতুন\" দেখাবে"), daysF]),
      h("div", { class: "field" }, [h("label", {}, "ডিফল্ট সাজানো"), sortSel]),
      h("div", { class: "field" }, [h("label", {}, "ডিফল্ট ছবি (লোগো না থাকলে দেখাবে)"), img.el]),
      saveBtn,
    ]));
    saveBtn.onclick = async () => {
      saveBtn.disabled = true;
      try { await API.put("/api/admin/resources/settings", { newDays: daysF.value, defaultSort: sortSel.value, ...img.getPayload() }); toast("সংরক্ষিত হয়েছে"); show(); }
      catch (e) { toast(e.message); } finally { saveBtn.disabled = false; }
    };
  }

  await show();
};
