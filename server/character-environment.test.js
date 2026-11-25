const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const source = fs.readFileSync(require.resolve("../public/app.js"), "utf8");

function harness({ environment = "", urls = ["character", "environment"] } = {}) {
  const config = { id: "config", type: "characterEnvironmentConfig", position: { x: 0, y: 0 },
    data: { environment, model: "nanobanana-pro", providerId: "chosen", size: "1536x1024" } };
  const refs = urls.map((url) => ({ node: { data: { url } } }));
  const requests = [], messages = [], nodes = new Map([[config.id, config]]);
  const app = vm.createContext({
    getNode: (id) => nodes.get(id), getImageReferenceSlots: () => refs,
    normalizeModelValue: (_, model) => model, getDefaultModel: () => "default",
    assertImageConfigSize: () => config.data.size,
    resolveImageForApi: async (url) => `resolved:${url}`,
    findOutputImageNode: () => nodes.get("result"),
    addNode: (type, position, data) => { nodes.set("result", { id: "result", type, position, data }); return "result"; },
    addEdge() {}, updateNode: (id, data) => Object.assign(nodes.get(id).data, data),
    hasApiKey: () => true, showProcessing() {}, hideProcessing() {},
    isMjImageModel: () => false,
    requestImageGeneration: async (requestConfig, prompt, images) => {
      requests.push({ config: requestConfig, prompt, images: Array.from(images) });
      return "idb-image:result";
    },
    showToast: (message) => messages.push(message), generateGradient: () => "",
    friendlyImageError: (message) => message, processing: {}, recordProjectHistory() {},
    modelOptionsForNode: () => "", renderImageSizeControl: () => "", renderImageGenerationInputs: () => "",
    escapeHtml: (value) => String(value),
  });
  for (const name of ["characterEnvironmentInputs", "characterEnvironmentPrompt", "generateCharacterNode",
    "generateCharacterEnvironment", "refreshCharacterNodeActionState", "resolveImageReferenceSlots", "renderNodeBody"]) {
    const declaration = new RegExp(`^(?:async )?function ${name}\\(`, "m").exec(source);
    assert.ok(declaration, name);
    const from = declaration.index;
    const next = /\n(?:(?:async )?function |(?:const|let|class) |document\.)/.exec(source.slice(from));
    vm.runInContext(source.slice(from, next ? from + next.index : source.length), app);
  }
  return { app, config, refs, requests, messages, nodes, run: () => app.generateCharacterEnvironment(config.id) };
}

test("角色和环境两张参考图可在环境描述为空时生成，保留图片顺序及渠道", async () => {
  const h = harness();
  assert.doesNotMatch(h.app.renderNodeBody(h.config), /data-node-action="generate-character-environment" disabled/);
  await h.run();
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.requests[0].images, ["resolved:character", "resolved:environment"]);
  assert.match(h.requests[0].prompt, /环境：以图片2中的环境为准/);
  assert.equal(h.requests[0].config.data.providerId, "chosen");
  assert.equal(h.requests[0].config.data.model, "nanobanana-pro");
  assert.equal(h.nodes.get("result").data.url, "idb-image:result");
  assert.equal(h.nodes.get("result").data.loading, false);
});

test("只有角色图时仍可通过文字描述生成环境", async () => {
  const h = harness({ urls: ["character"], environment: "雨夜街道" });
  await h.run();
  assert.equal(h.requests.length, 1);
  assert.deepEqual(h.requests[0].images, ["resolved:character"]);
  assert.match(h.requests[0].prompt, /环境：雨夜街道/);
});

test("环境参考图和补充描述同时存在时保留两者", async () => {
  const h = harness({ environment: "保留森林水面，改成夕阳" });
  await h.run();
  assert.match(h.requests[0].prompt, /环境：保留森林水面，改成夕阳/);
  assert.match(h.requests[0].prompt, /图片2是环境参考/);
  assert.equal(h.requests[0].images.length, 2);
});

test("缺少环境依据时禁用按钮、显示原因，直接调用也不创建结果或请求", async () => {
  const h = harness({ urls: ["character"], environment: "  " });
  const html = h.app.renderNodeBody(h.config);
  assert.match(html, /data-node-action="generate-character-environment" disabled/);
  assert.match(html, /请连接第2张环境参考图，或填写环境描述/);
  await h.run();
  assert.equal(h.requests.length, 0);
  assert.equal(h.nodes.has("result"), false);
  assert.match(h.messages[0], /环境参考图，或填写环境描述/);
});

test("角色图或环境图未就绪时不把连线当作可用图片", async () => {
  for (const url of [undefined, false, true, ""]) {
    const h = harness({ urls: [url, "environment"] });
    await h.run();
    assert.equal(h.requests.length, 0);
    assert.match(h.messages[0], /角色参考图/);
  }
  const h = harness();
  h.refs[1].node.data.loading = true;
  assert.equal(h.app.characterEnvironmentInputs(h.config).ready, false);
});

test("输入和清空环境描述时即时更新按钮及缺失原因", () => {
  const h = harness({ urls: ["character"] });
  const button = {}, hint = {};
  const nodeEl = { querySelector: (selector) => selector.includes("data-node-action") ? button : hint };
  h.app.refreshCharacterNodeActionState(nodeEl, h.config);
  assert.equal(button.disabled, true);
  assert.match(hint.textContent, /环境参考图，或填写环境描述/);
  h.config.data.environment = "森林";
  h.app.refreshCharacterNodeActionState(nodeEl, h.config);
  assert.equal(button.disabled, false);
  assert.equal(hint.className, "node-tip");
  h.config.data.environment = "";
  h.app.refreshCharacterNodeActionState(nodeEl, h.config);
  assert.equal(button.disabled, true);
});
