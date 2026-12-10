const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const models = require("../public/gpt-image-models");
const sizes = require("../public/gpt-image-2-sizes");
const nanoBanana3 = require("../public/nano-banana-3");
const source = fs.readFileSync(require.resolve("../public/app.js"), "utf8");

// 执行真实前端函数，只替换 DOM、持久化和可灵边界，不访问画布数据或上游。
function harness(provider, config) {
  const context = vm.createContext({
    window: { GptImageModels: models, GptImage2Sizes: sizes, NanoBanana3: nanoBanana3 },
    backendConfig: { providers: { image: { default: "chosen", items: { chosen: provider } } } },
    modelDefaults: {},
    getNode: (id) => id === config?.id ? config : null,
    getKlingRequestParams: () => null,
    isMjImageModel: () => false,
    clamp: (value, min, max) => Math.min(max, Math.max(min, value)),
    escapeHtml: (value) => String(value),
    saveState: () => {},
    render: () => {},
  });
  for (const [start, end] of [
    ["const MODEL_KEY_SEPARATOR =", "const mjAspectOptions ="],
    ["function getDefaultModel(", "function modelOptionsForNode("],
    ["function optionPairs(", "function getNode("],
    ["const seedreamImageSizes =", "// 3D 取景比例选项"],
    ["function imageSizeForAspect(", "function ratioNumOf("],
    ["function buildImageGenerationBody(", "function extractImageSource("],
    ["function extractImageSource(", "async function requestVideoCreate("],
    ["function supportsUpscaleModel(", "function upscaleTargetSize("],
    ["function fitExpandDimensions(", "function expandTargetSize("],
    ["function syncNodeFieldControl(", "function normalizeNodeModelValue("],
  ]) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from, `frontend function range: ${start}`);
    vm.runInContext(source.slice(from, to), context);
  }
  return context;
}

function provider(baseUrl = "https://147ai.com/v1", defaultModel = models.DEFAULT_MODEL) {
  return { baseUrl, defaultModel, models: models.MODELS.map((model) => ({ ...model })) };
}

function control(config, field, value) {
  return {
    dataset: { field }, value, tagName: "SELECT", type: "select-one",
    closest: () => ({ dataset: { id: config.id } }),
  };
}

test("old 147 canvas nodes adopt the replacement before provider lookup", () => {
  for (const type of ["imageConfig", "storyboardConfig", "templateImageConfig", "imageExpand", "productBackgroundConfig"]) {
    for (const providerId of ["chosen", ""]) {
      const node = { type, data: { providerId, model: "gpt-image-2", size: "3840x2160" } };
      const app = harness(provider("https://147ai.com/v1", "gpt-image-2.5-sunburst"));
      app.ensureNodeProvider(node);
      assert.equal(node.data.model, "gpt-image-2.5-sunburst");
      assert.equal(node.data.providerId, "chosen");
      assert.equal(node.data.size, "3840x2160");
    }
  }
});

test("Banana upscale uses the selected tier and nearest supported source aspect", () => {
  for (const [w, h, tier, expected] of [
    [640, 360, "8K", "10880x6120"], [93, 65, "4K", "4992x3328"],
    [64, 96, "2K", "1664x2496"], [40, 320, "8K", "2816x22528"], [400, 400, "1K", "1024x1024"],
  ]) {
    const target = nanoBanana3.upscaleTarget(w, h, tier);
    assert.equal(target.valid, true);
    assert.equal(target.size, expected);
    assert.deepEqual(nanoBanana3.resolveImageConfig(target.size), { imageSize: tier, aspectRatio: target.aspectRatio });
  }
  assert.equal(nanoBanana3.upscaleTarget(480, 360).imageSize, "8K");
  assert.equal(nanoBanana3.upscaleTarget(0, 360).valid, false);
  assert.equal(nanoBanana3.upscaleTarget(480, 360, "16K").valid, false);
});

test("node migration preserves other providers and an explicitly retained legacy model", () => {
  for (const item of [
    provider("https://images.example.com/v1"),
    { ...provider(), models: [...models.MODELS, { id: "gpt-image-2", label: "Legacy" }] },
  ]) {
    const node = { type: "imageConfig", data: { providerId: "chosen", model: "gpt-image-2" } };
    harness(item).ensureNodeProvider(node);
    assert.equal(node.data.model, "gpt-image-2");
    assert.equal(node.data.providerId, "chosen");
  }
});

test("old nodes without a provider keep a channel that still declares their model", () => {
  const app = harness(provider());
  app.backendConfig.providers.image.items.other = {
    baseUrl: "https://images.example.com/v1",
    defaultModel: "gpt-image-2",
    models: [{ id: "gpt-image-2", label: "Legacy" }],
  };
  const node = { type: "imageConfig", data: { model: "gpt-image-2" } };
  app.ensureNodeProvider(node);
  assert.equal(node.data.model, "gpt-image-2");
  assert.equal(node.data.providerId, "other");

  const explicit147Node = { type: "imageConfig", data: { providerId: "chosen", model: "gpt-image-2" } };
  app.ensureNodeProvider(explicit147Node);
  assert.equal(explicit147Node.data.model, models.DEFAULT_MODEL);
  assert.equal(explicit147Node.data.providerId, "chosen");
});

test("new and saved local upscale nodes select a configured Banana 3 Token channel only", () => {
  const app = harness(provider());
  const group = app.backendConfig.providers.image;
  const token = nanoBanana3.TOKEN_MODEL;
  const banana = { ...provider(), models: [{ id: token }], configured: true };
  group.items.local = { adapter: "comfyui", configured: true,
    models: [{ id: "RealESRGAN", capabilities: ["upscale"] }] };
  group.items.standardBanana = { ...banana, models: [{ id: "gemini-nano-banana-3" }] };
  group.items.unconfigured = { ...banana, configured: false };
  group.items.separate = banana;
  for (const data of [{}, { providerId: "local", model: "RealESRGAN", scale: 4 }]) {
    const node = { type: "imageUpscale", data };
    app.ensureNodeProvider(node);
    assert.equal(data.providerId, "separate");
    assert.equal(data.model, token);
    assert.equal(data.upscaleTier, "8K");
  }
  assert.equal(group.default, "chosen");
  const job = { id: "old-job-id", providerId: "local", promptId: "existing-prompt" };
  const running = { type: "imageUpscale", data: { providerId: "local", model: "RealESRGAN", upscaleJob: job } };
  app.ensureNodeProvider(running);
  assert.equal(running.data.providerId, "local");
  assert.equal(running.data.upscaleJob, job);
  delete group.items.separate;
  delete group.items.unconfigured;
  const unavailable = app.getDefaultUpscaleProviderAndModel();
  assert.equal(unavailable.providerId, "");
  assert.equal(unavailable.model, token);
});

test("both replacement models build OpenAI generation and reference-edit payloads", () => {
  const app = harness(provider());
  for (const { id: model } of models.MODELS) {
    for (const [quality, upstreamQuality] of [["标准画质", "medium"], ["高清画质", "high"]]) {
      for (const refs of [[], ["first-reference", "second-reference"]]) {
        const config = { data: { providerId: "chosen", model, quality, size: "3840x2160" } };
        const body = app.buildImageGenerationBody(config, "test prompt", refs);
        assert.deepEqual(JSON.parse(JSON.stringify(body)), {
          providerId: "chosen", model, prompt: "test prompt", size: "3840x2160", n: 1,
          quality: upstreamQuality,
          ...(refs.length ? { image: refs } : {}),
        });
      }
    }
  }
});

test("GPT Image 2.6 builds GIF output with bounded frame controls", () => {
  const app = harness(provider());
  for (const { id: model } of models.MODELS.filter(({ id }) => /gpt-image-2\.6-/.test(id))) {
    const gif = app.buildImageGenerationBody({ data: {
      providerId: "chosen", model, quality: "高清画质", size: "2048x1152",
      outputFormat: "gif", frameCount: 7, frameDurationMs: 230,
    } }, "make it loop", ["reference"]);
    assert.deepEqual(JSON.parse(JSON.stringify(gif)), {
      providerId: "chosen", model, prompt: "make it loop", size: "auto", n: 1,
      quality: "high", output_format: "gif", frame_count: 7, frame_duration_ms: 230,
      image: ["reference"],
    });

    const squareBudget = app.buildImageGenerationBody({ data: {
      providerId: "chosen", model, quality: "标准画质", size: "1024x1024",
      outputFormat: "gif", frameCount: 9, frameDurationMs: 200,
    } }, "square loop", []);
    assert.equal(squareBudget.size, "auto");

    const landscapeBudget = app.buildImageGenerationBody({ data: {
      providerId: "chosen", model, quality: "标准画质", size: "1280x720",
      outputFormat: "gif", frameCount: 9, frameDurationMs: 200,
    } }, "landscape loop", []);
    assert.equal(landscapeBudget.size, "1280x720");

    const bounded = app.buildImageGenerationBody({ data: {
      providerId: "chosen", model, quality: "标准画质", size: "2048x1152",
      outputFormat: "gif", frameCount: 99, frameDurationMs: 203,
    } }, "bounded loop", []);
    assert.equal(bounded.frame_count, 16);
    assert.equal(bounded.frame_duration_ms, 200);
  }
});

test("non-GIF image requests do not receive GIF-only fields", () => {
  const app = harness(provider());
  const body = app.buildImageGenerationBody({ data: {
    providerId: "chosen", model: "gpt-image-2.5-flare", quality: "高清画质", size: "2048x1152",
    outputFormat: "gif", frameCount: 12, frameDurationMs: 500,
  } }, "static", []);
  assert.equal(Object.hasOwn(body, "output_format"), false);
  assert.equal(Object.hasOwn(body, "frame_count"), false);
  assert.equal(Object.hasOwn(body, "frame_duration_ms"), false);
});

test("GIF base64 responses retain the image/gif MIME for preview and history", () => {
  const app = harness(provider());
  const source = app.extractImageSource({ data: [{ b64_json: "R0lGODlh" }] }, "image/gif");
  assert.equal(source, "data:image/gif;base64,R0lGODlh");
});

test("147 nano banana 2 nodes migrate to the new 2.1 model", () => {
  const bananaProvider = {
    baseUrl: "https://147ai.com/v1",
    defaultModel: models.LEGACY_NANO_BANANA_MODEL,
    models: [
      { id: "gemini-3-pro-image-preview", label: "nano banana pro" },
      { id: models.LEGACY_NANO_BANANA_MODEL, label: "nano banana 2" },
    ],
  };
  const app = harness(bananaProvider);
  const node = { type: "imageConfig", data: { providerId: "chosen", model: models.LEGACY_NANO_BANANA_MODEL } };
  app.ensureNodeProvider(node);
  assert.equal(node.data.model, models.NANO_BANANA_21_MODEL);
  assert.equal(bananaProvider.defaultModel, models.NANO_BANANA_21_MODEL);
  assert.deepEqual(bananaProvider.models.map(({ id }) => id), [
    "gemini-3-pro-image-preview",
    models.NANO_BANANA_21_MODEL,
  ]);
  const body = app.buildImageGenerationBody({ data: {
    providerId: "chosen", model: models.NANO_BANANA_21_MODEL, quality: "高清画质", size: "2048x1152",
  } }, "test prompt", []);
  assert.deepEqual(JSON.parse(JSON.stringify(body)), {
    providerId: "chosen", model: models.NANO_BANANA_21_MODEL, prompt: "test prompt", size: "2048x1152", n: 1, quality: "high",
  });
});

test("147 nano banana providers keep an explicitly configured Banana 3 model without adding Token", () => {
  const bananaProvider = {
    baseUrl: "https://147ai.com/v1",
    defaultModel: "gemini-3-pro-image-preview",
    models: [
      { id: "gemini-3-pro-image-preview", label: "nano banana pro" },
      { id: models.NANO_BANANA_21_MODEL, label: "nano banana 2.1" },
      { id: models.NANO_BANANA_3_MODEL, label: "nano banana 3" },
    ],
  };
  const app = harness(bananaProvider);
  const node = { type: "imageConfig", data: { providerId: "chosen", model: models.NANO_BANANA_3_MODEL } };
  app.ensureNodeProvider(node);
  assert.equal(node.data.model, models.NANO_BANANA_3_MODEL);
  assert.equal(bananaProvider.defaultModel, "gemini-3-pro-image-preview");
  assert.equal(bananaProvider.models.filter(({ id }) => id === models.NANO_BANANA_3_MODEL).length, 1);
  models.migrateNanoBananaProvider(bananaProvider);
  assert.equal(bananaProvider.models.filter(({ id }) => id === models.NANO_BANANA_3_MODEL).length, 1);
  assert.equal(bananaProvider.models.some(({ id }) => id === models.NANO_BANANA_3_TOKEN_MODEL), false);
  const otherProvider = { baseUrl: "https://example.com/v1", models: [{ id: "gemini-3-pro-image-preview" }] };
  models.migrateNanoBananaProvider(otherProvider);
  assert.equal(otherProvider.models.length, 1);
});

test("existing banana nodes follow explicitly configured model groups", () => {
  const baseUrl = "https://147ai.com/v1";
  const oldModels = ["gemini-3-pro-image-preview", models.NANO_BANANA_21_MODEL];
  const token = models.NANO_BANANA_3_TOKEN_MODEL;
  const oldProvider = {
    baseUrl, defaultModel: oldModels[0], models: oldModels.map((id) => ({ id })),
  };
  const app = harness(oldProvider);
  const tokenProvider = { baseUrl, autoAddNanoBanana3: false, defaultModel: token, models: [{ id: token }] };
  app.backendConfig.providers.image.items.token = tokenProvider;

  const tokenNode = { type: "imageConfig", data: { providerId: "chosen", model: token, size: "8192x8192" } };
  app.ensureNodeProvider(tokenNode);
  assert.deepEqual(tokenNode.data, { providerId: "token", model: token, size: "8192x8192" });
  app.ensureNodeProvider(tokenNode);
  assert.equal(app.buildImageGenerationBody(tokenNode, "test prompt", []).providerId, "token");

  for (const model of oldModels) {
    const node = { type: "imageConfig", data: { providerId: "chosen", model } };
    app.ensureNodeProvider(node);
    assert.deepEqual(node.data, { providerId: "chosen", model });
  }
  assert.deepEqual(oldProvider.models.map(({ id }) => id), oldModels);
  assert.deepEqual(tokenProvider.models.map(({ id }) => id), [token]);
});

test("nano banana 3 token offers 1K-8K sizes and sends the chosen size", () => {
  const model = models.NANO_BANANA_3_TOKEN_MODEL;
  const app = harness({ baseUrl: "https://147ai.com/v1", defaultModel: model, models: [{ id: model, label: "nano banana 3 Token" }] });
  const options = app.imageSizeOptions(model);
  assert.equal(options.length, 14 * 4);
  assert.ok(options.some(([size, label]) => size === "10880x6120" && label.startsWith("16:9 · 8K")));
  assert.equal(app.getImageSizeValue(model, "10880x6120"), "10880x6120");
  assert.equal(app.getImageSizeValue(model, "not-a-size"), nanoBanana3.DEFAULT_SIZE);
  const body = app.buildImageGenerationBody({ data: { providerId: "chosen", model, size: "8192x8192" } }, "test prompt", []);
  assert.equal(body.size, "8192x8192");
  assert.equal(body.model, model);
});

test("nano banana 3 token maps canvas sizes to the official imageConfig", () => {
  assert.deepEqual(nanoBanana3.resolveImageConfig("10880x6120"), { aspectRatio: "16:9", imageSize: "8K" });
  assert.deepEqual(nanoBanana3.resolveImageConfig("1024x1024"), { aspectRatio: "1:1", imageSize: "1K" });
  assert.deepEqual(nanoBanana3.resolveImageConfig("3840x2160"), { aspectRatio: "16:9", imageSize: "4K" });
  assert.deepEqual(nanoBanana3.resolveImageConfig(""), { aspectRatio: "1:1", imageSize: "2K" });
  const request = nanoBanana3.buildRequest("p", [{ mimeType: "image/jpeg", data: "QUJD" }], "6120x10880");
  assert.deepEqual(request.contents[0].parts, [{ text: "p" }, { inlineData: { mimeType: "image/jpeg", data: "QUJD" } }]);
  assert.deepEqual(request.generationConfig.imageConfig, { aspectRatio: "9:16", imageSize: "8K" });
  assert.equal(nanoBanana3.extractImage({ candidates: [{ content: { parts: [{ text: "x" }, { inlineData: { mimeType: "image/png", data: "QUJD" } }] } }] }), "data:image/png;base64,QUJD");
  assert.match(nanoBanana3.describeFailure({ candidates: [{ finishReason: "IMAGE_SAFETY" }] }), /IMAGE_SAFETY/);
});

test("replacement models retain ratio and resolution controls with real output pixels", () => {
  const app = harness(provider());
  for (const { id: model } of models.MODELS) {
    const markup = app.renderImageSizeControl(model, { size: "3840x2160" });
    assert.match(markup, /data-field="sizeRatio"/);
    assert.match(markup, /data-field="sizeTier"/);
    assert.match(markup, /value="16:9" selected/);
    assert.match(markup, /value="4K" selected/);
    assert.match(markup, /实际输出 3840 × 2160/);
    assert.equal(app.imageSizeForAspect(model, 3 / 4, "2048x2048"), "1536x2048");
    const expanded = app.fitExpandDimensions(7680, 4320, model);
    assert.equal(expanded.valid, true);
    assert.deepEqual([expanded.width, expanded.height], [3840, 2160]);
  }
});

test("switching variants and changing ratio or tier preserve compatible canvas choices", () => {
  for (const type of ["imageConfig", "storyboardConfig", "templateImageConfig"]) {
    for (const { id: model } of models.MODELS) {
      const node = { id: "config", type, data: { providerId: "chosen", model: "gpt-image-2", size: "3840x2160", quality: "4K" } };
      const app = harness(provider(), node);
      assert.equal(app.syncNodeFieldControl(control(node, "model", `chosen::${model}`)), true);
      assert.equal(node.data.model, model);
      assert.equal(node.data.providerId, "chosen");
      assert.equal(node.data.quality, "高清画质");
      assert.equal(node.data.sizeRatio, "16:9");
      assert.equal(node.data.sizeTier, "4K");
      assert.equal(node.data.size, "3840x2160");

      app.syncNodeFieldControl(control(node, "sizeRatio", "9:16"));
      assert.equal(node.data.size, "2160x3840");
      assert.equal(node.data.sizeTier, "4K");
      app.syncNodeFieldControl(control(node, "sizeTier", "1K"));
      assert.equal(node.data.size, sizes.getPreset("9:16", "1K").size);
      assert.equal(node.data.sizeRatio, "9:16");
      assert.equal(sizes.validateSize(node.data.size).valid, true);
    }
  }
});
