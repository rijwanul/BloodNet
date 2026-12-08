// Draws a picture of the donor list (up to 10 donors, laid out like the
// desktop table) on this device, so a seek link can be shared together with
// it instead of a manual screenshot. Nothing is sent anywhere: the donors
// come from the list the logged-in person is allowed to see, and phone
// numbers are never part of the picture.

const SHARE_IMG = { W: 900, PAD: 20, SCALE: 2, MAX_ROWS: 10, ROW_H: 72, HEAD_H: 40 };
const SHARE_COLS = [
  { key: "donor", label: "ডোনার", w: 214 },
  { key: "group", label: "গ্রুপ", w: 66 },
  { key: "address", label: "সংক্ষিপ্ত ঠিকানা", w: 170 },
  { key: "last", label: "সর্বশেষ রক্তদান", w: 150 },
  { key: "lastcall", label: "সর্বশেষ কল", w: 150 },
  { key: "note", label: "নোট", w: 110 },
];
const SHARE_SANS = '"Noto Sans Bengali", "Noto Sans", Arial, sans-serif';
const SHARE_SERIF = '"Noto Serif Bengali", "Noto Serif", Georgia, serif';

// Image for the canvas; null when it cannot be loaded in time (then a plain
// circle is drawn instead). crossOrigin keeps the canvas exportable.
function shareLoadImage(url) {
  return new Promise((resolve) => {
    if (!url) return resolve(null);
    const img = new Image();
    const timer = setTimeout(() => resolve(null), 2000);
    img.crossOrigin = "anonymous";
    img.onload = () => { clearTimeout(timer); resolve(img); };
    img.onerror = () => { clearTimeout(timer); resolve(null); };
    img.src = url;
  });
}

// Wraps text into at most maxLines lines that fit maxW; the last line ends
// with "..." when the text was cut.
function shareWrap(c, text, maxW, maxLines) {
  const words = String(text || "").split(/\s+/).filter(Boolean);
  const lines = [];
  let cur = "";
  const fits = (s) => c.measureText(s).width <= maxW;
  for (const w of words) {
    const test = cur ? cur + " " + w : w;
    if (fits(test)) { cur = test; continue; }
    if (cur) lines.push(cur);
    cur = w;
    while (!fits(cur) && cur.length > 1) { // one very long word: break it
      let n = cur.length - 1;
      while (n > 1 && !fits(cur.slice(0, n))) n--;
      lines.push(cur.slice(0, n));
      cur = cur.slice(n);
    }
  }
  if (cur) lines.push(cur);
  if (lines.length > maxLines) {
    lines.length = maxLines;
    let last = lines[maxLines - 1];
    while (last.length > 1 && !fits(last + "...")) last = last.slice(0, -1);
    lines[maxLines - 1] = last + "...";
  }
  return lines;
}

function shareRoundRect(c, x, y, w, h, r) {
  c.beginPath();
  c.moveTo(x + r, y);
  c.arcTo(x + w, y, x + w, y + h, r);
  c.arcTo(x + w, y + h, x, y + h, r);
  c.arcTo(x, y + h, x, y, r);
  c.arcTo(x, y, x + w, y, r);
  c.closePath();
}

function shareDrawAvatar(c, img, cx, cy, r) {
  c.save();
  c.beginPath();
  c.arc(cx, cy, r, 0, Math.PI * 2);
  c.clip();
  if (img) {
    c.drawImage(img, cx - r, cy - r, r * 2, r * 2);
  } else {
    c.fillStyle = "#e7dfda";
    c.fillRect(cx - r, cy - r, r * 2, r * 2);
    c.fillStyle = "#a89d97"; // simple head and shoulders
    c.beginPath(); c.arc(cx, cy - r * 0.15, r * 0.36, 0, Math.PI * 2); c.fill();
    c.beginPath(); c.arc(cx, cy + r * 0.95, r * 0.7, 0, Math.PI * 2); c.fill();
  }
  c.restore();
  c.strokeStyle = "#e7dfda";
  c.lineWidth = 1;
  c.beginPath(); c.arc(cx, cy, r, 0, Math.PI * 2); c.stroke();
}

// Returns a PNG File, or null when there is nothing to show.
async function buildSeekShareImage(group, knownCount) {
  const res = await API.post("/api/seek/list", { bloodGroup: group, page: 1 });
  const donors = (res.donors || []).slice(0, SHARE_IMG.MAX_ROWS);
  if (!donors.length) return null;
  const total = Math.max(knownCount || 0, res.total || 0, donors.length);
  const more = Math.max(0, total - donors.length);

  // Fonts must be ready before measuring, or the text wraps wrongly.
  try {
    await Promise.all([
      document.fonts.load('700 16px "Noto Serif Bengali"'),
      document.fonts.load('400 13px "Noto Sans Bengali"'),
      document.fonts.load('600 13px "Noto Sans Bengali"'),
    ]);
  } catch { /* draw with whatever is available */ }

  const s = APP.settings || {};
  const avatars = await Promise.all(donors.map((d) => shareLoadImage(d.profilePicUrl || pickDefaultAvatar(d.id))));
  const logo = await shareLoadImage(s.logoUrl);

  const { W, PAD, SCALE, ROW_H, HEAD_H } = SHARE_IMG;
  const tableW = W - PAD * 2;
  const TOP_H = 78;
  const moreH = more > 0 ? 46 : 0;
  const H = PAD + TOP_H + HEAD_H + donors.length * ROW_H + moreH + 30 + PAD;

  const canvas = document.createElement("canvas");
  canvas.width = W * SCALE;
  canvas.height = H * SCALE;
  const c = canvas.getContext("2d");
  c.scale(SCALE, SCALE);
  c.textBaseline = "alphabetic";

  // page background and the white card
  c.fillStyle = "#f3ede9";
  c.fillRect(0, 0, W, H);
  shareRoundRect(c, PAD, PAD, tableW, H - PAD * 2, 14);
  c.fillStyle = "#ffffff";
  c.fill();
  c.strokeStyle = "#e7dfda";
  c.lineWidth = 1;
  c.stroke();

  // title area: site name on the left, group and count on the right
  const x0 = PAD;
  let lx = x0 + 20;
  if (logo) { c.save(); shareRoundRect(c, lx, PAD + 16, 34, 34, 8); c.clip(); c.drawImage(logo, lx, PAD + 16, 34, 34); c.restore(); lx += 44; }
  c.fillStyle = "#b21e33";
  c.font = `700 22px ${SHARE_SERIF}`;
  c.fillText(s.siteTitle || "Blood Network", lx, PAD + 41);
  c.textAlign = "right";
  c.fillStyle = "#201a18";
  c.font = `700 20px ${SHARE_SERIF}`;
  c.fillText(`${group} রক্তদাতা`, x0 + tableW - 20, PAD + 32);
  c.fillStyle = "#5c534e";
  c.font = `400 13px ${SHARE_SANS}`;
  c.fillText(`${toBnDigits(total)} জন উপযুক্ত (${enTimeShort(new Date())})`, x0 + tableW - 20, PAD + 54);
  c.textAlign = "left";

  // header row
  let y = PAD + TOP_H;
  c.fillStyle = "#f3ede9";
  c.fillRect(x0 + 1, y, tableW - 2, HEAD_H);
  c.fillStyle = "#5c534e";
  c.font = `600 13px ${SHARE_SANS}`;
  let cx = x0;
  for (const col of SHARE_COLS) { c.fillText(col.label, cx + 14, y + 25); cx += col.w; }
  y += HEAD_H;

  // donor rows
  donors.forEach((d, i) => {
    c.strokeStyle = "#e7dfda";
    c.beginPath(); c.moveTo(x0, y + 0.5); c.lineTo(x0 + tableW, y + 0.5); c.stroke();
    let colX = x0;

    // donor: picture, name, donation count
    shareDrawAvatar(c, avatars[i], colX + 14 + 20, y + ROW_H / 2, 20);
    const nameX = colX + 14 + 40 + 12;
    const nameW = SHARE_COLS[0].w - (nameX - colX) - 8;
    c.fillStyle = "#b21e33";
    c.font = `700 15px ${SHARE_SERIF}`;
    const nameLines = shareWrap(c, d.name, nameW, 2);
    const hasCount = d.totalDonations > 0;
    const blockH = nameLines.length * 19 + (hasCount ? 16 : 0);
    let ty = y + (ROW_H - blockH) / 2 + 14;
    nameLines.forEach((ln) => { c.fillText(ln, nameX, ty); ty += 19; });
    if (hasCount) {
      c.fillStyle = "#7a706a";
      c.font = `400 12px ${SHARE_SANS}`;
      c.fillText(`${toBnDigits(d.totalDonations)} বার রক্তদান`, nameX, ty - 2);
    }
    colX += SHARE_COLS[0].w;

    // group badge
    c.font = `700 13px ${SHARE_SANS}`;
    const bw = c.measureText(d.bloodGroup).width + 22;
    shareRoundRect(c, colX + 14, y + ROW_H / 2 - 12, bw, 24, 12);
    c.fillStyle = "#f7e6e8";
    c.fill();
    c.fillStyle = "#7d1424";
    c.fillText(d.bloodGroup, colX + 14 + 11, y + ROW_H / 2 + 4.5);
    colX += SHARE_COLS[1].w;

    // address, last donation, last call, note (two lines each, three for the call)
    const cells = [d.addressSummary, slLastDonationText(d), slLastCallText(d), d.note];
    for (let k = 0; k < 4; k++) {
      const col = SHARE_COLS[2 + k];
      c.font = `400 13px ${SHARE_SANS}`;
      c.fillStyle = cells[k] ? "#201a18" : "#a89d97";
      const lines = cells[k] ? shareWrap(c, cells[k], col.w - 24, k === 2 ? 3 : 2) : ["-"];
      let ly = y + (ROW_H - lines.length * 18) / 2 + 13;
      lines.forEach((ln) => { c.fillText(ln, colX + 14, ly); ly += 18; });
      colX += col.w;
    }
    y += ROW_H;
  });

  // "and N more"
  if (more > 0) {
    c.strokeStyle = "#e7dfda";
    c.beginPath(); c.moveTo(x0, y + 0.5); c.lineTo(x0 + tableW, y + 0.5); c.stroke();
    c.textAlign = "center";
    c.fillStyle = "#b21e33";
    c.font = `700 16px ${SHARE_SERIF}`;
    c.fillText(`...এবং আরো ${toBnDigits(more)}জন`, x0 + tableW / 2, y + 29);
    c.textAlign = "left";
    y += moreH;
  }

  // footer: the site address
  c.textAlign = "center";
  c.fillStyle = "#a89d97";
  c.font = `400 12px ${SHARE_SANS}`;
  c.fillText(location.host, x0 + tableW / 2, y + 22);
  c.textAlign = "left";

  const blob = await new Promise((resolve) => canvas.toBlob(resolve, "image/png"));
  if (!blob) return null;
  return new File([blob], `seek-${group.replace("+", "pos").replace("-", "neg")}.png`, { type: "image/png" });
}
