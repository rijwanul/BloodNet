Assalamualaikum,

<div align="center">

# BloodNet

**A free, open-source blood donor network that any organization or individual can launch in an afternoon.**

[![Live site](https://img.shields.io/badge/live-bloodnet.app-b21e33.svg)](https://bloodnet.app)
[![License: ISC](https://img.shields.io/badge/license-ISC-blue.svg)](LICENSE)
[![Cloudflare Workers](https://img.shields.io/badge/Cloudflare-Workers-F38020?logo=cloudflare&logoColor=white)](https://workers.cloudflare.com/)
[![D1 SQLite](https://img.shields.io/badge/database-D1%20(SQLite)-003B57?logo=sqlite&logoColor=white)](https://developers.cloudflare.com/d1/)
[![Vanilla JS](https://img.shields.io/badge/frontend-vanilla%20JS-F7DF1E?logo=javascript&logoColor=black)](public/)
[![No build step](https://img.shields.io/badge/build%20step-none-brightgreen.svg)](#tech-stack)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-brightgreen.svg)](#contributing)
[![Made in Bangladesh](https://img.shields.io/badge/made%20in-Bangladesh-006A4E.svg)](https://bloodnet.app)

[![GitHub stars](https://img.shields.io/github/stars/rijwanul/BloodNet?style=flat&logo=github)](https://github.com/rijwanul/BloodNet/stargazers)
[![Last commit](https://img.shields.io/github/last-commit/rijwanul/BloodNet)](https://github.com/rijwanul/BloodNet/commits)
[![Open issues](https://img.shields.io/github/issues/rijwanul/BloodNet)](https://github.com/rijwanul/BloodNet/issues)
![Views](https://hits.sh/github.com/rijwanul/BloodNet.svg?style=flat&label=views&color=b21e33)

</div>

---

## Our goal

> Seeking the pleasure of our Rabb, Allah (SWT) by helping his creation (people) in need of blood. This repo exists so that organizations and individuals can start their own blood-donation initiatives from a working foundation instead of from scratch. Take what earlier initiatives have already learned, build on it, and bring new ideas to the problems that remain.

## About

BloodNet is a Bengali-first, mobile-first web app that connects people who urgently need blood with donors who are ready to give it. Someone who needs blood picks a blood group and reaches suitable donors quickly. Donors stay in control of when they are available. Whoever runs the initiative manages everything from a built-in admin panel, including branding, so each deployment can look and feel like its own.

**Want to see it working?** Visit our own live site, **[bloodnet.app](https://bloodnet.app)**, to try a functioning deployment before you set up your own.

It runs entirely on Cloudflare's edge (Workers, D1 and KV) with plain HTML, CSS and JavaScript. There is no build step and no server to maintain, and a small initiative fits comfortably inside Cloudflare's free tier.

## What makes it different

Many blood-donation sites are little more than a list of phone numbers. BloodNet is built around how arranging blood actually goes, for the person who needs it and for the donor:

- **Donors stay in control.** A donor can switch availability on or off, or pause for a few hours, until tonight, or until a date they choose. After a donation the app waits out the recovery period and reminds them when they are eligible again.
- **Every call teaches the system.** After calling, the person records what happened: no answer, can donate, can't donate and why. Donors who don't pick up move down the order, donors who can't donate are paused for a while, and everyone can see their own call history.
- **Two ways to look for a donor.** Go through donors one at a time, or open a list (cards on a phone, a table on desktop) and spot who is nearby at a glance.
- **Easy to share in a crisis.** A link like `/seek?bg=O+` opens with the blood group already chosen, and its chat preview shows how many eligible donors there are right now. An optional Telegram bot answers blood-group requests in groups with the current count and a link, and a donor can be reached on WhatsApp with a ready-made message.
- **Real donor profiles.** Donors can claim a short personal link, keep their donation history, leave a note for people who call, and choose what others get to see.
- **No dead ends.** When no donor is available, people are pointed to other resources (BloodBag, for example) instead of an empty page.
- **Made to be reused.** One deployment can serve several domains or subdomains, each with its own name, logo and colors. Areas, texts, SMS messages and integrations are all set from the admin panel, and users can be imported and exported as CSV.

## Screenshots

*All screenshots use made-up demo data.*

<p align="center">
  <img src="docs/screenshots/01-find-donor-mobile.jpg" width="260" alt="Choosing a blood group on a phone">
  &nbsp;&nbsp;
  <img src="docs/screenshots/02-donor-list-mobile.jpg" width="260" alt="Donor list as cards on a phone">
</p>
<p align="center"><em>On a phone: choose a blood group, then browse donors as cards.</em></p>

<p align="center">
  <img src="docs/screenshots/03-donor-list-desktop.jpg" width="760" alt="Donor list as a table on desktop">
</p>
<p align="center"><em>On desktop the same list becomes a table.</em></p>

<p align="center">
  <img src="docs/screenshots/04-admin-analytics.jpg" width="760" alt="Admin analytics dashboard">
</p>
<p align="center"><em>The admin panel: analytics, users, settings, branding and more.</em></p>

## Tech stack

- **Cloudflare Workers** for the API (`src/worker.js`, handlers in `src/handlers/`, helpers in `src/lib/`)
- **Cloudflare D1** (SQLite) for data, **Workers KV** for short-lived state
- **Vanilla HTML/CSS/JS** single-page app in `public/`, no framework and no bundler
- **Optional integrations**, configured from the admin panel: ImgBB (profile pictures), an SMS gateway (OTP and notifications), and donor.bd (short profile links)

```
├── src/            Worker: worker.js, handlers/, lib/
├── public/         Static frontend: index.html, css/, js/
├── schema.sql      Full database schema + default settings (use this for new installs)
├── arc/            One-off SQL migrations for upgrading an existing install
├── docs/           Screenshots used in this README
└── wrangler.toml   Cloudflare configuration
```

## Deployment guide

**You need:** a [Cloudflare account](https://dash.cloudflare.com/sign-up) (the free plan is enough to start), Node.js 18+, and this repo cloned or forked.

**1. Install Wrangler and log in**

```bash
npm install -g wrangler
wrangler login
```

**2. Create the database and apply the schema**

```bash
wrangler d1 create bnetv2_db
```

Copy the returned `database_id` into `wrangler.toml` under `[[d1_databases]]`, then:

```bash
wrangler d1 execute bnetv2_db --remote --file=./schema.sql
```

**3. Create the KV namespace**

```bash
wrangler kv namespace create KV
```

Copy the returned `id` into `wrangler.toml` under `[[kv_namespaces]]` (keep `binding = "KV"`).

**4. Edit `wrangler.toml`**

Set `name` to your own worker name and set `PUBLIC_SEEK_BASE_URL` to the public address of your site (no trailing slash).

**5. Set the secrets**

```bash
wrangler secret put ROOT_ADMIN_MOBILE
wrangler secret put ROOT_ADMIN_PASSWORD
wrangler secret put JWT_SECRET
```

`ROOT_ADMIN_MOBILE` is an 11-digit Bangladeshi mobile number (for example `01712345678`) and becomes the root admin's login. `JWT_SECRET` should be a long random string, for example from `openssl rand -hex 32`.

**6. Deploy**

```bash
wrangler deploy
```

Log in with the root admin mobile number. The account is created on first login and you will be asked to change the password straight away.

**7. Make it yours (from the admin panel)**

- `/admin/site-settings` - site name, logo, favicon, colors, welcome text
- `/admin/site-apis` - optional ImgBB, SMS gateway and donor.bd keys
- `/admin/locations` - the areas you serve

**Run it locally**

Create a `.dev.vars` file (already git-ignored) with the same three secrets, then:

```bash
wrangler d1 execute bnetv2_db --local --file=./schema.sql
wrangler dev --local
```

**Upgrading an existing install:** after pulling new code, run any newer files in `arc/` once against your database (the D1 console in the Cloudflare dashboard also works: paste the SQL, not the `wrangler` command). Fresh installs do not need `arc/`, because `schema.sql` already includes everything.

**Deploy on every push (optional):** connect the repo to Cloudflare Workers Builds so each push to your production branch deploys automatically.

## Contributing

Jazakumullahu khayran for caring about this. There are three ways to take part.

### 1. Improve this repo

1. Fork the repo and create a branch for one focused change.
2. Run it locally (see above) and try your change on both a phone-sized and a desktop-sized screen.
3. Open a pull request that explains **what** you changed and **why**. For anything big, please open an issue first so we can agree on the direction.

A few house rules: the interface is Bengali-first, the project stays dependency-light with no build step, and small readable pull requests are easiest to review.

Ideas we would love help with: structured locations and nearest-first matching (planned), automated tests, accessibility, speed on low-end phones and slow connections, and more languages.

Found a security problem? Please do not open a public issue. Email us privately at [contact@rijwanul.com](mailto:contact@rijwanul.com) or [bloodbag.org@gmail.com](mailto:bloodbag.org@gmail.com) instead.

### 2. Start your own initiative

You do not need our permission to build on BloodNet, and you do not have to start from zero.

1. Fork the repo (or use it as a template) and follow the deployment guide.
2. Brand it from the admin panel with your own name, logo, colors and welcome text.
3. Bring in your donors and your community, and let your real-world experience shape what comes next.
4. **Share what you learn.** Open an issue or a pull request with the ideas, fixes and lessons from your initiative so the next one starts even further ahead. If you would like your initiative to be listed here, tell us.

### 3. In Bangladesh? Launch under bloodnet.app

If you are an individual or organization in Bangladesh and want to run an initiative under our domain, we are happy to provide you a subdomain such as `RoktoData.bloodnet.app`.

Email [contact@rijwanul.com](mailto:contact@rijwanul.com) or [bloodbag.org@gmail.com](mailto:bloodbag.org@gmail.com), or open an issue titled **"Subdomain request: YourName"**. Tell us who you are, the area you plan to serve, and how we can reach you. We will reply and sort out the technical setup together.

## Contact

- Live site: [bloodnet.app](https://bloodnet.app)
- Email: [contact@rijwanul.com](mailto:contact@rijwanul.com) or [bloodbag.org@gmail.com](mailto:bloodbag.org@gmail.com)
- Questions and ideas: [open an issue](https://github.com/rijwanul/BloodNet/issues)

## Inspiration and credits

BloodNet was inspired by the work of **BloodBag** ([bloodbag.org](https://bloodbag.org), [bloodbag.app](https://bloodbag.app)), and can also be seen as a continuation of the BloodBag pilot projects. Our thanks to everyone who built, tested and used them. Their learnings are the reason this project exists.

## License

[ISC](LICENSE) © rijwanul.com
