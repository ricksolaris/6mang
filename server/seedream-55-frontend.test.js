const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");

const source = fs.readFileSync(require.resolve("../public/app.js"), "utf8");
const MODEL = "doubao-seedream-5-5-261028";

function harness() {
  const node = { id: "config", type: "imageConfig", data: { providerId: "volc", model: MODEL, size: "1792x1344", outputFormat: "png" } };
  const context = vm.createContext({
    window: {
      SeedreamTools: require("../public/seedream-tools"),
      GptImageModels: require("../public/gpt-image-models"),
      GptImage2Sizes: require("../public/gpt-image-2-sizes"),
    },
    getNode: () => node,
    getDefaultModel: () => MODEL,
    normalizeModelValue: (_kind, value) => String(value || ""),
    getImageReferenceSlots: () => [],
    renderKlingDynamicParams: () => "",
    getKlingRequestParams: () => null,
    modelOptionsForNode: () => `<option value="${MODEL}">Seedream 5.5</option>`,
    renderImageGenerationInputs: () => "",
    escapeHtml: (value) => String(value),
    isMjImageModel: () => false,
    saveState: () => {}, render: () => {},
  });
  const start = source.indexOf("const seedreamImageSizes =");
  const end = source.indexOf("// 3D 取景比例选项", start);
  vm.runInContext(source.slice(start, end), context);
  for (const name of ["optionPairs", "normalizeImageSize", "buildImageGenerationBody", "renderNodeBody", "syncNodeFieldControl"]) {
    const from = new RegExp(`^function ${name}\\(`, "m").exec(source).index;
    const next = /\n(?:(?:async )?function |(?:const|let|class) )/.exec(source.slice(from));
    vm.runInContext(source.slice(from, next ? from + next.index : source.length), context);
  }
  return { node, app: context, set(field, value) {
    return context.syncNodeFieldControl({ dataset: { field }, value, type: "select-one", tagName: "SELECT", closest: () => ({ dataset: { id: node.id } }) });
  } };
}

test("Seedream 5.5 JPEG and transparent-background choices survive control events and reach the JSON request", () => {
  const h = harness();
  h.set("outputFormat", "jpeg");
  assert.equal(h.node.data.outputFormat, "jpeg");
  let body = h.app.buildImageGenerationBody(h.node, "a product", ["source"]);
  assert.equal(body.model, MODEL);
  assert.equal(body.size, "1792x1344");
  assert.equal(body.output_format, "jpeg");
  assert.equal(body.background, "auto");
  h.set("background", "transparent");
  assert.equal(h.node.data.outputFormat, "png");
  body = h.app.buildImageGenerationBody(h.node, "a sticker", []);
  assert.equal(body.output_format, "png");
  assert.equal(body.background, "transparent");
  assert.equal(Object.hasOwn(body, "optimize_prompt_options"), false);
  assert.equal(Object.hasOwn(body, "sequential_image_generation"), false);
  const markup = h.app.renderNodeBody(h.node);
  assert.match(markup, /data-field="background"/);
  assert.match(markup, /data-field="outputFormat" disabled/);
  assert.match(markup, /1792×1344 · 1\.5K/);
  assert.doesNotMatch(markup, /data-field="promptOptimization"/);
});
