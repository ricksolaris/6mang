(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.NanoBanana3 = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  // 147 的按量计费版，走 Gemini 原生 generateContent，可指定 1K/2K/4K/8K。
  const TOKEN_MODEL = "gemini-nano-banana-3-token";
  const TIERS = ["1K", "2K", "4K", "8K"];

  // 官方文档 Nano Banana 3 尺寸表：比例 → [1K, 2K, 4K, 8K]。
  const SIZE_TABLE = {
    "1:1": ["1024x1024", "2048x2048", "4096x4096", "8192x8192"],
    "16:9": ["1344x756", "2720x1530", "5440x3060", "10880x6120"],
    "9:16": ["756x1344", "1530x2720", "3060x5440", "6120x10880"],
    "4:3": ["1152x864", "2336x1752", "4672x3504", "9344x7008"],
    "3:4": ["864x1152", "1752x2336", "3504x4672", "7008x9344"],
    "3:2": ["1248x832", "2496x1664", "4992x3328", "9984x6656"],
    "2:3": ["832x1248", "1664x2496", "3328x4992", "6656x9984"],
    "21:9": ["1493x640", "3061x1312", "6122x2624", "12244x5248"],
    "4:5": ["895x1120", "1817x2272", "3634x4544", "7268x9088"],
    "5:4": ["1120x895", "2272x1817", "4544x3634", "9088x7268"],
    "1:4": ["512x2048", "1024x4096", "2048x8192", "4096x16384"],
    "4:1": ["2048x512", "4096x1024", "8192x2048", "16384x4096"],
    "1:8": ["352x2816", "704x5632", "1408x11264", "2816x22528"],
    "8:1": ["2816x352", "5632x704", "11264x1408", "22528x2816"],
  };
  const DEFAULT_SIZE = SIZE_TABLE["1:1"][1];

  function isTokenModel(model) {
    return String(model || "").trim().toLowerCase() === TOKEN_MODEL;
  }

  // 下拉选项按档位分组：[size, "16:9 · 8K（10880×6120）"]。
  function imageSizeOptions() {
    const options = [];
    TIERS.forEach((tier, index) => {
      for (const [ratio, sizes] of Object.entries(SIZE_TABLE)) {
        options.push([sizes[index], `${ratio} · ${tier}（${sizes[index].replace("x", "×")}）`]);
      }
    });
    return options;
  }

  function parsePixels(size) {
    const match = String(size || "").match(/^(\d+)\s*[x×]\s*(\d+)$/i);
    return match ? { width: Number(match[1]), height: Number(match[2]) } : null;
  }

  function upscaleTarget(width, height, imageSize = "8K") {
    if (![width, height].every((edge) => Number.isSafeInteger(Number(edge)) && Number(edge) > 0)) {
      return { valid: false, error: "无法读取原图尺寸" };
    }
    const tier = TIERS.indexOf(imageSize);
    if (tier < 0) return { valid: false, error: "请选择有效的输出档位" };
    const { aspectRatio } = resolveImageConfig(`${width}x${height}`);
    const size = SIZE_TABLE[aspectRatio][tier];
    return { valid: true, ...parsePixels(size), aspectRatio, imageSize, size, error: "" };
  }

  // 任意尺寸 → 官方 aspectRatio + imageSize；表内尺寸精确命中，其他按比例和面积就近吸附。
  function resolveImageConfig(size) {
    for (const [aspectRatio, sizes] of Object.entries(SIZE_TABLE)) {
      const index = sizes.indexOf(String(size || ""));
      if (index >= 0) return { aspectRatio, imageSize: TIERS[index] };
    }
    const parsed = parsePixels(size) || parsePixels(DEFAULT_SIZE);
    const target = parsed.width / parsed.height;
    let aspectRatio = "1:1";
    let best = Infinity;
    for (const ratio of Object.keys(SIZE_TABLE)) {
      const [w, h] = ratio.split(":").map(Number);
      const distance = Math.abs(Math.log(w / h / target));
      if (distance < best) { best = distance; aspectRatio = ratio; }
    }
    // 取面积不低于所选尺寸的最小档位，避免悄悄降低分辨率。
    const pixels = parsed.width * parsed.height;
    const tierIndex = SIZE_TABLE[aspectRatio].findIndex((candidate) => {
      const p = parsePixels(candidate);
      return p.width * p.height >= pixels * 0.95;
    });
    return { aspectRatio, imageSize: TIERS[tierIndex >= 0 ? tierIndex : TIERS.length - 1] };
  }

  // 官方 generateContent 请求体；参考图是 { mimeType, data(base64) }。
  function buildRequest(prompt, images = [], size) {
    const parts = [{ text: String(prompt || "") }];
    for (const image of images) {
      if (image?.data) parts.push({ inlineData: { mimeType: image.mimeType || "image/png", data: image.data } });
    }
    return {
      contents: [{ role: "user", parts }],
      generationConfig: {
        responseModalities: ["TEXT", "IMAGE"],
        imageConfig: resolveImageConfig(size),
      },
    };
  }

  // 从 candidates[].content.parts[] 取第一张图，返回 data URL。
  function extractImage(response) {
    for (const candidate of response?.candidates || []) {
      for (const part of candidate?.content?.parts || []) {
        const inline = part?.inlineData || part?.inline_data;
        if (inline?.data) return `data:${inline.mimeType || inline.mime_type || "image/png"};base64,${inline.data}`;
      }
    }
    return "";
  }

  function describeFailure(response) {
    const reasons = [];
    if (response?.promptFeedback?.blockReason) reasons.push(`提示词被拦截：${response.promptFeedback.blockReason}`);
    for (const candidate of response?.candidates || []) {
      if (candidate?.finishReason && candidate.finishReason !== "STOP") reasons.push(`结束原因：${candidate.finishReason}`);
    }
    const text = (response?.candidates || [])
      .flatMap((candidate) => candidate?.content?.parts || [])
      .map((part) => part?.text || "")
      .join(" ")
      .trim();
    if (text) reasons.push(`上游说明：${text.length > 300 ? `${text.slice(0, 300)}…` : text}`);
    return ["Nano Banana 3 未返回图片", ...(reasons.length ? reasons : ["上游没有说明原因"])].join("；");
  }

  return {
    TOKEN_MODEL,
    TIERS,
    SIZE_TABLE,
    DEFAULT_SIZE,
    isTokenModel,
    imageSizeOptions,
    upscaleTarget,
    resolveImageConfig,
    buildRequest,
    extractImage,
    describeFailure,
  };
});
