// 运行实际画布的隔离浏览器验收。所有请求只使用测试页面的模拟渠道。
// node scripts/check-upscale-live.js
async function checkBananaUpscale() {
  const checks = {}, requests = [];
  const oldImageGroup = backendConfig.providers.image;
  const originalApiFetch = apiFetch;
  const originalFetch = window.fetch;
  const token = window.NanoBanana3.TOKEN_MODEL;
  const channel = {
    configured: true, baseUrl: "https://147ai.com/v1", defaultModel: token,
    models: [{ id: token, label: "Nano Banana 3 Token" }],
  };
  backendConfig.providers.image = {
    default: "ordinary",
    items: {
      ordinary: { configured: true, defaultModel: "unrelated", models: [{ id: "unrelated" }] },
      legacy: { adapter: "comfyui", configured: true, models: [{ id: "RealESRGAN", capabilities: ["upscale"] }] },
      banana: channel,
    },
  };
  const sample = (width, height) => {
    const canvas = document.createElement("canvas");
    canvas.width = width;
    canvas.height = height;
    canvas.getContext("2d").fillRect(0, 0, width / 2, height);
    return canvas.toDataURL("image/png");
  };
  const source = sample(96, 64);
  const result = sample(300, 200);
  const fileUrl = "/api/history/file?folder=fixture&name=upscale.png";
  const jobs = new Map();
  let failNext = false;
  try {
    window.fetch = (url, ...args) => originalFetch.call(window, url === fileUrl ? result : url, ...args);
    apiFetch = async (route, options) => {
      if (route === "/api/images/upscale" && options.method === "POST") {
        const body = JSON.parse(options.body);
        requests.push(body);
        const job = { id: body.requestId, providerId: "banana", model: token, stage: "running", status: "running" };
        jobs.set(job.id, job);
        return { job };
      }
      const match = /^\/api\/images\/upscale\/jobs\/([^/?]+)(\/result)?(?:\?|$)/.exec(route);
      const job = match && jobs.get(match[1]);
      if (!job || options.method !== "GET") throw new Error("意外的放大请求 " + route);
      if (failNext) return { job: { ...job, status: "failed", error: "模拟上游失败" } };
      if (!match[2]) return { job: { ...job, status: "done", stage: "done" } };
      return { data: [{ url: fileUrl }], history: { ok: true, historyId: "archive-" + job.id, fileUrl }, imageConfig: window.NanoBanana3.resolveImageConfig(requests.at(-1).size) };
    };
    state.nodes = [];
    state.edges = [];
    state.groups = [];
    setSelectedNodes([]);
    document.querySelector('[data-action="add-image-upscale"]').click();
    const empty = state.nodes.find(node => node.type === "imageUpscale");
    const emptyButton = empty && document.querySelector('[data-id="' + empty.id + '"] [data-node-action="generate-upscale"]');
    checks.upscaleMenuAddsBananaNode = empty?.data.model === token && empty.data.upscaleTier === "8K" && emptyButton?.disabled === true;
    state.nodes = [];
    const inputUrl = await persistImageSource(source);
    const input = addNode("image", { x: 0, y: 0 }, { url: inputUrl });
    const inputCard = () => document.querySelector('[data-id="' + input + '"]');
    for (const target of ["card", "preview"]) {
      (target === "card" ? inputCard() : inputCard().querySelector("img.generated-image"))
        .dispatchEvent(new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX: 200, clientY: 200 }));
      const action = contextMenu.querySelector('[data-context-action="upscale-image"]');
      checks["upscaleContextMenu_" + target] = !contextMenu.hidden && !!action;
      if (target === "preview") action.click();
    }
    const config = state.nodes.find(node => node.type === "imageUpscale").id;
    checks.upscaleContextMenuConnectsOnly = state.edges.some(edge => edge.source === input && edge.target === config)
      && requests.length === 0;
    Object.assign(getNode(config).data, { providerId: "legacy", model: "RealESRGAN", scale: 4 });
    delete getNode(config).data.upscaleTier;
    showEditor();
    const node = () => getNode(config).data;
    const card = () => document.querySelector('[data-id="' + config + '"]');
    const button = () => card().querySelector('[data-node-action="generate-upscale"]');
    const imageOutput = () => findOutputImageNode(config);
    const run = async () => {
      if (!button() || button().disabled) throw new Error("放大按钮不可用 " + card().textContent);
      button().click();
      for (let tick = 0; tick < 500; tick++) {
        if (!activeImageUpscaleRuns.has(upscaleRunKey(config))) return;
        await new Promise(resolve => setTimeout(resolve, 20));
      }
      throw new Error("等待放大结果超时");
    };
    checks.upscaleMigratesWithoutSubmission = requests.length === 0 && node().providerId === "banana"
      && node().model === token && backendConfig.providers.image.default === "ordinary";
    checks.upscaleDefaultsTo8K = node().upscaleTier === "8K" && card().textContent.includes("8K");
    await run();
    const first = imageOutput();
    const dimensions = await probeImageDimensions(first.data.url);
    const request = requests[0];
    checks.upscaleSendsOneOriginalAt8K = requests.length === 1 && request?.model === token && request.providerId === "banana"
      && request.image === source && request.size === "9984x6656" && !!request.requestId && request.projectId === getActiveProject().id;
    checks.upscaleUsesActualResult = node().lastTargetWidth === 300 && node().lastTargetHeight === 200
      && dimensions.width === 300 && dimensions.height === 200;
    checks.upscalePreservesInputAndEdges = first.data.url.startsWith("idb-image:") && getNode(input).data.url === inputUrl
      && state.nodes.length === 3 && state.edges.some(edge => edge.source === config && edge.target === first.id);
    const previous = first.data.url;
    failNext = true;
    await run();
    checks.upscaleFailedRerunPreservesResult = imageOutput().data.url === previous && node().upscaleStatus === "error"
      && imageOutput().data.error.includes("模拟上游失败");
    failNext = false;
    const tier = card().querySelector('select[data-field="upscaleTier"]');
    tier.value = "4K";
    tier.dispatchEvent(new Event("change", { bubbles: true }));
    await run();
    checks.upscaleRetryUsesChosenTier = requests.length === 3 && requests[2].size === "4992x3328"
      && node().upscaleStatus === "done" && imageOutput().id === first.id && !imageOutput().data.error;
    const projectId = getActiveProject().id;
    showProjectHome();
    const stored = localStorage.getItem(projectStorageKey);
    checks.upscaleSavedAsAssetReferences = !/data:image\/|;base64,|"b64_json"/i.test(stored)
      && stored.includes(inputUrl) && stored.includes(imageOutput().data.url);
    openProject(projectId);
    const restored = await probeImageDimensions(imageOutput().data.url);
    checks.upscaleResultSurvivesReopen = requests.length === 3 && node().upscaleTier === "4K" && restored.width === 300;
    checks.upscaleCloudHistoryUsesArchiveId = getActiveProject().history.some(entry => entry.id === "archive-" + request.requestId);
    delete backendConfig.providers.image.items.banana;
    render();
    checks.upscaleMissingBananaBlocksGeneration = button().disabled && card().textContent.includes(token)
      && requests.length === 3 && getNode(input).data.url === inputUrl;
    return checks;
  } finally {
    apiFetch = originalApiFetch;
    window.fetch = originalFetch;
    backendConfig.providers.image = oldImageGroup;
  }
}

module.exports = { checkBananaUpscale };
if (require.main === module) {
  const { checkCanvas } = require("./check-canvas-performance");
  checkCanvas({ additionalCheck: checkBananaUpscale }).then(result => {
    if (!result) throw new Error("需要 Chrome 或 Edge 运行画布验收");
    const checks = Object.entries(result.checks).filter(([name]) => name.startsWith("upscale"));
    for (const [name, passed] of checks) {
      console.log(name, passed ? "OK" : "FAILED");
      if (!passed) process.exitCode = 1;
    }
  }).catch(error => { console.error(error); process.exitCode = 1; });
}
