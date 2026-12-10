const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../public/app.js"), "utf8");
const nanoBanana3 = require("../public/nano-banana-3");
const token = nanoBanana3.TOKEN_MODEL;
const PNG = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRZkAAAAASUVORK5CYII=";

function harness({ failStorage = false, failApi = false, api } = {}) {
  const config = { id: "config", type: "imageUpscale", position: { x: 0, y: 0 },
    data: { providerId: "banana", model: token, upscaleTier: "8K" } };
  const input = { id: "input", type: "image", data: { url: "idb-image:source" } };
  const nodes = new Map([[config.id, config], [input.id, input]]);
  const assets = new Map(), requests = [], history = [], saves = [], messages = [];
  let id = 0;
  const controls = { failStorage, failApi };
  const context = vm.createContext({
    console: { warn() {} }, fetch, URL, Blob, imageAssetPrefix: "idb-image:", setTimeout: (fn) => setTimeout(fn, 0),
    imageAssetObjectUrls: new Map(), window: { NanoBanana3: nanoBanana3 }, activeImageUpscaleRuns: new Set(),
    getActiveProject: () => ({ id: "project-1", name: "test" }),
    projectLibrary: { activeProjectId: "project-1" },
    makeId: () => `asset-${++id}`,
    putImageAsset: async (record) => {
      if (controls.failStorage) throw new Error("disk full");
      assets.set(record.id, record);
    },
    apiFetch: async (route, options) => {
      requests.push({ route, method: options.method, body: options.body ? JSON.parse(options.body) : null });
      if (api) return api(route, options);
      if (controls.failApi) throw Object.assign(new Error("Banana 3 无法解码输入图片"), { status: 400 });
      return { data: [{ b64_json: PNG.split(",")[1] }] };
    },
    getNode: (nodeId) => nodes.get(nodeId),
    getImageReferenceSlots: () => [{ node: input }],
    ensureNodeProvider() {},
    supportsUpscaleModel: (id, model) => id === "banana" && model === token,
    getProviderItem: () => ({ baseUrl: "https://147ai.com/v1", configured: true, models: [{ id: token }] }),
    isKlingProviderItem: () => false,
    resolveImageReferenceSlots: async () => [PNG],
    loadImageElement: async () => ({ naturalWidth: 96, naturalHeight: 64 }),
    upscaleTargetSize: (node) => nanoBanana3.upscaleTarget(node.data.sourceWidth, node.data.sourceHeight, node.data.upscaleTier),
    probeImageDimensions: async () => ({ width: 1, height: 1 }),
    findOutputImageNode: () => nodes.get("result"),
    addNode: (type, position, data) => { nodes.set("result", { id: "result", type, position, data }); return "result"; },
    addEdge() {},
    updateNode: (nodeId, patch) => {
      const node = nodes.get(nodeId);
      nodes.set(nodeId, { ...node, data: { ...node.data, ...patch } });
      saves.push(JSON.stringify([...nodes.values()]));
    },
    showProcessing() {}, hideProcessing() {}, render() {}, processing: {},
    friendlyImageError: (message) => message,
    showToast: (message) => messages.push(message),
    recordProjectHistory: (entry) => history.push(entry),
    generateGradient: () => "",
    imageDisplaySource: (url) => url,
    isIndexedImageSource: (url) => url.startsWith("idb-image:"),
    escapeHtml: (text) => String(text).replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;"),
    transparentPixel: "",
  });
  for (const [start, end] of [
    ["function shouldPersistImageSource(", "async function probeImageDimensions("],
    ["function extractImageSource(", "async function requestVideoCreate("],
    ["const UPSCALE_POLL_MS", "async function generateImageExpand("],
    ["function renderImageMedia(", "function imageDisplaySource("],
  ]) vm.runInContext(source.slice(source.indexOf(start), source.indexOf(end)), context);
  return { context, nodes, assets, requests, history, saves, messages, controls,
    run: () => context.generateImageUpscale("config") };
}

test("Banana sends the original image at the selected native tier and records actual output dimensions", async () => {
  const h = harness();
  for (const [tier, size] of [["8K", "9984x6656"], ["4K", "4992x3328"]]) {
    h.nodes.get("config").data.upscaleTier = tier;
    await h.run();
    const output = h.nodes.get("result").data;
    assert.match(output.url, /^idb-image:/);
    assert.equal(output.loading, false);
    assert.equal(h.nodes.get("config").data.upscaleStatus, "done");
    assert.equal(h.nodes.get("config").data.sourceWidth, 96);
    assert.equal(h.nodes.get("config").data.sourceHeight, 64);
    const asset = h.assets.get(output.url.slice("idb-image:".length));
    assert.ok(asset.blob.size < 120000);
    assert.equal(Buffer.from(await asset.blob.arrayBuffer()).toString("base64"), PNG.split(",")[1]);
    const request = h.requests.filter((entry) => entry.route === "/api/images/upscale").at(-1);
    assert.equal(request.body.size, size);
    assert.equal(request.body.image, PNG);
    assert.equal(request.body.model, token);
    assert.equal(request.body.providerId, "banana");
    assert.equal(request.body.projectId, "project-1");
    assert.ok(request.body.requestId);
    assert.equal(h.nodes.get("config").data.lastTargetWidth, 1);
    assert.equal(h.nodes.get("config").data.lastTargetHeight, 1);
  }
  assert.equal(h.nodes.size, 3);
  assert.equal(h.nodes.get("input").data.url, "idb-image:source");
  assert.equal(h.history.length, 2);
  assert.doesNotMatch(JSON.stringify([h.saves, h.history]), /data:image|base64|b64_json/);
});

test("IndexedDB failure never falls back to binary in project JSON and is retryable", async () => {
  const h = harness({ failStorage: true });
  await h.run();
  assert.equal(h.nodes.get("config").data.upscaleStatus, "error");
  assert.match(h.nodes.get("result").data.error, /素材保存失败/);
  assert.equal(h.nodes.get("result").data.url, undefined);
  assert.equal(h.history.length, 0);
  assert.doesNotMatch(JSON.stringify(h.saves), /data:image|base64|b64_json/);
  assert.equal(h.context.activeImageUpscaleRuns.size, 0);
  h.controls.failStorage = false;
  await h.run();
  assert.equal(h.nodes.get("config").data.upscaleStatus, "done");
  assert.equal(h.nodes.get("config").data.upscaleError, "");
  assert.equal(h.history.length, 1);
});

test("a failed rerun retains the last result with a visible error and clears it on retry", async () => {
  const h = harness();
  await h.run();
  const previous = h.nodes.get("result").data.url;
  h.controls.failApi = true;
  await h.run();
  const result = h.nodes.get("result");
  assert.equal(result.data.url, previous);
  assert.match(h.context.renderImageMedia(result), /node-inline-error.*无法解码输入图片/);
  assert.match(h.context.renderImageMedia(result), /下方保留上次结果/);
  assert.match(h.nodes.get("config").data.upscaleError, /无法解码/);
  assert.match(h.messages.at(-1), /图像放大失败/);
  assert.equal(h.nodes.get("config").data.executed, false);
  assert.equal(h.history.length, 1);
  h.controls.failApi = false;
  await h.run();
  assert.equal(h.nodes.get("result").data.error, "");
  assert.equal(h.nodes.get("config").data.upscaleError, "");
  assert.equal(h.history.length, 2);
});

test("duplicate clicks cannot submit a second upscale while one is pending", async () => {
  const h = harness();
  const first = h.run();
  await h.run();
  await first;
  assert.equal(h.requests.filter((entry) => entry.route === "/api/images/upscale").length, 1);
});

for (const phase of ["reference", "decode"]) {
  for (const change of ["switch", "delete"]) {
    test(`${change} during ${phase} preparation cannot submit an upscale or add an output`, async () => {
      const h = harness();
      let release, entered;
      const paused = new Promise((resolve) => { release = resolve; });
      const ready = new Promise((resolve) => { entered = resolve; });
      const key = phase === "reference" ? "resolveImageReferenceSlots" : "loadImageElement";
      const value = phase === "reference" ? [PNG] : { naturalWidth: 96, naturalHeight: 64 };
      h.context[key] = async () => { entered(); await paused; return value; };
      const running = h.run();
      await ready;
      if (change === "switch") {
        h.context.projectLibrary.activeProjectId = "project-2";
        // Imported copies can share node IDs with the previous project.
        h.nodes.set("config", { id: "config", type: "imageUpscale", data: { label: "other project" } });
      } else h.nodes.delete("config");
      const saveCount = h.saves.length;
      release();
      await running;
      assert.equal(h.requests.length, 0);
      assert.equal(h.nodes.has("result"), false);
      assert.equal(h.saves.length, saveCount);
      assert.equal(h.history.length, 0);
      assert.equal(h.messages.length, 0);
      assert.equal(h.context.activeImageUpscaleRuns.size, 0);
      if (change === "switch") assert.deepEqual(h.nodes.get("config").data, { label: "other project" });
    });
  }
}

test("a result arriving after a project switch cannot overwrite a copied node or record history there", async () => {
  let release, entered;
  const pending = new Promise((resolve) => { release = resolve; });
  const ready = new Promise((resolve) => { entered = resolve; });
  const h = harness({ api: async () => { entered(); await pending; return { data: [{ b64_json: PNG.split(",")[1] }] }; } });
  const running = h.run();
  await ready;
  h.context.projectLibrary.activeProjectId = "project-2";
  h.nodes.set("config", { id: "config", type: "imageUpscale", data: { label: "other project" } });
  h.nodes.set("result", { id: "result", type: "image", data: { url: "idb-image:other-result" } });
  const saveCount = h.saves.length;
  release();
  await running;
  assert.equal(h.nodes.get("result").data.url, "idb-image:other-result");
  assert.equal(h.saves.length, saveCount);
  assert.equal(h.history.length, 0);
  assert.equal(h.assets.size, 0);
});

function jobView(overrides = {}) {
  return { id: "job1", status: "running", stage: "queued", progress: null, queuePosition: 2, promptId: "", providerId: "comfyui-local", createdAt: 1000, error: "", ...overrides };
}

function jobApi(sequence, { onCancel } = {}) {
  let step = 0;
  return async (route) => {
    if (route === "/api/images/upscale") return { job: jobView() };
    if (route.endsWith("/result")) return { data: [{ b64_json: PNG.split(",")[1] }] };
    if (route.endsWith("/cancel")) { onCancel?.(); return { job: jobView() }; }
    const next = sequence[Math.min(step++, sequence.length - 1)];
    if (next instanceof Error) throw next;
    return { job: jobView(next) };
  };
}

test("a saved local background job keeps its identity and shows progress without rewriting the project", async () => {
  const h = harness({ api: jobApi([
    { promptId: "p1", stage: "loading_model", queuePosition: null },
    { promptId: "p1", stage: "upscaling", queuePosition: null, progress: { value: 6, max: 12 } },
    { promptId: "p1", stage: "upscaling", queuePosition: null, progress: { value: 9, max: 12 } },
    { promptId: "p1", status: "done", stage: "done" },
  ]) });
  h.nodes.set("result", { id: "result", type: "image", data: { loading: true } });
  h.nodes.get("config").data.upscaleJob = { id: "job1", providerId: "comfyui-local", scale: 2, width: 192, height: 128, model: "RealESRGAN" };
  await h.context.resumeImageUpscale("config");
  const config = h.nodes.get("config").data;
  assert.equal(config.upscaleStatus, "done");
  assert.equal(config.upscaleJob, null);
  assert.match(h.nodes.get("result").data.url, /^idb-image:/);
  assert.equal(h.history.length, 1);
  assert.equal(h.requests.some((entry) => entry.route.startsWith("/api/comfyui/test")), false);
  assert.ok(h.requests.some((entry) => entry.route.includes("promptId=p1")), "Polling must carry the prompt id for restart recovery");
  const saved = h.saves.map((text) => JSON.parse(text).find((node) => node.id === "config").data);
  assert.ok(saved.some((data) => data.upscaleJob?.id === "job1" && data.upscaleJob.promptId === "p1" && data.upscaleJob.width === 192));
  assert.equal(saved.some((data) => data.upscaleProgress?.value === 9), false, "Progress ticks must not rewrite the project");
});

test("the status block shows queue position, percentage and elapsed time", () => {
  const { context } = harness();
  const startedAt = Date.now() - 12000;
  assert.match(context.renderUpscaleJobStatus({ upscaleStatus: "queued", upscaleQueuePosition: 3 }), /排队中 · 第 3 位/);
  const running = context.renderUpscaleJobStatus({ upscaleStatus: "upscaling", upscaleProgress: { value: 3, max: 12 }, upscaleJob: { startedAt } });
  assert.match(running, /25% · 1[1-3] 秒/);
  assert.match(running, /width:25%/);
  assert.doesNotMatch(running, /indeterminate/);
  assert.match(context.renderUpscaleJobStatus({ upscaleStatus: "loading_model" }), /加载放大模型.*[\s\S]*indeterminate/);
  assert.match(context.renderUpscaleJobStatus({ upscaleStatus: "upscaling", upscaleCanceling: true }), /正在取消/);
  assert.match(context.renderUpscaleJobStatus({ upscaleStatus: "upscaling", upscaleCanceling: true, upscaleCancelWaiting: true }), /等待原任务结束后取消/);
});

test("cancel posts to the job, reports canceled without an error, and keeps the last result", async () => {
  const sequence = [{ promptId: "p1", stage: "upscaling" }];
  const h = harness({ api: jobApi(sequence, { onCancel: () => sequence.splice(0, sequence.length, { promptId: "p1", status: "canceled", stage: "canceled" }) }) });
  h.nodes.set("result", { id: "result", type: "image", data: { url: "idb-image:previous" } });
  h.nodes.get("config").data.upscaleJob = { id: "job1", providerId: "comfyui-local", scale: 4, width: 384, height: 256, model: "RealESRGAN" };
  const running = h.context.resumeImageUpscale("config");
  for (let attempt = 0; attempt < 100 && !h.nodes.get("config").data.upscaleJob?.promptId; attempt++) await new Promise((resolve) => setTimeout(resolve, 1));
  await h.context.cancelImageUpscale("config");
  assert.equal(h.nodes.get("config").data.upscaleCanceling, true);
  await h.context.cancelImageUpscale("config");
  assert.equal(h.requests.filter((entry) => entry.route.endsWith("/cancel")).length, 1, "A second click must not cancel twice");
  await running;
  const config = h.nodes.get("config").data;
  assert.equal(config.upscaleStatus, "canceled");
  assert.equal(config.upscaleError, "");
  assert.equal(config.upscaleCanceling, false);
  assert.equal(h.nodes.get("result").data.url, "idb-image:previous");
  assert.equal(h.nodes.get("result").data.error, "");
  assert.match(h.messages.at(-1), /已取消/);
});

test("reopening a project resumes the saved job without submitting again", async () => {
  const h = harness({ api: jobApi([{ promptId: "p1", status: "done", stage: "done" }]) });
  h.nodes.set("result", { id: "result", type: "image", data: { loading: true } });
  const config = h.nodes.get("config");
  config.data.upscaleJob = { id: "job1", promptId: "p1", providerId: "comfyui-local", scale: 4, width: 384, height: 256, model: "RealESRGAN" };
  await h.context.resumeImageUpscale("config");
  assert.equal(h.requests.some((entry) => entry.route === "/api/images/upscale"), false);
  assert.equal(h.nodes.get("config").data.upscaleStatus, "done");
  assert.equal(h.nodes.get("config").data.lastTargetWidth, 384);
  assert.match(h.nodes.get("result").data.url, /^idb-image:/);
  assert.equal(h.nodes.get("result").data.loading, false);
});

test("reopening a Banana job queries its saved ID and records the returned dimensions once", async () => {
  const job = {
    id: "saved-banana", providerId: "banana", model: token, imageSize: "8K",
    width: 9984, height: 6656, status: "done", stage: "done",
  };
  const h = harness({ api: async (route, options) => {
    assert.equal(options.method, "GET");
    assert.match(route, /^\/api\/images\/upscale\/jobs\/saved-banana[/?]/);
    return route.endsWith("/result") ? { data: [{ url: PNG }] } : { job };
  } });
  h.nodes.get("config").data.upscaleJob = { ...job };
  h.nodes.set("result", { id: "result", type: "image", data: { loading: true } });
  await h.context.resumeImageUpscale("config");
  const data = h.nodes.get("config").data;
  assert.equal(data.upscaleStatus, "done");
  assert.equal(data.upscaleJob, null);
  assert.equal(data.lastTargetWidth, 1);
  assert.equal(h.history.length, 1);
  assert.equal(h.history[0].model, token);
  assert.match(h.history[0].prompt, /8K/);
  assert.equal(h.requests.length, 2);
});

test("a lost submission acknowledgement reconnects to the original Banana job on retry", async () => {
  let requestId = "";
  const h = harness({ api: async (route, options) => {
    if (route === "/api/images/upscale") {
      requestId = JSON.parse(options.body).requestId;
      throw new Error("connection closed");
    }
    assert.ok(route.startsWith("/api/images/upscale/jobs/" + requestId));
    if (route.endsWith("/result")) return { data: [{ url: PNG }] };
    return { job: { id: requestId, providerId: "banana", model: token, status: "done", stage: "done" } };
  } });
  await h.run();
  assert.equal(h.nodes.get("config").data.upscaleStatus, "interrupted");
  assert.equal(h.nodes.get("config").data.upscaleJob.id, requestId);
  await h.run();
  assert.equal(h.nodes.get("config").data.upscaleStatus, "done");
  assert.equal(h.requests.filter(entry => entry.method === "POST").length, 1);
  assert.equal(h.history.length, 1);
});

test("retrying local persistence of a completed cloud job only fetches its existing result", async () => {
  let job;
  const h = harness({ failStorage: true, api: async (route, options) => {
    if (route === "/api/images/upscale") {
      job = { id: JSON.parse(options.body).requestId, model: token, providerId: "banana", status: "done", stage: "done" };
      return { job };
    }
    return route.endsWith("/result") ? { data: [{ url: PNG }] } : { job };
  } });
  await h.run();
  assert.equal(h.nodes.get("config").data.upscaleJob.id, job.id);
  assert.match(h.nodes.get("result").data.error, /素材保存失败/);
  h.controls.failStorage = false;
  await h.run();
  assert.equal(h.nodes.get("config").data.upscaleStatus, "done");
  assert.equal(h.requests.filter(entry => entry.method === "POST").length, 1);
  assert.equal(h.requests.filter(entry => entry.route.endsWith("/result")).length, 2);
  assert.match(h.nodes.get("result").data.url, /^idb-image:/);
});

test("a lost job or an interrupted submission ends with a retryable error instead of spinning", async () => {
  const lost = Object.assign(new Error("not found"), { status: 404 });
  const h = harness({ api: jobApi([lost]) });
  h.nodes.set("result", { id: "result", type: "image", data: { loading: true } });
  h.nodes.get("config").data.upscaleJob = { id: "job1" };
  await h.context.resumeImageUpscale("config");
  assert.match(h.nodes.get("config").data.upscaleError, /未找到原放大任务/);
  assert.equal(h.nodes.get("result").data.loading, false);
  assert.equal(h.nodes.get("config").data.upscaleJob, null);
  assert.equal(h.context.activeImageUpscaleRuns.size, 0);

  h.nodes.get("config").data.upscaleJob = { scale: 2 };
  await h.context.resumeImageUpscale("config");
  assert.match(h.nodes.get("config").data.upscaleError, /提交时中断/);
});

test("closing the project stops polling quietly and leaves the job for later", async () => {
  const sequence = [{ promptId: "p1", stage: "upscaling" }];
  const h = harness({ api: jobApi(sequence) });
  h.nodes.get("config").data.upscaleJob = { id: "job1", providerId: "comfyui-local", scale: 4, width: 384, height: 256, model: "RealESRGAN" };
  const running = h.context.resumeImageUpscale("config");
  for (let attempt = 0; attempt < 100 && !h.nodes.get("config").data.upscaleJob?.promptId; attempt++) await new Promise((resolve) => setTimeout(resolve, 1));
  const saved = h.nodes.get("config");
  h.nodes.delete("config");
  await running;
  assert.equal(saved.data.upscaleJob.id, "job1");
  assert.equal(h.messages.some((message) => /失败/.test(message)), false);
  assert.equal(h.context.activeImageUpscaleRuns.size, 0);
});

test("copies of a running node do not inherit its job", () => {
  const { context } = harness();
  const running = context.withoutUpscaleJobState({ label: "x", upscaleJob: { id: "job1" }, upscaleStatus: "upscaling", upscaleProgress: { value: 1, max: 2 } });
  assert.equal(running.upscaleJob, null);
  assert.equal(running.upscaleStatus, "");
  assert.equal(running.upscaleProgress, null);
  assert.equal(running.label, "x");
  const plain = { label: "text" };
  assert.equal(context.withoutUpscaleJobState(plain), plain);
});
