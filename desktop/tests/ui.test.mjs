import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import ts from "typescript";

// 直接通过 TypeScript 编译器即时转译 src/utils.ts，零构建依赖运行单测
const utilsSrcPath = path.resolve(import.meta.dirname, "../src/utils.ts");
const src = fs.readFileSync(utilsSrcPath, "utf8");
const { outputText } = ts.transpileModule(src, {
  compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022 },
});
const mod = await import(
  `data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`
);

test("validateCabinName: 合法名称与非法/重名拦截", () => {
  assert.equal(mod.validateCabinName("chatfly-dev", []), null);
  assert.equal(mod.validateCabinName("qa_01", []), null);
  assert.equal(mod.validateCabinName("", []), null);
  assert.match(mod.validateCabinName("-bad", []), /字母或数字开头/);
  assert.match(mod.validateCabinName("has space", []), /仅支持字母/);
  assert.match(mod.validateCabinName("a".repeat(49), []), /最长 48/);
  assert.match(mod.validateCabinName("chatfly-dev", ["chatfly-dev"]), /已存在/);
});

test("formatBaseImageLabel: 缩短超长 OCI digest 避免撑破下拉框", () => {
  assert.equal(mod.formatBaseImageLabel("chatfly-e2e-gold"), "chatfly-e2e-gold");
  assert.equal(
    mod.formatBaseImageLabel("ghcr.io/cirruslabs/macos-sequoia-base:latest"),
    "macos-sequoia-base:latest"
  );
  assert.equal(
    mod.formatBaseImageLabel(
      "ghcr.io/cirruslabs/macos-sequoia-base@sha256:8386ef670c04b38e57bd0e97fe2cde6bc0598e1bcfba0212ecba1814e659a6b1"
    ),
    "macos-sequoia-base (8386ef67)"
  );
});

test("formatDiskUsage: 正确格式化磁盘占用与配额", () => {
  assert.equal(mod.formatDiskUsage("36.491", 50), "36.5 / 50 GB");
  assert.equal(mod.formatDiskUsage("36", 50), "36 / 50 GB");
  assert.equal(mod.formatDiskUsage("24.5", 0), "24.5 GB");
  assert.equal(mod.formatDiskUsage("", 50), "配额 50 GB");
  assert.equal(mod.formatDiskUsage("0", 0), "计算中");
});

test("getScenarioDisplay: 内部模板 ID 转人类可读场景", () => {
  assert.equal(mod.getScenarioDisplay("macos-gui-audio").title, "桌面应用与音频测试");
  assert.equal(mod.getScenarioDisplay("macos-dev").title, "通用代码研发");
});

test("buildAgentSetupPrompt & buildSkillSetupPrompt: 生成包含真实路径的引导 Prompt", () => {
  const bin = "/Users/demo/.local/bin/cabin";
  const agentPrompt = mod.buildAgentSetupPrompt(bin);
  assert.match(agentPrompt, /mcpServers/);
  assert.match(agentPrompt, /\/Users\/demo\/\.local\/bin\/cabin/);
  assert.match(agentPrompt, /skill install/);

  const skillPrompt = mod.buildSkillSetupPrompt(bin);
  assert.match(skillPrompt, /\/Users\/demo\/\.local\/bin\/cabin skill install/);
  assert.match(skillPrompt, /SKILL\.md/);
});

test("computeQuotaPct & callerLabel: 边界值与通道映射", () => {
  assert.equal(mod.computeQuotaPct(0, 1), 0);
  assert.equal(mod.computeQuotaPct(1, 1), 100);
  assert.equal(mod.computeQuotaPct(3, 1), 100);
  assert.equal(mod.computeQuotaPct(1, 0), 100);
  assert.equal(mod.callerLabel("mcp"), "MCP");
  assert.equal(mod.callerLabel("supervisor"), "守护");
});

test("Rust↔TypeScript Schema 契约: CabinStatus 全部公开字段必须在 types.ts 中一致声明", () => {
  const managerRs = fs.readFileSync(
    path.resolve(import.meta.dirname, "../../crates/cabin-core/src/manager.rs"),
    "utf8"
  );
  const typesTs = fs.readFileSync(
    path.resolve(import.meta.dirname, "../src/types.ts"),
    "utf8"
  );
  const structMatch = managerRs.match(/pub struct CabinStatus\s*\{([\s\S]*?)\}/);
  assert.ok(structMatch, "未能定位 Rust CabinStatus 定义");
  const rustFields = [...structMatch[1].matchAll(/pub\s+([a-z0-9_]+)\s*:/g)].map(
    (m) => m[1]
  );
  assert.ok(
    rustFields.includes("disk_size_gb") &&
      rustFields.includes("disk_quota_gb") &&
      rustFields.includes("vnc_password")
  );
  for (const field of rustFields) {
    assert.match(
      typesTs,
      new RegExp(`\\b${field}\\??\\s*:`),
      `types.ts 缺少 CabinStatus 字段: ${field}`
    );
  }
});

test("产品收口与跨进程实时同步契约: 已移除内嵌接管、暴露屏幕共享密码、接入 MCP 事件推送", () => {
  const compDir = path.resolve(import.meta.dirname, "../src/components");
  assert.ok(
    !fs.existsSync(path.join(compDir, "TakeoverOverlay.tsx")),
    "TakeoverOverlay.tsx 应已删除，统一收口到系统屏幕共享"
  );
  const appTsx = fs.readFileSync(
    path.resolve(import.meta.dirname, "../src/App.tsx"),
    "utf8"
  );
  assert.match(appTsx, /listen<StateChangePayload>\("cabin:state-changed"/);
  assert.match(appTsx, /open_cabin_desktop/);
  assert.doesNotMatch(appTsx, /TakeoverOverlay/);

  const wsTsx = fs.readFileSync(
    path.join(compDir, "CabinWorkspace.tsx"),
    "utf8"
  );
  assert.match(wsTsx, /系统屏幕共享凭据/);
  assert.match(wsTsx, /ClipboardGuideCard/);
  assert.doesNotMatch(wsTsx, /onOpenTakeover/);
});

test("样式变量完整性: styles.css 零未定义 CSS 变量引用", () => {
  const css = fs.readFileSync(
    path.resolve(import.meta.dirname, "../src/styles.css"),
    "utf8"
  );
  const defined = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  const used = [...css.matchAll(/var\(\s*(--[a-z0-9-]+)/gi)].map((m) => m[1]);
  const missing = [...new Set(used.filter((v) => !defined.has(v)))];
  assert.deepEqual(missing, [], `styles.css 引用了未定义的 CSS 变量: ${missing.join(", ")}`);
});

test("WKWebView 视觉红线: 禁止在组件中使用原生 <select> 标签", () => {
  const compDir = path.resolve(import.meta.dirname, "../src/components");
  for (const file of fs.readdirSync(compDir)) {
    if (!file.endsWith(".tsx")) continue;
    const content = fs
      .readFileSync(path.join(compDir, file), "utf8")
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/\/\/.*$/gm, "");
    assert.ok(
      !/<select\b/.test(content),
      `${file} 不得使用原生 <select>，请改用自研 CabinSelect 以保证 WKWebView 与浏览器一致`
    );
  }
});
