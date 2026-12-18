import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import ts from "typescript";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import * as esbuild from "esbuild";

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
  assert.match(mod.validateCabinName("DEMO", ["demo"]), /已存在.*不区分大小写/);
  assert.equal(mod.validateCabinName("demo-b", ["demo"]), null);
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
      !rustFields.includes("vnc_password")
  );
  assert.doesNotMatch(typesTs, /\bvnc_password\b/);
  for (const field of rustFields) {
    assert.match(
      typesTs,
      new RegExp(`\\b${field}\\??\\s*:`),
      `types.ts 缺少 CabinStatus 字段: ${field}`
    );
  }
});

test("产品收口与跨进程实时同步契约: 已移除内嵌接管、按需获取屏幕共享密码、接入 MCP 事件推送", () => {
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
  assert.match(appTsx, /read_screen_password/);
  assert.doesNotMatch(appTsx, /vnc_password/);
  assert.match(appTsx, /check_start_proxy_risk/);
  assert.match(appTsx, /allowProxyRisk/);
  assert.doesNotMatch(appTsx, /TakeoverOverlay/);

  const wsTsx = fs.readFileSync(
    path.join(compDir, "CabinWorkspace.tsx"),
    "utf8"
  );
  assert.match(wsTsx, /屏幕共享账号与密码/);
  assert.match(wsTsx, /接管桌面/);
  assert.match(wsTsx, /后台剪贴板隔离/);
  assert.match(wsTsx, /ClipboardGuideCard/);
  assert.doesNotMatch(wsTsx, /onOpenTakeover/);
});

test("firstRunStep: 先检查运行环境，再区分镜像未检查、空列表、连接密钥和可创建状态", () => {
  const report = { checks: [{ id: 'tart', status: 'error' }, { id: 'ssh_key', status: 'warn' }], inventory_available: false, available_bases: [] };
  assert.equal(mod.firstRunStep(undefined), 'unknown');
  assert.equal(mod.firstRunStep(report), 'engine');
  report.checks[0].status = 'ok';
  assert.equal(mod.firstRunStep(report), 'inventory');
  report.inventory_available = true;
  assert.equal(mod.firstRunStep(report), 'key');
  report.checks[1].status = 'ok';
  assert.equal(mod.firstRunStep(report), 'image');
  report.available_bases.push('test-gold');
  report.checks.push({ id: 'host_proxy', status: 'warn' });
  assert.equal(mod.firstRunStep(report), 'ready');
  report.checks.push({ id: 'disk_space', status: 'error' });
  assert.equal(mod.firstRunStep(report), 'blocked');
});

test("代理风险确认交互: 面向桌面端的人话弹窗且绝不泄漏 CLI/MCP 参数术语", () => {
  assert.equal(
    mod.isProxyStartupBlockedError("宿主机代理保护阻止启动：检测到活跃本地代理"),
    true
  );
  assert.equal(mod.isProxyStartupBlockedError("普通网络超时"), false);

  const spec = mod.buildProxyStartConfirm(
    "chatfly-dev",
    {
      risk: "high",
      blocked: true,
      snapshot: {
        proxy: { host: "127.0.0.1", port: 7890 },
        system_proxy_enabled: true,
        is_loopback: true,
        reachable: false,
        detected_clients: ["FlClash", "FlClashCore"],
      },
      reason: "raw",
    },
    null
  );
  assert.match(spec.title, /chatfly-dev/);
  assert.match(spec.description, /127\.0\.0\.1:7890/);
  assert.doesNotMatch(spec.description, /FlClash|断网|开会|几秒/);
  assert.equal(spec.confirmLabel, "仍要启动");
  const allText = `${spec.title}\n${spec.description}\n${spec.detail}`;
  assert.match(spec.title, /继续启动/);
  assert.match(spec.description, /暂时无法连接.*外网/);
  assert.match(spec.detail, /不会更改.*代理设置/);
  assert.doesNotMatch(allText, /vmenet|虚拟网桥|冷启动/);
  assert.doesNotMatch(allText, /--allow-proxy-risk/);
  assert.doesNotMatch(allText, /CABIN_ALLOW_PROXY_RISK/);
  assert.doesNotMatch(allText, /allow_proxy_risk/);

  const switchSpec = mod.buildProxyStartConfirm("flyagent-dev", null, "chatfly-dev");
  assert.equal(switchSpec.confirmLabel, "停止旧舱并启动");
  assert.match(switchSpec.detail, /任务会中断.*保存/);
  assert.match(switchSpec.detail, /chatfly-dev/);
  const restart = mod.buildProxyStartConfirm("demo", null, null, true);
  assert.equal(restart.confirmLabel, "仍要重启");
  assert.match(restart.detail, /中断.*保存/);
});

test("样式变量完整性: 全仓 styles.css 与全部 TSX 组件零未定义 CSS 变量引用", () => {
  const srcDir = path.resolve(import.meta.dirname, "../src");
  const css = fs.readFileSync(path.join(srcDir, "styles.css"), "utf8");
  const defined = new Set([...css.matchAll(/(--[a-z0-9-]+)\s*:/gi)].map((m) => m[1]));
  const missing = [];
  function walk(dir) {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full);
      } else if (/\.(css|tsx?)$/.test(ent.name)) {
        const txt = fs.readFileSync(full, "utf8");
        for (const m of txt.matchAll(/var\(\s*(--[a-z0-9-]+)/gi)) {
          if (!defined.has(m[1])) {
            missing.push(`${path.relative(srcDir, full)} -> ${m[1]}`);
          }
        }
      }
    }
  }
  walk(srcDir);
  assert.deepEqual(
    [...new Set(missing)],
    [],
    `发现未定义的 CSS 变量引用: ${[...new Set(missing)].join(", ")}`
  );
});

test("HostEnvView 真实渲染: 宿主机代理保护采用两层防裁切行且不向桌面端泄漏 CLI/MCP 参数", async () => {
  const entry = path.resolve(
    import.meta.dirname,
    "../src/components/HostEnvView.tsx"
  );
  const built = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "cjs",
    jsx: "transform",
    jsxFactory: "React.createElement",
    jsxFragment: "React.Fragment",
    packages: "external",
  });
  const req = createRequire(import.meta.url);
  const modObj = { exports: {} };
  const fn = new Function("module", "exports", "require", "React", built.outputFiles[0].text);
  fn(modObj, modObj.exports, req, React);
  const { HostEnvView } = modObj.exports;

  const html = renderToStaticMarkup(
    React.createElement(HostEnvView, {
      loading: false,
      busy: false,
      onRefresh: () => {},
      onBootstrap: () => {},
      doctor: {
        cabin_home: "/Users/demo/.cabin",
        host_arch: "aarch64",
        host_memory_gb: 16,
        disk_free_gb: 120,
        tart_bin: "tart",
        tart_version: "2.43.0",
        max_active_cabins: 1,
        running_vms: [],
        available_bases: ["chatfly-e2e-gold"],
        registered_cabins: 1,
        checks: [
          {
            id: "host_proxy",
            label: "宿主机代理保护",
            status: "warn",
            detail: "暂时无法连接代理 127.0.0.1:7890",
            hint: "可显式传入 --allow-proxy-risk（MCP: allow_proxy_risk=true 或 CABIN_ALLOW_PROXY_RISK=1）",
          },
        ],
      },
    })
  );
  assert.match(html, /class="check-row"/);
  assert.match(html, /宿主机代理保护/);
  assert.match(html, /127\.0\.0\.1:7890/);
  assert.match(html, /暂时无法连接.*启动/);
  assert.doesNotMatch(html, /--allow-proxy-risk/);
  assert.doesNotMatch(html, /CABIN_ALLOW_PROXY_RISK/);
  assert.doesNotMatch(html, /allow_proxy_risk/);
});

test("ClipboardGuideCard 真实渲染一致性: 隔离态与共享态图解及文案必须严格自洽", async () => {
  const entry = path.resolve(
    import.meta.dirname,
    "../src/components/ClipboardGuideCard.tsx"
  );
  const built = await esbuild.build({
    entryPoints: [entry],
    bundle: true,
    write: false,
    format: "cjs",
    jsx: "transform",
    jsxFactory: "React.createElement",
    jsxFragment: "React.Fragment",
    packages: "external",
  });
  const req = createRequire(import.meta.url);
  const modObj = { exports: {} };
  const fn = new Function("module", "exports", "require", "React", built.outputFiles[0].text);
  fn(modObj, modObj.exports, req, React);
  const { ClipboardGuideCard } = modObj.exports;

  const takeoverHtml = renderToStaticMarkup(
    React.createElement(ClipboardGuideCard, {
      isolateClipboard: true,
      running: true,
      sshUser: "admin",
      initialTab: "takeover",
      onOpenSystemScreenSharing: () => {},
      onOpenArtifacts: () => {},
      onCopyPassword: () => {},
    })
  );
  assert.match(takeoverHtml, /使用指南/);
  assert.match(takeoverHtml, /手动接管/);
  assert.match(takeoverHtml, /剪贴板/);
  assert.match(takeoverHtml, /输入账号与密码/);
  assert.match(takeoverHtml, /复制密码/);
  assert.match(takeoverHtml, /共享类型选「标准」/);
  assert.match(takeoverHtml, /开始操控桌面/);
  assert.doesNotMatch(takeoverHtml, /获取剪贴板/);
  assert.doesNotMatch(takeoverHtml, /发送剪贴板/);

  const isolatedClipHtml = renderToStaticMarkup(
    React.createElement(ClipboardGuideCard, {
      isolateClipboard: true,
      running: true,
      sshUser: "admin",
      initialTab: "clipboard",
      onOpenSystemScreenSharing: () => {},
      onOpenArtifacts: () => {},
      onCopyPassword: () => {},
    })
  );
  assert.match(isolatedClipHtml, /当前已隔离/);
  assert.match(isolatedClipHtml, /两处开关相互独立（不同步）/);
  assert.match(isolatedClipHtml, /计算舱不会主动同步/);
  assert.match(isolatedClipHtml, /使用共享的剪贴板/);
  assert.match(isolatedClipHtml, /获取剪贴板/);
  assert.match(isolatedClipHtml, /发送剪贴板/);
  assert.doesNotMatch(isolatedClipHtml, /共享类型选「标准」/);
  assert.doesNotMatch(isolatedClipHtml, /当前允许共享/);

  const sharedClipHtml = renderToStaticMarkup(
    React.createElement(ClipboardGuideCard, {
      isolateClipboard: false,
      running: true,
      sshUser: "admin",
      initialTab: "clipboard",
      onOpenSystemScreenSharing: () => {},
      onOpenArtifacts: () => {},
      onCopyPassword: () => {},
    })
  );
  assert.match(sharedClipHtml, /当前允许共享/);
  assert.match(sharedClipHtml, /需要舱内同步工具。双向同步可能覆盖剪贴板/);
  assert.doesNotMatch(sharedClipHtml, /当前已隔离/);
  assert.doesNotMatch(sharedClipHtml, /计算舱不会主动同步/);
});

test("LaunchSheet 默认原生且隔离，工作台展示本次实际参数而非后台默认", async () => {
  const { outputFiles } = await esbuild.build({
    entryPoints: [path.resolve(import.meta.dirname, '../src/components/CabinWorkspace.tsx')],
    bundle: true, write: false, format: 'cjs', jsx: 'automatic', packages: 'external',
  });
  const mod = { exports: {} };
  // The interactive VNC canvas is not mounted by either static render.
  const req = createRequire(import.meta.url);
  new Function('module', 'exports', 'require', outputFiles[0].text)(
    mod, mod.exports, name => name === '@novnc/novnc' ? undefined : req(name)
  );
  const { LaunchSheet, CabinWorkspace } = mod.exports;
  const cabin = { name: 'demo', isolate_audio: true, isolate_clipboard: true, snapshots: [], running: true, blueprint: 'macos-dev' };
  const sheet = renderToStaticMarkup(React.createElement(LaunchSheet, { cabin }));
  assert.match(sheet, /启动并接管/);
  assert.match(sheet, /后台运行/);
  assert.doesNotMatch(sheet, /原生窗口|Tart|Guest Agent/);
  assert.match(sheet, /扬声器和麦克风/);
  assert.match(sheet, /双向同步/);
  assert.equal((sheet.match(/type="checkbox"/g) ?? []).length, 2);
  assert.doesNotMatch(sheet, /type="checkbox"[^>]*checked/);
  const render = (running_mode, extra = {}, props = {}) => renderToStaticMarkup(React.createElement(CabinWorkspace, {
    cabin: { ...cabin, running_mode, ...extra }, tab: 'overview', events: [], termEntries: [], busyKey: null, ...props,
  }));
  // workspaceDigest: scoped activity metadata only, never echo command bodies.
  const digest = render(null, {}, {events: [
    {cabin:'other', caller:'cli', action:'stop', ok:true, ts:99},
    {cabin:'demo', caller:'mcp', action:'cabin_exec', ok:false, ts:88, summary:'PRIVATE_BODY'},
  ], inbox:[{name:'result.dmg',size:4096,modified:89}]});
  assert.match(digest, /最近活动/);
  assert.match(digest, /执行命令.*失败/);
  assert.match(digest, /result.dmg.*4 KiB/);
  assert.doesNotMatch(digest, /停止计算舱|PRIVATE_BODY/);
  const actual = render({ native: true, isolate_audio: false, isolate_clipboard: true });
  assert.equal((actual.match(/>接管<\/button>/g) ?? []).length, 1);
  const withImage = render({native:true}, {}, {thumbUrl:'qa.png'});
  assert.equal((withImage.match(/>接管<\/button>/g) ?? []).length, 2);
  assert.doesNotMatch(actual, /原生窗口|Tart|Guest Agent/);
  const background = render({ native: false, isolate_audio: true, isolate_clipboard: true });
  assert.match(background, /屏幕共享<\/button>/);
  assert.doesNotMatch(background, />接管<\/button>/);
  assert.match(actual, /共享音频（输入和输出）/);
  assert.match(actual, /剪贴板隔离/);
  assert.match(render(null), /未能确认运行参数/);
  assert.doesNotMatch(render(null), /当前已隔离|当前允许共享/);
  assert.match(actual, /最小化窗口/);
  assert.match(actual, /听不到声音/);
  assert.equal((actual.match(/role="switch"/g) ?? []).length, 3);
  assert.match(actual, /当前开启/);
  assert.match(background, /输入账号与密码/);
  const saved = { native: false, isolate_audio: false, isolate_clipboard: true };
  const detached = render(saved, { detachable: true, window_runtime: true, desktop_mode: { ...saved, native: true } });
  assert.equal((detached.match(/>接管<\/button>/g) ?? []).length, 1);
  assert.equal((render(saved, {detachable:true}, {thumbUrl:'qa.png'}).match(/>接管<\/button>/g) ?? []).length, 2);
  assert.equal((detached.match(/role="switch"/g) ?? []).length, 2);
  assert.match(detached, /关闭窗口.*继续运行/);
  assert.doesNotMatch(detached, /重启并应用|最小化窗口|打开窗口|启动并接管/);
  const old = render(saved, { window_runtime: true });
  assert.match(old, /下次启动.*接管/);
  assert.doesNotMatch(old, />接管<\/button>|打开窗口/);
  const stopped = render(null, { running: false, window_runtime: true });
  assert.match(stopped, /启动后.*接管/);
  assert.doesNotMatch(stopped, /打开窗口|启动并接管/);
  const reopened = renderToStaticMarkup(React.createElement(LaunchSheet, { cabin: { ...cabin, desktop_mode: saved }}));
  assert.match(reopened, /后台启动/);
  assert.equal((reopened.match(/type="checkbox"[^>]*checked/g) ?? []).length, 1);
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
