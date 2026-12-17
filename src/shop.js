// Affiliate game shop (Admitad → GOG.com).
// - Products: auto-synced from GOG's public catalog (cover image, price, discount, genres) + manual picks.
// - Placements: home section, in-article contextual box, native card in news list, strip on other pages, /deals.
// - /go/deal/:id counts the click (not admin) then redirects through the Admitad deeplink (?ulp=).
const H = require("./helpers");
const { getSetting, setSetting } = require("./newsdb");
const { safeFetch, pageInfo } = require("./fetcher");
const now = () => new Date().toISOString();
const DEFAULT_AFFILIATE = process.env.AFFILIATE_GOG_URL || "https://qwpeg.com/g/q2orumsnydff1583b0860704a7278f/";
const STORE_HOSTS = /(^|\.)gog\.com$/i;
const CURRENCY = process.env.GOG_CURRENCY || "USD";
const SYNC_HOURS = Math.max(1, Number(process.env.GOG_SYNC_HOURS || 12));
const FIELDS = "id,title,tagline,product_url,image_url,price_text,price_base,discount,badge,store,genres";

// Article keywords → GOG genre words (matched against the product's genres text).
const GENRE_RULES = [
  [/strateg|วางแผน|การเมือง|บริหาร|ประเทศ|สงคราม|tycoon|4x|rts|tower defense/i, ["strateg"]],
  [/simulat|จำลอง|สร้างเมือง|ฟาร์ม|city.?build|management|ชีวิต/i, ["simulat", "manag", "building"]],
  [/\brpg\b|role.?play|สวมบทบาท|อาร์พีจี|jrpg|dungeon/i, ["role", "rpg"]],
  [/horror|สยองขวัญ|ผี|หลอน|survival/i, ["horror", "survival"]],
  [/puzzle|ปริศนา|ไขปริศนา|logic/i, ["puzzle"]],
  [/racing|แข่งรถ|รถแข่ง|driving/i, ["racing", "driving"]],
  [/shoot|fps|ยิง/i, ["shoot"]],
  [/platform|แพลตฟอร์ม|metroidvania/i, ["platform"]],
  [/adventure|ผจญภัย|point.?and.?click|visual novel|เนื้อเรื่อง/i, ["adventure", "narrative", "visual"]],
  [/indie|อินดี้|game ?jam|เกมแจม|pixel|พิกเซล/i, ["indie", "pixel"]],
  [/action|แอ็กชัน|แอคชั่น|ต่อสู้|fighting/i, ["action", "fighting"]]
];

function initShop(db) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS shop_products (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, tagline TEXT NOT NULL DEFAULT '',
    product_url TEXT NOT NULL, image_url TEXT NOT NULL DEFAULT '', price_text TEXT NOT NULL DEFAULT '',
    badge TEXT NOT NULL DEFAULT '', store TEXT NOT NULL DEFAULT 'GOG', sort_order INTEGER NOT NULL DEFAULT 100,
    active INTEGER NOT NULL DEFAULT 1, clicks INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_shop_active ON shop_products(active, sort_order);`);
  const cols = db.prepare("PRAGMA table_info(shop_products)").all().map(c => c.name);
  const addCol = (n, def) => { if (!cols.includes(n)) db.prepare(`ALTER TABLE shop_products ADD COLUMN ${n} ${def}`).run(); };
  addCol("source", "TEXT NOT NULL DEFAULT 'manual'"); addCol("ext_id", "TEXT NOT NULL DEFAULT ''"); addCol("genres", "TEXT NOT NULL DEFAULT ''");
  addCol("price_base", "TEXT NOT NULL DEFAULT ''"); addCol("discount", "INTEGER NOT NULL DEFAULT 0"); addCol("featured", "INTEGER NOT NULL DEFAULT 0");
  db.exec("CREATE INDEX IF NOT EXISTS idx_shop_ext ON shop_products(source, ext_id)");
  if (getSetting(db, "shop_seeded")) return;
  const t = now(), add = db.prepare("INSERT INTO shop_products(title,tagline,product_url,badge,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,?,?)");
  const rows = [
    ["ดีลเกมลดราคาวันนี้", "รวมเกมที่กำลังลดราคาบน GOG ซื้อครั้งเดียวเป็นเจ้าของ ไม่มี DRM", "https://www.gog.com/en/games?discounted=true", "SALE", 10],
    ["เกมแจกฟรีบน GOG", "เกมเล่นฟรีถูกกฎหมาย ดาวน์โหลดเก็บไว้ได้เลย", "https://www.gog.com/en/games?priceRange=0,0", "FREE", 20],
    ["เกมวางแผน (Strategy)", "สร้างเมือง บริหารประเทศ วางแผนรบ สำหรับสายคิด", "https://www.gog.com/en/games?genres=strategy", "", 30],
    ["เกม RPG", "เนื้อเรื่องเข้มข้น เลือกเส้นทางเอง เล่นได้เป็นร้อยชั่วโมง", "https://www.gog.com/en/games?genres=role-playing", "", 40],
    ["เกมอินดี้", "เกมจากนักพัฒนาอิสระทั่วโลก แรงบันดาลใจสำหรับคนทำเกม", "https://www.gog.com/en/games?genres=indie", "", 50],
    ["เกมใหม่ล่าสุด", "เกมที่เพิ่งวางขายบน GOG", "https://www.gog.com/en/games?order=desc:releaseDate", "NEW", 60]
  ];
  db.transaction(() => { rows.forEach(r => add.run(...r, t, t)); setSetting(db, "shop_seeded", "1"); })();
}

const affiliateBase = (db) => getSetting(db, "affiliate_gog_url", "") || DEFAULT_AFFILIATE;
function deeplink(base, url) { const u = new URL(base); u.searchParams.set("ulp", url); return u.toString(); }
const storeUrl = (v) => { const u = H.externalUrl(v); try { return u && STORE_HOSTS.test(new URL(u).hostname) ? u : ""; } catch { return ""; } };
const abs = (v) => { const s = String(v || "").trim(); if (!s) return ""; const u = s.startsWith("//") ? "https:" + s : s; return /^https:\/\//i.test(u) ? u : ""; };

// Normalise one product from GOG's catalog JSON (defensive: field names have changed over the years).
function normalizeGog(p) {
  if (!p || typeof p !== "object") return null;
  const title = H.text(p.title, 140), id = String(p.id || p.productId || p.slug || "");
  if (!title || !id) return null;
  let image = abs(p.coverHorizontal || p.image || p.coverVertical || p.cover || "");
  if (image && !/\.(jpe?g|png|webp)(\?|$)/i.test(image) && /gog-statics|gog\.com/i.test(image)) image += "_product_card_v2_mobile_slider_639.jpg";
  const url = storeUrl(abs(p.storeLink) || (p.slug ? `https://www.gog.com/en/game/${String(p.slug).replace(/-/g, "_")}` : ""));
  if (!url) return null;
  const pr = p.price || {};
  const money = (m) => m && m.amount != null ? `${m.currency === "USD" ? "$" : (m.currency || "") + " "}${m.amount}` : "";
  const final = H.text(typeof pr.final === "string" ? pr.final : money(pr.finalMoney), 30);
  const base = H.text(typeof pr.base === "string" ? pr.base : money(pr.baseMoney), 30);
  let discount = Math.abs(parseInt(String(pr.discount || "").replace(/[^\d-]/g, ""), 10)) || 0;
  if (!discount && pr.finalMoney && pr.baseMoney && Number(pr.baseMoney.amount) > 0) discount = Math.round((1 - Number(pr.finalMoney.amount) / Number(pr.baseMoney.amount)) * 100);
  const genres = (Array.isArray(p.genres) ? p.genres : []).map(g => typeof g === "string" ? g : [g.name, g.slug].filter(Boolean).join(" ")).join(", ").toLowerCase().slice(0, 300);
  const isFree = /^\$?0(\.00)?$|free/i.test(final);
  return { ext_id: id, title, image_url: image, product_url: url, price_text: isFree ? "ฟรี" : final, price_base: discount > 0 ? base : "", discount: Math.max(0, Math.min(100, discount)), genres, badge: isFree ? "FREE" : discount >= 1 ? `-${discount}%` : "" };
}

async function fetchGogCatalog(query) {
  const u = `https://catalog.gog.com/v1/catalog?limit=48&page=1&productType=in:game,pack&countryCode=TH&locale=en-US&currencyCode=${CURRENCY}&${query}`;
  const r = await safeFetch(u, { accept: "application/json", maxBytes: 6 * 1024 * 1024 });
  const j = JSON.parse(r.body);
  return (Array.isArray(j.products) ? j.products : []).map(normalizeGog).filter(Boolean);
}

async function syncGog(db) {
  try {
    const lists = await Promise.allSettled([fetchGogCatalog("order=desc:trending&discounted=eq:true"), fetchGogCatalog("order=desc:trending")]);
    const seen = new Map();
    lists.forEach(l => (l.status === "fulfilled" ? l.value : []).forEach(p => { if (!seen.has(p.ext_id)) seen.set(p.ext_id, p); }));
    if (!seen.size) { const err = lists.find(l => l.status === "rejected")?.reason?.message || "ไม่พบสินค้า (รูปแบบข้อมูล GOG อาจเปลี่ยน)"; throw new Error(err); }
    const t = now();
    const find = db.prepare("SELECT id FROM shop_products WHERE source='gog' AND ext_id=?");
    const ins = db.prepare("INSERT INTO shop_products(source,ext_id,title,product_url,image_url,price_text,price_base,discount,badge,genres,sort_order,active,created_at,updated_at) VALUES('gog',?,?,?,?,?,?,?,?,?,500,1,?,?)");
    const upd = db.prepare("UPDATE shop_products SET title=?,product_url=?,image_url=CASE WHEN ?<>'' THEN ? ELSE image_url END,price_text=?,price_base=?,discount=?,badge=?,genres=?,active=CASE WHEN active=-1 THEN -1 ELSE 1 END,updated_at=? WHERE id=?");
    db.transaction(() => {
      // Synced items that drop out of the lists are hidden (active=0); items the admin hid stay hidden (active=-1).
      db.prepare("UPDATE shop_products SET active=0 WHERE source='gog' AND active=1").run();
      for (const p of seen.values()) {
        const row = find.get(p.ext_id);
        if (row) upd.run(p.title, p.product_url, p.image_url, p.image_url, p.price_text, p.price_base, p.discount, p.badge, p.genres, t, row.id);
        else ins.run(p.ext_id, p.title, p.product_url, p.image_url, p.price_text, p.price_base, p.discount, p.badge, p.genres, t, t);
      }
    })();
    setSetting(db, "shop_last_sync", t); setSetting(db, "shop_last_status", `ok: ${seen.size} เกม`);
    return { count: seen.size };
  } catch (e) {
    setSetting(db, "shop_last_status", `error: ${e.message}`); setSetting(db, "shop_last_sync", now());
    return { error: e.message };
  }
}

function genreWords(text) {
  const words = [];
  for (const [re, w] of GENRE_RULES) if (re.test(text)) words.push(...w);
  return [...new Set(words)].slice(0, 6);
}

function registerShop(app, { db, admin, csrf, flash }) {
  initShop(db);
  const visible = "active=1";
  const withImg = db.prepare(`SELECT ${FIELDS} FROM shop_products WHERE ${visible} AND image_url<>'' ORDER BY featured DESC, RANDOM() LIMIT ?`);
  const anyPick = db.prepare(`SELECT ${FIELDS} FROM shop_products WHERE ${visible} ORDER BY (image_url<>'') DESC, featured DESC, RANDOM() LIMIT ?`);
  const topDeals = db.prepare(`SELECT ${FIELDS} FROM shop_products WHERE ${visible} AND image_url<>'' ORDER BY featured DESC, (discount>=50) DESC, RANDOM() LIMIT ?`);
  const safe = (fn) => { try { return fn(); } catch { return []; } };

  // Template helpers (used by home, article, news list and footer strip).
  app.locals.dealPicks = (n = 4) => safe(() => anyPick.all(n));
  app.locals.dealsTop = (n = 8) => safe(() => { const r = topDeals.all(n); return r.length >= Math.min(4, n) ? r : anyPick.all(n); });
  app.locals.dealsFor = (text, n = 3) => safe(() => {
    const words = genreWords(String(text || "").slice(0, 4000));
    let rows = [];
    if (words.length) rows = db.prepare(`SELECT ${FIELDS} FROM shop_products WHERE ${visible} AND image_url<>'' AND (${words.map(() => "genres LIKE ?").join(" OR ")}) ORDER BY featured DESC, (discount>=40) DESC, RANDOM() LIMIT ?`).all(...words.map(w => `%${w}%`), n);
    if (rows.length < n) { const ids = new Set(rows.map(r => r.id)); rows = rows.concat(withImg.all(n + 3).filter(r => !ids.has(r.id))).slice(0, n); }
    return rows.length ? rows : anyPick.all(n);
  });
  app.locals.dealHeading = (text) => {
    const w = genreWords(String(text || "").slice(0, 4000))[0] || "";
    const name = { strateg: "เกมวางแผน", simulat: "เกมจำลอง", role: "เกม RPG", horror: "เกมสยองขวัญ", puzzle: "เกมไขปริศนา", racing: "เกมแข่งรถ", shoot: "เกมยิง", platform: "เกมแพลตฟอร์ม", adventure: "เกมผจญภัย", indie: "เกมอินดี้", action: "เกมแอ็กชัน" }[w];
    return name ? `ชอบแนวนี้? ${name}ที่น่าเล่นบน GOG` : "เกม PC ที่น่าเล่นตอนนี้บน GOG";
  };

  if (String(process.env.SHOP_SYNC || "true") !== "false" && process.env.NODE_ENV !== "test") {
    const due = () => { const l = getSetting(db, "shop_last_sync", ""); return !l || Date.now() - new Date(l).getTime() >= SYNC_HOURS * 3600e3; };
    const tick = () => { if (due()) syncGog(db).then(r => r.error && console.error("[shop]", r.error)); };
    setTimeout(tick, 20000).unref?.(); setInterval(tick, 30 * 60000).unref?.();
  }

  app.get("/deals", (_q, r) => {
    const all = db.prepare(`SELECT ${FIELDS},sort_order FROM shop_products WHERE ${visible} ORDER BY featured DESC, sort_order, discount DESC, id`).all();
    r.render("deals", {
      metaTitle: "ดีลเกม PC ลดราคา และเกมฟรีจาก GOG",
      metaDescription: "รวมดีลเกม PC ลดราคา เกมฟรี และเกมแนะนำจาก GOG.com คัดโดย ThaiGame.org ซื้อครั้งเดียวเป็นเจ้าของ ไม่มี DRM",
      onSale: all.filter(p => p.image_url && p.discount > 0).sort((a, b) => b.discount - a.discount),
      picks: all.filter(p => p.image_url && !p.discount), browse: all.filter(p => !p.image_url), hideShopStrip: true
    });
  });

  app.get("/go/deal/:id", (req, res) => {
    const p = db.prepare("SELECT id,product_url FROM shop_products WHERE id=? AND active=1").get(Number(req.params.id) || 0);
    if (!p) return res.redirect(302, "/deals");
    if (!req.user) db.prepare("UPDATE shop_products SET clicks=clicks+1 WHERE id=?").run(p.id);
    res.set("X-Robots-Tag", "noindex, nofollow").redirect(302, deeplink(affiliateBase(db), p.product_url));
  });

  // ---------- admin ----------
  const list = () => db.prepare("SELECT * FROM shop_products ORDER BY (active=1) DESC, featured DESC, source='gog', sort_order, discount DESC, id").all();
  const page = (res, extra = {}) => res.render("admin/shop", { metaTitle: "จัดการดีลเกม (Affiliate)", noindex: true, products: list(), affiliate: affiliateBase(db), lastSync: getSetting(db, "shop_last_sync", ""), syncStatus: getSetting(db, "shop_last_status", "ยังไม่เคยซิงก์"), errors: [], form: {}, edit: null, ...extra });
  const read = (b) => ({ title: H.text(b.title, 140), tagline: H.text(b.tagline, 220), product_url: storeUrl(b.product_url), image_url: H.externalUrl(b.image_url), price_text: H.text(b.price_text, 40), badge: H.text(b.badge, 16), sort_order: Math.max(0, Math.min(9999, parseInt(b.sort_order, 10) || 100)), featured: b.featured === "1" ? 1 : 0 });
  async function fillFromPage(f) {
    if (f.image_url && f.title) return;
    try { const p = await pageInfo(f.product_url); f.image_url ||= H.externalUrl(p.image); f.title ||= H.text(String(p.title || "").replace(/\s*(on|\|)\s*GOG\.com.*$/i, ""), 140); f.tagline ||= H.text(p.description, 220); } catch { /* keep what the admin typed */ }
  }

  app.get("/admin/shop", admin, (req, res) => page(res, { edit: req.query.edit ? db.prepare("SELECT * FROM shop_products WHERE id=?").get(req.query.edit) : null }));
  app.post("/admin/shop", admin, csrf, async (req, res) => {
    const f = read(req.body), e = [];
    if (!f.product_url) e.push("ลิงก์สินค้าต้องเป็นหน้าเว็บของ gog.com");
    if (!e.length) await fillFromPage(f);
    if (!f.title) e.push("ดึงชื่อเกมจากลิงก์ไม่ได้ กรุณาใส่ชื่อเอง");
    if (e.length) { res.status(422); return page(res, { errors: e, form: req.body }); }
    db.prepare("INSERT INTO shop_products(title,tagline,product_url,image_url,price_text,badge,sort_order,featured,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?)").run(f.title, f.tagline, f.product_url, f.image_url, f.price_text, f.badge, f.sort_order, f.featured, now(), now());
    flash(req, "success", `เพิ่ม "${f.title}" แล้ว${f.image_url ? "" : " (ไม่พบรูปปก ใส่ลิงก์รูปเองได้)"}`); res.redirect("/admin/shop");
  });
  app.post("/admin/shop/sync", admin, csrf, async (req, res) => { const r = await syncGog(db); flash(req, r.error ? "error" : "success", r.error ? `ซิงก์ GOG ไม่สำเร็จ: ${r.error}` : `ซิงก์จาก GOG แล้ว ${r.count} เกม พร้อมรูปและราคา`); res.redirect("/admin/shop"); });
  app.post("/admin/shop/settings", admin, csrf, (req, res) => {
    const u = H.externalUrl(req.body.affiliate_gog_url);
    if (!u || !u.startsWith("https://")) { flash(req, "error", "ลิงก์ affiliate ต้องขึ้นต้นด้วย https://"); return res.redirect("/admin/shop"); }
    setSetting(db, "affiliate_gog_url", u); flash(req, "success", "บันทึกลิงก์ affiliate แล้ว"); res.redirect("/admin/shop");
  });
  app.post("/admin/shop/:id", admin, csrf, async (req, res) => {
    const f = read(req.body), e = [];
    if (!f.product_url) e.push("ลิงก์สินค้าต้องเป็นหน้าเว็บของ gog.com");
    if (!f.title) e.push("กรุณาใส่ชื่อสินค้า");
    if (e.length) { res.status(422); return page(res, { errors: e, form: req.body, edit: { id: req.params.id, ...req.body } }); }
    if (!f.image_url && req.body.fetch_image === "1") await fillFromPage(f);
    db.prepare("UPDATE shop_products SET title=?,tagline=?,product_url=?,image_url=?,price_text=?,badge=?,sort_order=?,featured=?,updated_at=? WHERE id=?").run(f.title, f.tagline, f.product_url, f.image_url, f.price_text, f.badge, f.sort_order, f.featured, now(), req.params.id);
    flash(req, "success", "บันทึกแล้ว"); res.redirect("/admin/shop");
  });
  app.post("/admin/shop/:id/toggle", admin, csrf, (req, res) => { db.prepare("UPDATE shop_products SET active=CASE WHEN active=1 THEN -1 ELSE 1 END,updated_at=? WHERE id=?").run(now(), req.params.id); res.redirect("/admin/shop"); });
  app.post("/admin/shop/:id/feature", admin, csrf, (req, res) => { db.prepare("UPDATE shop_products SET featured=1-featured,updated_at=? WHERE id=?").run(now(), req.params.id); res.redirect("/admin/shop"); });
  app.post("/admin/shop/:id/delete", admin, csrf, (req, res) => { db.prepare("DELETE FROM shop_products WHERE id=?").run(req.params.id); res.redirect("/admin/shop"); });
}

module.exports = { registerShop, initShop, deeplink, storeUrl, normalizeGog, genreWords, syncGog };
