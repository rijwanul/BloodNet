window.APP = { user: null, settings: null };

const ROUTES = [
  { path: "/", render: (p, v) => ViewsPublic.landing(v) },
  { path: "/seek", render: (p, v) => ViewsPublic.seek(v, new URLSearchParams(location.search)) },
  { path: "/join", render: (p, v) => ViewsPublic.join(v) },
  { path: "/login", render: (p, v) => ViewsPublic.login(v) },
  { path: "/forgot-password", render: (p, v) => ViewsPublic.forgotPassword(v) },
  { path: "/quick", render: (p, v) => ViewsAccount.quick(v) },
  { path: "/profile", render: (p, v) => ownProfileOrRedirect(v) },
  { path: "/profile/edit", render: (p, v) => ViewsAccount.profileEdit(v) },
  { path: "/profile/privacy", render: (p, v) => ViewsAccount.profilePrivacy(v) },
  { path: "/calls", render: (p, v) => ViewsAccount.calls(v) },
  { path: "/settings", render: (p, v) => ViewsAccount.settings(v) },
  { path: "/settings/mobile", render: (p, v) => ViewsAccount.mobileChange(v) },
  { path: "/resources", render: (p, v) => ViewsResources.list(v) },
  { path: "/resources/add", render: (p, v) => ViewsResources.form(v) },
  { path: "/resources/edit", render: (p, v) => ViewsResources.form(v) },
  { path: "/resources/mine", render: (p, v) => ViewsResources.mine(v) },
  { path: "/developers", render: (p, v) => ViewsDevelopers.home(v) },
  { path: "/developers/docs", render: (p, v) => ViewsDevelopers.docs(v) },
  { path: "/about", render: (p, v) => ViewsAbout.page(v) },
  { path: "/more", render: (p, v) => ViewsAccount.more(v) },
  { path: "/notifications", render: (p, v) => ViewsAccount.notifications(v) },
  { path: "/telegram", render: (p, v) => ViewsAccount.telegram(v) },
  { path: "/sms-preferences", render: (p, v) => ViewsAccount.smsPreferences(v) },
  { path: "/stop-sms", render: (p, v) => ViewsAccount.stopSms(v) },
  { path: "/admin", render: (p, v) => ViewsAdmin.dashboard(v) },
  { path: "/admin/users", render: (p, v) => ViewsAdmin.users(v) },
  { path: "/admin/resources", render: (p, v) => ViewsAdmin.resources(v) },
  { path: "/admin/developers", render: (p, v) => ViewsAdmin.developers(v) },
  { path: "/admin/external-sources", render: (p, v) => ViewsAdmin.resources(v) },
  { path: "/admin/activity-log", render: (p, v) => ViewsAdmin.activityLog(v) },
  { path: "/admin/sms", render: (p, v) => ViewsAdmin.smsSettings(v) },
  { path: "/admin/telegram-messages", render: (p, v) => ViewsAdmin.telegramMessages(v) },
  { path: "/admin/bulk-sms", render: (p, v) => ViewsAdmin.bulkSms(v) },
  { path: "/admin/sms-analytics", render: (p, v) => ViewsAdmin.smsAnalytics(v) },
  { path: "/admin/site-apis", render: (p, v) => ViewsAdmin.siteApis(v) },
  { path: "/admin/site-settings", render: (p, v) => ViewsAdmin.siteSettings(v) },
  { path: "/admin/multisite-branding", render: (p, v) => ViewsAdmin.multisiteBranding(v) },
  { path: "/admin/locations", render: (p, v) => ViewsAdmin.locations(v) },
  { path: "/admin/telegram-bots", render: (p, v) => ViewsAdmin.telegramBots(v) },
  { path: "/admin/telegram-log", render: (p, v) => ViewsAdmin.telegramLog(v) },
  { path: "/admin/help", render: (p, v) => ViewsAdmin.helpDoc(v) },
];

// "/profile" is a stable fallback route (works even before a username
// exists). Once the user has a username/slug, send them to their real,
// bookmarkable profile URL instead.
function ownProfileOrRedirect(v) {
  if (APP.user && APP.user.username) {
    navigate("/" + APP.user.username);
    return;
  }
  return ViewsAccount.profile(v);
}

function navigate(path) {
  if (location.pathname !== path) history.pushState({}, "", path);
  route();
  window.scrollTo(0, 0);
}
window.navigate = navigate;

document.addEventListener("click", (e) => {
  const a = e.target.closest("a[data-link]");
  if (!a) return;
  e.preventDefault();
  navigate(a.getAttribute("href"));
});
window.addEventListener("popstate", route);

function renderTopbar() {
  const bar = document.getElementById("topbar");
  bar.innerHTML = "";
  const settings = APP.settings || {};
  const logo = h("a", { href: "/", "data-link": "", class: "topbar__logo" }, [
    settings.logoUrl ? h("img", { src: settings.logoUrl, alt: "" }) : icon("droplet"),
    settings.siteTitle || "Blood Network",
  ]);
  bar.appendChild(logo);
  bar.appendChild(h("div", { class: "topbar__spacer" }));

  if (APP.user) {
    if (APP.user.isAdmin || APP.user.isRootAdmin) {
      bar.appendChild(h("a", { href: "/admin", "data-link": "", class: "topbar__link", title: "এডমিন প্যানেল" }, icon("shield", "small")));
    }
    // Hidden by default (admin-configurable) - logout is always still
    // reachable from the সেটিংস page even when this is off.
    if (settings.showLogoutButton) {
      bar.appendChild(h("button", { class: "topbar__link", title: "লগআউট", onclick: doLogout, style: "background:none;border:none;cursor:pointer" }, icon("log-out", "small")));
    }
  } else {
    bar.appendChild(h("a", { href: "/login", "data-link": "", class: "topbar__link" }, "লগইন"));
  }
  refreshIcons();
}

// Bottom tab bar: আমার অবস্থা (donors only) / রক্ত দরকার / প্রোফাইল /
// কল হিষ্ট্রি / সেটিংস. Only shown once logged in. On mobile it's fixed to
// the bottom; on desktop it becomes a horizontal bar under the topbar
// (CSS-only difference) so every logged-in feature stays reachable on both.
// Sidebar collapse state (desktop only) - a plain client-side UI
// preference. A cookie is used here per explicit request; localStorage
// would be the more typical choice for a preference the server never
// needs to read, but a cookie works fine too and this app already reads/
// writes its own cookies for session state elsewhere.
const SIDEBAR_COOKIE = "bnetv2_sidebar_collapsed";
function getSidebarCollapsed() {
  const match = document.cookie.match(new RegExp("(?:^|; )" + SIDEBAR_COOKIE + "=([^;]*)"));
  // Desktop sidebar starts expanded (icons + labels); the person's own
  // choice is remembered in the cookie.
  return match ? match[1] === "true" : false;
}
function setSidebarCollapsed(collapsed) {
  const oneYear = 365 * 24 * 60 * 60;
  document.cookie = `${SIDEBAR_COOKIE}=${collapsed}; path=/; max-age=${oneYear}; SameSite=Lax`;
}

// ---- sidebar "অন্যান্য" submenu (desktop) ----
const MORE_OPEN_COOKIE = "bnetv2_sidebar_more_open";
function getMoreOpen() {
  const m = document.cookie.match(new RegExp("(?:^|; )" + MORE_OPEN_COOKIE + "=([^;]*)"));
  return !!m && m[1] === "true";
}
function setMoreOpen(open) {
  document.cookie = `${MORE_OPEN_COOKIE}=${open}; path=/; max-age=${365 * 24 * 60 * 60}; SameSite=Lax`;
}
// Same pages as the More page (MORE_ITEMS in views-account.js). SMS and Telegram
// only show when they apply to this person, which is checked once per visit.
function moreSidebarItems() {
  const f = APP.moreFlags;
  return MORE_ITEMS.filter((it) => (it.href !== "/sms-preferences" || (f && f.sms)) && (it.href !== "/telegram" || (f && f.telegram)));
}
function sidebarSubActive(href, activePath) {
  if (href === "/resources") return activePath.startsWith("/resources");
  if (href === "/developers") return activePath.startsWith("/developers");
  return activePath === href;
}
function loadMoreFlags(onLoaded) {
  if (APP.moreFlags || APP.moreFlagsLoading || !window.matchMedia("(min-width: 900px)").matches) return;
  APP.moreFlagsLoading = true;
  Promise.all([
    API.get("/api/me/messages").then((r) => r.sms.length > 0).catch(() => true),
    API.get("/api/me/telegram").then((r) => !!r.available).catch(() => false),
  ]).then(([sms, telegram]) => { APP.moreFlags = { sms, telegram }; onLoaded(); });
}

function renderBottomNav(activePath) {
  let nav = document.getElementById("bottomNav");
  if (!APP.user) {
    if (nav) nav.remove();
    delete document.body.dataset.sidebar;
    return;
  }
  if (!nav) {
    nav = h("nav", { id: "bottomNav", class: "bottom-nav" });
    document.body.appendChild(nav);
  }
  nav.dataset.collapsed = String(getSidebarCollapsed());
  // The page content makes room for the sidebar (see the CSS on body[data-sidebar]).
  document.body.dataset.sidebar = getSidebarCollapsed() ? "collapsed" : "expanded";
  nav.innerHTML = "";
  const profileHref = APP.user.username ? "/" + APP.user.username : "/profile";
  const items = [];
  if (APP.user.isDonor) items.push(["/quick", "hand-heart", "আমার অবস্থা"]);
  items.push(["/seek", "search", "রক্ত দরকার"]);
  items.push([profileHref, "user", "প্রোফাইল"]);
  items.push(["/calls", "phone-call", "কল হিষ্ট্রি"]);
  items.push(["/more", "layout-grid", "অন্যান্য"]);

  items.forEach(([path, iconName, label]) => {
    const isActive = path === profileHref
      ? (activePath === "/profile" || activePath === profileHref)
      : path === "/more" ? activePath === "/more"
      : activePath === path;
    const a = h("a", { href: path, "data-link": "", title: label }, [icon(iconName), h("span", {}, label)]);
    if (isActive) a.classList.add("active");
    if (path !== "/more") { nav.appendChild(a); return; }

    // "অন্যান্য": opens the More page, and on desktop expands to show its
    // pages right in the sidebar so they are one click away from anywhere.
    const subItems = moreSidebarItems();
    const inGroup = subItems.some((it) => sidebarSubActive(it.href, activePath)) || activePath === "/more";
    const open = inGroup || getMoreOpen();
    const group = h("div", { class: "nav-group" + (open ? " is-open" : "") }, [a]);
    a.addEventListener("click", () => setMoreOpen(true));
    const chev = h("button", { type: "button", class: "nav-toggle", title: open ? "ছোট করুন" : "অন্যান্য-এর পেইজগুলো দেখুন", "aria-label": "অন্যান্য মেনু", "aria-expanded": String(open) }, icon("chevron-down", "small"));
    chev.onclick = (e) => { e.preventDefault(); e.stopPropagation(); setMoreOpen(!open); renderBottomNav(activePath); };
    group.appendChild(chev);
    const sub = h("div", { class: "sidebar-sub" });
    subItems.forEach((it) => {
      const sa = h("a", { href: it.href, "data-link": "", title: it.title }, [icon(it.icon), h("span", {}, it.title)]);
      if (sidebarSubActive(it.href, activePath)) sa.classList.add("active");
      sub.appendChild(sa);
    });
    sub.appendChild(h("a", { href: "#", class: "sidebar-logout", title: "লগআউট", onclick: (e) => { e.preventDefault(); doLogout(); } }, [icon("log-out"), h("span", {}, "লগআউট")]));
    group.appendChild(sub);
    nav.appendChild(group);
    if (open) loadMoreFlags(() => renderBottomNav(activePath));
  });

  // Desktop only (hidden on phones): the logged-in person, at the bottom
  // above the collapse button. Clicking it opens their profile.
  const userCard = h("a", { href: profileHref, "data-link": "", class: "sidebar-user", title: "প্রোফাইল দেখুন" }, [
    avatarImg({ id: APP.user.id, profilePicUrl: APP.user.profilePicUrl }, { class: "sidebar-user__pic" }),
    h("div", { class: "sidebar-user__text" }, [
      h("b", {}, APP.user.name || APP.user.username || APP.user.mobile),
      APP.user.username ? h("span", {}, "@" + APP.user.username) : null,
    ]),
  ]);
  nav.appendChild(userCard);

  // Collapse/expand toggle - desktop-only control (hidden by the mobile
  // bottom-bar CSS, same as the rest of .bottom-nav's desktop styling).
  const collapsed = getSidebarCollapsed();
  const toggleLabel = collapsed ? "বড় করুন" : "ছোট করুন";
  const toggleBtn = h(
    "button",
    { type: "button", class: "sidebar-collapse-btn", title: collapsed ? "সাইডবার বড় করুন" : "সাইডবার ছোট করুন" },
    [icon("chevron-left"), h("span", {}, toggleLabel)]
  );
  toggleBtn.onclick = () => {
    const next = !getSidebarCollapsed();
    setSidebarCollapsed(next);
    nav.dataset.collapsed = String(next);
    renderBottomNav(activePath); // re-render so the toggle's own label/title/icon direction reflect the new state
  };
  nav.appendChild(toggleBtn);
  refreshIcons();
}

function applyBranding() {
  const s = APP.settings || {};
  if (s.siteTitle) document.title = s.siteTitle;
  if (s.faviconUrl) document.getElementById("faviconLink").setAttribute("href", s.faviconUrl);
  if (s.themeColor) document.documentElement.style.setProperty("--primary", s.themeColor);
}

let _loggingOut = false;
async function doLogout() {
  // Guards against the perceived "sometimes doesn't work" symptom: without
  // this, a slow network made the button look unresponsive with zero
  // feedback, so a person would tap it again (re-entering this function
  // mid-flight) or navigate away assuming it failed. Now the state flips to
  // logged-out optimistically and immediately, and the API call to actually
  // clear the cookie happens in the background - a failure there is non-
  // fatal since the cookie is HttpOnly and short-lived, and logging back in
  // simply issues a fresh one regardless.
  if (_loggingOut) return;
  _loggingOut = true;
  document.cookie = "bnetv2_snooze_pending=; path=/; max-age=0; SameSite=Lax";
  APP.user = null;
  PendingPopup.checked = false;
  PendingPopup.remove();
  APP.moreFlags = null;
  renderTopbar();
  renderBottomNav("/");
  navigate("/");
  try { await API.post("/api/auth/logout"); } catch { /* non-fatal, see above */ }
  _loggingOut = false;
}
window.doLogout = doLogout;

async function route() {
  try { await routeInner(); } finally { PendingPopup.check(); }
}

async function routeInner() {
  const view = document.getElementById("view");
  view.classList.remove("view--wide"); // only the seek list view widens it (SeekList.start)
  const path = location.pathname.replace(/\/+$/, "") || "/";

  // While a new password is required (admin-set or reset password, or the
  // "change on first login" tick), the only page is Settings, on every
  // navigation - also right after logging in without a page reload.
  if (APP.user && APP.user.mustChangePassword && path !== "/settings") {
    toast("নিরাপত্তার জন্য এখন নিজের নতুন পাসওয়ার্ড দিন");
    return navigate("/settings");
  }

  // Gate donor-only / admin-only routes.
  if (["/quick", "/profile", "/profile/edit", "/profile/privacy", "/calls", "/settings", "/settings/mobile", "/more", "/notifications", "/sms-preferences", "/telegram", "/resources/add", "/resources/edit", "/resources/mine", "/developers"].includes(path) && !APP.user) {
    return navigate("/login");
  }
  if (path.startsWith("/admin") && !(APP.user && (APP.user.isAdmin || APP.user.isRootAdmin))) {
    return navigate("/");
  }

  renderBottomNav(path);
  renderSiteFooter();

  const match = ROUTES.find((r) => r.path === path);
  if (match) {
    view.innerHTML = "";
    setLoading(view);
    try {
      await match.render(path, view);
    } catch (e) {
      view.innerHTML = "";
      view.appendChild(errorBanner(e.message || "একটি সমস্যা হয়েছে"));
    }
    refreshIcons();
    return;
  }

  // Not a known app route -> treat single-segment path as a username.
  // If it matches the logged-in user's own username, show the full
  // owner/editable profile instead of the read-only public view.
  const seg = path.split("/").filter(Boolean);
  if (seg.length === 1) {
    view.innerHTML = "";
    setLoading(view);
    try {
      if (APP.user && APP.user.username && seg[0].toLowerCase() === APP.user.username.toLowerCase()) {
        await ViewsAccount.profile(view);
      } else {
        await ViewsPublic.publicProfile(view, seg[0]);
      }
    } catch (e) {
      view.innerHTML = "";
      view.appendChild(errorBanner("প্রোফাইল পাওয়া যায়নি"));
    }
    refreshIcons();
    return;
  }
  view.innerHTML = "";
  view.appendChild(errorBanner("পেইজটি পাওয়া যায়নি"));
}

async function boot() {
  try {
    const [settingsRes, meRes] = await Promise.all([
      API.get("/api/settings/public").catch(() => ({})),
      API.get("/api/auth/me").catch(() => ({ user: null })),
    ]);
    APP.settings = settingsRes;
    APP.user = meRes.user || null;
  } catch { /* proceed with defaults */ }
  applyBranding();
  renderTopbar();

  await route();
}

boot();
