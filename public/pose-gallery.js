(function () {
  "use strict";
  const SOURCE = "https://ai-pose-gallery.pages.dev/";
  const PROMPT = "以姿态参考图为动作与构图依据，保持身体朝向、四肢位置、重心和拍摄角度。将灰色人偶替换为下文描述的人物，不保留人偶材质。人物身份、服装和环境按补充要求呈现；若另接人物参考图，用其确定外貌与服装。\n\n人物、服装、场景与风格：";
  let active = null;

  // Only explicitly selected source images are fetched. Never mirror the gallery.
  function originalUrl(value) {
    const url = new URL(String(value).trim());
    if (url.origin !== new URL(SOURCE).origin || url.username || url.password) throw new Error("请粘贴姿态库中的图片链接");
    if (/^\/thumbs\/[\w-]+\.jpg$/i.test(url.pathname)) url.pathname = url.pathname.replace("/thumbs/", "/img/").replace(/\.jpg$/i, ".png");
    if (!/^\/img\/[\w-]+\.png$/i.test(url.pathname)) throw new Error("请在姿态大图的下载按钮上复制链接，或下载后添加文件");
    url.search = "";
    url.hash = "";
    return url.href;
  }

  function open(host) {
    if (active) { active.focus(); return; }
    const projectId = host.snapshot().projectId;
    const dialog = document.createElement("dialog");
    dialog.className = "pose-gallery-dialog";
    dialog.setAttribute("aria-label", "姿态参考库");
    active = dialog;
    let busy = false, closed = false;
    const picked = [];
    const requests = new AbortController();
    dialog.innerHTML = `
      <header><div><h2>姿态参考</h2><p>浏览原站，挑选动作，再把参考带回画布。</p></div><button class="pose-close" type="button" aria-label="关闭姿态参考库" autofocus>×</button></header>
      <div class="pose-layout">
        <section class="pose-browser" aria-label="原站姿态库">
          <div class="pose-browser-bar">POSE-DB-01 · 原站在线浏览<a href="${SOURCE}" target="_blank" rel="noopener noreferrer">在新窗口打开 ↗</a></div>
          <iframe title="POSE-DB-01 姿态库原站" src="${SOURCE}" sandbox="allow-scripts allow-same-origin allow-downloads allow-popups allow-popups-to-escape-sandbox" referrerpolicy="no-referrer"></iframe>
        </section>
        <aside class="pose-sidebar">
          <h3>把姿态用到画布</h3>
          <p>原站提供日文分类和正面、俯视、仰视、侧面、斜面切换。点击卡片查看大图。</p>
          <div class="pose-drop" tabindex="0" role="group" aria-label="拖入姿态图片或本地文件">
            <strong>把姿态图拖到这里</strong><p>也可下载原图后，从电脑添加。</p>
            <button class="pose-files-button" type="button">添加下载的姿态图</button>
            <input class="pose-files" type="file" accept="image/png,image/jpeg,image/webp" multiple hidden>
          </div>
          <label for="pose-source-url">或粘贴原图链接</label>
          <div class="pose-link-row"><input id="pose-source-url" type="url" placeholder="右键原站下载按钮 → 复制链接"><button class="pose-read" type="button">读取</button></div>
          <div class="pose-picked" aria-label="已选姿态"></div>
          <label class="pose-workflow-label"><input class="pose-workflow" type="checkbox" checked>同时创建图片生成工作流</label>
          <p>每张姿态单独连接一组提示词与图片生成节点。可再连接人物图，补充外貌与服装。</p>
          <label for="pose-prompt">画面要求</label><textarea id="pose-prompt" rows="7"></textarea>
          <p>添加仅创建节点；点击画布里的「生成图片」才调用已配置的图片渠道。</p>
          <p>来源：<a href="${SOURCE}" target="_blank" rel="noopener noreferrer">POSE-DB-01</a>。原站允许免费创作参考与商用作品制作，禁止图片本身的转载、再分发与转售。选中的图片仅存入当前浏览器素材库。</p>
        </aside>
      </div>
      <footer><output aria-live="polite">选择姿态后添加到当前项目。原站无法显示时，可在新窗口打开。</output><button class="pose-add" type="button" disabled>添加到画布</button></footer>`;
    document.body.append(dialog);
    const $ = (selector) => dialog.querySelector(selector);
    $("#pose-prompt").value = PROMPT;
    const status = (message, error = false) => { $("output").textContent = message; $("output").classList.toggle("error", error); };
    const assertActive = () => { if (closed) throw new Error("操作已取消"); host.assertProject(projectId); };
    function controls() {
      dialog.querySelectorAll(".pose-sidebar button, .pose-sidebar input, .pose-sidebar textarea").forEach((el) => { el.disabled = busy; });
      $("#pose-prompt").disabled = busy || !$(".pose-workflow").checked;
      $(".pose-add").disabled = busy || !picked.length;
      $(".pose-add").textContent = busy ? "正在处理…" : picked.length ? `添加 ${picked.length} 张姿态到画布` : "添加到画布";
    }
    function renderPicked() {
      $(".pose-picked").replaceChildren();
      picked.forEach((item, index) => {
        const figure = document.createElement("figure");
        const img = new Image(); img.src = item.preview; img.alt = item.name;
        const caption = document.createElement("figcaption"); caption.textContent = item.name; caption.title = item.name;
        const remove = document.createElement("button"); remove.type = "button"; remove.textContent = "×"; remove.setAttribute("aria-label", `移除 ${item.name}`);
        remove.onclick = () => { if (busy) return; URL.revokeObjectURL(item.preview); picked.splice(index, 1); renderPicked(); };
        figure.append(img, caption, remove); $(".pose-picked").append(figure);
      });
      controls();
    }
    async function stage(blob, name, source = "") {
      assertActive();
      if (picked.length >= 12) throw new Error("每次最多添加 12 张姿态，请先添加到画布");
      if (!/^(image\/(png|jpeg|webp))$/.test(blob.type) || !blob.size || blob.size > 20 * 1024 * 1024) throw new Error("请选择不超过 20 MB 的 PNG、JPG 或 WebP 图片");
      const preview = URL.createObjectURL(blob);
      try {
        const image = new Image(); image.src = preview; await image.decode(); assertActive();
        picked.push({ blob, name, source, preview, width: image.naturalWidth, height: image.naturalHeight });
      } catch (error) { URL.revokeObjectURL(preview); throw error; }
    }
    async function run(action) {
      if (busy || closed) return;
      busy = true; controls();
      try { await action(); if (!closed) status(`已选 ${picked.length} 张姿态，添加后可继续连接人物参考图。`); }
      catch (error) { if (!closed) status(error.message || "图片读取失败，可下载后添加文件", true); }
      finally { busy = false; if (!closed) renderPicked(); }
    }
    async function readLink(value) {
      const source = originalUrl(value);
      if (picked.some((item) => item.source === source)) throw new Error("这张姿态已在选择列表中");
      status("正在读取选中的原尺寸姿态图…");
      const response = await fetch(source, { signal: AbortSignal.any([requests.signal, AbortSignal.timeout(30000)]), credentials: "omit", referrerPolicy: "no-referrer" });
      if (!response.ok) throw new Error("原图读取失败，请下载后添加文件");
      await stage(await response.blob(), new URL(source).pathname.split("/").pop(), source);
    }
    $(".pose-read").onclick = () => run(() => readLink($("#pose-source-url").value));
    $("#pose-source-url").onkeydown = (event) => { if (event.key === "Enter") { event.preventDefault(); $(".pose-read").click(); } };
    $(".pose-files-button").onclick = () => $(".pose-files").click();
    const addFiles = (files) => run(async () => { for (const file of files) await stage(file, file.name); });
    $(".pose-files").onchange = () => { const files = [...$(".pose-files").files]; $(".pose-files").value = ""; void addFiles(files); };
    const drop = $(".pose-drop");
    drop.ondragover = (event) => { event.preventDefault(); if (!busy) drop.classList.add("dragover"); };
    drop.ondragleave = () => drop.classList.remove("dragover");
    drop.ondrop = (event) => {
      event.preventDefault(); drop.classList.remove("dragover");
      if (event.dataTransfer.files.length) void addFiles([...event.dataTransfer.files]);
      else {
        const link = (event.dataTransfer.getData("text/uri-list") || event.dataTransfer.getData("text/plain")).split(/\r?\n/).find((line) => line.trim() && !line.startsWith("#"));
        void run(() => readLink(link || ""));
      }
    };
    $(".pose-workflow").onchange = controls;
    $(".pose-add").onclick = () => run(async () => {
      assertActive();
      const stored = [];
      let committed = false;
      try {
        const recipe = { nodes: [], edges: [], groups: [] };
        for (let index = 0; index < picked.length; index++) {
          const item = picked[index];
          const url = await host.persist(item.blob); stored.push(url); assertActive();
          const id = `pose-${index}`, y = index * 620;
          recipe.nodes.push({ id, type: "image", position: { x: 0, y }, data: { label: `姿态 · ${item.name}`, url, ratio: `${item.width}:${item.height}`, poseReference: { source: item.source || SOURCE, filename: item.name } } });
          if ($(".pose-workflow").checked) {
            recipe.nodes.push({ id: `${id}-prompt`, type: "text", position: { x: 350, y }, data: { label: "姿态创作要求", content: $("#pose-prompt").value } });
            recipe.nodes.push({ id: `${id}-config`, type: "imageConfig", position: { x: 710, y }, data: { label: "姿态参考生图" } });
            recipe.edges.push({ source: id, target: `${id}-config`, type: "default", data: {} }, { source: `${id}-prompt`, target: `${id}-config`, type: "default", data: {} });
            recipe.groups.push({ label: `姿态创作 · ${item.name}`, nodeIds: [id, `${id}-prompt`, `${id}-config`] });
          }
        }
        assertActive(); host.commit(recipe, projectId); committed = true; dialog.close();
      } finally { if (!committed && stored.length) await host.discard(stored); }
    });
    $(".pose-close").onclick = () => dialog.close();
    // Keep Delete, undo, paste and other canvas shortcuts inside this modal.
    dialog.addEventListener("keydown", (event) => event.stopPropagation());
    dialog.addEventListener("paste", (event) => event.stopPropagation());
    dialog.addEventListener("copy", (event) => event.stopPropagation());
    dialog.addEventListener("cut", (event) => event.stopPropagation());
    dialog.addEventListener("dragenter", (event) => { event.preventDefault(); event.stopPropagation(); });
    dialog.addEventListener("dragleave", (event) => event.stopPropagation());
    dialog.addEventListener("dragover", (event) => { event.preventDefault(); event.stopPropagation(); });
    dialog.addEventListener("drop", (event) => { event.preventDefault(); event.stopPropagation(); });
    dialog.addEventListener("close", () => {
      closed = true; requests.abort();
      picked.forEach((item) => URL.revokeObjectURL(item.preview));
      active = null; dialog.remove();
    }, { once: true });
    dialog.showModal();
  }
  window.PoseGallery = { open, originalUrl };
})();
