// রিসোর্সেস: public list, add/edit form and "আমার রিসোর্স".
const ViewsResources = {};

const RES_SORT_LABELS = {
  latest_top: "নতুন আগে",
  latest_bottom: "পুরনো আগে",
  az: "নাম (ক-হ / A-Z)",
  za: "নাম (হ-ক / Z-A)",
  manual: "ম্যানুয়াল",
};

// What visitors can choose: the admin's default order, or by name. The other
// orders (newest, oldest, manual) are only for the admin to pick as the default.
const RES_USER_SORT = { default: "ডিফল্ট", az: "A-Z", za: "Z-A" };

function resIsAdmin() {
  const u = APP.user;
  return !!(u && (u.isRootAdmin || (u.isAdmin && (u.permissions || []).includes("manage_external_sources"))));
}

// Header: logged-in users get the usual back link to "অন্যান্য"; guests get none.
function resHeader(view, title, backHref, backLabel) {
  view.innerHTML = "";
  if (APP.user) {
    view.appendChild(h("a", { href: backHref || "/more", "data-link": "", class: "back-link" }, [icon("chevron-left", "small"), " " + (backLabel || "অন্যান্য")]));
  }
  const head = h("div", { class: "res-head" }, [h("h2", {}, title)]);
  view.appendChild(head);
  return head;
}

// Logo / image picker: upload a file or paste a URL. getPayload() returns
// extra request fields ({ logoBase64 } or { logoUrl }), keyed by `keys`.
function resImageField(initialUrl, keys) {
  const k = Object.assign({ base64: "logoBase64", url: "logoUrl" }, keys || {});
  const preview = h("img", { class: "res-logo res-logo--lg", alt: "", style: initialUrl ? "" : "display:none" });
  if (initialUrl) preview.src = initialUrl;
  const fileInput = h("input", { type: "file", accept: "image/*" });
  const urlInput = h("input", { type: "text", placeholder: "ছবির লিংক দিন অথবা ছবি পেস্ট করুন (Ctrl+V)" });
  urlInput.value = initialUrl || "";
  const removeBtn = h("button", { type: "button", class: "btn btn-sm btn-outline", style: initialUrl ? "" : "display:none" }, [icon("trash-2", "small"), "ছবি সরান"]);
  let base64 = null;
  let changed = false;

  fileInput.onchange = async () => {
    const f = fileInput.files[0];
    if (!f) return;
    try {
      base64 = await downscaleImageToBase64(f, 400);
      preview.src = "data:image/jpeg;base64," + base64;
      preview.style.display = "";
      removeBtn.style.display = "";
      urlInput.value = "";
      changed = true;
    } catch { toast("ছবিটি পড়া যায়নি"); fileInput.value = ""; }
  };
  urlInput.oninput = () => {
    changed = true; base64 = null; fileInput.value = "";
    const v = urlInput.value.trim();
    if (/^https?:\/\//i.test(v)) { preview.src = v; preview.style.display = ""; removeBtn.style.display = ""; }
    else { preview.style.display = "none"; removeBtn.style.display = v ? "" : "none"; }
  };
  // Ctrl+V with a picture on the clipboard (e.g. a screenshot): upload it now
  // and put the resulting link in this box. Plain text pastes work as usual.
  urlInput.addEventListener("paste", async (e) => {
    const item = [...((e.clipboardData && e.clipboardData.items) || [])].find((i) => i.kind === "file" && i.type.startsWith("image/"));
    if (!item) return;
    const file = item.getAsFile();
    if (!file) return;
    e.preventDefault();
    const oldPlaceholder = urlInput.placeholder;
    urlInput.value = "";
    urlInput.placeholder = "ছবি আপলোড হচ্ছে...";
    urlInput.disabled = true;
    try {
      const b64 = await downscaleImageToBase64(file, 600);
      const r = await API.post("/api/upload-image", { imageBase64: b64 });
      base64 = null; fileInput.value = ""; changed = true;
      urlInput.value = r.url;
      preview.src = r.url; preview.style.display = ""; removeBtn.style.display = "";
      toast("ছবি আপলোড হয়েছে");
    } catch (err) {
      toast(err.message || "আপলোড ব্যর্থ হয়েছে");
    } finally {
      urlInput.disabled = false;
      urlInput.placeholder = oldPlaceholder;
    }
  });
  removeBtn.onclick = () => {
    base64 = null; changed = true; fileInput.value = ""; urlInput.value = "";
    preview.removeAttribute("src"); preview.style.display = "none"; removeBtn.style.display = "none";
  };

  const el = h("div", { class: "stack" }, [preview, fileInput, urlInput, removeBtn]);
  return {
    el,
    getPayload() {
      if (base64) return { [k.base64]: base64 };
      if (changed || initialUrl) return { [k.url]: urlInput.value.trim() };
      return {};
    },
  };
}

function resSelect(options, value, firstLabel) {
  const sel = h("select");
  if (firstLabel) sel.appendChild(h("option", { value: "" }, firstLabel));
  options.forEach(([v, label]) => sel.appendChild(h("option", { value: String(v) }, label)));
  if (value !== undefined && value !== null) sel.value = String(value);
  return sel;
}

function resCard(r, defaultImage) {
  const logoSrc = r.logoUrl || defaultImage;
  const logo = logoSrc
    ? h("img", { class: "res-logo", src: logoSrc, alt: "", loading: "lazy", onerror: (e) => { e.target.style.display = "none"; } })
    : h("span", { class: "res-logo res-logo--ph" }, icon("link"));
  const titleRow = h("div", { class: "res-title" }, [h("b", {}, r.name)]);
  if (r.isNew) titleRow.appendChild(h("span", { class: "badge badge-on res-new" }, "নতুন"));
  const meta = h("div", { class: "res-meta" }, [
    r.categoryName ? h("span", { class: "res-chip" }, r.categoryName) : null,
    h("span", { class: "res-chip" }, r.division),
    r.area ? h("span", { class: "res-chip" }, r.area) : null,
  ]);
  const body = h("div", { class: "res-body" }, [
    titleRow,
    r.description ? h("div", { class: "small res-desc" }, r.description) : null,
    meta,
    r.contributor ? h("div", { class: "res-by" }, "কন্ট্রিবিউটর: " + r.contributor) : null,
  ]);
  return h("a", { href: r.url, target: "_blank", rel: "noopener noreferrer", class: "res-card" }, [logo, body]);
}

// ------------------------------------------------------------------ LIST
ViewsResources.list = async function (view) {
  const head = resHeader(view, "রিসোর্সেস");
  if (resIsAdmin()) {
    head.appendChild(h("button", { type: "button", class: "res-gear", title: "সেটিংস", "aria-label": "সেটিংস", onclick: () => openResourceSettings(() => ViewsResources.list(view)) }, icon("settings")));
  }

  const actions = h("div", { class: "btn-row", style: "margin-bottom:12px; flex-wrap:wrap" }, [
    h("button", { class: "btn btn-primary", onclick: () => {
      if (!APP.user) { try { sessionStorage.setItem("bn_after_login", JSON.stringify({ path: "/resources/add", t: Date.now() })); } catch { /* ignore */ } navigate("/login"); }
      else navigate("/resources/add");
    } }, [icon("plus", "small"), "নতুন রিসোর্স"]),
  ]);
  if (APP.user) actions.appendChild(h("a", { href: "/resources/mine", "data-link": "", class: "btn btn-outline" }, [icon("list", "small"), "আমার রিসোর্স"]));
  view.appendChild(actions);

  const filters = h("div", { class: "res-filters" });
  const listBox = h("div", { class: "res-list" });
  const moreWrap = h("div", { class: "center", style: "margin:14px 0" });
  view.appendChild(filters);
  view.appendChild(listBox);
  view.appendChild(moreWrap);

  const state = { category: "", division: "", sort: "", page: 1 };
  let defaultImage = "";
  let built = false;
  const catSel = resSelect([], "", "সব ক্যাটাগরি");
  const divSel = resSelect([], "", "সব বিভাগ");
  const sortSel = h("select");

  async function load(append) {
    const qs = new URLSearchParams();
    if (state.category) qs.set("category", state.category);
    if (state.division) qs.set("division", state.division);
    if (state.sort) qs.set("sort", state.sort);
    qs.set("page", String(state.page));
    if (!append) { listBox.innerHTML = ""; setLoading(listBox); }
    moreWrap.innerHTML = "";
    let data;
    try { data = await API.get("/api/resources?" + qs.toString()); }
    catch (e) { listBox.innerHTML = ""; listBox.appendChild(errorBanner(e.message)); return; }
    defaultImage = data.settings.defaultImage || "";
    if (!built) {
      built = true;
      const fo = data.filterOptions || { categories: data.categories, divisions: data.divisions };
      Object.entries(RES_USER_SORT).forEach(([k2, label]) => sortSel.appendChild(h("option", { value: k2 }, label)));
      sortSel.value = "default";
      state.sort = "";
      // Filters are always shown (even with a single choice) so people can see
      // the list can be narrowed down once more resources arrive.
      fo.categories.forEach((c) => catSel.appendChild(h("option", { value: String(c.id) }, c.name)));
      filters.appendChild(h("div", { class: "field" }, [h("label", {}, "ক্যাটাগরি"), catSel]));
      fo.divisions.forEach((d) => divSel.appendChild(h("option", { value: d }, d)));
      filters.appendChild(h("div", { class: "field" }, [h("label", {}, "বিভাগ"), divSel]));
      filters.appendChild(h("div", { class: "field" }, [h("label", {}, "সর্টিং"), sortSel]));
    }
    if (!append) listBox.innerHTML = "";
    if (!data.resources.length && !append) {
      listBox.appendChild(h("p", { class: "muted center" }, "কোনো রিসোর্স পাওয়া যায়নি।"));
    }
    data.resources.forEach((r) => listBox.appendChild(resCard(r, defaultImage)));
    if (data.hasMore) {
      moreWrap.appendChild(h("button", { class: "btn btn-outline btn-sm", onclick: () => { state.page += 1; load(true); } }, [icon("chevrons-down", "small"), "আরো দেখুন"]));
    }
    refreshIcons();
  }

  catSel.onchange = () => { state.category = catSel.value; state.page = 1; load(false); };
  divSel.onchange = () => { state.division = divSel.value; state.page = 1; load(false); };
  sortSel.onchange = () => { state.sort = sortSel.value === "default" ? "" : sortSel.value; state.page = 1; load(false); };
  await load(false);
};

// Admin-only popup behind the gear icon: settings shared by everyone.
async function openResourceSettings(onSaved) {
  let data;
  try { data = await API.get("/api/admin/resources?filter=none"); } catch (e) { return toast(e.message); }
  const s = data.settings;
  const daysF = h("input", { type: "number", min: "0", max: "365" });
  daysF.value = s.newDays;
  const sortSel = resSelect(Object.entries(RES_SORT_LABELS), s.defaultSort);
  const img = resImageField(s.defaultImage, { base64: "defaultImageBase64", url: "defaultImageUrl" });
  const body = h("div", { class: "stack" }, [
    h("div", { class: "field" }, [h("label", {}, "কত দিন পর্যন্ত \"নতুন\" দেখাবে"), daysF, h("div", { class: "field-hint" }, "প্রথমবার অনুমোদনের পর এই কয়দিন নতুন লেখা থাকবে (০ দিলে কখনো না)।")]),
    h("div", { class: "field" }, [h("label", {}, "ডিফল্ট সাজানো"), sortSel]),
    h("div", { class: "field" }, [h("label", {}, "ডিফল্ট ছবি (লোগো না থাকলে দেখাবে)"), img.el]),
  ]);
  const saveBtn = h("button", { class: "btn btn-primary" }, [icon("save", "small"), "সংরক্ষণ করুন"]);
  const cancelBtn = h("button", { class: "btn btn-outline" }, [icon("x", "small"), "বন্ধ করুন"]);
  openModal({ title: "রিসোর্সেস সেটিংস", body, actions: [cancelBtn, saveBtn] });
  cancelBtn.onclick = closeModal;
  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    try {
      await API.put("/api/admin/resources/settings", { newDays: daysF.value, defaultSort: sortSel.value, ...img.getPayload() });
      toast("সংরক্ষিত হয়েছে");
      closeModal();
      if (onSaved) onSaved();
    } catch (e) { toast(e.message); } finally { saveBtn.disabled = false; }
  };
}

// ------------------------------------------------------------- ADD / EDIT
ViewsResources.form = async function (view) {
  const editId = parseInt(new URLSearchParams(location.search).get("id"), 10);
  resHeader(view, editId ? "রিসোর্স এডিট" : "নতুন রিসোর্স", "/resources", "রিসোর্সেস");

  const mine = await API.get("/api/resources/mine");
  let existing = null;
  if (editId) {
    existing = mine.resources.find((r) => r.id === editId);
    if (!existing) { view.appendChild(errorBanner("রিসোর্স পাওয়া যায়নি")); return; }
  }
  // Prefill an edit with the owner's latest (possibly still unapproved) values.
  const p = existing && existing.pendingEdit ? existing.pendingEdit : {};
  const val = (jsKey, dbKey) => (p[dbKey] !== undefined ? p[dbKey] : existing ? existing[jsKey] : "");

  const nameF = h("input", { type: "text", maxlength: "80" }); nameF.value = val("name", "name") || "";
  const urlF = h("input", { type: "text", placeholder: "https://..." }); urlF.value = val("url", "url") || "";
  const descF = h("textarea", { rows: "3", maxlength: "300" }); descF.value = val("description", "description") || "";
  const img = resImageField(val("logoUrl", "logo_url") || "");
  const catSel = resSelect(mine.categories.map((c) => [c.id, c.name]), val("categoryId", "category_id") || "", "ক্যাটাগরি বেছে নিন");
  const divSel = resSelect(mine.divisions.map((d) => [d, d]), val("division", "division") || "", "বিভাগ বেছে নিন");
  const areaF = h("input", { type: "text", maxlength: "100", placeholder: "যেমন: কক্সবাজার সদর" }); areaF.value = val("area", "area") || "";

  const card = h("div", { class: "card stack" });
  if (existing && existing.status === "approved") {
    card.appendChild(h("div", { class: "banner banner--chip" }, "এডিট করলে অ্যাডমিনের অনুমোদন লাগবে। অনুমোদনের আগে পুরনো তথ্যই সবাই দেখবে।"));
  }
  if (existing && existing.status === "rejected" && existing.rejectReason) {
    card.appendChild(h("div", { class: "banner banner-error" }, "বাতিলের কারণ: " + existing.rejectReason));
  }
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "রিসোর্সের নাম"), nameF]));
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "লিংক"), urlF]));
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "সংক্ষিপ্ত বিবরণ (ঐচ্ছিক)"), descF]));
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "লোগো (যদি থাকে)"), img.el]));
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "ক্যাটাগরি"), catSel]));
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "বিভাগ"), divSel]));
  card.appendChild(h("div", { class: "field" }, [h("label", {}, "এলাকা"), areaF]));
  const saveBtn = h("button", { class: "btn btn-primary" }, [icon(editId ? "save" : "send", "small"), editId ? "সংরক্ষণ করুন" : "জমা দিন"]);
  card.appendChild(saveBtn);
  enterSubmits([nameF, urlF, areaF], saveBtn);
  view.appendChild(card);

  saveBtn.onclick = async () => {
    saveBtn.disabled = true;
    try {
      const payload = { name: nameF.value, url: urlF.value, description: descF.value, categoryId: catSel.value, division: divSel.value, area: areaF.value, ...img.getPayload() };
      if (editId) await API.put(`/api/resources/${editId}`, payload);
      else await API.post("/api/resources", payload);
      toast(editId ? "সংরক্ষিত হয়েছে, অ্যাডমিনের অনুমোদনের পর দেখা যাবে" : "জমা হয়েছে, অ্যাডমিনের অনুমোদনের পর দেখা যাবে");
      navigate("/resources/mine");
    } catch (e) { toast(e.message); } finally { saveBtn.disabled = false; }
  };
};

// ------------------------------------------------------------------ MINE
ViewsResources.mine = async function (view) {
  resHeader(view, "আমার রিসোর্স", "/resources", "রিসোর্সেস");
  view.appendChild(h("div", { class: "btn-row", style: "margin-bottom:12px" }, [
    h("a", { href: "/resources/add", "data-link": "", class: "btn btn-primary" }, [icon("plus", "small"), "নতুন রিসোর্স"]),
  ]));
  const box = h("div", { class: "res-list" });
  view.appendChild(box);
  const data = await API.get("/api/resources/mine");
  if (!data.resources.length) box.appendChild(h("p", { class: "muted center" }, "আপনি এখনো কোনো রিসোর্স যুক্ত করেননি।"));

  data.resources.forEach((r) => {
    let statusEl;
    if (r.status === "pending") statusEl = h("span", { class: "badge badge-snoozed" }, "অনুমোদনের অপেক্ষায়");
    else if (r.status === "rejected") statusEl = h("span", { class: "badge badge-off" }, "বাতিল");
    else if (r.hasPendingEdit) statusEl = h("span", { class: "badge badge-snoozed" }, "এডিট অনুমোদনের অপেক্ষায়");
    else statusEl = h("span", { class: "badge badge-on" }, "অনুমোদিত");

    const delBtn = h("button", { class: "btn btn-sm btn-danger" }, [icon("trash-2", "small"), "ডিলিট"]);
    delBtn.onclick = async () => {
      if (!(await confirmModal(`"${r.name}" ডিলিট করবেন?`))) return;
      try { await API.del(`/api/resources/${r.id}`); toast("ডিলিট হয়েছে"); ViewsResources.mine(view); } catch (e) { toast(e.message); }
    };
    const card = h("div", { class: "card stack res-mine" }, [
      h("div", { class: "res-title" }, [h("b", {}, r.name), statusEl]),
      h("a", { href: r.url, target: "_blank", rel: "noopener noreferrer", class: "small res-url" }, r.url),
      r.status === "rejected" && r.rejectReason ? h("div", { class: "small", style: "color:var(--danger)" }, "কারণ: " + r.rejectReason) : null,
      h("div", { class: "btn-row" }, [
        h("a", { href: `/resources/edit?id=${r.id}`, "data-link": "", class: "btn btn-sm btn-outline" }, [icon("pencil", "small"), "এডিট"]),
        delBtn,
      ]),
    ]);
    box.appendChild(card);
  });
};
