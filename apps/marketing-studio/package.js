"use strict";
const fs = require("node:fs");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const root = path.resolve(__dirname, "../..");
const destination = path.join(root, "outputs/marketing-studio-portable");
for (const local of [".huobao-settings.json", "apps/marketing-studio/settings.json", "apps/marketing-studio/.app-profile", "apps/marketing-studio/output"]) {
  if (fs.existsSync(path.join(destination, local))) throw new Error("目标文件包中存在本机数据，请选择干净的交付目录；不会覆盖或打包本机数据。");
}
const files = ["启动营销物料工作室.vbs", "apps/marketing-studio/server.js", "apps/marketing-studio/start.cmd", "apps/marketing-studio/README.md", ...["index.html","app.js","styles.css","icon.svg"].map((f) => `apps/marketing-studio/public/${f}`), "public/image-templates.js", "public/gpt-image-2-sizes.js", "public/gpt-image-models.js", "public/seedream-tools.js", "server/image-routing.js", "server/upstream-http.js"];
for (const file of files) {
  const target = path.join(destination, file);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(root, file), target);
}
fs.writeFileSync(path.join(destination,"使用说明.txt"), "6mang 营销物料工作室\r\n\r\n双击 6mang-BrandStudio.exe（Windows）或 启动营销物料工作室.vbs。\r\n保留整个文件夹，不能单独移动 EXE。\r\n需要已有 Node.js 22.13+ 和 Edge/Chrome；不需要先启动画布。\r\n首次使用在右上角接口设置填写自己的渠道与 Key。\r\n本文件包不包含任何用户 Key、历史或浏览器资料。\r\n详细说明见 apps/marketing-studio/README.md。\r\n", "utf8");
console.log(destination);
if (process.argv.includes("--exe")) {
  if (process.platform !== "win32") throw new Error("Windows is required to compile the desktop launcher.");
  const compiler = path.join(process.env.WINDIR, "Microsoft.NET/Framework64/v4.0.30319/csc.exe");
  const output = path.join(destination, "6mang-BrandStudio.exe");
  const result = spawnSync(compiler, ["/nologo", "/codepage:65001", "/target:winexe", "/reference:System.Windows.Forms.dll", `/out:${output}`, path.join(__dirname,"Launcher.cs")], { stdio: "inherit", windowsHide: true });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error("Launcher compilation failed.");
  fs.copyFileSync(output, path.join(root,"6mang-BrandStudio.exe"));
  console.log(output);
}
