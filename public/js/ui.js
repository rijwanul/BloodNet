// Small DOM + UI utility layer shared by every view module.

function h(tag, attrs = {}, children = []) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs || {})) {
    if (k === "class") el.className = v;
    else if (k === "html") el.innerHTML = v;
    else if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2), v);
    else if (v !== null && v !== undefined) el.setAttribute(k, v);
  }
  for (const c of [].concat(children)) {
    if (c === null || c === undefined) continue;
    el.appendChild(typeof c === "string" ? document.createTextNode(c) : c);
  }
  return el;
}

function icon(name, cls = "") {
  const s = document.createElement("i");
  s.setAttribute("data-lucide", name);
  if (cls) s.className = cls;
  return s;
}

let _iconRefreshQueued = false;
function refreshIcons() {
  // Guard against re-entrancy: lucide.createIcons() itself mutates the DOM
  // (swaps <i data-lucide> placeholders for <svg> elements), and without
  // this guard that mutation is picked up by the MutationObserver below,
  // which calls refreshIcons() again, which mutates the DOM again... an
  // infinite synchronous loop that hangs the tab before anything paints.
  if (_iconRefreshQueued) return;
  _iconRefreshQueued = true;
  requestAnimationFrame(() => {
    _iconRefreshQueued = false;
    // Nothing to convert: do nothing. (Important: see the note below.)
    if (!window.lucide || !document.querySelector("i[data-lucide]")) return;
    window.lucide.createIcons();
    // Recent Lucide versions leave data-lucide="name" on the <svg> they create,
    // and createIcons() replaces EVERY element that has it. Together with the
    // MutationObserver below that meant every icon on the page was deleted and
    // redrawn on every animation frame (hundreds of times a second). A click
    // whose mouse-down and mouse-up land on different (replaced) elements is
    // dropped by the browser, so clicking an icon (sidebar rail, the X on
    // banners, the admin shield) failed on desktop, while text buttons and
    // touch screens still worked. Dropping the attribute from the finished
    // icons makes them permanent: only new placeholders are ever converted.
    document.querySelectorAll("svg[data-lucide]").forEach((svg) => svg.removeAttribute("data-lucide"));
  });
}

// Icons are async in two ways: (1) the Lucide CDN script itself loads
// after our own JS runs, so early refreshIcons() calls are no-ops, and
// (2) every dynamic re-render (password fields, admin forms, modals, etc)
// creates fresh <i data-lucide> placeholders that need converting. Rather
// than sprinkle refreshIcons() after every single DOM mutation site (easy
// to miss - this is exactly why the password-eye icon was invisible until
// something else happened to trigger a refresh elsewhere), a single
// MutationObserver here catches every insertion automatically, and a
// one-time full sweep runs the moment the Lucide script finishes loading
// so anything rendered before the library was ready still gets its icons
// immediately instead of only on the next incidental refresh. refreshIcons()
// is debounced via requestAnimationFrame above so this observer firing
// repeatedly (including in response to lucide's own output) collapses into
// a single icon pass per frame instead of looping.
(function setupIconAutoRefresh() {
  const observer = new MutationObserver(() => refreshIcons());
  observer.observe(document.body, { childList: true, subtree: true });
  if (window.lucide) {
    refreshIcons(); // script already finished loading before this ran
  } else {
    const script = document.getElementById("lucideScript");
    if (script) script.addEventListener("load", refreshIcons);
  }
})();

let toastTimer = null;
function toast(msg) {
  const t = document.getElementById("toast");
  t.textContent = msg;
  t.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove("show"), 3200);
}

// Copies text to the clipboard and only shows successMsg if the copy
// genuinely succeeded. navigator.clipboard requires a secure context
// (HTTPS, or localhost specifically) - over plain HTTP on a bare local IP
// (e.g. testing from another device on the LAN during development) the
// API is simply absent, so `navigator.clipboard?.writeText(...)` used to
// silently no-op while the success toast still fired regardless, telling
// the person something copied when nothing did. This checks for actual
// availability first and shows failMsg instead when it's not there.
async function copyToClipboard(text, successMsg, failMsg) {
  if (!navigator.clipboard || !window.isSecureContext) {
    toast(failMsg || "কপি করা যায়নি এই ব্রাউজার/সংযোগে (HTTPS প্রয়োজন)");
    return false;
  }
  try {
    await navigator.clipboard.writeText(text);
    toast(successMsg);
    return true;
  } catch {
    toast(failMsg || "কপি করা যায়নি");
    return false;
  }
}

function pulseDivider(accent) {
  return h("svg", { class: "pulse-divider" + (accent ? " accent" : ""), viewBox: "0 0 300 28", preserveAspectRatio: "none", html:
    '<path d="M0 14 H100 L112 4 L124 24 L136 14 H300" />' });
}

function bloodGroupGrid(selected, onSelect) {
  const groups = ["A+","A-","B+","B-","O+","O-","AB+","AB-"];
  const grid = h("div", { class: "choice-grid" });
  groups.forEach((g) => {
    const btn = h("button", { type: "button", onclick: () => { onSelect(g); [...grid.children].forEach(c => c.classList.remove("selected")); btn.classList.add("selected"); } }, g);
    if (g === selected) btn.classList.add("selected");
    grid.appendChild(btn);
  });
  return grid;
}

async function fileToBase64(file) {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] || "");
    r.onerror = reject;
    r.readAsDataURL(file);
  });
}

// Loads an image file into a canvas, downsizes it so its longest side is
// at most maxDim pixels (upload-size images are never enlarged, only
// shrunk), and returns raw base64 JPEG data (no data: prefix). Used before
// profile-picture uploads so a full-resolution phone photo doesn't risk
// exceeding the Worker's request size limit, which previously failed
// completely silently.
async function downscaleImageToBase64(file, maxDim) {
  const dataUrl = await new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = reject;
    r.readAsDataURL(file);
  });
  const img = await new Promise((resolve, reject) => {
    const el = new Image();
    el.onload = () => resolve(el);
    el.onerror = reject;
    el.src = dataUrl;
  });
  let { width, height } = img;
  if (width > maxDim || height > maxDim) {
    const scale = maxDim / Math.max(width, height);
    width = Math.round(width * scale);
    height = Math.round(height * scale);
  }
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx2d = canvas.getContext("2d");
  ctx2d.fillStyle = "#ffffff"; // JPEG has no transparency: keep PNG logos from turning black
  ctx2d.fillRect(0, 0, width, height);
  ctx2d.drawImage(img, 0, 0, width, height);
  const jpegDataUrl = canvas.toDataURL("image/jpeg", 0.85);
  return jpegDataUrl.split(",")[1] || "";
}

const BN_DIGITS = ["০", "১", "২", "৩", "৪", "৫", "৬", "৭", "৮", "৯"];
// Icon for a call-status choice (seek page, seek list, call history).
function statusIcon(key) {
  return { no_answer: "phone-off", not_picked_up: "phone-missed", can_donate: "circle-check", cannot_donate: "circle-x" }[key] || "circle";
}

function toBnDigits(n) {
  return String(n).replace(/[0-9]/g, (d) => BN_DIGITS[+d]);
}

const BN_MONTHS = ["জানুয়ারি", "ফেব্রুয়ারি", "মার্চ", "এপ্রিল", "মে", "জুন", "জুলাই", "আগষ্ট", "সেপ্টেম্বর", "অক্টোবর", "নভেম্বর", "ডিসেম্বর"];

// Site-wide date format: "D Month YYYY" with the month name spelled out
// (e.g. "২০ আগষ্ট ২০২৬") - BN_MONTHS is defined below, next to
// bnDateTimeLong which uses the same table.
function bnDate(iso) {
  if (!iso) return "";
  // A plain 10-char date ("2026-08-19") has no time component and is
  // genuinely timezone-free (a donation date, a snooze-until DATE), so it's
  // parsed as local midnight on purpose - there's no "correct" UTC reading
  // of a bare date. A full timestamp ("2026-08-19 14:30:00"), however, is
  // always stored as UTC with no "Z" marker (see nowIso()) - appending "Z"
  // here is required, otherwise the browser parses it as LOCAL time and
  // every displayed date/time silently drifts by the browser's UTC offset
  // (the same class of bug that broke the ২/৬ ঘন্টা snooze countdown).
  const d = new Date(iso.length === 10 ? iso + "T00:00:00" : iso.replace(" ", "T") + "Z");
  const dd = String(d.getDate()).padStart(2, "0");
  const month = BN_MONTHS[d.getMonth()];
  const yyyy = d.getFullYear();
  return toBnDigits(`${dd} `) + month + toBnDigits(` ${yyyy}`);
}

// Same as bnDate but also shows the time, in the requester's local
// timezone (e.g. "১৯/০৮/২০২৬, ০৮:৪৫ PM") - used for call-history entries
// where the exact time matters, not just the day.
function bnDateTime(iso) {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? iso + "T00:00:00" : iso.replace(" ", "T") + "Z");
  const dd = String(d.getDate()).padStart(2, "0");
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const yyyy = d.getFullYear();
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, "0");
  const ampm = hours >= 12 ? "PM" : "AM";
  hours = hours % 12 || 12;
  return toBnDigits(`${dd}/${mm}/${yyyy}, ${String(hours).padStart(2, "0")}:${minutes} `) + ampm;
}

// Same as bnDateTime but spells the month out ("২১ আগষ্ট ২০২৬, ০৭:৪৯ AM")
// instead of a numeric DD/MM/YYYY - used where the extra length reads
// better, e.g. a single-column timestamp under a name in a table cell.
function bnDateTimeLong(iso) {
  if (!iso) return "";
  const d = new Date(iso.length === 10 ? iso + "T00:00:00" : iso.replace(" ", "T") + "Z");
  const dd = String(d.getDate()).padStart(2, "0");
  const month = BN_MONTHS[d.getMonth()];
  const yyyy = d.getFullYear();
  let hours = d.getHours();
  const minutes = String(d.getMinutes()).padStart(2, "0");
  const ampm = hours >= 12 ? "PM" : "AM";
  hours = hours % 12 || 12;
  return toBnDigits(`${dd} `) + month + toBnDigits(` ${yyyy}, ${String(hours).padStart(2, "0")}:${minutes} `) + ampm;
}

// Bengali duration formatter for countdowns, e.g.:
//   "১৭ ঘন্টা ২৯ মিনিট ১৩ সেকেন্ড"          (under a day)
//   "২ মাস ১২ দিন ২৩ ঘন্টা"                  (a month or more - no minutes/seconds)
//   "৫ দিন ৩ ঘন্টা"                          (a day or more but under a month)
function bnDuration(fromMs, toMs) {
  let diffMs = Math.max(0, toMs - fromMs);
  const totalMinutes = Math.floor(diffMs / 60000);
  const months = Math.floor(totalMinutes / (30 * 24 * 60));
  let rem = totalMinutes - months * 30 * 24 * 60;
  const days = Math.floor(rem / (24 * 60));
  rem -= days * 24 * 60;
  const hours = Math.floor(rem / 60);
  rem -= hours * 60;
  const minutes = rem;
  const seconds = Math.floor((diffMs % 60000) / 1000);

  if (months > 0) {
    return `${toBnDigits(months)} মাস ${toBnDigits(days)} দিন ${toBnDigits(hours)} ঘন্টা`;
  }
  if (days > 0) {
    return `${toBnDigits(days)} দিন ${toBnDigits(hours)} ঘন্টা`;
  }
  return `${toBnDigits(hours)} ঘন্টা ${toBnDigits(minutes)} মিনিট ${toBnDigits(seconds)} সেকেন্ড`;
}

function setLoading(container) {
  container.innerHTML = "";
  for (let i = 0; i < 3; i++) container.appendChild(h("div", { class: "skeleton", style: "margin-bottom:10px" }));
}

function errorBanner(message) {
  return h("div", { class: "banner banner-error" }, message);
}

// ---------------------------------------------------------------- MODALS
// A minimal, dependency-free modal system used in place of window.confirm/
// alert/prompt so the admin panel (and other flows) feel native rather than
// falling back to browser chrome. Only one modal is shown at a time.
function closeModal() {
  const existing = document.getElementById("modalRoot");
  if (existing) existing.remove();
}

function openModal({ title, body, actions }) {
  closeModal();
  const root = h("div", { id: "modalRoot", class: "modal-root" });
  const box = h("div", { class: "modal-box" });
  box.appendChild(h("div", { class: "modal-header" }, [
    h("h3", {}, title || ""),
    h("button", { class: "modal-close", "aria-label": "বন্ধ করুন", onclick: closeModal }, icon("x")),
  ]));
  const bodyWrap = h("div", { class: "modal-body" });
  if (body) bodyWrap.appendChild(body);
  box.appendChild(bodyWrap);
  if (actions && actions.length) {
    box.appendChild(h("div", { class: "modal-actions" }, actions));
  }
  root.appendChild(box);
  root.addEventListener("click", (e) => { if (e.target === root) closeModal(); });
  document.body.appendChild(root);
  refreshIcons();
  return root;
}

// Promise-based replacement for window.confirm with the app's own styling.
function confirmModal(message, opts = {}) {
  return new Promise((resolve) => {
    const yesBtn = h("button", { class: "btn btn-danger" }, [icon("check", "small"), opts.confirmLabel || "নিশ্চিত করুন"]);
    const noBtn = h("button", { class: "btn btn-outline" }, [icon("x", "small"), opts.cancelLabel || "বাতিল"]);
    openModal({
      title: opts.title || "নিশ্চিত করুন",
      body: h("p", {}, message),
      actions: [noBtn, yesBtn],
    });
    yesBtn.onclick = () => { closeModal(); resolve(true); };
    noBtn.onclick = () => { closeModal(); resolve(false); };
  });
}

// Kept for any lingering synchronous call sites - prefer confirmModal (async) for new code.
function confirmDialog(message) {
  return window.confirm(message);
}

// Simple informational modal (replacement for alert()), optionally showing
// a copyable value (e.g. a freshly generated password).
function infoModal(message, { title, copyValue } = {}) {
  const body = h("div", { class: "stack" }, [h("p", {}, message)]);
  if (copyValue) {
    const box = h("div", { class: "row" }, [
      h("input", { type: "text", readonly: "", value: copyValue, style: "font-family:monospace" }),
      h("button", { class: "btn btn-sm btn-outline", onclick: () => copyToClipboard(copyValue, "কপি করা হয়েছে") }, [icon("clipboard", "small"), "কপি"]),
    ]);
    body.appendChild(box);
  }
  const okBtn = h("button", { class: "btn btn-primary" }, [icon("check", "small"), "ঠিক আছে"]);
  openModal({ title: title || "তথ্য", body, actions: [okBtn] });
  okBtn.onclick = closeModal;
}

// ------------------------------------------------------- PASSWORD FIELD
// A password <input> paired with an eye-icon toggle button. Hidden by
// default. Returns the wrapping element; the actual <input> is accessible
// via wrapper.querySelector('input').
function passwordField(placeholder) {
  const input = h("input", { type: "password", placeholder: placeholder || "পাসওয়ার্ড", autocomplete: "off" });
  const toggleBtn = h("button", { type: "button", class: "eye-toggle", "aria-label": "পাসওয়ার্ড দেখুন/লুকান" }, icon("eye"));
  let visible = false;
  toggleBtn.onclick = () => {
    visible = !visible;
    input.type = visible ? "text" : "password";
    toggleBtn.innerHTML = "";
    toggleBtn.appendChild(icon(visible ? "eye-off" : "eye"));
    refreshIcons();
  };
  const wrap = h("div", { class: "password-field" }, [input, toggleBtn]);
  return wrap;
}

// -------------------------------------------------------- ENTER-TO-SUBMIT
// Pressing Enter inside any of `inputEls` triggers a click on `buttonEl`,
// matching normal form submit behaviour without needing a real <form>.
function enterSubmits(inputEls, buttonEl) {
  const els = [].concat(inputEls);
  els.forEach((el) => {
    if (!el) return;
    el.addEventListener("keydown", (e) => {
      if (e.key === "Enter") {
        e.preventDefault();
        if (!buttonEl.disabled) buttonEl.click();
      }
    });
  });
}

async function locationOptions(selectEl, selectedId) {
  try {
    const { locations } = await API.get("/api/locations");
    const top = locations.filter((l) => !l.parent_id);
    selectEl.innerHTML = '<option value="">নির্বাচন করুন</option>';
    top.forEach((t) => {
      selectEl.appendChild(h("option", { value: t.id, selected: String(t.id) === String(selectedId) ? "" : null }, t.name));
      locations.filter((c) => c.parent_id === t.id).forEach((c) => {
        selectEl.appendChild(h("option", { value: c.id, selected: String(c.id) === String(selectedId) ? "" : null }, "— " + c.name));
      });
    });
  } catch { /* non-fatal */ }
}

// Renders a name/slug as a link to its public profile when a slug exists,
// otherwise as plain text with the given fallback label (e.g. "একজন ডোনার").
function personLink(label, slug) {
  if (slug) return h("a", { href: "/" + slug, "data-link": "" }, label);
  return h("span", {}, label);
}

// today's date as YYYY-MM-DD in the local timezone, for date-input min= attrs
function todayIsoDate() {
  const d = new Date();
  const mm = String(d.getMonth() + 1).padStart(2, "0");
  const dd = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${mm}-${dd}`;
}

// The `min`/`max` attributes on <input type="date"> only constrain the
// browser's OWN picker UI - a person can still type an out-of-range date
// directly on the keyboard and the browser will accept it. This enforces
// the same bound in JS on blur/change, clearing the field and toasting if
// it's violated, so typing around the picker no longer works either.
// direction: "max" rejects dates AFTER the bound, "min" rejects dates BEFORE it.
function enforceDateBound(field, boundIso, direction, message) {
  const check = () => {
    if (!field.value) return;
    const violated = direction === "max" ? field.value > boundIso : field.value < boundIso;
    if (violated) {
      field.value = "";
      toast(message);
    }
  };
  field.addEventListener("change", check);
  field.addEventListener("blur", check);
}

// Nature photos from picsum.photos, used as default avatars when the admin has
// not set their own list (site settings > default avatars). Landscapes, flowers
// and water only, so a donor without a photo never looks like a photo of some
// other real person. Ids are picsum's stable photo ids.
const NATURE_AVATAR_IDS = [106, 206, 256, 277, 287, 434, 474, 477, 483, 502, 523, 559, 560, 566, 573, 599, 600, 640, 648, 666, 676, 689, 696, 701, 704, 717];

// Default avatar for someone with no profile picture. Pass something stable
// about the person (their user id) as `seed`: the same person then gets the
// same picture on every screen and every visit instead of a new random one
// each time. Without a seed it falls back to a random pick.
function pickDefaultAvatar(seed) {
  const custom = (APP.settings && APP.settings.defaultAvatars) || [];
  const list = custom.length ? custom : NATURE_AVATAR_IDS.map((id) => `https://picsum.photos/id/${id}/200/200`);
  if (seed === undefined || seed === null || seed === "") return list[Math.floor(Math.random() * list.length)];
  let n = Number(seed);
  if (!Number.isFinite(n)) { n = 0; for (const ch of String(seed)) n = (Math.imul(n, 31) + ch.charCodeAt(0)) | 0; }
  // multiplicative hash so neighbouring ids do not get neighbouring pictures
  return list[(Math.imul(Math.floor(n), 2654435761) >>> 0) % list.length];
}

// <img> for a person (anything with id and profilePicUrl): their own picture,
// else their stable default. If the image cannot load (offline, blocked, a
// dead link) it falls back once to the site logo instead of a broken icon.
function avatarImg(person, attrs = {}) {
  const img = h("img", { alt: "", ...attrs, src: person.profilePicUrl || pickDefaultAvatar(person.id) });
  img.addEventListener("error", () => {
    if (img.dataset.fallback) return;
    img.dataset.fallback = "1";
    img.src = "/img/logo.png";
  });
  return img;
}
