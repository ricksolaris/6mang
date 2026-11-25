"use strict";

const http = require("node:http");
const https = require("node:https");
const dns = require("node:dns").promises;
const net = require("node:net");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { selectImageUpstreamRequest } = require("../../server/image-routing");
const { requestText } = require("../../server/upstream-http");
const sizes = require("../../public/gpt-image-2-sizes");
const models = require("../../public/gpt-image-models");
const seedream = require("../../public/seedream-tools");

const root = path.resolve(__dirname, "../..");
const sandbox = { window: {} };
vm.runInNewContext(fs.readFileSync(path.join(root, "public/image-templates.js"), "utf8"), sandbox);
const templates = sandbox.window.IMAGE_TEMPLATES;
const supported = (id) => models.isModel(id) || /^gemini.*(?:image|banana)/i.test(id) || seedream.isProModel(id) || seedream.isSeedream55Model(id);
const error = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const readJson = (file, fallback) => {
  try { return JSON.parse(fs.readFileSync(file, "utf8")); }
  catch (e) { if (e.code === "ENOENT") return fallback; throw error(500, `无法读取 ${path.basename(file)}，请检查文件格式`); }
};
function atomicJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temp = `${file}.${crypto.randomUUID()}.tmp`;
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 });
  fs.renameSync(temp, file);
}
function mimeOf(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return "image/png";
  if (buffer[0] === 255 && buffer[1] === 216 && buffer[2] === 255) return "image/jpeg";
  if (buffer.toString("ascii", 0, 4) === "RIFF" && buffer.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  throw error(400, "图片格式无效，请使用 PNG、JPG 或 WebP");
}
function dataImage(source) {
  const match = /^data:image\/(?:png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/.exec(String(source));
  if (!match || match[1].length > 40 * 1024 * 1024) throw error(400, "图片无效或超过 30 MB");
  const buffer = Buffer.from(match[1], "base64");
  return { buffer, mime: mimeOf(buffer) };
}
function blockedIp(address) {
  if (net.isIPv4(address)) {
    const [a,b] = address.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || a >= 224 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || (a === 198 && (b === 18 || b === 19));
  }
  // Remote result downloads use public IPv4 only, including when DNS returns both families.
  return true;
}
async function downloadImage(source, redirects = 0) {
  if (source.startsWith("data:")) return dataImage(source);
  const url = new URL(source);
  if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw error(400, "图片链接无效");
  const addresses = await dns.lookup(url.hostname, { all: true });
  if (!addresses.length || addresses.some((entry) => blockedIp(entry.address) && entry.family === 4)) throw error(400, "已拒绝内网图片地址");
  const target = addresses.find((entry) => entry.family === 4 && !blockedIp(entry.address));
  if (!target) throw error(400, "图片服务器没有可用的公网 IPv4 地址");
  return new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? https : http).get(url, {
      lookup: (_host, _opts, cb) => cb(null, target.address, 4),
    }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        if (redirects >= 4) return reject(error(502, "图片下载重定向过多"));
        downloadImage(new URL(res.headers.location, url).href, redirects + 1).then(resolve, reject);
        return;
      }
      if (res.statusCode !== 200) { res.resume(); reject(error(502, `图片下载失败（HTTP ${res.statusCode}）`)); return; }
      const chunks = []; let length = 0;
      res.on("data", (chunk) => {
        length += chunk.length;
        if (length > 30 * 1024 * 1024) req.destroy(error(502, "结果图片超过 30 MB"));
        else chunks.push(chunk);
      });
      res.on("error", reject);
      res.on("end", () => { try { const buffer = Buffer.concat(chunks); resolve({ buffer, mime: mimeOf(buffer) }); } catch (e) { reject(e); } });
    });
    req.setTimeout(120000, () => req.destroy(error(504, "图片下载超时")));
    req.on("error", reject);
  });
}
function extractImage(data) {
  for (const item of data?.data || []) {
    if (item.b64_json) return `data:image/png;base64,${item.b64_json}`;
    if (item.url) return item.url;
  }
  const msg = data?.choices?.[0]?.message;
  for (const item of msg?.images || []) {
    const value = item?.image_url?.url || item?.url || (typeof item === "string" ? item : "");
    if (value) return value;
  }
  if (Array.isArray(msg?.content)) {
    const image = msg.content.find((part) => part?.image_url?.url);
    if (image) return image.image_url.url;
  }
  const content = Array.isArray(msg?.content) ? msg.content.map((p) => p.text || "").join("\n") : String(msg?.content || "");
  return content.match(/!\[[^\]]*\]\((data:image\/[^)]+|https?:\/\/[^)\s]+)\)/i)?.[1]
    || content.match(/data:image\/[A-Za-z0-9.+-]+;base64,[A-Za-z0-9+/=]+/)?.[0] || "";
}

function createStudio(options = {}) {
  const settingsPath = options.settingsPath || path.join(__dirname, "settings.json");
  const canvasSettingsPath = options.canvasSettingsPath || path.join(root, ".huobao-settings.json");
  const output = options.outputDir || path.join(__dirname, "output");
  const historyPath = path.join(output, "history.json");
  const history = () => readJson(historyPath, []);
  let busy = false;
  let lastWindowSeen = Date.now();
  function providers() {
    const canvas = readJson(canvasSettingsPath, {});
    const items = canvas.providers?.image?.items || {};
    const found = Object.entries(items).filter(([, p]) => (!p.adapter || p.adapter === "http") && p.baseUrl)
      .map(([id, p]) => ({ ...p, id, source: "canvas", apiKey: p.apiKey || (/volces\.com/.test(p.baseUrl) ? canvas.providers?.video?.items?.volc?.apiKey : ""), models: (p.models || []).filter((m) => supported(m.id)) }))
      .filter((p) => p.models.length);
    const local = readJson(settingsPath, null);
    if (local) found.unshift({ ...local, id: "studio-local", label: "独立接口", source: "local", models: [{ id: local.model, label: local.model }] });
    return found;
  }
  function publicStatus() {
    const entries = providers();
    const preferred = entries.find((p) => p.apiKey && p.models.some((m) => m.id === models.NANO_BANANA_21_MODEL)) || entries.find((p) => p.apiKey) || entries[0];
    return { app: "6mang-marketing-studio", busy, defaultProvider: preferred?.id || "", providers: entries.map(({ apiKey, ...p }) => ({ id: p.id, label: p.label, baseUrl: p.baseUrl, source: p.source, hasKey: Boolean(apiKey), defaultModel: p.defaultModel, models: p.models })) };
  }
  function prepare(body) {
    const tpl = templates[body.template];
    if (!tpl) throw error(400, "请选择有效的营销物料模板");
    const fields = Object.fromEntries(tpl.fields.map((f) => [f.name, String(body.fields?.[f.name] ?? tpl.defaults?.[f.name] ?? f.default ?? "").trim().slice(0, 8000)]));
    const missing = tpl.fields.filter((f) => f.required && !fields[f.name]);
    if (missing.length) throw error(400, `请填写：${missing.map((f) => f.label).join("、")}`);
    if (body.images !== undefined && !Array.isArray(body.images)) throw error(400, "参考图格式错误");
    const images = body.images || [];
    if (images.length > 4) throw error(400, "最多添加 4 张参考图");
    images.forEach(dataImage);
    const ratio = String(body.ratio || "2:3");
    const tier = String(body.tier || "1K");
    const seedream55 = seedream.isSeedream55Model(body.model);
    const allowedTier = sizes.TIER_OPTIONS.some(([t]) => t === tier) || (seedream55 && tier === "1.5K");
    if (!sizes.RATIO_OPTIONS.some(([r]) => r === ratio) || !allowedTier) throw error(400, "画面比例或分辨率无效");
    const prompt = tpl.build(fields, { hasReference: images.length > 0, aspectRatio: ratio });
    let size;
    if (seedream.isProModel(body.model)) {
      if (tier === "4K") throw error(400, "Seedream 5.0 Pro 支持 1K 或 2K");
      size = seedream.PRO_IMAGE_SIZES.find(([,label]) => label.startsWith(`${ratio} ·`) && label.endsWith(tier))?.[0];
      if (!size) throw error(400, "此模型不支持所选画幅");
    } else if (seedream55) {
      if (tier === "4K") throw error(400, "Seedream 5.5 支持 1K、1.5K 或 2K");
      size = seedream.SEEDREAM_55_IMAGE_SIZES.find(([, label]) => label.startsWith(`${ratio} ·`) && label.endsWith(tier))?.[0];
      if (!size) throw error(400, "此模型不支持所选画幅");
    } else size = sizes.getPreset(ratio, tier).size;
    return { tpl, fields, images, ratio, tier, size,
      prompt: `${prompt}\n\n【本次输出画幅】${ratio}，以此比例为最终要求。Generate the image with a ${ratio} aspect ratio.` };
  }
  async function generate(body) {
    const job = prepare(body);
    const provider = providers().find((p) => p.id === body.providerId);
    if (!provider?.apiKey) throw error(400, "当前渠道未配置 Key，请在接口设置中配置");
    if (!provider.models.some((m) => m.id === body.model)) throw error(400, "所选模型不属于当前渠道");
    if (busy) throw error(409, "已有生成任务进行中，请等待完成");
    busy = true;
    try {
      const model = body.model;
      let route, payload, contentType = "application/json";
      if (/^gemini/i.test(model)) {
        route = "/chat/completions";
        payload = JSON.stringify({ model, stream: false, messages: [{ role: "user", content: [{ type: "text", text: job.prompt }, ...job.images.map((url) => ({ type: "image_url", image_url: { url } }))] }] });
      } else {
        const request = selectImageUpstreamRequest(provider, { model, prompt: job.prompt,
          ...(seedream.buildGenerationOptions(model, { size: job.size }) || { size: job.size, n: 1 }),
          ...(job.images.length ? { image: job.images } : {}) });
        route = request.route;
        if (request.mode === "multipart") {
          const form = new FormData();
          for (const [key, value] of Object.entries({ model, prompt: job.prompt, size: job.size, n: "1" })) form.append(key, value);
          for (const source of job.images) {
            const img = dataImage(source);
            form.append(job.images.length > 1 ? "image[]" : "image", new Blob([img.buffer], { type: img.mime }), `reference.${img.mime.split("/")[1]}`);
          }
          const encoded = new Response(form); contentType = encoded.headers.get("content-type"); payload = Buffer.from(await encoded.arrayBuffer());
        } else payload = JSON.stringify(request.payload);
      }
      const response = await requestText(`${provider.baseUrl.replace(/\/+$/, "")}${route}`, {
        method: "POST", timeoutMs: options.timeoutMs || 15 * 60 * 1000,
        headers: { Authorization: `Bearer ${provider.apiKey}`, Accept: "application/json", "Content-Type": contentType }, body: payload,
      });
      let data;
      try { data = JSON.parse(response.text); } catch { throw error(502, `上游返回了无法解析的响应（HTTP ${response.status}）`); }
      if (!response.ok) throw error(502, `上游 HTTP ${response.status}：${String(data?.error?.message || data?.message || "生成失败").slice(0, 240)}`);
      const source = extractImage(data);
      if (!source) {
        const choice = data?.choices?.[0];
        throw error(502, `模型未返回图片${choice?.finish_reason ? `（${choice.native_finish_reason || choice.finish_reason}）` : ""}，请检查渠道和内容要求`);
      }
      const image = await (options.downloadImage || downloadImage)(source);
      const id = crypto.randomUUID();
      const ext = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[image.mime];
      const filename = `${id}.${ext}`;
      fs.mkdirSync(output, { recursive: true });
      fs.writeFileSync(path.join(output, filename), image.buffer);
      const references = job.images.map((source) => {
        const ref = dataImage(source), refExt = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" }[ref.mime];
        const name = `${crypto.randomUUID()}.${refExt}`;
        fs.writeFileSync(path.join(output, name), ref.buffer);
        return `/files/${name}`;
      });
      const entry = { id, file: `/files/${filename}`, references, createdAt: new Date().toISOString(), template: body.template, label: job.tpl.label, fields: job.fields, model, providerId: provider.id, ratio: job.ratio, tier: job.tier, size: job.size, prompt: job.prompt };
      atomicJson(historyPath, [entry, ...history()]);
      return entry;
    } catch (e) {
      // A provider may echo its Authorization value in an error. Never return it to the UI.
      const message = String(e.message).split(provider.apiKey).join("[已隐藏]").replace(/data:image\/[^\s]+/g, "[图片数据]");
      throw error(e.statusCode || 502, e.code === "UPSTREAM_TIMEOUT" ? "上游等待超时，未自动重试。可稍后检查渠道任务。" : message);
    } finally { busy = false; }
  }
  const send = (res, status, value) => { res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" }); res.end(JSON.stringify(value)); };
  async function bodyOf(req) {
    if (!String(req.headers["content-type"]).startsWith("application/json")) throw error(415, "请使用 JSON 请求");
    const chunks = []; let count = 0;
    for await (const chunk of req) { count += chunk.length; if (count > 45 * 1024 * 1024) throw error(413, "上传图片总大小超过限制"); chunks.push(chunk); }
    try {
      const value = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid JSON body");
      return value;
    } catch { throw error(400, "请求 JSON 无效"); }
  }
  function serve(res, file, download = false) {
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) { send(res, 404, { error: "文件不存在" }); return; }
    const types = { ".html": "text/html; charset=utf-8", ".js": "text/javascript; charset=utf-8", ".css": "text/css; charset=utf-8", ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".webp": "image/webp" };
    res.writeHead(200, { "Content-Type": types[path.extname(file)] || "application/octet-stream", "Cache-Control": "no-cache", "X-Content-Type-Options": "nosniff", ...(download ? { "Content-Disposition": `attachment; filename="marketing-${path.basename(file)}"` } : {}) });
    fs.createReadStream(file).on("error", () => res.destroy()).pipe(res);
  }
  const server = http.createServer(async (req, res) => {
    try {
      const expectedHost = `127.0.0.1:${server.address().port}`;
      if (req.headers.host !== expectedHost || (req.headers.origin && req.headers.origin !== `http://${expectedHost}`) || ["cross-site", "same-site"].includes(req.headers["sec-fetch-site"])) throw error(403, "仅允许本应用访问");
      const url = new URL(req.url, `http://${expectedHost}`);
      if (req.method === "GET" && url.pathname === "/api/status") return send(res, 200, publicStatus());
      if (req.method === "POST" && url.pathname === "/api/window-heartbeat") { await bodyOf(req); lastWindowSeen = Date.now(); return send(res, 200, { ok: true }); }
      if (req.method === "GET" && url.pathname === "/api/history") return send(res, 200, history());
      if (req.method === "POST" && url.pathname === "/api/prompt") return send(res, 200, { prompt: prepare(await bodyOf(req)).prompt });
      if (req.method === "POST" && url.pathname === "/api/generate") return send(res, 200, await generate(await bodyOf(req)));
      if (req.method === "POST" && url.pathname === "/api/settings") {
        const body = await bodyOf(req);
        if (body.useCanvas) { if (fs.existsSync(settingsPath)) fs.unlinkSync(settingsPath); }
        else {
          const old = readJson(settingsPath, {});
          const target = new URL(String(body.baseUrl || old.baseUrl || "https://147ai.com/v1").trim());
          if (!["http:", "https:"].includes(target.protocol) || target.username || target.password || target.search || target.hash) throw error(400, "接口地址无效");
          const model = String(body.model || old.model || models.NANO_BANANA_21_MODEL).trim();
          if (!supported(model)) throw error(400, "支持 Nano Banana、GPT Image 2 系列与 Seedream 5.5 / 5.0 模型");
          const apiKey = String(body.apiKey || old.apiKey || "").trim();
          if (!apiKey) throw error(400, "请在本机填写 API Key");
          atomicJson(settingsPath, { baseUrl: target.href.replace(/\/$/, ""), model, apiKey });
        }
        return send(res, 200, publicStatus());
      }
      if (req.method === "POST" && url.pathname === "/api/open-output") {
        await bodyOf(req); fs.mkdirSync(output, { recursive: true });
        const child = spawn(process.platform === "win32" ? "explorer.exe" : process.platform === "darwin" ? "open" : "xdg-open", [output], { stdio: "ignore", windowsHide: true });
        child.on("error", () => {}); child.unref(); return send(res, 200, { ok: true });
      }
      if (req.method === "GET") {
        if (/^\/files\/[a-f0-9-]+\.(png|jpg|webp)$/.test(url.pathname)) return serve(res, path.join(output, path.basename(url.pathname)), url.searchParams.has("download"));
        const shared = ["image-templates.js", "gpt-image-2-sizes.js", "gpt-image-models.js", "seedream-tools.js"];
        if (url.pathname.startsWith("/shared/") && shared.includes(url.pathname.slice(8))) return serve(res, path.join(root, "public", url.pathname.slice(8)));
        const files = { "/": "index.html", "/app.js": "app.js", "/styles.css": "styles.css", "/icon.svg": "icon.svg" };
        if (files[url.pathname]) return serve(res, path.join(__dirname, "public", files[url.pathname]));
      }
      send(res, 404, { error: "未找到该页面" });
    } catch (e) { if (!res.headersSent) send(res, e.statusCode || 500, { error: e.message || "服务错误" }); }
  });
  server.requestTimeout = 0;
  return { server, publicStatus, prepare, windowIdle: () => !busy && Date.now() - lastWindowSeen > 20000 };
}

function findBrowser() {
  return [process.env.MARKETING_BROWSER, `${process.env["ProgramFiles(x86)"]}/Microsoft/Edge/Application/msedge.exe`, `${process.env.ProgramFiles}/Microsoft/Edge/Application/msedge.exe`, `${process.env.ProgramFiles}/Google/Chrome/Application/chrome.exe`, `${process.env.LOCALAPPDATA}/Google/Chrome/Application/chrome.exe`].find((p) => p && fs.existsSync(p));
}
async function openWindow(url) {
  const browser = findBrowser();
  if (!browser) throw error(500, `未找到 Edge / Chrome，请手动打开 ${url}`);
  const child = spawn(browser, [`--app=${url}`, `--user-data-dir=${path.join(__dirname, ".app-profile")}`, "--window-size=1500,1000", "--no-first-run", "--no-default-browser-check"], { stdio: "ignore", windowsHide: false });
  await new Promise((resolve, reject) => { child.once("spawn", resolve); child.once("error", reject); });
  return child;
}
async function start({ noWindow = process.argv.includes("--no-window"), port = Number(process.env.MARKETING_PORT || 4814) } = {}) {
  const url = `http://127.0.0.1:${port}`;
  // Repeated launches reuse only a positively identified instance. Never move to another port.
  try {
    const response = await fetch(`${url}/api/status`, { signal: AbortSignal.timeout(1000) });
    if ((await response.json()).app === "6mang-marketing-studio") { if (!noWindow) await openWindow(url); return; }
  } catch {}
  const studio = createStudio();
  const { server } = studio;
  server.on("error", (e) => { console.error(e.code === "EADDRINUSE" ? `端口 ${port} 已被占用，请检查对应程序。` : e.message); process.exitCode = 1; });
  server.listen(port, "127.0.0.1", async () => {
    console.log(`6mang 营销物料工作室：${url}`);
    if (!noWindow) {
      try {
        const child = await openWindow(url);
        child.once("exit", (code) => {
          if (code) { console.error(`桌面窗口启动失败（${code}），可用 start.cmd 查看详情或手动访问 ${url}`); process.exitCode = 1; server.close(); server.closeIdleConnections(); }
        });
        // Browser processes can outlive or hand off their initial child process.
        // Window leases also let a reopened window keep an in-flight task alive.
        const timer = setInterval(() => {
          if (studio.windowIdle()) { clearInterval(timer); server.close(); server.closeIdleConnections(); }
        }, 5000);
        server.once("close", () => clearInterval(timer));
      }
      catch (e) { console.error(e.message); }
    }
  });
}
if (require.main === module) start().catch((e) => { console.error(e.message); process.exitCode = 1; });
module.exports = { createStudio, extractImage, dataImage, blockedIp, start };
