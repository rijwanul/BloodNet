// "You have calls without a status" pop-up. Shown once per page load for a
// logged-in user who has pending calls (any age). Tapping outside or pressing
// Escape does nothing: it closes only with the X or "পরে করব", and both hide
// it for 24 hours (the server counts the closes; see handlers/pendingpopup.js).
// Statuses go through the same /api/seek/call-status endpoint as the list.
const PendingPopup = {
  checked: false,
  root: null,
  calls: [],
  inFlight: false,

  async check() {
    if (this.checked || !APP.user) return;
    this.checked = true;
    try {
      const res = await API.get("/api/calls/pending-popup");
      if (res.show && res.calls.length) this.open(res.calls);
    } catch { /* silent: this is only a reminder */ }
  },

  open(calls) {
    this.calls = calls;
    this.root = h("div", { class: "sheet-root pp-root" });
    document.body.appendChild(this.root);
    this.renderList();
  },

  // Removes the pop-up without telling the server (all calls got a status).
  remove() {
    if (this.root) this.root.remove();
    this.root = null;
  },

  async dismiss() {
    if (this.inFlight) return;
    this.inFlight = true;
    this.remove();
    try { await API.post("/api/calls/pending-popup/close", {}); } catch { /* ignore */ }
    this.inFlight = false;
  },

  frame(title, body, withClose) {
    this.root.innerHTML = "";
    const sheet = h("div", { class: "sheet", role: "dialog", "aria-modal": "true", "aria-label": title });
    sheet.appendChild(h("div", { class: "sheet__grab" }));
    const head = h("div", { class: "sheet__header" }, [h("h3", {}, title)]);
    if (withClose) head.appendChild(h("button", { type: "button", class: "modal-close", "aria-label": "বন্ধ করুন", onclick: () => this.dismiss() }, icon("x")));
    sheet.appendChild(head);
    sheet.appendChild(h("div", { class: "sheet__body" }, body));
    this.root.appendChild(sheet);
    refreshIcons();
  },

  renderList() {
    if (!this.calls.length) { this.remove(); return; }
    const body = h("div", { class: "stack" });
    body.appendChild(h("p", { class: "small muted", style: "margin:0" }, "নিচের কলগুলোর ষ্ট্যাটাস আপডেট করুন। এতে আপনার কল হিষ্ট্রি সঠিক থাকবে।"));
    this.calls.forEach((c) => {
      const info = h("div", { class: "pp-row__info" }, [
        h("div", {}, h("b", {}, c.name)),
        h("div", { class: "small muted" }, [c.bloodGroup, c.mobile ? ` · ${c.mobile}` : "", ` · ${bnDateTime(c.createdAt)}`].join("")),
      ]);
      const btn = h("button", { type: "button", class: "btn btn-primary btn-sm", onclick: () => this.renderStatus(c) }, "আপডেট করুন");
      body.appendChild(h("div", { class: "pp-row" }, [info, btn]));
    });
    body.appendChild(h("button", { type: "button", class: "btn btn-outline pp-later", onclick: () => this.dismiss() }, "পরে করব"));
    this.frame(`${toBnDigits(this.calls.length)}টি কলের ষ্ট্যাটাস বাকি`, body, true);
  },

  renderStatus(call) {
    const host = h("div", { class: "stack" });
    const body = h("div", { class: "stack" }, [
      h("button", { type: "button", class: "btn btn-outline btn-sm", style: "align-self:flex-start", onclick: () => this.renderList() }, [icon("arrow-left", "small"), "ফিরে যান"]),
      h("div", {}, h("b", {}, `${call.name}${call.mobile ? " (" + call.mobile + ")" : ""}`)),
      host,
    ]);
    this.frame("কলের ষ্ট্যাটাস জানান", body, false);
    this.mountOptions(call, host);
  },

  // Same short wait as the list flow, only relevant for a very fresh call.
  mountOptions(call, host) {
    const remaining = slSecondsUntilStatusReady(call);
    if (remaining <= 0) { this.renderOptions(call, host); return; }
    const line = h("p", { class: "center small muted", style: "margin:0" }, `${toBnDigits(remaining)} সেকেন্ড পর ষ্ট্যাটাস আপডেট করতে পারবেন…`);
    host.appendChild(line);
    const timer = setInterval(() => {
      if (!host.isConnected) { clearInterval(timer); return; }
      const left = slSecondsUntilStatusReady(call);
      if (left <= 0) { clearInterval(timer); this.renderOptions(call, host); }
      else line.textContent = `${toBnDigits(left)} সেকেন্ড পর ষ্ট্যাটাস আপডেট করতে পারবেন…`;
    }, 1000);
  },

  renderOptions(call, host) {
    host.innerHTML = "";
    host.appendChild(h("p", { class: "small muted", style: "margin:0" }, "কলের পর ষ্ট্যাটাস জানান:"));
    SL_STATUS_OPTIONS.forEach((opt) => {
      host.appendChild(h("button", { type: "button", class: "btn btn-outline" + (opt.tone ? " " + opt.tone : ""), onclick: () => this.step(call, host, opt.key) }, [icon(statusIcon(opt.key), "small"), opt.label]));
    });
    refreshIcons();
  },

  step(call, host, status) {
    if (status === "cannot_donate") {
      host.innerHTML = "";
      host.appendChild(h("h4", { style: "margin:0" }, "ডোনার কেন রক্ত দিতে পারবেন না?"));
      CANNOT_REASONS.forEach((r) => host.appendChild(h("button", { type: "button", class: "btn btn-outline", onclick: () => this.submit(call, host, status, r.key) }, r.label)));
      return;
    }
    if (status === "not_called") {
      host.innerHTML = "";
      host.appendChild(h("h4", { style: "margin:0" }, "কেন কল করেননি?"));
      NOT_CALLED_REASONS.forEach((r) => host.appendChild(h("button", { type: "button", class: "btn btn-outline", onclick: () => this.submit(call, host, status, r.key) }, r.label)));
      return;
    }
    this.submit(call, host, status, null);
  },

  async submit(call, host, status, cannotReason) {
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
    this.calls = this.calls.filter((c) => c.id !== call.id);
    // Finished: all done, or back to the rest of the list.
    this.renderList();
  },
};
