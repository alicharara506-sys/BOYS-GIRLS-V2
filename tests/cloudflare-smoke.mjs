import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { access, writeFile, unlink, mkdir, readdir } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import { Buffer } from "node:buffer";
import process from "node:process";
import console from "node:console";
import { chromium } from "@playwright/test";
import { createCloudflareFixture } from "./helpers/cloudflare-fixture.mjs";
import { imageHeader } from "../src/domain/image.ts";
import { workerProfiler } from "./helpers/worker-profiler.mjs";
import { workerProcessCpu } from "./helpers/worker-process-cpu.mjs";
const { fetch, URL, AbortSignal } = globalThis;
const children = [];
const services = new Map();
let fixture, browser, createdVars = false, createdBuildVars = false;
const logs = {};
const worker = "http://127.0.0.1:5584", node = "http://127.0.0.1:5585";
function start(name, args, env) {
  const child = spawn(process.execPath, args, { env: { ...process.env, WRANGLER_SEND_METRICS: "false", ...env }, windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
  logs[name] = "";
  for (const output of [child.stdout, child.stderr]) output.on("data", (chunk) => { logs[name] = (logs[name] + chunk).slice(-30000); });
  children.push(child); services.set(name, child); return child;
}
async function ready(url, name) {
  for (let attempt = 0; attempt < 120; attempt++) {
    if (services.get(name)?.exitCode !== null) throw new Error(`${name} exited during startup. ${logs[name]}`);
    try { if ((await fetch(url + "/health/live", { signal: AbortSignal.timeout(1500) })).ok) return; } catch { /* Starting. */ }
    await delay(500);
  }
  throw new Error(`${name} did not become ready. ${logs[name]}`);
}
function metadata(html) {
  return {
    title: html.match(/<title>(.*?)<\/title>/s)?.[1],
    canonical: html.match(/<link rel="canonical" href="([^"]+)"/)?.[1],
    schema: [...html.matchAll(/<script type="application\/ld\+json">(.*?)<\/script>/gs)].map((match) => JSON.parse(match[1])),
  };
}
try {
  await mkdir(".verification", { recursive: true });
  try { await access(".dev.vars"); throw new Error("Refusing to replace an existing .dev.vars. Run this fixture in an isolated checkout."); }
  catch (error) { if (error.code !== "ENOENT") throw error; }
  fixture = await createCloudflareFixture();
  await writeFile(".dev.vars", Object.entries(fixture.env).map(([key,value]) => `${key}=${JSON.stringify(value)}`).join("\n") + "\n");
  createdVars = true;
  // Vite normally copies this snapshot during `build`. The fixture is created
  // after the reusable build, so provide the same ignored preview-only snapshot.
  await writeFile("build/server/.dev.vars", Object.entries(fixture.env).map(([key,value]) => `${key}=${JSON.stringify(value)}`).join("\n") + "\n", { flag: "wx" });
  createdBuildVars = true;
  start("worker", ["node_modules/vite/bin/vite.js", "preview", "--host", "127.0.0.1", "--port", "5584", "--strictPort"], {});
  start("node", ["scripts/server.mjs", "--production"], { ...fixture.env, BNG_TEST_SUPABASE: "1", HOST: "127.0.0.1", PORT: "5585" });
  await Promise.all([ready(worker,"worker"), ready(node,"node")]);
  const routes = ["/", "/?lang=ar", "/shop", "/category/boys", "/product/fixture-romper", "/cart", "/checkout", "/about", "/faq", "/contact", "/brands", "/sitemap.xml", "/llms.txt", "/robots.txt", "/unknown-fixture-path"];
  const parity = [];
  for (const path of routes) {
    // The disposable fixture has one PostgreSQL backend; consume one session
    // fully before asking the other host to query that backend.
    const left = await fetch(worker+path), workerBody = await left.text();
    const right = await fetch(node+path), nodeBody = await right.text();
    assert.equal(left.status,path.includes("unknown") ? 404 : 200, `Worker ${path}: ${workerBody.slice(0,300)}`);
    assert.equal(left.status,right.status,`status ${path}`);
    assert.equal(left.headers.get("content-type"),right.headers.get("content-type"),`type ${path}`);
    if (/\.(xml|txt)$/.test(path)) assert.equal(workerBody,nodeBody,`body ${path}`);
    else assert.deepEqual(metadata(workerBody),metadata(nodeBody),`SEO ${path}`);
    parity.push({ path, status:left.status, type:left.headers.get("content-type") });
  }
  console.log("Verified public route, content type and SEO parity.");
  const home = await fetch(worker);
  for (const [key,value] of Object.entries({ "referrer-policy":"strict-origin-when-cross-origin", "cross-origin-resource-policy":"cross-origin", "x-content-type-options":"nosniff", "x-frame-options":"SAMEORIGIN" })) assert.equal(home.headers.get(key),value,key);
  assert.equal(home.headers.get("strict-transport-security"),null,"test SSR must not emit production HSTS");
  assert.equal(home.headers.get("x-powered-by"),null);
  await home.text();
  const css = (await readdir("build/client/assets")).find((name)=>name.startsWith("root-") && name.endsWith(".css"));
  const asset = await fetch(`${worker}/assets/${css}`);
  for (const [key,value] of Object.entries({ "referrer-policy":"strict-origin-when-cross-origin", "cross-origin-resource-policy":"cross-origin", "x-content-type-options":"nosniff", "x-frame-options":"SAMEORIGIN" })) assert.equal(asset.headers.get(key),value,`asset ${key}`);
  assert.equal(asset.status,200); assert.equal(asset.headers.get("cache-control"),"public, max-age=31536000, immutable"); await asset.arrayBuffer();
  assert.equal((await fetch(worker+"/robots.txt")).headers.get("cache-control"),"public, max-age=3600");
  browser = await chromium.launch({ channel: process.env.CI ? undefined : "msedge", headless:true });
  const page = await browser.newPage();
  await page.goto(worker+"/admin/login");
  await page.getByLabel("Email address",{exact:true}).fill("fixture@example.test");
  await page.getByLabel("Password",{exact:true}).fill("fixture-password");
  await page.getByRole("button",{name:"Sign in",exact:true}).click();
  await page.waitForURL(worker+"/admin");
  assert.equal((await page.request.get(worker+"/admin")).status(),200);
  await page.goto(worker+"/admin/products/new");
  await page.getByLabel("Product name",{exact:true}).fill("Worker Uploaded Product");
  await page.getByLabel("Product URL slug",{exact:false}).fill("worker-uploaded-product");
  await page.getByRole("combobox",{name:"Category",exact:true}).selectOption(fixture.category.id);
  for (const [name,value] of Object.entries({price:"20",onlinePrice:"20",cost:"3",sizes:"One size",colors:"Default"})) await page.locator(`input[name="${name}"]`).fill(value);
  const png = await page.evaluate(async () => {
    const canvas = globalThis.document.createElement("canvas"); canvas.width=3000; canvas.height=2000;
    canvas.getContext("2d").fillRect(0,0,3000,2000);
    return canvas.toDataURL("image/png").split(",")[1];
  });
  await page.locator('input[name="imageFile"]').setInputFiles({name:"phone.png",mimeType:"image/png",buffer:Buffer.from(png,"base64")});
  await page.getByRole("button",{name:"Save product",exact:true}).click();
  await page.getByRole("status").filter({hasText:"Saved successfully"}).waitFor();
  const saved = await fixture.prisma.product.findUniqueOrThrow({where:{slug:"worker-uploaded-product"},include:{variants:true}});
  assert.ok(saved.imageUrl.endsWith(".webp"));
  const stored = fixture.objects.get(new URL(saved.imageUrl).pathname.split("/").at(-1));
  const dimensions = imageHeader(stored.bytes);
  assert.equal(stored.type,"image/webp"); assert.equal(dimensions.width,1600); assert.equal(dimensions.height,1067);
  assert.ok(stored.bytes.length < 5*1024*1024);
  assert.ok(!stored.bytes.includes(Buffer.from("EXIF")));
  const cookies = await page.context().cookies(), csrf = cookies.find((cookie)=>cookie.name==="bng-csrf").value;
  const command = async (intent,payload) => {
    const response=await page.request.post(worker+"/admin",{headers:{Origin:worker},form:{csrfToken:csrf,intent,payload:JSON.stringify(payload)}});
    const text=await response.text(); assert.equal(response.status(),200,`${intent}: ${text.slice(-1500)}`); return text;
  };
  await command("stock-grid",{productId:saved.id,counts:[{variantId:saved.variants[0].id,onHand:7,expectedStock:0}],reason:"correction"});
  assert.equal((await fixture.prisma.variant.findUniqueOrThrow({where:{id:saved.variants[0].id}})).stock,7);
  await command("category-save",{id:fixture.category.id,name:"Boys",slug:"boys",intro:"Fixture intro"});
  assert.equal((await fixture.prisma.category.findUniqueOrThrow({where:{id:fixture.category.id}})).intro,"Fixture intro");
  await fixture.refreshCatalog();
  console.log("Verified owner login, dashboard, browser upload, stock and batch transaction.");
  await page.goto(worker+"/product/fixture-romper");
  await page.locator(".size-options button:not([disabled])").first().click();
  await page.getByRole("button", { name: /Add to bag —/ }).click();
  await page.getByRole("button", { name: "Shopping bag, 1 items" }).waitFor();
  await page.goto(worker+"/checkout");
  await page.getByLabel("Full name", { exact:true }).fill("Fixture Customer");
  await page.getByLabel("Lebanese mobile number").fill("+96181000001");
  await page.getByLabel("Governorate", { exact:true }).selectOption("Beirut");
  await page.getByLabel("City or area").fill("Fixture area");
  await page.getByLabel("Street and building").fill("Fixture street");
  await page.getByRole("button", { name:/Review order/ }).click();
  await page.getByRole("button", { name:"Place Cash on Delivery order", exact:true }).waitFor();
  await page.getByRole("button", { name:"Place Cash on Delivery order", exact:true }).click();
  await page.getByRole("heading", { name:"Your order has been received." }).waitFor();
  assert.equal(await fixture.prisma.order.count(),1);
  const csv=await page.request.get(worker+"/admin/export?kind=products");
  assert.equal(csv.status(),200); assert.equal(csv.headers()["content-type"],"text/csv; charset=utf-8"); assert.ok((await csv.text()).includes("Worker Uploaded Product"));
  console.log("Verified checkout and streamed CSV export; measuring local CPU and elapsed time.");
  const timings=[];
  let profiler, cpuMeter, cpuNote;
  try { cpuMeter = await workerProcessCpu(services.get("worker").pid); }
  catch (error) { cpuNote = error.message; }
  if (!cpuMeter) {
    try { profiler = await workerProfiler(); }
    catch (error) { cpuNote = error.message; }
  }
  for(const path of ["/","/shop","/product/fixture-romper","/admin"]){
    await (await page.request.get(worker+path)).body();
    await profiler?.start();
    const cpuBefore = await cpuMeter?.read();
    const samples=[];
    for(let i=0;i<5;i++){const started=performance.now();const response=await page.request.get(worker+path);await response.body();assert.equal(response.status(),200);samples.push(performance.now()-started);}
    const cpu = await profiler?.stop();
    const cpuAfter = await cpuMeter?.read();
    if (cpu) await writeFile(`.verification/cpu-${path === "/" ? "home" : path.split("/")[1]}.cpuprofile`, JSON.stringify(cpu.profile));
    samples.sort((a,b)=>a-b);timings.push({path,localWallMedianMs:Number(samples[2].toFixed(2)),localWorkerdProcessCpuMeanMs:cpuMeter ? Number(((cpuAfter-cpuBefore)/5).toFixed(2)) : null,localSampledCpuMeanMs:cpu ? Number((cpu.activeMs/5).toFixed(2)) : null,samples:samples.map((n)=>Number(n.toFixed(2)))});
  }
  profiler?.close();
  const invalidContext = await browser.newContext();
  const invalidPage = await invalidContext.newPage();
  await invalidPage.goto(worker+"/admin/login");
  const invalidCsrf = (await invalidContext.cookies()).find((cookie)=>cookie.name==="bng-csrf").value;
  for (let attempt=0; attempt<6; attempt++) {
    const response = await invalidContext.request.post(worker+"/admin/login", {
      headers: { Origin: worker },
      form: { csrfToken: invalidCsrf, email: "rate-limit-fixture@example.test", password: "invalid-fixture-password" },
    });
    assert.equal(response.status(),attempt < 5 ? 401 : 429,"Durable Object login failure limit");
  }
  await invalidContext.close();
  await mkdir(".verification",{recursive:true});
  const report={parity,admin:{login:true,loginRateLimit:true,dashboard:true,createProduct:true,photo:dimensions,photoBytes:stored.bytes.length,stock:true,checkout:true,batchTransaction:true,csv:true},timings,cpuNote:cpuMeter ? "Windows workerd process CPU includes runtime overhead; these are local fixture measurements, not Cloudflare-billed production CPU." : cpuNote || "Local V8 sampled CPU estimates exclude idle/program samples; these are not Cloudflare-billed production CPU measurements."};
  await writeFile(".verification/cloudflare-smoke.json",JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
} catch(error){console.error(error);console.error(logs);process.exitCode=1;}
finally{
  await browser?.close();
  for(const child of children) {
    if (process.platform === "win32" && child.exitCode === null) spawnSync("taskkill", ["/PID", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" });
    else child.kill("SIGTERM");
  }
  await delay(1500);
  for(const child of children) if(child.exitCode===null) child.kill("SIGKILL");
  await fixture?.close();
  if(createdVars) await unlink(".dev.vars");
  if(createdBuildVars) await unlink("build/server/.dev.vars");
}
