# 6mang：给用户电脑上的 Codex

本版发布分支为 `codex/local-comfyui`。先读 `README.md`、`docs/CODEX-DEPLOY.md`，再处理安装、更新和使用问题。用户选了这个版本时，后续更新继续跟踪本分支，不自动切回 `master`。

- Node.js 需支持内置 `node:sqlite`，实际运行 SQLite 探测。项目无需 `npm install`、无需构建；运行 `quick-start.cmd` / `.command` / `.sh`，默认 `http://127.0.0.1:8787`。
- 默认本地单用户：无需登录、注册或管理员密码，不扣画布积分。上游云端模型仍由用户自己的账号计费。`HUOBAO_LOCAL_MODE=false` 只保留旧账户/积分后端接口，本分支不提供旧登录界面；不能把它作为本版画布的正常启动配置。
- 「图像放大」使用已配置且模型池含 `gemini-nano-banana-3-token` 的图片渠道，默认 8K，按原图匹配支持的画幅。用户点击生成才提交原图到云端并使用上游额度。
- 普通生图保持用户自己的默认图片渠道。更新须兼容旧 `imageUpscale` 节点、已有结果及已提交任务，保留已保存的本地配置。
- 前端是 `public/`，根目录历史 `index.html` 不是当前入口。复用现有节点、连线、IndexedDB、历史和 provider 边界。创作案例使用方法见 `docs/canvas-cases.md`，创建案例不应自动调用付费生成。
- 保护 `.env`、`.huobao-settings.json`、`data/`、`output/`、浏览器 localStorage/IndexedDB；项目 JSON 不是完整素材备份。更新保持原浏览器地址，不清站点数据，不执行强制 reset/clean。
- 密钥只在用户本机输入，不要求粘贴到聊天，不输出完整配置或凭据。发布不包含运行数据、模型、日志、浏览器资料和本地成本/账单草案。
- 代码改动按范围运行 `npm test`、`npm run test:canvas`。放大流程可用 `node scripts/check-upscale-live.js` 做模拟渠道的浏览器验收。
