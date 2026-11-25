"use strict";
const $ = (id) => document.getElementById(id);
const templates = window.IMAGE_TEMPLATES;
const sizeTools = window.GptImage2Sizes;
const descriptions = {
  "brand-packaging": "统一延展手提袋、礼盒、吊牌与品牌包装系统。",
  "dining-standee": "为招牌单品、新品与促销设计一张餐饮立牌。",
  "booth-3d": "把品牌气质转化为有空间感的展台效果图。",
  "booth-dualview": "从两个视角完整呈现品牌展位的设计。",
  "forced-perspective-poster": "用近大远小的摄影张力，打造醒目的创意海报。",
  "light-poster": "清爽留白，让产品与核心信息成为主角。",
  "science-booklet": "用有趣的图像叙事讲清一个知识主题。",
  "product-photography": "上传产品图，生成质感商品摄影图。",
  "product-replacement": "把产品自然放进新的生活方式场景。",
  "marketing-ad": "围绕商品卖点生成可投放的营销广告图。",
  "poster-remake": "复用参考海报版式，快速生成新的广告物料。",
  "image-multi-size": "把同一张图重排成不同渠道的营销画幅。",
  "image-translation": "翻译海报文案，同时保持品牌版式层级。",
  "image-remake": "保留核心创意，换一种商业视觉表达。",
  "outfit-swap": "更换人物妆容与服装，生成不同人群版本。",
};
let status, images = [], entries = [], selected = null, busy = false, importing = false;
let fieldsByTemplate = {}, db;
const escapeHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const option = (value, label) => `<option value="${escapeHtml(value)}">${escapeHtml(label)}</option>`;
function message(text = "") { $("statusMessage").textContent = text; }
async function api(route, body) {
  const response = await fetch(route, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  let data;
  try { data = await response.json(); } catch { throw new Error("本地服务连接中断，请重新启动应用"); }
  if (!response.ok) throw new Error(data.error || `请求失败（${response.status}）`);
  return data;
}
function fields() { return Object.fromEntries([...document.querySelectorAll("[data-field]")].map((el) => [el.dataset.field, el.value])); }
function remember() {
  fieldsByTemplate[$("template").value] = fields();
  try { localStorage.setItem("marketing-studio-draft", JSON.stringify({ template: $("template").value, fieldsByTemplate, providerId: $("provider").value, model: $("model").value, ratio: $("ratio").value, tier: $("tier").value, more: $("moreOptions").open })); }
  catch { message("本机设计设置暂时无法保存，请检查存储空间。"); }
}
function renderFields() {
  const key = $("template").value, tpl = templates[key], data = { ...tpl.defaults, ...fieldsByTemplate[key] };
  $("templateCaption").textContent = descriptions[key] || "";
  for (const [id, optional] of [["requiredFields", false], ["optionalFields", true]]) {
    $(id).innerHTML = tpl.fields.filter((f) => Boolean(f.optional) === optional).map((f) => {
      const value = data[f.name] ?? f.default ?? "";
      const label = `<label class="field-label" for="field-${f.name}">${escapeHtml(f.label)}${f.required ? '<span class="required">*</span>' : ""}</label>`;
      const attrs = `id="field-${f.name}" data-field="${escapeHtml(f.name)}" ${f.required ? "required" : ""} ${f.dimWhenReference ? 'data-dim-reference="true"' : ""}`;
      if (f.type === "select") return `${label}<select ${attrs}>${f.options.map(([v,l]) => `<option value="${escapeHtml(v)}" ${String(value) === String(v) ? "selected" : ""}>${escapeHtml(l)}</option>`).join("")}</select>`;
      if (f.type === "textarea") return `${label}<textarea ${attrs} placeholder="${escapeHtml(f.placeholder || "")}" maxlength="8000">${escapeHtml(value)}</textarea>`;
      return `${label}<input ${attrs} value="${escapeHtml(value)}" placeholder="${escapeHtml(f.placeholder || "")}" maxlength="8000">`;
    }).join("");
  }
  $("moreOptions").hidden = !tpl.fields.some((f) => f.optional);
  syncReferences();
}
function provider() { return status?.providers.find((p) => p.id === $("provider").value); }
function renderProviders(preferred, preferredModel) {
  $("provider").innerHTML = status.providers.map((p) => option(p.id, `${p.label || p.id}${p.hasKey ? "" : " · 未配置 Key"}`)).join("");
  $("provider").value = status.providers.some((p) => p.id === preferred) ? preferred : status.defaultProvider;
  renderModels(preferredModel);
  const hasKey = status.providers.some((p) => p.hasKey);
  $("connection").textContent = hasKey ? "已连接本机图片渠道" : "请先配置图片接口";
  $("connection").classList.toggle("ready", hasKey);
}
function renderModels(preferred) {
  const p = provider();
  $("model").innerHTML = (p?.models || []).map((m) => option(m.id, m.label || m.id)).join("");
  $("model").value = p?.models.some((m) => m.id === preferred) ? preferred : p?.models.find((m) => m.id === "gemini-nano-banana-2.1")?.id || p?.defaultModel || p?.models[0]?.id || "";
  if (!$("model").value && p?.models[0]) $("model").value = p.models[0].id;
  syncSize();
}
function syncSize() {
  const model = $("model").value;
  const pro = window.SeedreamTools?.isProModel(model);
  const seedream55 = window.SeedreamTools?.isSeedream55Model(model);
  $("tier").querySelector('[value="1.5K"]').disabled = !seedream55;
  $("tier").querySelector('[value="4K"]').disabled = pro || seedream55;
  if ((pro || seedream55) && $("tier").value === "4K") $("tier").value = "2K";
  if (!seedream55 && $("tier").value === "1.5K") $("tier").value = "2K";
  const seedreamSizes = seedream55 ? window.SeedreamTools.SEEDREAM_55_IMAGE_SIZES : window.SeedreamTools.PRO_IMAGE_SIZES;
  const size = pro || seedream55
    ? seedreamSizes.find(([,label]) => label.startsWith(`${$("ratio").value} ·`) && label.endsWith($("tier").value))?.[0]
    : sizeTools.getPreset($("ratio").value, $("tier").value).size;
  $("sizeHint").textContent = /^gemini/i.test(model)
    ? `比例 ${$("ratio").value} 写入提示词，实际像素由模型决定。`
    : `${size.replace("x", " × ")} px · 下载保留模型实际输出`;
  $("tier").disabled = /^gemini/i.test(model) || busy;
}
function syncReferences() {
  $("dropzone").hidden = images.length > 0;
  $("references").innerHTML = images.map((image, i) => `<div class="ref-item"><img src="${image.data}" alt="产品参考图 ${i+1}"><button type="button" data-remove="${i}" aria-label="移除参考图 ${i+1}" ${busy ? "disabled" : ""}>×</button><small>${escapeHtml(image.name || `产品参考 ${i+1}`)}</small></div>`).join("");
  $("addReference").hidden = images.length === 0 || images.length >= 4;
  $("activeReference").hidden = !images.length;
  $("referenceHint").textContent = templates[$("template").value]?.referenceHint || "可不上传参考图，直接按品牌信息创作。添加产品图后，设计会优先跟随实物外观与配色。";
  $("activeReference").textContent = templates[$("template").value]?.referenceActiveHint || "✳ 已参考实物：产品外观与颜色优先";
  document.querySelectorAll("[data-dim-reference]").forEach((el) => { el.disabled = busy || images.length > 0; el.title = images.length ? "配色由真实产品参考图决定" : ""; });
}
async function saveImages() {
  if (!db) return;
  await new Promise((resolve, reject) => { const tx = db.transaction("draft", "readwrite"); tx.objectStore("draft").put(images, "images"); tx.oncomplete = resolve; tx.onerror = () => reject(tx.error); });
}
async function imageData(file) {
  const bitmap = await createImageBitmap(file);
  try {
    const scale = Math.min(1, 2560 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement("canvas"); canvas.width = Math.round(bitmap.width * scale); canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL("image/png");
  } finally { bitmap.close(); }
}
async function addFiles(files) {
  if (busy || importing) return;
  importing = true;
  try {
    const list = [...files];
    if (images.length + list.length > 4) throw new Error("最多添加 4 张参考图，请分次选择或先移除部分图片。");
    const added = [];
    for (const file of list) {
      if (!["image/png","image/jpeg","image/webp"].includes(file.type)) throw new Error("请使用 PNG、JPG 或 WebP 图片");
      if (file.size > 20 * 1024 * 1024) throw new Error("单张参考图不能超过 20 MB");
      added.push({ name: file.name || "粘贴的产品图", data: await imageData(file) });
    }
    images.push(...added); syncReferences(); await saveImages(); message("");
  } catch (e) { message(e.message); }
  finally { importing = false; $("fileInput").value = ""; }
}
function body() { return { template: $("template").value, fields: fields(), providerId: $("provider").value, model: $("model").value, ratio: $("ratio").value, tier: $("tier").value, images: images.map((img) => img.data) }; }
function setBusy(value) {
  busy = value;
  $("designForm").querySelectorAll("input,select,textarea,button").forEach((el) => { el.disabled = value; });
  for (const id of ["openSettings", "addReference", "regenerate", "useResult", "restoreSettings"]) $(id).disabled = value;
  $("busyOverlay").hidden = !value;
  $("generate").innerHTML = value ? "正在生成…" : '生成图片 <span>↗</span>';
  $("resultTag").textContent = value ? "创作进行中" : selected ? "已自动保存" : "等待创作";
  syncReferences(); syncSize();
}
function showEntry(entry) {
  selected = entry;
  $("preview").querySelector(".empty-preview").hidden = true;
  $("expandImage").hidden = false; $("resultImage").src = entry.file;
  $("resultTag").textContent = "已自动保存";
  $("resultTitle").textContent = `${entry.fields.brandName || entry.fields.topic || "品牌作品"} · ${entry.label}`;
  $("resultMeta").textContent = `${entry.model} / ${entry.ratio} / ${new Date(entry.createdAt).toLocaleString("zh-CN")}`;
  $("download").href = `${entry.file}?download=1`; $("download").setAttribute("aria-disabled", "false");
  $("resultActions").hidden = false;
  renderHistory();
}
function renderHistory() {
  $("historyCount").textContent = entries.length;
  if (!entries.length) return;
  $("history").innerHTML = entries.map((entry) => `<button class="history-card ${selected?.id === entry.id ? "active" : ""}" data-id="${escapeHtml(entry.id)}" ${busy ? "disabled" : ""}><img src="${entry.file}" loading="lazy" alt="${escapeHtml(entry.label)}"><strong>${escapeHtml(entry.fields.brandName || entry.fields.topic || entry.label)}</strong><small>${escapeHtml(entry.label)} · ${new Date(entry.createdAt).toLocaleDateString("zh-CN")}</small></button>`).join("");
}
async function generate() {
  if (busy || importing) return;
  if (!$("designForm").reportValidity()) return;
  if (!provider()?.hasKey) { message("当前渠道未配置 Key，请打开「接口设置」配置。"); openSettings(); return; }
  const request = body(); remember(); message(""); setBusy(true); renderHistory();
  const started = Date.now();
  $("elapsed").textContent = "已用时 0 秒";
  const timer = setInterval(() => { $("elapsed").textContent = `已用时 ${Math.floor((Date.now()-started)/1000)} 秒`; }, 1000);
  try { const entry = await api("/api/generate", request); entries.unshift(entry); showEntry(entry); }
  catch (e) { message(`生成未完成：${e.message}`); }
  finally { clearInterval(timer); setBusy(false); renderHistory(); }
}
async function restore(entry) {
  fieldsByTemplate[$("template").value] = fields();
  $("template").value = entry.template; fieldsByTemplate[entry.template] = entry.fields;
  $("ratio").value = entry.ratio; $("tier").value = entry.tier;
  renderProviders(entry.providerId, entry.model); renderFields();
  if (Array.isArray(entry.references)) {
    images = await Promise.all(entry.references.map(async (file, i) => ({ name: `原产品参考 ${i+1}`, data: await imageData(await (await fetch(file)).blob()) })));
    syncReferences(); await saveImages();
  }
  remember();
}
function openSettings() {
  const local = status.providers.find((p) => p.source === "local");
  $("baseUrl").value = local?.baseUrl || "https://147ai.com/v1";
  $("localModel").value = local?.models[0]?.id || "gemini-nano-banana-2.1";
  $("apiKey").value = ""; $("settingsMessage").textContent = ""; $("settingsDialog").showModal();
}
async function saveSettings(data) {
  $("settingsForm").querySelectorAll("button").forEach((el) => { el.disabled = true; });
  try { status = await api("/api/settings", data); renderProviders(data.useCanvas ? status.defaultProvider : "studio-local"); remember(); $("apiKey").value = ""; $("settingsDialog").close(); }
  catch (e) { $("settingsMessage").textContent = e.message; }
  finally { $("settingsForm").querySelectorAll("button").forEach((el) => { el.disabled = false; }); }
}
$("designForm").addEventListener("submit", (e) => { e.preventDefault(); void generate(); });
$("designForm").addEventListener("input", (e) => { if (e.target.matches("[data-field]")) remember(); });
$("template").addEventListener("change", () => { renderFields(); remember(); });
$("provider").addEventListener("change", () => { renderModels(); remember(); });
for (const id of ["model", "ratio", "tier"]) $(id).addEventListener("change", () => { syncSize(); remember(); });
$("moreOptions").addEventListener("toggle", remember);
$("fileInput").addEventListener("change", (e) => void addFiles(e.target.files));
for (const id of ["dropzone", "addReference"]) $(id).addEventListener("click", () => { if (!busy) $("fileInput").click(); });
$("dropzone").addEventListener("keydown", (e) => { if (["Enter", " "].includes(e.key)) { e.preventDefault(); $("dropzone").click(); } });
document.addEventListener("dragover", (e) => { e.preventDefault(); if (!busy) $("dropzone").classList.add("dragover"); });
document.addEventListener("dragleave", () => $("dropzone").classList.remove("dragover"));
document.addEventListener("drop", (e) => { e.preventDefault(); $("dropzone").classList.remove("dragover"); if (!document.querySelector("dialog[open]")) void addFiles(e.dataTransfer.files); });
document.addEventListener("paste", (e) => { const list = [...(e.clipboardData?.files || [])]; if (list.length && !document.querySelector("dialog[open]")) { e.preventDefault(); void addFiles(list); } });
$("references").addEventListener("click", async (e) => { const target = e.target.closest("[data-remove]"); if (target && !busy) { images.splice(Number(target.dataset.remove), 1); syncReferences(); try { await saveImages(); } catch { message("素材存储失败，请检查本机空间"); } } });
$("history").addEventListener("click", (e) => { const el = e.target.closest("[data-id]"); if (el && !busy) showEntry(entries.find((item) => item.id === el.dataset.id)); });
$("regenerate").addEventListener("click", async () => { if (!selected || busy) return; try { await restore(selected); await generate(); } catch (e) { message(e.message); } });
$("restoreSettings").addEventListener("click", async () => { if (!selected || busy) return; try { await restore(selected); message("已恢复这张作品的设计设置与产品参考图。"); } catch (e) { message(e.message); } });
$("useResult").addEventListener("click", async () => { try { const blob = await (await fetch(selected.file)).blob(); await addFiles([new File([blob], "上次生成的作品.png", { type: blob.type })]); } catch (e) { message(e.message); } });
$("expandImage").addEventListener("click", () => { $("largeImage").src = selected.file; $("imageDialog").showModal(); });
$("openSettings").addEventListener("click", openSettings);
$("settingsForm").addEventListener("submit", (e) => { e.preventDefault(); void saveSettings({ baseUrl: $("baseUrl").value, model: $("localModel").value, apiKey: $("apiKey").value }); });
$("useCanvas").addEventListener("click", () => void saveSettings({ useCanvas: true }));
document.querySelectorAll("[data-close]").forEach((button) => button.addEventListener("click", () => $(button.dataset.close).close()));
$("previewPrompt").addEventListener("click", async () => { try { const result = await api("/api/prompt", body()); $("promptContent").textContent = result.prompt; $("promptDialog").showModal(); } catch (e) { message(e.message); } });
$("openOutput").addEventListener("click", async () => { try { await api("/api/open-output", {}); } catch (e) { message(e.message); } });
window.addEventListener("beforeunload", (e) => { if (busy) { e.preventDefault(); e.returnValue = ""; } });
async function init() {
  $("template").innerHTML = Object.entries(templates).map(([id,tpl]) => option(id,tpl.label)).join("");
  $("ratio").innerHTML = sizeTools.RATIO_OPTIONS.map(([r,l]) => option(r,l)).join("");
  $("tier").innerHTML = [["1K", "1K"], ["1.5K", "1.5K"], ["2K", "2K"], ["4K", "4K"]].map(([r,l]) => option(r,l)).join("");
  let draft = {};
  try { draft = JSON.parse(localStorage.getItem("marketing-studio-draft") || "{}"); } catch {}
  fieldsByTemplate = draft.fieldsByTemplate || {};
  $("template").value = templates[draft.template] ? draft.template : "brand-packaging";
  $("ratio").value = sizeTools.RATIO_OPTIONS.some(([r]) => r === draft.ratio) ? draft.ratio : "2:3";
  $("tier").value = ["1K", "1.5K", "2K", "4K"].includes(draft.tier) ? draft.tier : "1K";
  $("moreOptions").open = Boolean(draft.more);
  renderFields();
  try {
    db = await new Promise((resolve,reject) => { const req = indexedDB.open("6mang-marketing-studio",1); req.onupgradeneeded = () => req.result.createObjectStore("draft"); req.onsuccess = () => resolve(req.result); req.onerror = () => reject(req.error); });
    images = await new Promise((resolve,reject) => { const req = db.transaction("draft").objectStore("draft").get("images"); req.onsuccess = () => resolve(req.result || []); req.onerror = () => reject(req.error); }); syncReferences();
  } catch { message("无法恢复本机参考素材，请重新载入产品图。"); }
  try { [status, entries] = await Promise.all([api("/api/status"), api("/api/history")]); renderProviders(draft.providerId, draft.model); renderHistory(); if (entries[0]) showEntry(entries[0]); if (status.busy) message("后台已有生成任务，完成后重新打开应用即可在历史中查看。"); }
  catch (e) { message(e.message); $("connection").textContent = "本地服务连接失败"; }
}
void api("/api/window-heartbeat", {}).catch(() => {});
setInterval(() => { void api("/api/window-heartbeat", {}).catch(() => {}); }, 5000);
void init();
