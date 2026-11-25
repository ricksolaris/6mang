const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

test("default image provider prefers Seedream 5.5 and keeps the 5.0 Pro workflow", () => {
  const serverSource = fs.readFileSync(path.join(__dirname, "server.js"), "utf8");

  assert.match(serverSource, /defaultModel: "doubao-seedream-5-5-261028"/);
  assert.match(
    serverSource,
    /\{ id: "doubao-seedream-5-5-261028", label: "豆包 Seedream 5\.5（火山引擎）" \}/,
  );
  assert.match(
    serverSource,
    /\{ id: "doubao-seedream-5-0-pro-260628", label: "豆包 Seedream 5\.0 Pro（火山引擎）" \}/,
  );
});
