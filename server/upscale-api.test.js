const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { Readable } = require("node:stream");

const serverPath = path.join(__dirname, "server.js");
const serverSource = fs.readFileSync(serverPath, "utf8");
const INPUT = `data:image/png;base64,${Buffer.from("upscale-input").toString("base64")}`;
const OUTPUT = Buffer.from("upscale-output");
const UPSCALE_MODEL = {
  id: "upscale-model",
  label: "超分模型",
  capabilities: ["upscale"],
  maxScale: 4,
  maxEdge: 4096,
  maxPixels: 12_000_000,
};

function createHarness({ adapter = "http", providerOverrides = {}, upstream, WebSocketImpl, env = {} } = {}) {
  const requests = [];
  const archived = new Map();
  const transactions = [];
  const usage = [];
  const stops = [];
  let balance = 100;
  let handler;
  const provider = {
    label: adapter === "comfyui" ? "ComfyUI test provider" : "HTTP upscale test provider",
    adapter,
    baseUrl: adapter === "comfyui" ? "http://127.0.0.1:8188" : "https://upscale.example.com/v1",
    apiKey: adapter === "comfyui" ? "" : "test-upscale-key",
    defaultModel: UPSCALE_MODEL.id,
    models: [{ ...UPSCALE_MODEL }],
    ...(adapter === "comfyui" ? {
      workflow: {
        "1": { class_type: "LoadImage", inputs: { image: "__IMAGE_FILENAME__", subfolder: "__IMAGE_SUBFOLDER__", type: "__IMAGE_TYPE__" } },
        "2": { class_type: "Upscale", inputs: { image: ["1", 0], scale: "__SCALE__", width: "__TARGET_WIDTH__", height: "__TARGET_HEIGHT__", model: "__MODEL__" } },
      },
    } : {}),
    ...providerOverrides,
  };
  const settings = JSON.stringify({
    providers: { image: { default: "test", items: { test: provider } } },
  });
  const db = {
    userCount: () => 1,
    lookupSession: (token) => token === "test-session" ? { user: { id: 7 } } : null,
    adjustBalance: (entry) => {
      assert.equal(entry.userId, 7);
      balance += entry.delta;
      transactions.push({ ...entry });
      return balance;
    },
    recordApiUsage: (entry) => usage.push({ ...entry }),
  };
  const defaultUpstream = async (url, options) => {
    return { ok: true, status: 200, text: JSON.stringify({ data: [{ b64_json: "http-result", mime: "image/png" }] }) };
  };
  const boundaries = {
    http: { createServer: (callback) => { handler = callback; return { listen() {} }; } },
    fs: {
      existsSync: () => false,
      mkdirSync() {},
      writeFileSync: (filePath, bytes) => {
        assert.ok(filePath.startsWith(path.resolve(__dirname, "..", "output") + path.sep));
        archived.set(filePath, bytes);
      },
      readFileSync: (filePath) => {
        if (archived.has(filePath)) return archived.get(filePath);
        if (path.basename(filePath) === "manifest.json") throw new Error("No manifest yet");
        assert.equal(path.basename(filePath), ".huobao-settings.json");
        return settings;
      },
    },
    path,
    crypto: require("node:crypto"),
    "./db": db,
    "./kling-cli": { createKlingCli: () => ({}), isKlingProvider: (item) => item.adapter === "kling-cli" },
    "./cprt-provider": {},
    "./image-routing": require("./image-routing"),
    "./comfyui-manager": {
      createComfyUiManager: () => ({
        ensureReady: async () => ({ ready: true, started: false, reused: true }),
        status: async () => ({ ready: true, managed: false, starting: false }),
        stop: (item) => { stops.push(item.baseUrl); return true; },
      }),
    },
    "../public/gpt-image-models": require("../public/gpt-image-models"),
    "../public/nano-banana-3": require("../public/nano-banana-3"),
    "./upstream-http": {
      requestText: async (url, options) => {
        const result = await (upstream || defaultUpstream)(url, options);
        requests.push({ url, ...options, response: result });
        return result;
      },
    },
  };
  const fetchStub = async (url, options = {}) => {
    requests.push({ url, ...options });
    const result = await (upstream || defaultUpstream)(url, options);
    const raw = result.body instanceof Uint8Array ? Buffer.from(result.body) : Buffer.from(String(result.text || ""));
    return {
      ok: result.ok,
      status: result.status,
      text: async () => result.text || "",
      arrayBuffer: async () => raw,
      headers: { get: (name) => result.headers?.[String(name).toLowerCase()] || result.headers?.[name] || "" },
    };
  };
  vm.runInNewContext(serverSource, {
    require: (id) => {
      assert.ok(Object.hasOwn(boundaries, id), `Unexpected dependency: ${id}`);
      return boundaries[id];
    },
    __dirname,
    __filename: serverPath,
    process: { env: { HUOBAO_LOCAL_MODE: "false", ...env } },
    console: { log() {}, error() {} },
    Buffer,
    URL,
    URLSearchParams,
    Blob,
    FormData,
    Response,
    fetch: fetchStub,
    setTimeout,
    ...(WebSocketImpl ? { WebSocket: WebSocketImpl } : {}),
  }, { filename: serverPath });
  assert.equal(typeof handler, "function");

  return {
    requests,
    archived,
    transactions,
    usage,
    stops,
    get balance() { return balance; },
    async request(method, url, payload, headers = {}) {
      const request = Readable.from(payload === undefined ? [] : [Buffer.from(JSON.stringify(payload))]);
      request.method = method;
      request.url = url;
      request.headers = { host: "127.0.0.1:8787", cookie: "huobao_session=test-session", ...headers };
      let result;
      const response = {
        writeHead(status, responseHeaders) { this.status = status; this.headers = responseHeaders; },
        end(bodyText) { result = { status: this.status, body: JSON.parse(bodyText) }; },
      };
      await handler(request, response);
      assert.ok(result, "The API must finish the response");
      return result;
    },
    upscale(payload) {
      return this.request("POST", "/api/images/upscale", payload);
    },
    job(id, query = "") {
      return this.request("GET", `/api/images/upscale/jobs/${id}${query}`);
    },
    cancel(id, payload = {}) {
      return this.request("POST", `/api/images/upscale/jobs/${id}/cancel`, payload);
    },
    async settled(id, query = "", attempts = 200) {
      for (let attempt = 0; attempt < attempts; attempt++) {
        const { status, body: view } = await this.job(id, query);
        assert.equal(status, 200);
        if (view.job.status !== "running") return view.job;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error("Job did not settle");
    },
  };
}

function comfyRoutes(routes = {}) {
  return async (url, options = {}) => {
    const route = new URL(url).pathname;
    if (routes[route]) return routes[route](options, url);
    if (route === "/upload/image") return { ok: true, status: 200, text: '{"name":"uploaded.png"}' };
    if (route === "/prompt") return { ok: true, status: 200, text: '{"prompt_id":"p1"}' };
    if (route === "/queue") return { ok: true, status: 200, text: '{"queue_running":[],"queue_pending":[]}' };
    if (/^\/api\/jobs\/[^/]+\/cancel$/.test(route)) return { ok: false, status: 404, text: "Not found" };
    if (route === "/view") return { ok: true, status: 200, body: OUTPUT, headers: { "content-type": "image/png" } };
    throw new Error(`unexpected Comfy route ${route}`);
  };
}

const FINISHED_HISTORY = JSON.stringify({ p1: { outputs: { "2": { images: [{ filename: "result.png", subfolder: "", type: "output" }] } }, status: { completed: true } } });

function body(overrides = {}) {
  return {
    providerId: "test",
    model: UPSCALE_MODEL.id,
    image: INPUT,
    scale: 2,
    targetWidth: 2048,
    targetHeight: 1365,
    outputFormat: "png",
    ...overrides,
  };
}

const bananaModel = require("../public/nano-banana-3").TOKEN_MODEL;
const bananaProvider = { defaultModel: bananaModel, models: [{ id: bananaModel }] };
const bananaInput = { providerId: "test", model: bananaModel, image: INPUT, size: "10880x6120", requestId: "banana_test_job" };

test("Banana upscale sends one native 8K reference edit and reuses its archived image on refresh", async () => {
  let finish;
  const upstream = new Promise((resolve) => { finish = resolve; });
  const harness = createHarness({ providerOverrides: bananaProvider, upstream: async () => upstream });
  const input = { ...bananaInput, projectId: "p123", projectName: "测试画布" };
  const first = await harness.upscale(input);
  assert.equal(first.status, 202);
  assert.equal(first.body.job.id, input.requestId);
  assert.equal(first.body.job.status, "running");
  assert.equal((await harness.upscale(input)).body.job.id, input.requestId);
  assert.equal((await harness.cancel(input.requestId)).status, 409);
  assert.equal((await harness.upscale({ ...input, projectId: "another" })).status, 409);
  assert.equal((await harness.request("GET", `/api/images/upscale/jobs/${input.requestId}/result`)).status, 409);

  finish({ ok: true, status: 200, text: JSON.stringify({ candidates: [{ content: { parts: [
    { inlineData: { mimeType: "image/webp", data: OUTPUT.toString("base64") } },
  ] } }] }) });
  assert.equal((await harness.settled(input.requestId)).status, "done");
  const resultUrl = `/api/images/upscale/jobs/${input.requestId}/result`;
  const result = await harness.request("GET", resultUrl);
  assert.equal(result.status, 200);
  assert.deepEqual(result.body.imageConfig, { aspectRatio: "16:9", imageSize: "8K" });
  assert.equal(result.body.data[0].url, result.body.history.fileUrl);
  assert.match(result.body.history.fileUrl, /^\/api\/history\/file\?.*\.webp$/);
  assert.deepEqual(await harness.request("GET", resultUrl), result);
  assert.equal(harness.archived.size, 2);
  const outputPath = [...harness.archived.keys()].find((filePath) => filePath.endsWith(".webp"));
  assert.deepEqual(harness.archived.get(outputPath), OUTPUT);
  assert.equal(harness.balance, 90);
  assert.equal(harness.usage.length, 1);
  assert.equal(harness.requests.length, 1);
  const request = harness.requests[0];
  assert.equal(request.url, `https://upscale.example.com/v1beta/models/${bananaModel}:generateContent`);
  assert.equal(request.headers["x-goog-api-key"], "test-upscale-key");
  const payload = JSON.parse(request.body);
  assert.deepEqual(payload.generationConfig.imageConfig, result.body.imageConfig);
  assert.match(payload.contents[0].parts[0].text, /保持构图/);
  assert.deepEqual(payload.contents[0].parts[1].inlineData, { mimeType: "image/png", data: INPUT.split(",")[1] });
});

test("Banana upscale never falls back to a different key and validates the tier and input", async () => {
  const harness = createHarness({ providerOverrides: bananaProvider });
  for (const change of [
    { providerId: "" }, { providerId: "unknown" }, { size: "8191x8191" },
    { image: [] }, { image: [INPUT, INPUT] }, { image: "" }, { requestId: "/invalid" },
  ]) {
    assert.equal((await harness.upscale({ ...bananaInput, ...change })).status, 400);
  }
  assert.deepEqual(harness.requests, []);
  assert.deepEqual(harness.transactions, []);
  assert.equal((await createHarness().upscale(bananaInput)).status, 400);
});

test("a refused Banana edit reaches a failed job and is refunded once across retries", async () => {
  const harness = createHarness({
    providerOverrides: bananaProvider,
    upstream: async () => ({ ok: true, status: 200, text: JSON.stringify({ promptFeedback: { blockReason: "SAFETY" } }) }),
  });
  await harness.upscale(bananaInput);
  const job = await harness.settled(bananaInput.requestId);
  assert.equal(job.status, "failed");
  assert.match(job.error, /SAFETY/);
  assert.equal((await harness.upscale(bananaInput)).body.job.status, "failed");
  assert.deepEqual(harness.transactions.map(({ type }) => type), ["spend", "refund"]);
  assert.equal(harness.balance, 100);
  assert.equal(harness.requests.length, 1);
  assert.equal(harness.archived.size, 0);
});

test("HTTP upscale adapter sends multipart fields and charges the image rate", async () => {
  const harness = createHarness({
    upstream: async (url, options) => {
      assert.equal(url, "https://upscale.example.com/v1/images/upscale");
      assert.equal(options.method, "POST");
      assert.equal(options.timeoutMs, 15 * 60 * 1000);
      assert.equal(options.headers.Authorization, "Bearer test-upscale-key");
      assert.match(options.headers["Content-Type"], /^multipart\/form-data; boundary=/);
      const form = await new Response(options.body, { headers: { "Content-Type": options.headers["Content-Type"] } }).formData();
      assert.equal(form.get("model"), UPSCALE_MODEL.id);
      assert.equal(form.get("scale"), "2");
      assert.equal(form.get("target_width"), "2048");
      assert.equal(form.get("target_height"), "1365");
      assert.equal(form.get("output_format"), "png");
      assert.equal(form.get("image").type, "image/png");
      return { ok: true, status: 200, text: JSON.stringify({ data: [{ b64_json: "http-result", mime: "image/png" }] }) };
    },
  });
  const result = await harness.upscale(body());
  assert.deepEqual(result, { status: 200, body: { data: [{ b64_json: "http-result", mime: "image/png" }] } });
  assert.equal(harness.balance, 92);
  assert.deepEqual(harness.transactions.map(({ delta, type }) => ({ delta, type })), [{ delta: -8, type: "spend" }]);
  assert.deepEqual(harness.usage, [{ userId: 7, route: "images/upscale", model: UPSCALE_MODEL.id, cost: 8, status: "ok" }]);
});

test("HTTP upscale failure refunds the charge and records an error", async () => {
  const harness = createHarness({
    upstream: async () => ({ ok: false, status: 503, text: JSON.stringify({ error: { message: "超分服务不可用" } }) }),
  });
  const result = await harness.upscale(body());
  assert.equal(result.status, 503);
  assert.match(result.body.error, /超分服务不可用/);
  assert.equal(harness.balance, 100);
  assert.deepEqual(harness.transactions.map(({ delta, type }) => ({ delta, type })), [
    { delta: -8, type: "spend" },
    { delta: 8, type: "refund" },
  ]);
  assert.deepEqual(harness.usage, [{ userId: 7, route: "images/upscale", model: UPSCALE_MODEL.id, cost: 0, status: "error: 超分服务不可用" }]);
});

test("HTTP JSON upscale adapter sends a base64 data URL", async () => {
  const harness = createHarness({
    providerOverrides: { upscaleProtocol: "json", upscalePath: "v1/sr" },
    upstream: async (url, options) => {
      assert.equal(url, "https://upscale.example.com/v1/v1/sr");
      assert.equal(options.headers["Content-Type"], "application/json");
      const payload = JSON.parse(options.body);
      assert.equal(payload.model, UPSCALE_MODEL.id);
      assert.equal(payload.scale, 2);
      assert.equal(payload.target_width, 2048);
      assert.equal(payload.target_height, 1365);
      assert.equal(payload.output_format, "png");
      assert.match(payload.image, /^data:image\/png;base64,/);
      return { ok: true, status: 200, text: JSON.stringify({ data: [{ b64_json: "json-result", mime: "image/png" }] }) };
    },
  });
  const result = await harness.upscale(body());
  assert.equal(result.status, 200);
  assert.equal(harness.balance, 92);
});

test("capability, scale, and size limits reject before charging or calling upstream", async () => {
  const unsupported = createHarness({ providerOverrides: { models: [{ id: "ordinary", label: "普通模型" }], defaultModel: "ordinary" } });
  const unsupportedResult = await unsupported.upscale(body({ model: "ordinary" }));
  assert.equal(unsupportedResult.status, 400);
  assert.match(unsupportedResult.body.error, /未声明支持超分/);
  assert.equal(unsupported.balance, 100);
  assert.deepEqual(unsupported.transactions, []);
  assert.deepEqual(unsupported.requests, []);

  const unsupportedAdapter = createHarness({ adapter: "kling-cli" });
  const adapterResult = await unsupportedAdapter.upscale(body());
  assert.equal(adapterResult.status, 400);
  assert.match(adapterResult.body.error, /不支持超分适配器/);
  assert.equal(unsupportedAdapter.balance, 100);
  assert.deepEqual(unsupportedAdapter.transactions, []);

  for (const overrides of [
    { scale: 3 },
    { scale: 4, targetWidth: 4097, targetHeight: 2048 },
    { scale: 4, targetWidth: 4096, targetHeight: 2048 },
  ]) {
    const harness = createHarness();
    const result = await harness.upscale(body(overrides));
    assert.equal(result.status, overrides.targetWidth === 4096 ? 200 : 400);
    assert.equal(harness.balance, overrides.targetWidth === 4096 ? 92 : 100);
    assert.equal(harness.requests.length, overrides.targetWidth === 4096 ? 1 : 0);
  }
});

test("ComfyUI adapter uploads, submits, polls, and returns a local result without billing", async () => {
  let promptPayload;
  const harness = createHarness({
    adapter: "comfyui",
    upstream: async (url, options = {}) => {
      const route = new URL(url).pathname;
      if (route === "/upload/image") {
        assert.match(options.body.get("image").name, /^6mang-upscale-[a-f0-9]{24}\.png$/);
        assert.equal(options.body.get("overwrite"), "false");
        return { ok: true, status: 200, text: JSON.stringify({ name: "uploaded.png", subfolder: "", type: "input" }) };
      }
      if (route === "/prompt") {
        promptPayload = JSON.parse(options.body);
        return { ok: true, status: 200, text: JSON.stringify({ prompt_id: "prompt-1" }) };
      }
      if (route === "/history/prompt-1") return { ok: true, status: 200, text: JSON.stringify({ "prompt-1": { outputs: { "2": { images: [{ filename: "result.png", subfolder: "", type: "output" }] } } } }) };
      if (route === "/view") return { ok: true, status: 200, body: OUTPUT, headers: { "content-type": "image/png" } };
      throw new Error(`unexpected Comfy route ${route}`);
    },
  });
  const created = await harness.upscale(body({ scale: 4, targetWidth: 4096, targetHeight: 2730 }));
  assert.equal(created.status, 202);
  const job = await harness.settled(created.body.job.id);
  assert.equal(job.status, "done");
  const result = await harness.request("GET", `/api/images/upscale/jobs/${job.id}/result`);
  assert.equal(result.status, 200);
  assert.equal(result.body.data[0].mime, "image/png");
  assert.equal(Buffer.from(result.body.data[0].b64_json, "base64").toString(), OUTPUT.toString());
  // A refresh during delivery can still read the file back from ComfyUI.
  const again = await harness.request("GET", `/api/images/upscale/jobs/${job.id}/result`);
  assert.equal(Buffer.from(again.body.data[0].b64_json, "base64").toString(), OUTPUT.toString());
  assert.equal(promptPayload.prompt["1"].inputs.image, "uploaded.png");
  assert.equal(promptPayload.prompt["2"].inputs.scale, "4");
  assert.equal(promptPayload.prompt["2"].inputs.width, "4096");
  assert.equal(promptPayload.prompt["2"].inputs.height, "2730");
  assert.equal(promptPayload.prompt["2"].inputs.model, UPSCALE_MODEL.id);
  assert.equal(harness.balance, 100);
  assert.deepEqual(harness.transactions, []);
  assert.deepEqual(harness.usage, [{ userId: 7, route: "images/upscale", model: UPSCALE_MODEL.id, cost: 0, status: "ok" }]);
});

test("ComfyUI rejects a canvas blueprint and asks for Save API Format", async () => {
  const harness = createHarness({
    adapter: "comfyui",
    providerOverrides: { workflow: { nodes: [], definitions: { subgraphs: [] }, version: 0.4 } },
    upstream: async () => { throw new Error("ComfyUI should not be called"); },
  });
  const result = await harness.upscale(body());
  assert.equal(result.status, 400);
  assert.match(result.body.error, /画布格式.*Save API Format/);
  assert.equal(harness.balance, 100);
  assert.deepEqual(harness.requests, []);
});

test("ComfyUI prompt validation returns useful structured error details", async () => {
  const harness = createHarness({ adapter: "comfyui", upstream: async (url) => {
    if (url.endsWith("/upload/image")) return { ok: true, status: 200, text: '{"name":"test.png"}' };
    return { ok: false, status: 400, text: JSON.stringify({
      error: { message: "Prompt outputs failed validation" },
      node_errors: { "2": { errors: [{ message: "Model does not exist" }] } },
    }) };
  } });
  const created = await harness.upscale(body());
  const job = await harness.settled(created.body.job.id);
  assert.equal(job.status, "failed");
  assert.match(job.error, /Prompt outputs failed validation.*Model does not exist/);
  assert.doesNotMatch(job.error, /\[object Object\]/);
});

test("ComfyUI execution failure takes precedence over partial image outputs", async () => {
  const harness = createHarness({ adapter: "comfyui", upstream: async (url) => {
    if (url.endsWith("/upload/image")) return { ok: true, status: 200, text: '{"name":"test.png"}' };
    if (url.endsWith("/prompt")) return { ok: true, status: 200, text: '{"prompt_id":"failed"}' };
    assert.ok(url.endsWith("/history/failed"), "Must not fetch a partial result from /view");
    return { ok: true, status: 200, text: JSON.stringify({ failed: {
      status: { status_str: "error", completed: false,
        messages: [["execution_error", { exception_message: "cannot identify image file 'test.png'" }]] },
      outputs: { preview: { images: [{ filename: "partial.png" }] } },
    } }) };
  } });
  const created = await harness.upscale(body());
  const job = await harness.settled(created.body.job.id);
  assert.equal(job.status, "failed");
  assert.match(job.error, /无法解码输入图片/);
  assert.equal(harness.usage[0].status.startsWith("error:"), true);
});

test("ComfyUI interrupted jobs fail promptly instead of polling until timeout", async () => {
  const harness = createHarness({ adapter: "comfyui", upstream: async (url) => {
    if (url.endsWith("/upload/image")) return { ok: true, status: 200, text: '{"name":"test.png"}' };
    if (url.endsWith("/prompt")) return { ok: true, status: 200, text: '{"prompt_id":"stopped"}' };
    return { ok: true, status: 200, text: JSON.stringify({ stopped: {
      status: { completed: false, messages: [["execution_interrupted", {}]] },
    } }) };
  } });
  const created = await harness.upscale(body());
  const job = await harness.settled(created.body.job.id);
  assert.equal(job.status, "failed");
  assert.match(job.error, /任务被中断/);
});

test("ComfyUI submission returns immediately and reports queue, stage and real progress", async () => {
  let finish;
  const finished = new Promise((resolve) => { finish = resolve; });
  let socket;
  class FakeWebSocket {
    constructor(url) {
      this.url = url; this.listeners = {}; socket = this;
      setTimeout(() => this.emit("open", {}), 0);
    }
    addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
    emit(type, event) { for (const listener of this.listeners[type] || []) listener(event); }
    send(type, data) { this.emit("message", { data: JSON.stringify({ type, data }) }); }
    close() { this.closed = true; }
  }
  let promptPayload;
  const harness = createHarness({
    adapter: "comfyui",
    WebSocketImpl: FakeWebSocket,
    providerOverrides: { workflow: {
      "1": { class_type: "LoadImage", inputs: { image: "__IMAGE_FILENAME__" } },
      "2": { class_type: "UpscaleModelLoader", inputs: { model_name: "__MODEL__" } },
      "3": { class_type: "ImageUpscaleWithModel", inputs: {} },
      "5": { class_type: "SaveImage", inputs: {} },
    } },
    upstream: comfyRoutes({
      "/prompt": (options) => { promptPayload = JSON.parse(options.body); return { ok: true, status: 200, text: '{"prompt_id":"p1"}' }; },
      "/queue": () => ({ ok: true, status: 200, text: JSON.stringify({ queue_running: [[1, "other"]], queue_pending: [[3, "later"], [2, "p1"]] }) }),
      "/history/p1": async () => ({ ok: true, status: 200, text: await Promise.race([finished, Promise.resolve("{}")]) }),
    }),
  });
  const created = await harness.upscale(body());
  assert.equal(created.status, 202);
  assert.equal(created.body.job.status, "running");
  assert.equal(JSON.stringify(created.body).includes("test-upscale-key"), false);

  const view = async (predicate) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const { body: current } = await harness.job(created.body.job.id);
      if (predicate(current.job)) return current.job;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error("Expected job state was not reached");
  };
  const queued = await view((job) => job.queuePosition === 1);
  assert.equal(queued.stage, "queued");
  assert.equal(queued.promptId, "p1");
  assert.match(socket.url, /^ws:\/\/127\.0\.0\.1:8188\/ws\?clientId=6mang-upscale-/);
  assert.ok(socket.url.endsWith(promptPayload.client_id));

  socket.send("executing", { node: "2", prompt_id: "p1" });
  assert.equal((await harness.job(queued.id)).body.job.stage, "loading_model");
  socket.send("progress", { value: 3, max: 12, prompt_id: "p1" });
  socket.send("progress", { value: 9, max: 12, prompt_id: "someone-else" });
  const running = (await harness.job(queued.id)).body.job;
  assert.equal(running.stage, "upscaling");
  assert.deepEqual({ ...running.progress }, { value: 3, max: 12 });
  socket.send("executing", { node: "5", prompt_id: "p1" });
  assert.equal((await harness.job(queued.id)).body.job.stage, "saving");

  finish(FINISHED_HISTORY);
  assert.equal((await harness.settled(queued.id)).status, "done");
  assert.equal(socket.closed, true);
});

test("cancel removes a queued prompt without interrupting other ComfyUI work", async () => {
  const calls = [];
  let removed = false;
  const harness = createHarness({ adapter: "comfyui", upstream: comfyRoutes({
    "/queue": (options) => {
      if (options.method === "POST") { removed = true; calls.push(["queue", JSON.parse(options.body)]); return { ok: true, status: 200, text: "{}" }; }
      return { ok: true, status: 200, text: JSON.stringify({ queue_running: [[1, "other"]], queue_pending: removed ? [] : [[2, "p1"]] }) };
    },
    "/interrupt": (options) => { calls.push(["interrupt", options.body]); return { ok: true, status: 200, text: "" }; },
    "/history/p1": () => ({ ok: true, status: 200, text: "{}" }),
  }) });
  const created = await harness.upscale(body());
  const id = created.body.job.id;
  for (let attempt = 0; attempt < 200 && !(await harness.job(id)).body.job.promptId; attempt++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await harness.cancel(id)).status, 200);
  const job = await harness.settled(id);
  assert.equal(job.status, "canceled");
  assert.equal(job.error, "");
  assert.deepEqual(calls.map(([name]) => name), ["queue"]);
  assert.deepEqual(calls[0][1], { delete: ["p1"] });
  assert.equal(harness.usage.at(-1).status, "canceled");
  assert.equal((await harness.request("GET", `/api/images/upscale/jobs/${id}/result`)).status, 409);
});

test("cancel uses the targeted ComfyUI job API instead of the global interrupt endpoint", async () => {
  let canceled = false;
  const harness = createHarness({ adapter: "comfyui", upstream: comfyRoutes({
    "/queue": () => ({ ok: true, status: 200, text: JSON.stringify({ queue_running: [[1, "p1"]], queue_pending: [] }) }),
    "/api/jobs/p1/cancel": () => { canceled = true; return { ok: true, status: 200, text: '{"cancelled":true}' }; },
    "/interrupt": () => { throw new Error("Global interruption must never be called"); },
    "/history/p1": () => ({ ok: true, status: 200, text: "{}" }),
  }) });
  const created = await harness.upscale(body());
  const id = created.body.job.id;
  for (let attempt = 0; attempt < 200 && !(await harness.job(id)).body.job.promptId; attempt++) await new Promise((resolve) => setTimeout(resolve, 5));
  await harness.cancel(id);
  assert.equal(canceled, true);
  const job = await harness.settled(id);
  assert.equal(job.status, "canceled");
  assert.equal(job.error, "");
});

test("old ComfyUI cancels a running job by discarding its eventual result without interrupting other work", async () => {
  let finished = false;
  const harness = createHarness({ adapter: "comfyui", upstream: comfyRoutes({
    "/queue": () => ({ ok: true, status: 200, text: JSON.stringify({ queue_running: [[1, "p1"]], queue_pending: [[2, "other"]] }) }),
    "/interrupt": () => { throw new Error("Legacy global interruption must never be called"); },
    "/history/p1": () => ({ ok: true, status: 200, text: finished ? FINISHED_HISTORY : "{}" }),
    "/view": () => { throw new Error("A canceled result must not be downloaded"); },
  }) });
  const created = await harness.upscale(body());
  const id = created.body.job.id;
  for (let attempt = 0; attempt < 200 && !(await harness.job(id)).body.job.promptId; attempt++) await new Promise((resolve) => setTimeout(resolve, 5));
  const cancellation = await harness.cancel(id);
  assert.equal(cancellation.status, 200);
  assert.equal(cancellation.body.job.cancelWaiting, true);
  assert.equal(cancellation.body.job.status, "running");
  finished = true;
  assert.equal((await harness.settled(id)).status, "canceled");
  assert.equal(harness.requests.some((request) => new URL(request.url).pathname === "/interrupt"), false);
});

test("a prompt that starts during queue deletion is allowed to finish before discarding the result", async () => {
  let started = false, finished = false;
  const harness = createHarness({ adapter: "comfyui", upstream: comfyRoutes({
    "/queue": (options) => {
      if (options.method === "POST") { started = true; return { ok: true, status: 200, text: "{}" }; }
      return { ok: true, status: 200, text: JSON.stringify({ queue_running: started ? [[1, "p1"]] : [], queue_pending: started ? [] : [[1, "p1"]] }) };
    },
    "/history/p1": () => ({ ok: true, status: 200, text: finished ? FINISHED_HISTORY : "{}" }),
  }) });
  const created = await harness.upscale(body());
  const id = created.body.job.id;
  for (let attempt = 0; attempt < 200 && !(await harness.job(id)).body.job.promptId; attempt++) await new Promise((resolve) => setTimeout(resolve, 5));
  const cancellation = await harness.cancel(id);
  assert.equal(cancellation.body.job.status, "running");
  assert.equal(cancellation.body.job.cancelWaiting, true);
  finished = true;
  assert.equal((await harness.settled(id)).status, "canceled");
});

test("a failed cancellation can be retried without losing the running job", async () => {
  let attempts = 0;
  const harness = createHarness({ adapter: "comfyui", upstream: comfyRoutes({
    "/api/jobs/p1/cancel": () => ++attempts === 1
      ? { ok: false, status: 503, text: "temporarily unavailable" }
      : { ok: true, status: 200, text: '{"cancelled":true}' },
    "/queue": () => ({ ok: true, status: 200, text: JSON.stringify({ queue_running: [[1, "p1"]], queue_pending: [] }) }),
    "/history/p1": () => ({ ok: true, status: 200, text: "{}" }),
  }) });
  const created = await harness.upscale(body());
  const id = created.body.job.id;
  for (let attempt = 0; attempt < 200 && !(await harness.job(id)).body.job.promptId; attempt++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.equal((await harness.cancel(id)).status, 503);
  assert.equal((await harness.job(id)).body.job.status, "running");
  assert.equal((await harness.cancel(id)).status, 200);
  assert.equal(attempts, 2);
  assert.equal((await harness.settled(id)).status, "canceled");
});

test("a cancellation failure during prompt submission keeps tracking the computation until it ends", async () => {
  let releasePrompt, finish = false;
  const pendingPrompt = new Promise((resolve) => { releasePrompt = resolve; });
  const harness = createHarness({ adapter: "comfyui", upstream: comfyRoutes({
    "/prompt": async () => { await pendingPrompt; return { ok: true, status: 200, text: '{"prompt_id":"p1"}' }; },
    "/api/jobs/p1/cancel": () => ({ ok: false, status: 503, text: "temporarily unavailable" }),
    "/queue": () => ({ ok: true, status: 200, text: JSON.stringify({ queue_running: [[1, "p1"]], queue_pending: [] }) }),
    "/history/p1": () => ({ ok: true, status: 200, text: finish ? FINISHED_HISTORY : "{}" }),
  }) });
  const created = await harness.upscale(body());
  const id = created.body.job.id;
  assert.equal((await harness.cancel(id)).status, 200);
  releasePrompt();
  for (let attempt = 0; attempt < 200 && !(await harness.job(id)).body.job.cancelWaiting; attempt++) await new Promise((resolve) => setTimeout(resolve, 5));
  const waiting = (await harness.job(id)).body.job;
  assert.equal(waiting.status, "running");
  assert.equal(waiting.cancelWaiting, true);
  finish = true;
  assert.equal((await harness.settled(id)).status, "canceled");
});

test("keepAlive=false waits for all canvas jobs on the same instance before stopping ComfyUI", async () => {
  let promptCount = 0, finishFirst = false, finishSecond = false;
  const harness = createHarness({ adapter: "comfyui", providerOverrides: { keepAlive: false }, upstream: comfyRoutes({
    "/prompt": () => ({ ok: true, status: 200, text: JSON.stringify({ prompt_id: `p${++promptCount}` }) }),
    "/history/p1": () => ({ ok: true, status: 200, text: finishFirst ? FINISHED_HISTORY : "{}" }),
    "/history/p2": () => ({ ok: true, status: 200, text: finishSecond ? FINISHED_HISTORY.replaceAll("p1", "p2") : "{}" }),
    "/queue": () => ({ ok: true, status: 200, text: JSON.stringify({ queue_running: !finishFirst ? [[1, "p1"]] : !finishSecond ? [[2, "p2"]] : [], queue_pending: !finishFirst ? [[2, "p2"]] : [] }) }),
  }) });
  const first = await harness.upscale(body());
  const second = await harness.upscale(body());
  for (let attempt = 0; attempt < 200 && promptCount < 2; attempt++) await new Promise((resolve) => setTimeout(resolve, 5));
  finishFirst = true;
  assert.equal((await harness.settled(first.body.job.id)).status, "done");
  assert.deepEqual(harness.stops, []);
  finishSecond = true;
  assert.equal((await harness.settled(second.body.job.id)).status, "done");
  assert.equal(harness.stops.length, 1);
});

test("keepAlive=false leaves external ComfyUI work running after the canvas job finishes", async () => {
  const harness = createHarness({ adapter: "comfyui", providerOverrides: { keepAlive: false }, upstream: comfyRoutes({
    "/history/p1": () => ({ ok: true, status: 200, text: FINISHED_HISTORY }),
    "/queue": () => ({ ok: true, status: 200, text: JSON.stringify({ queue_running: [[2, "external"]], queue_pending: [] }) }),
  }) });
  const created = await harness.upscale(body());
  assert.equal((await harness.settled(created.body.job.id)).status, "done");
  assert.deepEqual(harness.stops, []);
});

test("a job unknown after a canvas restart resumes from its prompt id", async () => {
  const uploads = [];
  const harness = createHarness({ adapter: "comfyui", upstream: comfyRoutes({
    "/upload/image": () => { uploads.push(1); return { ok: true, status: 200, text: "{}" }; },
    "/prompt": () => { throw new Error("A resume must never submit a second prompt"); },
    "/history/p1": () => ({ ok: true, status: 200, text: FINISHED_HISTORY }),
  }) });
  assert.equal((await harness.job("lostjob")).status, 404);
  assert.equal((await harness.job("lostjob", "?providerId=test&promptId=bad%2Fid")).status, 404);
  const query = "?providerId=test&promptId=p1";
  const job = await harness.settled("lostjob", query);
  assert.equal(job.status, "done");
  assert.equal((await harness.request("GET", "/api/images/upscale/jobs/lostjob/result")).status, 200);
  assert.deepEqual(uploads, []);
});

test("a ComfyUI restart that forgot the prompt fails instead of waiting for the timeout", async () => {
  const harness = createHarness({ adapter: "comfyui", upstream: comfyRoutes({
    "/history/gone": () => ({ ok: true, status: 200, text: "{}" }),
  }) });
  const job = await harness.settled("forgotten", "?providerId=test&promptId=gone", 600);
  assert.equal(job.status, "failed");
  assert.match(job.error, /找不到这个任务/);
});

test("requests from other sites and foreign Host headers cannot reach the local API", async () => {
  const harness = createHarness({ adapter: "comfyui", upstream: comfyRoutes({ "/history/p1": () => ({ ok: true, status: 200, text: FINISHED_HISTORY }) }) });
  const route = "/api/images/upscale";
  for (const headers of [
    { origin: "https://evil.example" },
    { origin: "null" },
    { origin: "http://127.0.0.1:9999" },
    { "sec-fetch-site": "cross-site" },
    { "sec-fetch-site": "same-site" },
    { host: "attacker.example" },
    { host: "attacker.example:8787", origin: "http://attacker.example:8787" },
  ]) {
    const result = await harness.request("POST", route, body(), headers);
    assert.equal(result.status, 403, JSON.stringify(headers));
  }
  assert.equal(harness.requests.length, 0);
  assert.equal((await harness.request("GET", "/api/images/upscale/jobs/x", undefined, { origin: "https://evil.example" })).status, 403);

  const textPlain = await harness.request("POST", route, body(), { "content-type": "text/plain" });
  assert.equal(textPlain.status, 415);
  assert.equal(harness.requests.length, 0);

  for (const headers of [
    { origin: "http://127.0.0.1:8787", "sec-fetch-site": "same-origin", "content-type": "application/json" },
    { host: "localhost:8787", origin: "http://localhost:8787" },
    {},
  ]) {
    const allowed = await harness.request("POST", route, body(), headers);
    assert.equal(allowed.status, 202, JSON.stringify(headers));
  }
});

test("HUOBAO_ALLOWED_HOSTS admits a configured name and nothing else", async () => {
  const harness = createHarness({ env: { HUOBAO_ALLOWED_HOSTS: "canvas.local, studio.local" } });
  const headers = { host: "canvas.local:8787", origin: "http://canvas.local:8787" };
  assert.equal((await harness.request("POST", "/api/images/upscale", body(), headers)).status, 200);
  assert.equal((await harness.request("POST", "/api/images/upscale", body(), { host: "other.local:8787" })).status, 403);
});
