// Affiliate game shop (Admitad → GOG.com). Admin curates products; every page shows a small strip,
// /deals lists everything, and /go/deal/:id counts the click then redirects through the affiliate deeplink.
const H = require("./helpers");
const { getSetting, setSetting } = require("./newsdb");
const now = () => new Date().toISOString();
const DEFAULT_AFFILIATE = process.env.AFFILIATE_GOG_URL || "https://qwpeg.com/g/q2orumsnydff1583b0860704a7278f/";
const STORE_HOSTS = /(^|\.)gog\.com$/i;

function initShop(db) {
  db.exec(`
  CREATE TABLE IF NOT EXISTS shop_products (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, tagline TEXT NOT NULL DEFAULT '',
    product_url TEXT NOT NULL, image_url TEXT NOT NULL DEFAULT '', price_text TEXT NOT NULL DEFAULT '',
    badge TEXT NOT NULL DEFAULT '', store TEXT NOT NULL DEFAULT 'GOG', sort_order INTEGER NOT NULL DEFAULT 100,
    active INTEGER NOT NULL DEFAULT 1, clicks INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_shop_active ON shop_products(active, sort_order);`);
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
function deeplink(base, url) {
  const u = new URL(base); u.searchParams.set("ulp", url); return u.toString();
}
const storeUrl = (v) => { const u = H.externalUrl(v); try { return u && STORE_HOSTS.test(new URL(u).hostname) ? u : ""; } catch { return ""; } };

function registerShop(app, { db, admin, csrf, flash }) {
  initShop(db);
  const picks = db.prepare("SELECT id,title,tagline,image_url,price_text,badge,store FROM shop_products WHERE active=1 ORDER BY RANDOM() LIMIT ?");
  // Products for the strip shown on every public page.
  app.use((req, res, next) => { if (req.method === "GET" && !res.locals.isAdminPath) { try { res.locals.shopPicks = picks.all(4); } catch { res.locals.shopPicks = []; } } next(); });

  app.get("/deals", (_q, r) => r.render("deals", {
    metaTitle: "ดีลเกม PC ลดราคา และเกมฟรีจาก GOG",
    metaDescription: "รวมดีลเกม PC ลดราคา เกมฟรี และเกมแนะนำจาก GOG.com คัดโดย ThaiGame.org ซื้อครั้งเดียวเป็นเจ้าของ ไม่มี DRM",
    products: db.prepare("SELECT * FROM shop_products WHERE active=1 ORDER BY sort_order, id").all(), hideShopStrip: true
  }));

  app.get("/go/deal/:id", (req, res) => {
    const p = db.prepare("SELECT id,product_url FROM shop_products WHERE id=? AND active=1").get(Number(req.params.id) || 0);
    if (!p) return res.redirect(302, "/deals");
    if (!req.user) db.prepare("UPDATE shop_products SET clicks=clicks+1 WHERE id=?").run(p.id);
    res.set("X-Robots-Tag", "noindex, nofollow").redirect(302, deeplink(affiliateBase(db), p.product_url));
  });

  const list = () => db.prepare("SELECT * FROM shop_products ORDER BY active DESC, sort_order, id").all();
  const page = (res, extra = {}) => res.render("admin/shop", { metaTitle: "จัดการดีลเกม (Affiliate)", noindex: true, products: list(), affiliate: affiliateBase(db), errors: [], form: {}, edit: null, ...extra });
  const read = (b) => ({ title: H.text(b.title, 140), tagline: H.text(b.tagline, 220), product_url: storeUrl(b.product_url), image_url: H.externalUrl(b.image_url), price_text: H.text(b.price_text, 40), badge: H.text(b.badge, 16), sort_order: Math.max(0, Math.min(9999, parseInt(b.sort_order, 10) || 100)) });
  const check = (f) => { const e = []; if (!f.title) e.push("กรุณาใส่ชื่อสินค้า"); if (!f.product_url) e.push("ลิงก์สินค้าต้องเป็นหน้าเว็บของ gog.com"); return e; };

  app.get("/admin/shop", admin, (req, res) => page(res, { edit: req.query.edit ? db.prepare("SELECT * FROM shop_products WHERE id=?").get(req.query.edit) : null }));
  app.post("/admin/shop", admin, csrf, (req, res) => {
    const f = read(req.body), e = check(f);
    if (e.length) { res.status(422); return page(res, { errors: e, form: req.body }); }
    db.prepare("INSERT INTO shop_products(title,tagline,product_url,image_url,price_text,badge,sort_order,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)").run(f.title, f.tagline, f.product_url, f.image_url, f.price_text, f.badge, f.sort_order, now(), now());
    flash(req, "success", `เพิ่ม "${f.title}" แล้ว`); res.redirect("/admin/shop");
  });
  app.post("/admin/shop/settings", admin, csrf, (req, res) => {
    const u = H.externalUrl(req.body.affiliate_gog_url);
    if (!u || !u.startsWith("https://")) { flash(req, "error", "ลิงก์ affiliate ต้องขึ้นต้นด้วย https://"); return res.redirect("/admin/shop"); }
    setSetting(db, "affiliate_gog_url", u); flash(req, "success", "บันทึกลิงก์ affiliate แล้ว"); res.redirect("/admin/shop");
  });
  app.post("/admin/shop/:id", admin, csrf, (req, res) => {
    const f = read(req.body), e = check(f);
    if (e.length) { res.status(422); return page(res, { errors: e, form: req.body, edit: { id: req.params.id, ...req.body } }); }
    db.prepare("UPDATE shop_products SET title=?,tagline=?,product_url=?,image_url=?,price_text=?,badge=?,sort_order=?,updated_at=? WHERE id=?").run(f.title, f.tagline, f.product_url, f.image_url, f.price_text, f.badge, f.sort_order, now(), req.params.id);
    flash(req, "success", "บันทึกแล้ว"); res.redirect("/admin/shop");
  });
  app.post("/admin/shop/:id/toggle", admin, csrf, (req, res) => { db.prepare("UPDATE shop_products SET active=1-active,updated_at=? WHERE id=?").run(now(), req.params.id); res.redirect("/admin/shop"); });
  app.post("/admin/shop/:id/delete", admin, csrf, (req, res) => { db.prepare("DELETE FROM shop_products WHERE id=?").run(req.params.id); res.redirect("/admin/shop"); });
}

module.exports = { registerShop, initShop, deeplink, storeUrl };
