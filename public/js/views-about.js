// আমাদের সম্পর্কে: public page about the initiative, in Bengali and English.
const ViewsAbout = {};

function aboutLang() {
  try { return localStorage.getItem("bn_about_lang") === "en" ? "en" : "bn"; } catch { return "bn"; }
}

function aboutParagraphs(text) {
  return String(text || "").split(/\n{2,}/).map((p) => p.trim()).filter(Boolean).map((p) => h("p", {}, p));
}

ViewsAbout.page = async function (view) {
  view.classList.add("view--wide");
  setLoading(view);
  const data = await API.get("/api/about");
  let lang = aboutLang();

  const body = h("div");
  const bnBtn = h("button", { type: "button" }, "বাংলা");
  const enBtn = h("button", { type: "button" }, "English");
  const toggle = h("div", { class: "lang-toggle", role: "group", "aria-label": "Language" }, [bnBtn, enBtn]);

  function render() {
    const en = lang === "en";
    bnBtn.className = en ? "" : "active";
    enBtn.className = en ? "active" : "";
    pageTitle.textContent = en ? "About" : "আমাদের সম্পর্কে";
    body.innerHTML = "";
    body.appendChild(h("div", { class: "card stack about-text" }, [
      h("h3", {}, en ? "About us" : "আমাদের সম্পর্কে"),
      ...aboutParagraphs(en ? data.introEn : data.introBn),
    ]));
    body.appendChild(h("div", { class: "card stack about-text" }, [
      h("h3", {}, en ? "Inspiration" : "অনুপ্রেরণা"),
      ...aboutParagraphs(en ? data.bloodbagEn : data.bloodbagBn),
      h("div", { class: "about-links" }, (data.bloodbagLinks || []).map((l) =>
        h("a", { href: l.url, target: "_blank", rel: "noopener noreferrer", class: "btn btn-outline btn-sm btn-inline" }, [icon("external-link", "small"), l.label])
      )),
    ]));
    if (data.partners.length) {
      const list = h("div", { class: "res-list" });
      data.partners.forEach((p) => {
        const logo = p.logoUrl
          ? h("img", { class: "res-logo", src: p.logoUrl, alt: "", loading: "lazy", onerror: (e) => { e.target.style.display = "none"; } })
          : h("span", { class: "res-logo res-logo--ph" }, icon("droplet"));
        list.appendChild(h("a", { href: p.url, target: "_blank", rel: "noopener noreferrer", class: "res-card" }, [
          logo,
          h("div", { class: "res-body" }, [
            h("div", { class: "res-title" }, [h("b", {}, p.title), p.isPrimary ? h("span", { class: "badge badge-on res-new" }, en ? "Primary" : "প্রাইমারি") : null]),
            p.description ? h("div", { class: "small res-desc" }, p.description) : null,
            h("div", { class: "res-by" }, p.domain),
          ]),
        ]));
      });
      body.appendChild(h("div", { class: "card stack" }, [h("h3", {}, en ? "Partner initiatives" : "পার্টনার ইনিশিয়েটিভস"), list]));
    }
    refreshIcons();
  }
  const setLang = (l) => { lang = l; try { localStorage.setItem("bn_about_lang", l); } catch { /* ignore */ } render(); };
  bnBtn.onclick = () => setLang("bn");
  enBtn.onclick = () => setLang("en");

  view.innerHTML = "";
  if (APP.user) view.appendChild(h("a", { href: "/more", "data-link": "", class: "back-link" }, [icon("chevron-left", "small"), " অন্যান্য"]));
  const pageTitle = h("h2", {}, "");
  view.appendChild(h("div", { class: "res-head" }, [pageTitle, toggle]));
  view.appendChild(body);
  render();
};
