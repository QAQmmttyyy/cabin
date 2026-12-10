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
const mod = await import(`data:text/javascript;base64,${Buffer.from(outputText).toString("base64")}`);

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

test("computeQuotaPct: 边界值钳位", () => {
  assert.equal(mod.computeQuotaPct(0, 1), 0);
  assert.equal(mod.computeQuotaPct(1, 1), 100);
  assert.equal(mod.computeQuotaPct(3, 1), 100);
  assert.equal(mod.computeQuotaPct(1, 0), 100);
});

test("callerLabel: 全通道中文标签映射", () => {
  assert.equal(mod.callerLabel("mcp"), "MCP");
  assert.equal(mod.callerLabel("cli"), "CLI");
  assert.equal(mod.callerLabel("desktop"), "总控台");
  assert.equal(mod.callerLabel("supervisor"), "守护");
});
