"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { createStudio, dataImage, blockedIp } = require("./server");
const png = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==";
const listen = (server) => new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(`http://127.0.0.1:${server.address().port}`)));
const stop = (server) => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); });
async function fixture(t, handler) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "6mang-marketing-"));
  const upstream = http.createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const request = { url: req.url, headers: req.headers, text: Buffer.concat(chunks).toString("utf8") };
    if (handler) return handler(request,res);
    res.writeHead(200, { "Content-Type": "application/json" }); res.end(JSON.stringify({ data: [{ b64_json: png.split(",")[1] }] }));
  });
  const base = await listen(upstream);
  const canvasSettingsPath = path.join(dir, "canvas.json"), settingsPath = path.join(dir, "settings.json"), outputDir = path.join(dir, "output");
  const configuration = { providers: { image: { items: {
    banana: { label: "测试香蕉", baseUrl: `${base}/v1`, apiKey: "test-key-secret", models: [{ id: "gemini-nano-banana-2.1" }] },
    gpt: { label: "测试GPT", baseUrl: `${base}/v1`, apiKey: "test-key-secret", models: [{ id: "gpt-image-2.6-flare" }] },
    volc: { label: "测试火山", baseUrl: "https://ark.cn-beijing.volces.com/api/v3", models: [{ id: "doubao-seedream-5-0-pro-260628" }] },
    comfy: { adapter: "comfyui", baseUrl: "http://127.0.0.1:8190", models: [{ id: "RealESRGAN_x4plus.pth" }] },
  } }, video: { items: { volc: { apiKey: "video-key-private" } } } } };
  fs.writeFileSync(canvasSettingsPath, JSON.stringify(configuration));
  const before = fs.readFileSync(canvasSettingsPath, "utf8");
  const studio = createStudio({ canvasSettingsPath, settingsPath, outputDir, timeoutMs: 1000 });
  const url = await listen(studio.server);
  t.after(async () => { await stop(studio.server); await stop(upstream); fs.rmSync(dir, { recursive: true, force: true }); });
  const request = async (route, body, headers = {}) => {
    const response = await fetch(url+route, body === undefined ? { headers } : { method: "POST", headers: { "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
    return { status: response.status, data: await response.json() };
  };
  const body = { template: "brand-packaging", fields: { brandName: "苔奈儿", category: "fashion", extra: "保留产品上的 4:3 字样" }, providerId: "banana", model: "gemini-nano-banana-2.1", ratio: "16:9", tier: "1K", images: [png] };
  return { ...studio, request, body, url, dir, settingsPath, outputDir, canvasSettingsPath, before, base };
}
test("public provider status inherits keys without exposing credentials or unsupported adapters", async (t) => {
  const f = await fixture(t);
  const result = await f.request("/api/status");
  assert.equal(result.status,200); assert.equal(result.data.app,"6mang-marketing-studio");
  assert.equal(result.data.providers.length,3);
  assert.ok(result.data.providers.find((p) => p.id === "volc").hasKey);
  assert.ok(!JSON.stringify(result).includes("test-key-secret"));
  assert.ok(!JSON.stringify(result).includes("video-key-private"));
});
test("Seedream model selection offers 5.5 and Pro while excluding unsupported Lite dimensions", async (t) => {
  const f = await fixture(t);
  const configuration = JSON.parse(fs.readFileSync(f.canvasSettingsPath, "utf8"));
  configuration.providers.image.items.volc.models.push(
    { id: "doubao-seedream-5-5-261028" },
    { id: "doubao-seedream-5-0-260128" },
  );
  fs.writeFileSync(f.canvasSettingsPath, JSON.stringify(configuration));
  const status = await f.request("/api/status");
  assert.deepEqual(status.data.providers.find((provider) => provider.id === "volc").models.map((model) => model.id), [
    "doubao-seedream-5-0-pro-260628", "doubao-seedream-5-5-261028",
  ]);
  const unsupported = await f.request("/api/settings", {
    baseUrl: `${f.base}/v1`, model: "doubao-seedream-5-0-260128", apiKey: "local-test-key",
  });
  assert.equal(unsupported.status, 400);
  assert.equal(fs.existsSync(f.settingsPath), false);
});
test("Nano Banana reference request, original result, history and input archive form a persistent round trip", async (t) => {
  let captured;
  const f = await fixture(t, (request,res) => { captured = request; res.end(JSON.stringify({ choices: [{ message: { images: [{ image_url: { url: png } }] } }] })); });
  const result = await f.request("/api/generate", f.body);
  assert.equal(result.status,200,JSON.stringify(result));
  const sent = JSON.parse(captured.text);
  assert.equal(captured.url,"/v1/chat/completions");
  assert.equal(sent.messages[0].content[1].image_url.url,png);
  assert.ok(sent.messages[0].content[0].text.includes("16:9 的横版构图"));
  assert.ok(!sent.messages[0].content[0].text.includes("禁止生成横版"));
  assert.ok(sent.messages[0].content[0].text.includes("保留产品上的 4:3 字样"));
  const image = await fetch(f.url+result.data.file+"?download=1");
  assert.match(image.headers.get("content-disposition"),/attachment/);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()),dataImage(png).buffer);
  const history = await f.request("/api/history");
  assert.equal(history.data[0].id,result.data.id);
  assert.equal(history.data[0].references.length,1);
  assert.equal((await fetch(f.url+history.data[0].references[0])).status,200);
  assert.equal(fs.readFileSync(f.canvasSettingsPath,"utf8"),f.before);
  const restarted = createStudio({ canvasSettingsPath:f.canvasSettingsPath,settingsPath:f.settingsPath,outputDir:f.outputDir });
  const again = await listen(restarted.server); t.after(() => stop(restarted.server));
  assert.equal((await (await fetch(again+"/api/history")).json())[0].id,result.data.id);
});
test("GPT reference requests use multipart edits, text-only requests use JSON generations", async (t) => {
  const requests = [];
  const f = await fixture(t,(request,res) => { requests.push(request); res.end(JSON.stringify({ data:[{ url:png }] })); });
  const body = { ...f.body,providerId:"gpt",model:"gpt-image-2.6-flare" };
  assert.equal((await f.request("/api/generate",body)).status,200);
  assert.equal(requests[0].url,"/v1/images/edits");
  assert.match(requests[0].headers["content-type"],/multipart\/form-data/);
  assert.match(requests[0].text,/name="image"/); assert.match(requests[0].text,/1280x720/);
  assert.equal((await f.request("/api/generate",{...body,images:[]})).status,200);
  assert.equal(requests[1].url,"/v1/images/generations"); assert.equal(JSON.parse(requests[1].text).size,"1280x720");
});
test("local settings preserve a blank key, isolate canvas settings and return to inherited configuration", async (t) => {
  const f = await fixture(t);
  let result = await f.request("/api/settings",{ baseUrl:f.base+"/v1", model:"gemini-nano-banana-2.1",apiKey:"local-key-secret" });
  assert.equal(result.status,200); assert.ok(!JSON.stringify(result).includes("local-key-secret"));
  result = await f.request("/api/settings",{ model:"gpt-image-2.6-flare",apiKey:"" });
  assert.equal(result.status,200); assert.equal(JSON.parse(fs.readFileSync(f.settingsPath)).apiKey,"local-key-secret");
  assert.equal(fs.readFileSync(f.canvasSettingsPath,"utf8"),f.before);
  assert.equal((await f.request("/api/settings",{ useCanvas:true })).status,200);
  assert.equal(fs.existsSync(f.settingsPath),false);
});
test("required fields, model ownership, reference count, bad images and malformed requests are rejected before upstream", async (t) => {
  let requests = 0;
  const f = await fixture(t,(_req,res) => { requests++; res.end("{}"); });
  for (const change of [{fields:{}},{providerId:"missing"},{model:"not-in-provider"},{images:[png,png,png,png,png]},{images:["data:image/png;base64,ZmFrZQ=="]},{images:"not-array"},{ratio:"bad"},{template:"unknown"}]) {
    const result = await f.request("/api/generate",{...f.body,...change}); assert.equal(result.status,400,JSON.stringify(change));
  }
  assert.equal(requests,0);
  const malformed = await fetch(f.url+"/api/generate",{method:"POST",headers:{"Content-Type":"application/json"},body:"{"}); assert.equal(malformed.status,400);
});
test("local origin boundary rejects hostile websites, host rebinding, and nonpublic asset addresses", async (t) => {
  const f = await fixture(t);
  assert.equal((await f.request("/api/status",undefined,{Origin:"https://other.example"})).status,403);
  assert.equal((await f.request("/api/settings",{useCanvas:true},{"Sec-Fetch-Site":"cross-site"})).status,403);
  const rebinding = await new Promise((resolve,reject) => {
    http.get(f.url+"/api/status",{headers:{Host:"evil.example"}},(res) => { res.resume(); resolve(res.statusCode); }).on("error",reject);
  });
  assert.equal(rebinding,403);
  assert.equal((await fetch(f.url+"/settings.json")).status,404);
  assert.equal((await fetch(f.url+"/files/%2e%2e/settings.json")).status,404);
  for (const ip of ["127.0.0.1","10.1.2.3","172.16.0.1","192.168.1.1","169.254.1.1","100.64.0.1","::1","::ffff:127.0.0.1"]) assert.ok(blockedIp(ip),ip);
  assert.equal(blockedIp("8.8.8.8"),false);
});
test("failures keep history and release the generation lock without retrying or returning Key", async (t) => {
  let requests = 0;
  const f = await fixture(t,(_req,res) => {
    requests++;
    if (requests === 1) { res.writeHead(400); res.end(JSON.stringify({error:{message:"test-key-secret invalid"}})); }
    else res.end(JSON.stringify({ data:[{url:png}] }));
  });
  const failed = await f.request("/api/generate",f.body);
  assert.equal(failed.status,502); assert.ok(!JSON.stringify(failed).includes("test-key-secret"));
  assert.equal((await f.request("/api/history")).data.length,0); assert.equal(requests,1);
  assert.equal((await f.request("/api/generate",f.body)).status,200); assert.equal(requests,2);
});
test("a concurrent generation is rejected without making a second paid upstream call", async (t) => {
  let release, started;
  const entered = new Promise((resolve) => { started = resolve; });
  let count = 0;
  const f = await fixture(t, (_request,res) => { count++; release = () => res.end(JSON.stringify({data:[{url:png}]})); started(); });
  const first = f.request("/api/generate",f.body);
  await entered;
  assert.equal((await f.request("/api/status")).data.busy,true);
  assert.equal((await f.request("/api/generate",f.body)).status,409);
  assert.equal(count,1);
  release(); assert.equal((await first).status,200);
  assert.equal((await f.request("/api/status")).data.busy,false);
});
test("a successful HTTP response without an image is a failure and keeps previous results", async (t) => {
  let count = 0;
  const f = await fixture(t, (_request,res) => {
    count++;
    res.end(JSON.stringify(count === 1 ? {data:[{url:png}]} : {choices:[{finish_reason:"content_filter",message:{content:""}}]}));
  });
  const first = await f.request("/api/generate",f.body);
  assert.equal(first.status,200);
  const second = await f.request("/api/generate",f.body);
  assert.equal(second.status,502); assert.match(second.data.error,/content_filter/);
  const list = (await f.request("/api/history")).data;
  assert.equal(list.length,1); assert.equal(list[0].id,first.data.id);
});
test("all templates accept an explicit aspect, preserve user text and use correct Seedream dimensions", async (t) => {
  const f = await fixture(t);
  const templates = require("node:vm").runInNewContext(fs.readFileSync(path.resolve(__dirname,"../../public/image-templates.js"),"utf8")+";window.IMAGE_TEMPLATES",{window:{}});
  for (const [key,tpl] of Object.entries(templates)) {
    const fields = Object.fromEntries(tpl.fields.map((field) => [field.name, field.type === "select" ? field.options[0][0] : "测试 4:3"]));
    const prepared = f.prepare({...f.body,template:key,fields,images:[],ratio:"16:9"});
    assert.ok(prepared.prompt.includes("16:9")); assert.ok(prepared.prompt.includes("测试 4:3"));
    assert.ok(!prepared.prompt.includes("禁止生成横版"));
  }
  assert.equal(f.prepare({...f.body,model:"doubao-seedream-5-0-pro-260628",ratio:"2:3",tier:"2K"}).size,"1664x2496");
  assert.throws(() => f.prepare({...f.body,model:"doubao-seedream-5-0-pro-260628",tier:"4K"}),/支持 1K 或 2K/);
  assert.equal(f.prepare({...f.body,model:"doubao-seedream-5-5-261028",ratio:"16:9",tier:"2K"}).size,"2816x1584");
  assert.equal(f.prepare({...f.body,model:"doubao-seedream-5-5-261028",ratio:"4:3",tier:"1.5K"}).size,"1792x1344");
  assert.throws(() => f.prepare({...f.body,model:"doubao-seedream-5-5-261028",tier:"4K"}),/支持 1K、1\.5K 或 2K/);
});
