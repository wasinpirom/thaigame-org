const test=require("node:test"),assert=require("node:assert/strict"),fs=require("node:fs"),os=require("node:os"),path=require("node:path");
process.env.NODE_ENV="test";process.env.SESSION_SECRET="test-secret-that-is-safely-long-enough";process.env.ADMIN_EMAIL="admin@test.local";process.env.ADMIN_PASSWORD="admin-pass-123";
const{createApp}=require("../src/app");const{deeplink,storeUrl,normalizeGog,genreWords}=require("../src/shop");
test("deeplink, store guard, GOG normaliser, genre matcher",()=>{
 assert.equal(deeplink("https://qwpeg.com/g/abc/","https://www.gog.com/en/game/x?a=1"),"https://qwpeg.com/g/abc/?ulp=https%3A%2F%2Fwww.gog.com%2Fen%2Fgame%2Fx%3Fa%3D1");
 assert.equal(storeUrl("https://evil.com/gog.com"),"");
 const p=normalizeGog({id:"1207658930",slug:"frostpunk",title:"Frostpunk",coverHorizontal:"https://images.gog-statics.com/abc.jpg",storeLink:"https://www.gog.com/en/game/frostpunk",price:{final:"$5.99",base:"$29.99",discount:"-80%"},genres:[{name:"Strategy",slug:"strategy"},{name:"Simulation",slug:"simulation"}]});
 assert.equal(p.discount,80);assert.equal(p.badge,"-80%");assert.equal(p.price_base,"$29.99");assert.match(p.genres,/strategy/);assert.equal(p.image_url,"https://images.gog-statics.com/abc.jpg");
 const q=normalizeGog({id:"2",slug:"some-game",title:"G",coverHorizontal:"//images.gog-statics.com/xyz",price:{finalMoney:{amount:"0.00",currency:"USD"},baseMoney:{amount:"0.00",currency:"USD"}}});
 assert.equal(q.product_url,"https://www.gog.com/en/game/some_game");assert.equal(q.badge,"FREE");assert.match(q.image_url,/^https:\/\/images\.gog-statics\.com\/xyz_product_card/);
 assert.equal(normalizeGog({id:"3",title:"X",storeLink:"https://evil.com/x"}),null);
 assert.deepEqual(genreWords("เกมจำลองการเมือง บริหารประเทศ").slice(0,1),["strateg"]);});
test("placements: home band, article box, native card, strip elsewhere, /deals, redirect",async t=>{const dir=fs.mkdtempSync(path.join(os.tmpdir(),"tg-shop-")),app=createApp({storageDir:dir}),server=app.listen(0,"127.0.0.1");await new Promise(r=>server.once("listening",r));t.after(()=>{server.close();app.locals.db.close();fs.rmSync(dir,{recursive:true,force:true})});const base=`http://127.0.0.1:${server.address().port}`,db=app.locals.db,tm=new Date().toISOString();
 const ins=db.prepare("INSERT INTO shop_products(source,ext_id,title,product_url,image_url,price_text,price_base,discount,badge,genres,created_at,updated_at) VALUES('gog',?,?,?,?,?,?,?,?,?,?,?)");
 for(let i=0;i<8;i++)ins.run("g"+i,"Game "+i,"https://www.gog.com/en/game/g"+i,"https://images.gog-statics.com/g"+i+".jpg","$5.99","$19.99",70,"-70%",i<3?"strategy":"action",tm,tm);
 for(let i=0;i<5;i++)db.prepare("INSERT INTO articles(slug,kind,title,excerpt,body,status,created_at,updated_at,published_at) VALUES(?,'thai_game',?,'เกมวางแผนบริหารประเทศ','เนื้อหา','published',?,?,?)").run("a"+i,"ข่าว "+i,tm,tm,tm);
 const home=await (await fetch(base)).text();assert.match(home,/deals-band/);assert.match(home,/images\.gog-statics\.com/);assert.doesNotMatch(home,/class="container deal-strip"/);
 const art=await (await fetch(base+"/news/a0")).text();assert.match(art,/deal-inline/);assert.match(art,/เกมวางแผนที่น่าเล่นบน GOG/);assert.doesNotMatch(art,/class="container deal-strip"/);
 const list=await (await fetch(base+"/news")).text();assert.match(list,/deal-native/);assert.match(list,/class="container deal-strip"/);
 for(const p of ["/jams","/about","/contact"]){const h=await (await fetch(base+p)).text();assert.match(h,/deal-strip/,p);assert.match(h,/rel="sponsored nofollow noopener"/,p)}
 const d=await (await fetch(base+"/deals")).text();assert.match(d,/ลดราคาแรงตอนนี้/);assert.match(d,/เลือกดูตามหมวด/);assert.match(d,/<s>\$19\.99<\/s>/);
 const id=db.prepare("SELECT id FROM shop_products LIMIT 1").get().id,r=await fetch(base+"/go/deal/"+id,{redirect:"manual"});assert.equal(r.status,302);assert.match(r.headers.get("location"),/^https:\/\/qwpeg\.com\/g\/q2orumsnydff1583b0860704a7278f\/\?ulp=https%3A%2F%2Fwww\.gog\.com/);
 assert.equal(db.prepare("SELECT clicks FROM shop_products WHERE id=?").get(id).clicks,1);
 assert.equal((await fetch(base+"/admin/shop")).status,403);assert.match(await (await fetch(base+"/robots.txt")).text(),/Disallow: \/go\//)});
