#!/usr/bin/env node
/**
 * Cabin 全状态 UI DOM 几何与可读性硬审计（零外部依赖，Node 22 原生 CDP）
 *
 * 审计范围：desktop/storybook-static/index.json 中的全部 Story（覆盖所有主视图、弹窗与边界态）
 * 强制红线：
 *  1. 零运行期控制台错误 / 未捕获异常
 *  2. 零文档级水平溢出（document.documentElement.scrollWidth <= clientWidth + 2）
 *  3. 零 .group-card / .guide-card 内子项向右越界被父容器裁飞（尤其防长 hint 挤飞右侧状态）
 *  4. 零 .group-row / .check-row 内部左右兄弟节点严重横向重叠
 *  5. 零 CLI/MCP 内部参数术语（--allow-proxy-risk / CABIN_ALLOW_PROXY_RISK）泄露到桌面 GUI
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const ROOT = path.resolve(import.meta.dirname, "..");
const SB_DIR = path.join(ROOT, "desktop", "storybook-static");
const CHROME_CANDIDATES = [
  "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  "/Applications/Chromium.app/Contents/MacOS/Chromium",
];
const CHROME_BIN = CHROME_CANDIDATES.find((p) => fs.existsSync(p));

if (!fs.existsSync(path.join(SB_DIR, "index.json"))) {
  console.error(`❌ 未找到 ${SB_DIR}/index.json，请先执行 cd desktop && npm run build-storybook`);
  process.exit(1);
}
if (!CHROME_BIN) {
  console.error("❌ 未在本机找到 Google Chrome / Chromium，无法执行 DOM 几何审计");
  process.exit(1);
}

// 硬自杀保护：绝不允许无头浏览器挂起超过 90 秒
let chromeProc = null;
let server = null;
let userDataDir = null;

function cleanup() {
  try {
    if (chromeProc && !chromeProc.killed) chromeProc.kill("SIGKILL");
  } catch {}
  try {
    if (server) server.close();
  } catch {}
  try {
    if (userDataDir) fs.rmSync(userDataDir, { recursive: true, force: true });
  } catch {}
}

const killTimer = setTimeout(() => {
  console.error("❌ audit_ui_layout 超时（90s），强制终止子进程");
  cleanup();
  process.exit(124);
}, 90_000); // Includes real elapsed retry intervals for stop, deletion and recreation.
killTimer.unref();

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
  ".ico": "image/x-icon",
};

function startStaticServer(root = SB_DIR) {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0];
      const rel = urlPath === "/" ? "/index.html" : decodeURIComponent(urlPath);
      const filePath = path.join(root, rel);
      if (!filePath.startsWith(root + path.sep) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
        res.writeHead(404);
        res.end("not found");
        return;
      }
      const ext = path.extname(filePath).toLowerCase();
      res.writeHead(200, { "Content-Type": MIME[ext] || "application/octet-stream" });
      fs.createReadStream(filePath).pipe(res);
    });
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      resolve({ srv, port: addr.port });
    });
  });
}

async function waitForCdp(port, timeoutMs = 15_000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const resp = await fetch(`http://127.0.0.1:${port}/json/list`);
      if (resp.ok) {
        const list = await resp.json();
        const page = list.find((t) => t.type === "page" && t.webSocketDebuggerUrl);
        if (page) return page.webSocketDebuggerUrl;
      }
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Chrome CDP 端口在 15s 内未就绪");
}

class CdpClient {
  constructor(wsUrl) {
    this.ws = new WebSocket(wsUrl);
    this.nextId = 1;
    this.pending = new Map();
    this.exceptions = [];
    this.ready = new Promise((resolve, reject) => {
      this.ws.addEventListener("open", resolve);
      this.ws.addEventListener("error", reject);
    });
    this.ws.addEventListener("message", (ev) => {
      const msg = JSON.parse(String(ev.data));
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(msg.error.message || JSON.stringify(msg.error)));
        else resolve(msg.result);
      } else if (msg.method === "Runtime.exceptionThrown") {
        const detail = msg.params?.exceptionDetails;
        this.exceptions.push(detail?.exception?.description || detail?.text || "unknown runtime error");
      }
    });
  }

  send(method, params = {}) {
    const id = this.nextId++;
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
    });
  }

  close() {
    try {
      this.ws.close();
    } catch {}
  }
}

// A transparent sheet can pass every bounding-box check on a light canvas.
// Start at the backdrop, not .modal: a misspelled panel class must fail too.
function auditModalSurface() {
  const issues = [];
  const rgb = color => color.match(/[\d.]+/g).map(Number);
  const luminance = color => {
    const [r, g, b] = rgb(color).map(n => n / 255).map(v =>
      v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
    return 0.2126 * r + 0.7152 * g + 0.0722 * b;
  };
  for (const backdrop of document.querySelectorAll('.modal-backdrop')) {
    const panel = backdrop.firstElementChild;
    if (!panel) { issues.push('弹窗缺少面板'); continue; }
    const style = getComputedStyle(panel);
    const box = panel.getBoundingClientRect();
    if ((rgb(style.backgroundColor)[3] ?? 1) !== 1 || style.opacity !== '1') {
      issues.push('弹窗没有不透明底板：' + style.backgroundColor);
    }
    if (!panel.matches('.modal') || box.left < 0 || box.right > innerWidth || box.top < 0 || box.bottom > innerHeight ||
        Math.abs(box.left + box.width / 2 - innerWidth / 2) > 1 || panel.scrollWidth > panel.clientWidth + 1) {
      issues.push('弹窗容器缺失、未居中或越界：' + box.width + 'px');
    }
    for (const el of panel.querySelectorAll('.modal-head > *, .confirm-description, .confirm-detail, .modal-foot button:enabled')) {
      const rect = el.getBoundingClientRect();
      const text = getComputedStyle(el);
      const bg = rgb(text.backgroundColor)[3] === 0 ? style.backgroundColor : text.backgroundColor;
      const a = luminance(text.color), b = luminance(bg);
      const ratio = (Math.max(a,b) + 0.05) / (Math.min(a,b) + 0.05);
      if (ratio < 4.5 || text.opacity !== '1') issues.push('弹窗文字对比度不足：' + el.className + ' ' + ratio.toFixed(2));
      if (!rect.height || rect.left < box.left || rect.right > box.right || rect.top < box.top || rect.bottom > box.bottom ||
          el.scrollWidth > el.clientWidth + 1) issues.push('弹窗文字或操作越界：' + el.className);
    }
  }
  return issues;
}

const AUDIT_EXPR = `(() => {
  const issues = [];
  const root = document.getElementById("storybook-root");
  if (!root || root.innerText.trim().length === 0) {
    issues.push("storybook-root 为空，Story 未成功渲染");
    return { issues, checkedRows: 0 };
  }

  issues.push(...(${auditModalSurface})());
  // 1. 禁止 CLI/MCP 内部放行参数泄露到桌面 GUI
  const visibleText = root.innerText || "";
  for (const forbidden of ["--allow-proxy-risk", "CABIN_ALLOW_PROXY_RISK", "allow_proxy_risk="]) {
    if (visibleText.includes(forbidden)) {
      issues.push("GUI 可见文案泄露内部参数术语: " + forbidden);
    }
  }

  // 2. 禁止页面级横向溢出
  const docOverflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
  if (docOverflow > 2) {
    issues.push("文档级横向溢出: +" + docOverflow + "px");
  }

  // 3. 检查 .group-card / .guide-card 下每条 .group-row / .check-row 的可见性与边界
  let checkedRows = 0;
  const cards = document.querySelectorAll(".group-card, .guide-card");
  for (const card of cards) {
    const cardRect = card.getBoundingClientRect();
    if (cardRect.width <= 0 || cardRect.height <= 0) continue;

    // 卡片自身不得横向滚动溢死
    if (card.scrollWidth > card.clientWidth + 2) {
      issues.push("卡片发生横向溢出: scrollWidth=" + card.scrollWidth + " > clientWidth=" + card.clientWidth);
    }

    const rows = card.querySelectorAll(".group-row, .check-row");
    for (const row of rows) {
      checkedRows++;
      const rowRect = row.getBoundingClientRect();
      if (rowRect.width <= 0) continue;

      // 关键：右侧状态/数值不得被挤出卡片右边界！
      const rightEls = row.querySelectorAll(".group-row-value, .check-row-status");
      for (const el of rightEls) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 && (el.innerText || "").trim().length > 0) {
          issues.push("右侧值被压缩为 0 宽: " + el.innerText.trim().slice(0, 40));
        }
        if (r.right > cardRect.right + 2) {
          issues.push(
            "右侧状态/值越出卡片右边界 (+ " +
              Math.round(r.right - cardRect.right) +
              "px): " +
              (el.innerText || "").trim().slice(0, 50)
          );
        }
      }

      // 左侧标签与提示不得越出卡片右边界
      const leftEls = row.querySelectorAll(".group-row-label, .group-row-hint, .check-row-hint");
      for (const el of leftEls) {
        const r = el.getBoundingClientRect();
        if (r.right > cardRect.right + 2) {
          issues.push(
            "左侧标签/提示越出卡片右边界 (+" +
              Math.round(r.right - cardRect.right) +
              "px): " +
              (el.innerText || "").trim().slice(0, 50)
          );
        }
        if (el.scrollWidth > el.clientWidth + 2) {
          const style = getComputedStyle(el);
          if (style.overflowX === "hidden") {
            issues.push("文本在 overflow:hidden 中被横裁: " + (el.innerText || "").trim().slice(0, 50));
          }
        }
      }

      // 同行左右子块禁止重叠
      const head = row.classList.contains("check-row") ? row.querySelector(".check-row-head") : row;
      if (head && head.children.length === 2) {
        const a = head.children[0].getBoundingClientRect();
        const b = head.children[1].getBoundingClientRect();
        if (a.width > 0 && b.width > 0) {
          const vOverlap = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
          const hOverlap = a.right - b.left;
          if (vOverlap > 4 && hOverlap > 2) {
            issues.push(
              "同行左右区域重叠 (" +
                Math.round(hOverlap) +
                "px): " +
                (head.children[0].innerText || "").trim().slice(0, 24)
            );
          }
        }
      }
    }
  }

  return { issues, checkedRows };
})()`;

// Exercise the production React effects, including the old 8s polling period.
async function auditManualPreview(cdp) {
  const { srv, port } = await startStaticServer(path.join(ROOT, 'desktop', 'dist'));
  server = srv;
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    window.calls = [];
    window.guest = {name: 'demo', instance_key: 'initial', running: true, cpu: 2, memory_mb: 4096,
      snapshots: [], blueprint: 'macos-gui-audio', disk_size_gb: '1'};
    window.guests = [guest];
    window.shotButton = () => Array.from(document.querySelectorAll('.hud-btn')).find(b => b.textContent.includes('截图'));
    window.__TAURI_INTERNALS__ = {
      transformCallback: fn => fn,
      invoke: async (cmd, args) => {
        calls.push(cmd);
        if (cmd === window.failNext) { window.failNext = null; throw Error('transient read failure'); }
        if (cmd === 'plugin:event|listen') window.syncCabin = args.handler;
        if (cmd === 'get_overview') {
          if (window.overviewFailures > 0) { window.overviewFailures--; throw Error('transient overview'); }
          const snapshot = {doctor: { checks: [{id:'tart',status:'ok'}, {id:'ssh_key',status:'ok'}], inventory_available: true, available_bases: ['test-gold'] }, cabins: structuredClone(guests)};
          if (window.prep) snapshot.doctor = window.prep;
          if (window.slowOverview) await new Promise(r => setTimeout(r, 550));
          if (window.holdOverview) {
            window.holdOverview = false;
            return new Promise(resolve => window.releaseOverview = () => resolve(snapshot));
          }
          return snapshot;
        }
        if (cmd === 'open_embedded_vnc') return new Promise(resolve => {window.viewArgs=args; window.finishView=resolve});
        if (cmd === 'close_embedded_vnc') { window.closedView=args.request; return; }
        if (cmd === 'list_cabin_events') return [{cabin:args.cabin,caller:'cli',action:'exec',ok:true,ts:10,summary:'PRIVATE_BODY'}];
        if (cmd === 'recent_inbox') return [{name:args.name+'-receipt.dmg',size:4096,modified:11}];
        if (cmd === 'read_screen_password') {
          if (args.instance !== guest.instance_key || args.name !== guest.name) throw Error('wrong credential target');
          if (window.deferPassword) return new Promise(resolve => {window.releasePassword = () => resolve('late-secret')});
          return 'qa-only';
        }
        if (cmd === 'plan_preparation') return {kind:args.kind, id:71, download:25510000000, expanded:50000000000, free:126};
        if (cmd === 'verify_login') return new Promise(resolve => {window.loginArgs=args; window.finishLogin=resolve});
        if (cmd === 'login_public_key') return 'ssh-rsa ' + 'a'.repeat(800);
        if (cmd === 'inspect_cli') return structuredClone(window.cliState);
        if (cmd === 'apply_cli') {
          window.cliArgs = args;
          const s = window.cliState;
          s.previous = s.installed; s.installed = s.bundled; s.stale = 1;
          return structuredClone(s);
        }
        if (cmd === 'get_cabin_network') return { online: true };
        if (cmd === 'check_start_proxy_risk') return window.proxyRisk ?? { blocked: false };
        if (cmd === 'save_desktop_mode') {
          if (args.instance !== guest.instance_key) throw Error('wrong VM');
          guest.desktop_mode = args.mode;
        }
        if (cmd === 'focus_native_window') window.focusArgs = args;
        if (cmd === 'stop_cabin' || cmd === 'start_cabin') {
          if (args.name !== 'demo') throw Error('wrong lifecycle target');
          if (cmd === 'start_cabin') window.lastStart = args;
          guest.running = cmd === 'start_cabin';
          guest.detachable = guest.running && guest.window_runtime;
          guest.running_mode = args.mode ?? null;
          if (guest.running) { guest.desktop_mode = args.mode; guest.running_pid = 71; guest.instance_key = 'vm-1'; }
          return structuredClone(guest);
        }
        if (cmd === 'read_cached_thumb' && window.holdRead) {
          window.holdRead = false;
          const current = {id: guest.preview_id, url: window.cached};
          return new Promise(resolve => window.resumeReads.push(() => resolve(current)));
        }
        if (cmd === 'read_cached_thumb') return window.cached ? {id: guest.preview_id, url: window.cached} : null;
        if (cmd === 'capture_cabin_thumb') return new Promise((resolve, reject) => {
          window.complete = success => {
            if (!success) return reject('capture failed');
            guest.preview_path = 'demo.jpg';
            guest.preview_id = 'manual-' + calls.length;
            window.cached = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="'+calls.length+'" height="16"/>';
            resolve();
          };
        });
        return [];
      }
    };
  ` });
  await cdp.send('Page.navigate', { url: `http://127.0.0.1:${port}/` });
  const run = async (expression) => {
    const r = await cdp.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    assert.ok(!r.exceptionDetails, r.exceptionDetails?.exception?.description);
    return r.result.value;
  };
  for (let i = 0; i < 40; i++) {
    if (await run(`!!window.syncCabin && !!document.querySelector('.viewport-hud')`)) break;
    await new Promise(r => setTimeout(r, 100));
  }
  const captures = () => run(`calls.filter(c => c === 'capture_cabin_thumb').length`);
  assert.equal(await captures(), 0, '启动不得请求舱内录屏');
  // compactWorkspace: metadata comes from local records, not screenshot or command text.
  assert.ok(await run(`document.querySelector('.hero-viewport').offsetHeight < 160 &&
    document.querySelector('.workspace-digest').innerText.includes('demo-receipt.dmg') &&
    document.querySelector('.workspace-digest').innerText.includes('执行命令') && !document.body.innerText.includes('PRIVATE_BODY') &&
    !document.querySelector('.hud-btn.primary') && !!document.querySelector('.topbar .btn-primary')`));
  for (const trigger of ["window.dispatchEvent(new Event('focus'))", "document.dispatchEvent(new Event('visibilitychange'))",
      "syncCabin({payload:{latest_event:{caller:'cli',action:'exec'}}})", "document.querySelector('.topbar .btn-primary').click()"] ) {
    await run(trigger + '; void 0');
    await new Promise(r => setTimeout(r, 250));
  }
  assert.ok(await run(`calls.filter(c => c === 'get_overview').length >= 4 && calls.includes('open_cabin_desktop')`));
  await new Promise(r => setTimeout(r, 8200));
  assert.equal(await captures(), 0, '空闲、同步和接管不得自动截图');
  const step = async expression => {
    await run(expression + '; void 0');
    // Button handlers use local IPC fixtures. Wait for the next two paints, not
    // a quarter second per click. Keep real debounce and retry waits intact.
    if (expression.endsWith('.click()')) {
      await run('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))');
    } else {
      await new Promise(r => setTimeout(r, 250));
    }
  };
  // snapshotGuidance: use the real workspace and rollback sheet without changing a guest.
  await step(`guest.snapshots = [{tag:'before-refactor', created_at:10}]; syncCabin({})`);
  await step(`window.tabByText = text => [...document.querySelectorAll('button')].find(b=>b.innerText.startsWith(text)); tabByText('快照').click()`);
  assert.ok(await run(`document.body.innerText.includes('短暂停机') && document.body.innerText.includes('同名快照')`));
  for (const width of [1180, 880]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {width, height:700, deviceScaleFactor:2, mobile:false});
    await step(`tabByText('回滚到此快照').click()`);
    assert.ok(await run(`document.activeElement.innerText==='取消' && document.querySelector('[role=alertdialog]').innerText.includes('保持停止')`));
    assert.deepEqual(await run(`(${auditModalSurface})()`), []);
    await step(`tabByText('取消').click()`);
    assert.ok(await run(`!calls.includes('rollback_cabin') && !calls.includes('snapshot_cabin')`));
  }
  await step(`tabByText('概览').click()`);
  // screenPasswordOnDemand: no credential in ordinary status, refresh or connection notifications.
  assert.equal(await run(`calls.includes('read_screen_password')`), false);
  await step(`document.querySelector('[aria-label="显示密码"]').click()`);
  assert.equal(await run(`document.querySelector('[data-testid="vnc-password-value"]').textContent`), 'qa-only');
  await step(`window.dispatchEvent(new Event('blur'))`);
  assert.ok(await run(`!document.body.textContent.includes('qa-only')`));
  await step(`Object.defineProperty(navigator, 'clipboard', {value: {writeText: async text => window.copied = text}});
    document.querySelector('.cred-value-wrap .btn').click()`);
  assert.ok(await run(`window.copied==='qa-only' && !document.body.textContent.includes('qa-only') && calls.filter(c=>c==='read_screen_password').length===2`));
  // lateCredential: losing focus while IPC is outstanding must cancel reveal AND copy.
  for (const selector of ['[aria-label="显示密码"]', '.cred-value-wrap .btn']) {
    await step(`window.deferPassword=true; window.releasePassword=null; document.querySelector('${selector}').click()`);
    assert.ok(await run(`typeof releasePassword==='function'`));
    await step(`window.dispatchEvent(new Event('blur')); window.dispatchEvent(new Event('focus')); releasePassword(); window.deferPassword=false`);
    assert.ok(await run(`window.copied==='qa-only' && !document.body.textContent.includes('late-secret')`), '失焦后不得显示或复制迟到的密码');
  }
  // lateView: a hidden window cannot accept a delayed live session, even on return.
  await step(`guest.ip='192.0.2.1'; window.dispatchEvent(new Event('focus'))`);
  await step(`document.querySelector('.hud-btn').click()`);
  assert.ok(await run(`viewArgs.address===guest.ip && viewArgs.instance===guest.instance_key && viewArgs.name===guest.name`));
  await step(`syncCabin({payload:{reason:'window-hidden'}}); finishView({ws_url:'invalid',username:'test',password:'late-secret'})`);
  assert.ok(await run(`closedView===viewArgs.request && !document.querySelector('.live-desktop-wrap') && !!shotButton() && !document.body.textContent.includes('late-secret')`));
  // cliDelivery: same version, different signed builds. Cancellation must stay read-only.
  await step(`window.cliState = {desktop:'0.2.1',installed:{version:'0.2.1',hash:'original'},bundled:{version:'0.2.1',hash:'packaged'},previous:null,entry:'/Users/demo/.local/bin/cabin',blocked:false,usable:true,stale:0};
    window.deliveryButton = title => [...document.querySelectorAll('button')].find(b=>!b.disabled && b.textContent.trim()===title);
    document.querySelector('.nav-row').click()`);
  for (const width of [880, 1180]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {width, height:700, deviceScaleFactor:2, mobile:false});
    await step(`deliveryButton('同步命令行').click()`);
    assert.ok(await run(`!!deliveryButton('确认同步') && document.activeElement.textContent==='取消'`));
    assert.deepEqual(await run(`(${auditModalSurface})()`), []);
    await step(`deliveryButton('取消').click()`);
    assert.equal(await run(`calls.includes('apply_cli')`), false);
  }
  await step(`deliveryButton('同步命令行').click()`);
  await step(`deliveryButton('确认同步').click()`);
  assert.deepEqual(await run(`cliArgs`), {expected:'original',target:'packaged',backup:null,rollback:false});
  assert.ok(await run(`document.body.innerText.includes('1 个 MCP 进程仍在使用其他构建') && getComputedStyle(document.querySelector('[data-stale=true]')).color==='rgb(180, 83, 9)'`));
  for (const width of [1180, 880]) {
    await cdp.send('Emulation.setDeviceMetricsOverride', {width, height:700, deviceScaleFactor:2, mobile:false});
    await step(`deliveryButton('回退命令行').click()`);
    assert.ok(await run(`!!deliveryButton('确认回退') && document.body.innerText.includes('缺少安全修复')`));
    assert.deepEqual(await run(`(${auditModalSurface})()`), []);
    await step(`deliveryButton('取消').click()`);
  }
  assert.equal(await run(`calls.filter(c=>c==='apply_cli').length`), 1);
  await step(`document.querySelector('.sidebar-item').click()`);
  for (const success of [false, true]) {
    await step('shotButton().click()');
    await step(`document.querySelector('.nav-row').click()`);
    assert.ok(await run(`!document.querySelector('.viewport-hud')`));
    await step(`document.querySelector('.sidebar-item').click()`);
    assert.ok(await run('shotButton().disabled'));
    await step('shotButton().click()');
    assert.equal(await captures(), success ? 2 : 1, '返回工作台不得重复截图');
    await step(`complete(${success})`);
    assert.ok(await run('!shotButton().disabled'));
  }
  assert.ok(await run(`!!document.querySelector('.hero-thumb-img') && document.querySelector('.hud-pill').textContent.includes('上次截图')`));
  assert.ok(await run(`!document.querySelector('.toast.err')`), '成功重试应清除旧错误');
  for (const failure of ['get_overview', 'read_cached_thumb']) {
    await step('shotButton().click()');
    const count = await captures();
    await step(`window.failNext = '${failure}'; complete(true)`);
    assert.ok(await run(`document.querySelector('.toast.err')?.textContent.includes('预览读取失败')`));
    await step(`Array.from(document.querySelectorAll('.toast button')).find(b => b.textContent.includes('重新读取')).click()`);
    assert.equal(await captures(), count, '重读缓存不应再截图');
    assert.ok(await run(`!document.querySelector('.toast.err') && document.querySelector('.hero-thumb-img').getAttribute('src') === window.cached && document.querySelector('.hero-thumb-img').naturalHeight === 16`));
  }
  // A failed focus refresh must not invalidate the first read for a new version.
  await step(`window.resumeReads = []; window.holdRead = true; guest.preview_id = 'focus-344';
    window.cached = 'data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="344" height="16"/>'; syncCabin({})`);
  assert.equal(await run('resumeReads.length'), 1);
  await step(`window.failNext = 'get_overview'; window.dispatchEvent(new Event('focus'))`);
  await step('resumeReads.shift()()');
  assert.ok(await run(`document.querySelector('.hero-thumb-img')?.naturalWidth === 344 && !document.querySelector('.toast.err')`));
  assert.equal(await captures(), 4);
  const beforeOverlap = await captures();
  const fixture = width => `data:image/svg+xml,<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="16"/>`;
  const broken = 'data:image/jpeg;base64,/9j/2Q==';
  const recovered = width => run(`!document.querySelector('.toast.err') && document.querySelector('.hero-thumb-img')?.naturalWidth === ${width}`);
  const failed = () => run(`!document.querySelector('.hero-thumb-img') && !document.body.innerText.includes('刚刚同步') && document.querySelector('.toast.err')?.textContent.includes('预览读取失败')`);
  const retryRead = () => step(`Array.from(document.querySelectorAll('.toast button')).find(b => b.textContent.includes('重新读取')).click()`);
  for (const [first, oldBad, newBad] of [[0,false,false],[1,false,false],[1,true,false],[1,false,true]]) {
    await step('shotButton().click()');
    await step(`window.resumeReads = []; window.holdRead = true; complete(true); window.cached = '${oldBad ? broken : fixture(77)}'`);
    await step(`window.cached = '${newBad ? broken : fixture(203)}'; window.holdRead = true; window.dispatchEvent(new Event('focus'))`);
    assert.equal(await run('resumeReads.length'), 2);
    await step(`resumeReads[${first}]()`);
    await step(`resumeReads[${1-first}]()`);
    assert.ok(newBad ? await failed() : await recovered(203));
  }
  assert.equal(await captures(), beforeOverlap + 4);
  await step(`window.cached = '${fixture(203)}'`);
  await retryRead();
  assert.ok(await recovered(203));
  for (const [caller, action, width] of [['cli','screen',237], ['mcp','cabin_screenshot',246]]) {
    await step(`guest.preview_id = 'retry-${width}'; window.cached = '${fixture(width)}'; window.failNext = 'get_overview'; syncCabin({payload:{latest_event:{caller:'${caller}', action:'${action}', cabin:'demo', ok:true, preview_id:'retry-${width}'}}})`);
    assert.ok(await failed());
    await retryRead();
    assert.ok(await recovered(width));
    assert.ok(await run(`document.body.innerText.includes('${caller.toUpperCase()} 刚刚同步 · demo 截图')`));
    assert.equal(await captures(), beforeOverlap + 4);
  }
  const reads = () => run(`calls.filter(c => c === 'read_cached_thumb').length`);
  const failedMcpNotice = async () => {
    const before = await reads();
    assert.ok(await recovered(246) && await run(`document.body.innerText.includes('MCP 刚刚同步 · demo 截图')`));
    await step(`syncCabin({payload:{reason:'events',preview_events:[],failed_previews:['demo'],
      latest_event:{caller:'mcp',action:'cabin_screenshot',cabin:'demo',ok:false,duration_ms:1,ts:1,summary:'failed'}}})`);
    assert.ok(await recovered(246) && await run(`!document.body.innerText.includes('刚刚同步')`));
    assert.equal(await reads(), before);
    assert.equal(await captures(), beforeOverlap + 4);
  };
  await failedMcpNotice();
  const beforeExec = await reads();
  await step(`window.failNext = 'read_cached_thumb'; syncCabin({payload:{latest_event:{caller:'cli',action:'exec',cabin:'demo',ok:true}}})`);
  assert.equal(await reads(), beforeExec, '普通同步不应重读已解码的同版本缓存');
  assert.ok(await recovered(246));
  await step(`window.failNext = 'get_overview'; window.dispatchEvent(new Event('focus'))`);
  assert.ok(await recovered(246), '聚焦时概览失败不应丢掉已解码的画面');
  await step(`syncCabin({payload:{latest_event:{caller:'mcp',action:'cabin_screenshot',cabin:'demo',ok:false}}})`);
  assert.ok(await recovered(246) && await run(`!document.body.innerText.includes('刚刚同步')`));
  for (const [caller, action] of [['cli','screen'],['mcp','cabin_screenshot']]) {
    for (const fail of [false, true]) {
      await step(`guest.preview_path = null; window.cached = null; syncCabin({})`);
      await step(`window.failNext = 'get_overview'; syncCabin({payload:{latest_event:{caller:'cli',action:'screen_export',cabin:'demo',ok:true}}})`);
      assert.ok(await run(`!!document.querySelector('.viewport-standby') && !document.querySelector('.toast.err')`));
      await step(`window.holdOverview = true; window.dispatchEvent(new Event('focus'))`);
      await step(`guest.preview_path = 'demo.jpg'; guest.preview_id = '${caller}-290'; window.cached = '${fixture(290)}'; syncCabin({payload:{latest_event:{caller:'${caller}',action:'${action}',cabin:'demo',ok:true,preview_id:'${caller}-290'}}})`);
      await step(`window.dispatchEvent(new Event('focus')); document.dispatchEvent(new Event('visibilitychange'))`);
      await step(`window.failNext = ${fail ? "'get_overview'" : 'null'}; releaseOverview()`);
      if (fail) {
        assert.ok(await failed());
        await retryRead();
      } else assert.ok(await run(`document.body.innerText.includes('刚刚同步')`));
      assert.ok(await recovered(290));
      await step(`guest.preview_id = '${caller}-319'; window.cached = '${fixture(319)}'; window.failNext = ${fail ? "'get_overview'" : 'null'};
        syncCabin({payload:{preview_events:[{caller:'${caller}',action:'${action}',cabin:'demo',ok:true,preview_id:'${caller}-319'}],
          latest_event:{caller:'cli',action:'screen_export',cabin:'demo',ok:true}}});
        window.dispatchEvent(new Event('focus'))`);
      if (fail) {
        assert.ok(await failed());
        await retryRead();
      } else assert.ok(await run(`document.body.innerText.includes('刚刚同步 · demo 截图')`));
      assert.ok(await recovered(319));
      assert.equal(await captures(), beforeOverlap + 4);
    }
  }
  await step(`window.good = cached; guest.preview_id = 'bad-jpeg'; window.cached = 'data:image/jpeg;base64,/9j/2Q=='; syncCabin({})`);
  assert.ok(await run(`!!document.querySelector('.viewport-standby') && !document.querySelector('.hero-thumb-img') && document.querySelector('.toast.err')?.textContent.includes('预览读取失败')`));
  await step(`window.retryAction = document.querySelector('.toast-action-btn'); syncCabin({payload:{reason:'registry'}})`);
  assert.ok(await run(`retryAction?.isConnected && retryAction.textContent.includes('重新读取')`), '概览刷新不应卸载仍有效的重读按钮');
  await step(`window.cached = good; Array.from(document.querySelectorAll('.toast button')).find(b => b.textContent.includes('重新读取')).click()`);
  assert.ok(await run(`!document.querySelector('.toast.err') && document.querySelector('.hero-thumb-img').naturalHeight === 16`));
  assert.equal(await captures(), beforeOverlap + 4, '修复旧缓存不应截图');
  // A newer JPEG cannot acknowledge an earlier PNG publication, even if
  // it belongs to the same cabin. Use real image formats and distinct pixels.
  await step(`window.picture = (type, width) => {
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = 13;
    const ctx = canvas.getContext('2d'); ctx.fillStyle = type === 'png' ? 'red' : 'blue';
    ctx.fillRect(0,0,width,13); return canvas.toDataURL('image/' + type);
  };
  window.publish = id => syncCabin({payload:{latest_event:{caller:'cli',action:'screen',cabin:'demo',ok:true,preview_id:id}}});
  guest.preview_path = 'demo.png'; guest.preview_id = 'png-1'; window.cached = picture('png',101);
  window.failNext = 'read_cached_thumb'; publish('png-1')`);
  assert.ok(await failed());
  await retryRead();
  assert.ok(await recovered(101) && await run(`document.body.innerText.includes('CLI 刚刚同步 · demo 截图')`));
  await step(`guest.preview_path = 'demo.jpg'; guest.preview_id = 'desktop-2'; window.cached = picture('jpeg',102); publish('png-1')`);
  assert.ok(await recovered(102) && await run(`!document.body.innerText.includes('刚刚同步')`));
  await step(`guest.preview_unreadable = true; guest.preview_id = null; guest.preview_path = null; syncCabin({})`);
  assert.ok(await failed());
  await step(`document.querySelector('[aria-label="关闭提示"]').click()`);
  for (let i = 0; i < 2; i++) {
    await step(`window.dispatchEvent(new Event('focus'))`);
    assert.ok(await run(`!document.querySelector('.toast.err') && !document.querySelector('.hero-thumb-img')`));
  }
  await step(`guest.preview_unreadable = false; guest.preview_id = 'desktop-2'; guest.preview_path = 'demo.jpg'; syncCabin({})`);
  assert.ok(await recovered(102));
  // An old MCP success has no publication id, even when batched after a new CLI shot.
  await step(`window.legacy = {caller:'mcp',action:'cabin_screenshot',cabin:'demo',ok:true};
    guest.preview_id = 'mixed'; window.cached = picture('png',118);
    syncCabin({payload:{latest_event:legacy,preview_events:[{caller:'cli',action:'screen',cabin:'demo',ok:true,preview_id:'mixed'},legacy]}})`);
  const confirmedCLI = () => run(`document.body.innerText.includes('CLI 刚刚同步 · demo 截图') && !document.body.innerText.includes('MCP 刚刚同步')`);
  assert.ok(await recovered(118) && await confirmedCLI());
  await step(`syncCabin({payload:{latest_event:legacy}})`);
  assert.ok(await recovered(118) && await confirmedCLI());
  await step(`window.resumeReads = []; window.holdRead = true; guest.preview_id='delayed-cli'; window.cached=picture('png',119); publish('delayed-cli')`);
  assert.equal(await run('resumeReads.length'), 1);
  await step(`syncCabin({payload:{latest_event:legacy}}); resumeReads.shift()()`);
  assert.ok(await recovered(119) && await confirmedCLI());
  const recoverLifecycle = async (change, expected) => {
    await step(`guest.running=true; window.guests=[guest]; guest.preview_id='previous'; guest.preview_path='demo.png'; window.cached=picture('png',120); syncCabin({})`);
    assert.ok(await recovered(120));
    await step(`window.resumeReads=[]; window.holdRead=true; guest.preview_id='pending'; window.cached=picture('png',121); syncCabin({})`);
    assert.equal(await run('resumeReads.length'), 1);
    await step(`window.holdRead=true; syncCabin({})`);
    assert.equal(await run('resumeReads.length'), 2);
    await step(`window.holdOverview=true; syncCabin({})`);
    await step(`window.overviewFailures=2; ${change}; syncCabin({payload:{reason:'registry'}}); releaseOverview()`);
    assert.ok(await run(`overviewFailures === 1 && !document.querySelector('.hero-thumb-img')`));
    // If the pre-event overview were accepted it would start another read.
    await step('resumeReads.shift()()');
    assert.ok(await run(`!document.querySelector('.hero-thumb-img')`));
    await new Promise(r => setTimeout(r, 1100));
    assert.ok(await run(`overviewFailures === 0 && !document.querySelector('.hero-thumb-img')`));
    // No more events or user actions. Only the failed overview's retry can converge.
    await new Promise(r => setTimeout(r, 2100));
    assert.ok(await run(expected), change);
    await step('resumeReads.shift()()');
    assert.ok(await run(expected), '迟到读取不能恢复前实例');
    assert.equal(await captures(), 8);
  };
  await recoverLifecycle('guest.running=false', `document.querySelector('.viewport-standby')?.innerText.includes('已停止') && !document.querySelector('.hero-thumb-img')`);
  await recoverLifecycle('window.guests=[]', `!document.querySelector('.viewport-hud') && !document.querySelector('.hero-thumb-img')`);
  await recoverLifecycle(`guest.preview_id='rebuilt'; window.cached=picture('png',122)`, `document.querySelector('.hero-thumb-img')?.naturalWidth === 122`);
  const mixedPublication = async (caller, first, width) => {
    const action = caller === 'cli' ? 'screen' : 'cabin_screenshot';
    await step(`guest.running=true; window.guests=[guest]; guest.preview_id='mixed-${width}';
      guest.preview_path='demo.png'; window.cached=picture('png',${width});
      window.resumeReads=[]; window.holdRead=${!first};
      if (${first}) syncCabin({payload:{reason:'runtime',preview_events:[],failed_previews:[]}})`);
    if (first) assert.ok(await recovered(width));
    const before = await run(`calls.filter(c => c==='list_cabin_events').length`);
    await step(`syncCabin({payload:{reason:'events',failed_previews:[],
      preview_events:[{caller:'${caller}',action:'${action}',cabin:'demo',ok:true,preview_id:guest.preview_id}],
      latest_event:{caller:'mcp',action:'cabin_status',cabin:'demo',ok:true}}})`);
    assert.ok(await run(`calls.filter(c => c==='list_cabin_events').length > ${before}`));
    const history = `syncCabin({payload:{reason:'events',latest_event:null,preview_events:[],failed_previews:[]}})`;
    if (!first) {
      assert.equal(await run('resumeReads.length'), 1);
      await step(history);
      await step('resumeReads.shift()()');
    }
    const confirmed = () => run(`document.body.innerText.includes('${caller.toUpperCase()} 刚刚同步 · demo 截图') && !document.body.innerText.includes('刚刚同步 · cabin_status')`);
    assert.ok(await recovered(width) && await confirmed(), `${caller} first=${first}`);
    await step(history);
    assert.ok(await confirmed());
    await step(`syncCabin({payload:{reason:'events',preview_events:[],failed_previews:['demo'],latest_event:{caller:'mcp',action:'cabin_screenshot',cabin:'demo',ok:false}}})`);
    assert.ok(await recovered(width) && await run(`!document.body.innerText.includes('刚刚同步 · demo 截图')`));
    assert.equal(await captures(), 8);
  };
  for (const [i, caller] of ['cli', 'mcp'].entries()) {
    await mixedPublication(caller, true, 130 + i * 2);
    await mixedPublication(caller, false, 131 + i * 2);
  }
  // Start with a stable, acknowledged picture. Audit traffic must not hide
  // lifecycle events, revoke healthy reads or postpone recovery indefinitely.
  await step(`window.auditCount=0; window.ordinaryAudit = () => {
    ++auditCount; syncCabin({payload:{reason:'events', preview_events:[],
      latest_event:{caller:'mcp',action:'cabin_status',cabin:'demo',ok:true}}});
  }; window.auditTimer=setInterval(ordinaryAudit,350)`);
  const stableLifecycle = async (change, expected) => {
    await step(`window.slowOverview=false; guest.running=true; window.guests=[guest]; guest.preview_id='stable'; guest.preview_path='demo.png'; window.cached=picture('png',127); publish('stable')`);
    assert.ok(await recovered(127) && await confirmedCLI());
    await step(`window.slowOverview=true; window.overviewFailures=2; window.beforeAudit=auditCount; ${change};
      syncCabin({payload:{reason:'registry',latest_event:{caller:'mcp',action:'cabin_status',cabin:'demo',ok:true}}})`);
    assert.ok(await run(`overviewFailures===1 && !document.querySelector('.hero-thumb-img')`));
    await new Promise(r => setTimeout(r, 1200));
    assert.ok(await run(`overviewFailures===0 && !document.querySelector('.hero-thumb-img')`));
    await new Promise(r => setTimeout(r, 2500));
    assert.ok(await run(`auditCount-beforeAudit>=9 && (${expected})`), change);
    assert.equal(await captures(), 8);
  };
  await stableLifecycle('guest.running=false', `document.querySelector('.viewport-standby')?.innerText.includes('已停止') && !document.querySelector('.hero-thumb-img')`);
  await stableLifecycle('window.guests=[]', `!document.querySelector('.viewport-hud') && !document.querySelector('.hero-thumb-img')`);
  await stableLifecycle(`guest.preview_id='new-instance'; window.cached=picture('png',128)`, `document.querySelector('.hero-thumb-img')?.naturalWidth===128`);
  await step(`guest.preview_id='during-traffic'; window.cached=picture('png',129); window.beforeAudit=auditCount;
    syncCabin({payload:{reason:'events',latest_event:{caller:'cli',action:'screen',cabin:'demo',ok:true,preview_id:guest.preview_id}}})`);
  await new Promise(r => setTimeout(r, 1100));
  assert.ok(await run('auditCount-beforeAudit>=3') && await recovered(129) && await confirmedCLI());
  await step(`clearInterval(auditTimer); window.slowOverview=false`);
  // The watchdog saw the same healthy signature both times, while get_overview
  // observed an error. Do not send any further IPC events to rescue the view.
  await step(`guest.preview_unreadable=true; guest.preview_path=null; guest.preview_id=null; publish('self-recovered')`);
  assert.ok(await failed());
  await step(`guest.preview_unreadable=false; guest.preview_path='demo.png'; guest.preview_id='self-recovered'; window.cached=picture('png',123)`);
  await new Promise(r => setTimeout(r, 3000));
  assert.ok(await recovered(123) && await confirmedCLI());
  for (const replacement of ['missing', 'different']) {
    await step(`guest.preview_unreadable=true; guest.preview_path=null; guest.preview_id=null; publish('prior-publication')`);
    assert.ok(await failed());
    await step(`guest.preview_unreadable=false; guest.preview_path=${replacement === 'missing' ? 'null' : "'demo.jpg'"}; guest.preview_id=${replacement === 'missing' ? 'null' : "'replacement'"}; window.cached=picture('jpeg',125); syncCabin({})`);
    assert.ok(await run(`!document.body.innerText.includes('刚刚同步')`));
    await step(`guest.preview_id='prior-publication'; guest.preview_path='demo.png'; window.cached=picture('png',124); syncCabin({})`);
    assert.ok(await recovered(124) && await run(`!document.body.innerText.includes('刚刚同步')`));
  }
  // Hold a cache read across stop and deletion. The lifecycle must move
  // immediately, and releasing that old image must not repopulate the view.
  await step(`window.resumeReads = []; guest.preview_id = 'new-before-stop'; window.holdRead = true; syncCabin({})`);
  assert.equal(await run('resumeReads.length'), 1);
  await step(`window.lifecycleButton = text => Array.from(document.querySelectorAll('button')).find(b => !b.disabled && b.textContent.trim() === text); lifecycleButton('停止').click()`);
  assert.ok(await run(`!calls.includes('stop_cabin') && !!lifecycleButton('确认停止') && document.querySelector('[role=alertdialog]').innerText.includes('中断')`));
  assert.deepEqual(await run(`(${auditModalSurface})()`), []);
  await step(`lifecycleButton('取消').click()`);
  assert.ok(await run(`!calls.includes('stop_cabin') && guest.running`));
  await step(`lifecycleButton('停止').click()`);
  await step(`lifecycleButton('确认停止').click()`);
  assert.ok(await run(`calls.includes('stop_cabin') && !!lifecycleButton('启动计算舱')`));
  assert.ok(await run(`document.querySelector('.viewport-standby')?.innerText.includes('已停止') && !document.querySelector('.hero-thumb-img')`));
  await step(`window.holdRead = true; lifecycleButton('启动计算舱').click()`);
  assert.ok(await run(`!!lifecycleButton('启动并接管') && !calls.includes('start_cabin') && !document.querySelector('.modal input[type=checkbox]:checked')`));
  assert.ok(await run(`Array.from(document.querySelectorAll('.modal label, .modal button')).every(e => {
    const r=e.getBoundingClientRect(); return r.width>0 && r.left>=0 && r.right<=innerWidth && r.top>=0 && r.bottom<=innerHeight && e.scrollWidth<=e.clientWidth+1;
  })`));
  assert.deepEqual(await run(`(${auditModalSurface})()`), []);
  await step(`window.proxyRisk = {blocked:true,snapshot:{proxy:{host:'127.0.0.1',port:7890},reachable:false,detected_clients:['FlClash']}}; lifecycleButton('启动并接管').click()`);
  assert.ok(await run(`!!lifecycleButton('仍要启动') && !calls.includes('start_cabin') &&
    document.querySelector('[role=alertdialog]').innerText.includes('暂时无法连接') &&
    !/断网|几秒|FlClash/.test(document.querySelector('[role=alertdialog]').innerText) &&
    getComputedStyle(document.querySelector('.hero-viewport')).backgroundColor === 'rgb(0, 0, 0)'`));
  assert.deepEqual(await run(`(${auditModalSurface})()`), []);
  await step(`lifecycleButton('取消').click(); window.proxyRisk = {blocked:false,risk:'low',snapshot:{proxy:{host:'127.0.0.1',port:7890},reachable:true,is_loopback:true}}`);
  assert.ok(await run(`!document.querySelector('.modal-backdrop') && !calls.includes('start_cabin')`));
  await step(`lifecycleButton('启动计算舱').click()`);
  await step(`document.querySelector('.modal input[type=checkbox]').click()`);
  await step(`lifecycleButton('启动并接管').click()`);
  assert.deepEqual(await run('guest.running_mode'), {native:true, isolate_audio:false, isolate_clipboard:true});
  assert.ok(await run(`calls.includes('start_cabin') && !!lifecycleButton('停止')`));
  assert.equal(await run('resumeReads.length'), 2);
  await step('resumeReads.shift()()');
  assert.ok(await run(`!document.querySelector('.hero-thumb-img')`));
  assert.equal(await run('resumeReads.length'), 1);
  await step('window.guests = []; syncCabin({})');
  assert.ok(await run(`!document.querySelector('.viewport-hud')`));
  await step('window.guests = [guest]; guest.preview_path = null; guest.preview_id = null; window.cached = null; syncCabin({})');
  await step('resumeReads.shift()()');
  assert.ok(await run(`!!document.querySelector('.viewport-standby') && !document.querySelector('.hero-thumb-img') && !document.querySelector('.toast.err')`));
  assert.equal(await captures(), 8, '重建同名舱不触发截图');
  const shares = await run(`calls.filter(x=>x==='open_cabin_desktop').length`);
  const showPreview = () => step(`guest.preview_id = 'sample-'+calls.length; guest.preview_path='demo.png'; window.cached=picture('png',220); syncCabin({})`);
  const clearPreview = () => step(`guest.preview_id=null; guest.preview_path=null; window.cached=null; syncCabin({})`);
  assert.ok(await run(`!document.querySelector('.hud-btn.primary') && !!lifecycleButton('接管')`));
  await showPreview();
  for (const [index, selector] of ['.topbar', '.viewport-hud'].entries()) {
    const button = `Array.from(document.querySelectorAll('${selector} button')).find(b => b.textContent.trim() === '接管')`;
    assert.ok(await run(`!!(${button}) && !/原生窗口|Tart/.test((${button}).title)`));
    await step(`(${button}).click()`);
    assert.equal(await run(`calls.filter(x=>x==='focus_native_window').length`), index + 1);
  }
  assert.equal(await run(`calls.filter(x=>x==='open_cabin_desktop').length`), shares);
  await clearPreview();
  // desktopModeControls: live and next launch must remain independent.
  await step(`window.toggleSetting = label => document.querySelector('[role=switch][aria-label="'+label+'"]').click(); toggleSetting('共享剪贴板')`);
  assert.ok(await run(`!guest.desktop_mode.isolate_clipboard && guest.running_mode.isolate_clipboard && !!lifecycleButton('重启并应用')`));
  await step(`lifecycleButton('重启并应用').click()`);
  assert.ok(await run(`!!lifecycleButton('确认重启') && document.body.innerText.includes('未保存')`));
  assert.deepEqual(await run(`(${auditModalSurface})()`), []);
  await step(`lifecycleButton('取消').click(); lifecycleButton('剪贴板').click()`);
  assert.ok(await run(`document.querySelector('.guide-card').innerText.includes('当前已隔离')`));
  await step(`lifecycleButton('恢复当前设置').click()`);
  assert.ok(await run(`guest.desktop_mode.isolate_clipboard && !lifecycleButton('重启并应用')`));
  await step(`window.failNext='save_desktop_mode'; toggleSetting('共享声音')`);
  assert.ok(await run(`!guest.desktop_mode.isolate_audio && document.querySelector('.toast.err') && calls.filter(c=>c==='start_cabin').length===1`));
  await step(`lifecycleButton('手动接管').click(); guest.preview_isolated = true; window.cached = picture('png',123); syncCabin({})`);
  await step(`document.querySelector('.viewport-standby summary').click()`);
  assert.ok(await run(`document.querySelector('.viewport-standby')?.innerText.includes('升级 CLI') && !document.querySelector('.hero-thumb-img')`));
  assert.equal(await captures(), 8);
  await step(`guest.preview_id = 'older'; guest.preview_path = 'demo.png'; window.cached = picture('png',231); window.holdRead = true; syncCabin({})`);
  assert.equal(await run('resumeReads.length'), 1);
  await step(`shotButton().click()`);
  await step(`window.failNext = 'get_overview'; complete(true); window.cached = picture('jpeg',413)`);
  assert.ok(await failed());
  await step('resumeReads.shift()()');
  assert.ok(await failed(), '手动发布后旧读取不能移除重读提示');
  await retryRead();
  assert.ok(await recovered(413));
  assert.equal(await captures(), 9, '重读只访问已发布的缓存');
  // detachableWindow: upgrade leaves a legacy process alone; next boot is silent.
  await step(`guest.window_runtime=true; guest.running_mode.native=false; guest.desktop_mode.native=true; syncCabin({})`);
  assert.ok(await run(`!lifecycleButton('接管') && !!lifecycleButton('屏幕共享') && !document.querySelector('[aria-label="打开窗口"]')`));
  await step(`lifecycleButton('停止').click()`);
  await step(`lifecycleButton('确认停止').click()`);
  await step(`lifecycleButton('启动计算舱').click()`);
  assert.deepEqual(await run('guest.running_mode'), {native:false, isolate_audio:false, isolate_clipboard:true});
  assert.ok(await run(`!document.querySelector('.modal-backdrop') && document.querySelectorAll('[role=switch]').length===2 && document.body.innerText.includes('任务继续运行')`));
  await showPreview();
  for (const selector of ['.topbar', '.viewport-hud']) {
    await step(`window.focusArgs=null; Array.from(document.querySelectorAll('${selector} button')).find(b=>b.textContent.trim()==='接管').click()`);
    assert.deepEqual(await run('focusArgs'), {name:'demo',instance:'vm-1',runningPid:71});
  }
  assert.equal(await run(`calls.filter(x=>x==='open_cabin_desktop').length`), shares);
  assert.equal(await run(`calls.filter(x=>x==='start_cabin').length`), 2);
  assert.ok(await run(`lastStart.allowProxyRisk === false && !document.querySelector('[role=alertdialog]')`), '可达的本地代理不弹窗，不自动授权');
  assert.equal(await captures(), 9);
  await step(`document.querySelector('[title="新建计算舱"]').click()`);
  const enter = name => step(`{
    const input = document.querySelector('.modal input.input');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, '${name}');
    input.dispatchEvent(new Event('input', {bubbles:true}));
  }`);
  await enter('DEMO');
  assert.ok(await run(`document.querySelector('.modal .btn-primary').disabled && document.querySelector('.modal .field-error')?.innerText.includes('不区分大小写')`));
  await enter('demo-new');
  assert.ok(await run(`!document.querySelector('.modal .btn-primary').disabled && !document.querySelector('.modal .field-error')`));
  await step(`document.querySelector('.modal .btn-primary').click()`);
  assert.equal(await run(`calls.filter(c => c === 'create_cabin').length`), 1);
  // loginOwnership: a late account check must never endorse another boot of the same VM.
  assert.ok(await run(`!calls.includes('verify_login') && !calls.includes('login_public_key')`));
  await step(`lifecycleButton('查看登录公钥').click()`);
  assert.ok(await run(`document.querySelector('.login-guide code').textContent.length === 808 && document.querySelector('.login-guide').scrollWidth <= document.querySelector('.login-guide').clientWidth+1`));
  await step(`lifecycleButton('验证登录').click()`);
  assert.deepEqual(await run('loginArgs'), {name:'demo',instance:'vm-1',runningPid:71});
  await step(`guest.running_pid=72; syncCabin({})`);
  await step(`finishLogin('stale-user')`);
  assert.ok(await run(`!document.body.innerText.includes('stale-user') && !!lifecycleButton('验证登录')`));
  await step(`lifecycleButton('验证登录').click()`);
  await step(`finishLogin('current-user')`);
  assert.ok(await run(`document.querySelector('.login-access').innerText.includes('current-user')`));
  // preparationDialogs: both actions require a readable confirmation, never run on cancel.
  for (const image of [false,true]) {
    await step(`window.guests=[]; window.prep={registered_cabins:0, running_vms:[], inventory_available:true, available_bases:[], checks:[{id:'tart',status:'${image?'ok':'error'}',hint:'brew install cirruslabs/cli/tart'},{id:'ssh_key',status:'ok'},{id:'base_images',status:'warn',hint:'tart pull ghcr.io/cirruslabs/macos-sequoia-base:latest'}]}; syncCabin({})`);
    for (const width of [880,1180]) {
      await cdp.send('Emulation.setDeviceMetricsOverride', {width, height:700, deviceScaleFactor:2, mobile:false});
      await step(`lifecycleButton('${image?'查看下载大小':'使用 Homebrew 安装'}').click()`);
      assert.ok(await run(`document.activeElement.textContent==='取消' && document.querySelector('[role=alertdialog]').innerText.includes('${image?'23.8 GiB':'不会下载系统镜像'}')`));
      assert.deepEqual(await run(`(${auditModalSurface})()`), []);
      await step(`lifecycleButton('取消').click()`);
      assert.ok(await run(`!calls.includes('run_preparation')`));
    }
  }
  console.log('    ✅ 生产工作台：自动截图零次，导航防重入，成功与失败可重试，同名舱不复用旧图；登录归属、安装与下载确认通过');
}

async function main() {
  const index = JSON.parse(fs.readFileSync(path.join(SB_DIR, "index.json"), "utf8"));
  const stories = Object.values(index.entries || {}).filter((e) => e.type === "story");
  assert.ok(stories.length > 0, "Storybook index.json 中没有可执行 Story");

  const { srv, port: httpPort } = await startStaticServer();
  server = srv;

  const cdpPort = 9330 + Math.floor(Math.random() * 400);
  userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), "cabin-ui-audit-"));

  // macOS Apple Silicon 严禁传入 --disable-gpu，避免 backdrop-filter 与合成卡死
  chromeProc = spawn(
    CHROME_BIN,
    [
      "--headless=new",
      `--remote-debugging-port=${cdpPort}`,
      `--user-data-dir=${userDataDir}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1180,780",
      "about:blank",
    ],
    { stdio: "ignore" }
  );

  const wsUrl = await waitForCdp(cdpPort);
  const cdp = new CdpClient(wsUrl);
  await cdp.ready;
  await cdp.send("Page.enable");
  await cdp.send("Runtime.enable");
  // Keep the live workbench in the foreground so Chrome does not throttle
  // its retry timers. Storybook can render independently in the original tab.
  const target = await fetch(`http://127.0.0.1:${cdpPort}/json/new?about:blank`, { method: 'PUT' });
  const workbench = new CdpClient((await target.json()).webSocketDebuggerUrl);
  await workbench.ready;
  await workbench.send('Page.enable');
  await workbench.send('Runtime.enable');
  await workbench.send('Emulation.setDeviceMetricsOverride', {width: 880, height: 700, deviceScaleFactor: 2, mobile: false});
  await workbench.send('Page.bringToFront');
  await Promise.all([auditStories(cdp, httpPort, stories), auditManualPreview(workbench)]);
  workbench.close();
  cdp.close();
  srv.close();
  cleanup();
  process.exit(0);
}

async function auditStories(cdp, httpPort, stories) {
  const viewports = [
    { width: 1180, height: 780, label: "1180x780" },
    { width: 880, height: 700, label: "880x700" },
  ];

  const failures = [];
  let totalRows = 0;

  for (const vp of viewports) {
    await cdp.send("Emulation.setDeviceMetricsOverride", {
      width: vp.width,
      height: vp.height,
      deviceScaleFactor: 2,
      mobile: false,
    });

    for (const story of stories) {
      cdp.exceptions = [];
      const url = `http://127.0.0.1:${httpPort}/iframe.html?id=${encodeURIComponent(story.id)}&viewMode=story`;
      await cdp.send("Page.navigate", { url });

      let ready = false;
      for (let i = 0; i < 40; i++) {
        const r = await cdp.send("Runtime.evaluate", {
          expression: `(() => { const n = document.getElementById("storybook-root"); return !!(n && n.children.length > 0); })()`,
          returnByValue: true,
        });
        if (r.result?.value === true) {
          ready = true;
          break;
        }
        await new Promise((res) => setTimeout(res, 100));
      }
      if (!ready) {
        failures.push(`[${vp.label} | ${story.title} / ${story.name}] 4s 内未完成渲染`);
        continue;
      }
      await new Promise((res) => setTimeout(res, 60));

      const evalRes = await cdp.send("Runtime.evaluate", {
        expression: AUDIT_EXPR,
        returnByValue: true,
      });
      const payload = evalRes.result?.value || { issues: ["审计表达式未返回结果"], checkedRows: 0 };
      totalRows += payload.checkedRows || 0;

      for (const ex of cdp.exceptions) {
        failures.push(`[${vp.label} | ${story.title} / ${story.name}] 运行期异常: ${ex}`);
      }
      for (const iss of payload.issues || []) {
        failures.push(`[${vp.label} | ${story.title} / ${story.name}] ${iss}`);
      }
    }
  }

  if (failures.length > 0) {
    throw new Error(`DOM 几何与可读性审计失败（共 ${failures.length} 项问题）：\n${failures.join('\n')}`);
  }

  console.log(
    `    ✅ 全状态 DOM 几何与可读性审计通过（${stories.length} 个 Story × ${viewports.length} 视口 · ${totalRows} 条列表/检查行 · 零溢界/零裁切/零内部术语泄露）`
  );
}

main().catch((err) => {
  console.error("❌ audit_ui_layout 执行失败:", err);
  cleanup();
  process.exit(1);
});
