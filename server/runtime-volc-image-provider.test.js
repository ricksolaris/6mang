const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");

test("fresh and legacy runtime settings preserve the image provider model groups", () => {
  const source = fs.readFileSync(path.join(__dirname, "server.js"), "utf8");
  const settingsPath = "test-settings.json";
  let settingsReads = 0;
  const context = vm.createContext({
    gptImageModels: require("../public/gpt-image-models"),
    runtimeSettingsPath: settingsPath,
    fs: {
      readFileSync(filePath, encoding) {
        assert.equal(filePath, settingsPath);
        assert.equal(encoding, "utf8");
        settingsReads += 1;
        throw Object.assign(new Error("No saved settings in a fresh checkout"), { code: "ENOENT" });
      },
    },
  });
  // Run the production default initialization without opening a database, starting
  // a server, or reading the developer's private provider configuration.
  for (const [start, end] of [
    ["const KIND_LABELS =", "const API_KEY_KEEP_SENTINEL ="],
    ["function cloneDefaultProviders()", "function normalizeProviders("],
  ]) {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    assert.ok(from >= 0 && to > from, `production settings range: ${start}`);
    vm.runInContext(source.slice(from, to), context);
  }
  const settings = context.loadRuntimeSettings();
  assert.equal(settingsReads, 1);
  const imageProviders = settings.providers.image.items;
  const modelId = "doubao-seedream-5-0-pro-260628";

  assert.equal(imageProviders.default.models.some((model) => model.id === modelId), false);
  assert.equal(imageProviders.volc.models.some((model) => model.id === modelId), true);
  assert.equal(imageProviders.volc.defaultModel, "doubao-seedream-5-5-261028");
  assert.equal(imageProviders.volc.models.some((model) => model.id === "doubao-seedream-5-5-261028"), true);
  assert.equal(settings.providers.image.default, "default");
  assert.equal(imageProviders["banana-3-token"].defaultModel, "gemini-nano-banana-3-token");
  assert.equal(imageProviders["banana-3-token"].autoAddNanoBanana3, false);
  assert.equal(Object.values(imageProviders).some((item) => item.adapter === "comfyui"), false);
  assert.equal(imageProviders.default.baseUrl, "https://147ai.com/v1");
  assert.equal(imageProviders.default.defaultModel, "gpt-image-2.5-flare");
  assert.deepEqual(Array.from(imageProviders.default.models, (model) => model.id), [
    "gpt-image-2.5-flare",
    "gpt-image-2.5-sunburst",
    "gpt-image-2.6-flare",
    "gpt-image-2.6-sunburst",
  ]);
  const tokenId = "gemini-nano-banana-3-token";
  for (const legacyModel of ["gemini-3-pro-image-preview", tokenId]) {
    const migrated = context.migrateLegacySettings({
      services: { imageBanana: { baseUrl: "https://147ai.com/v1", apiKey: "test-legacy-key", model: legacyModel } },
    });
    const { banana, "banana-3-token": token } = migrated.image.items;
    assert.equal(banana.defaultModel, legacyModel);
    assert.equal(banana.models.some(({ id }) => id === tokenId), legacyModel === tokenId);
    assert.equal(banana.models.some(({ id }) => id === "gemini-nano-banana-3"), false);
    assert.equal(banana.apiKey, "test-legacy-key");
    assert.equal(token.apiKey, "");
  }
});
