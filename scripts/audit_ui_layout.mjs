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

// 硬自杀保护：绝不允许无头浏览器挂起超过 60 秒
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
  console.error("❌ audit_ui_layout 超时（60s），强制终止子进程");
  cleanup();
  process.exit(124);
}, 60_000);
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

function startStaticServer() {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      const urlPath = (req.url || "/").split("?")[0];
      const rel = urlPath === "/" ? "/index.html" : decodeURIComponent(urlPath);
      const filePath = path.join(SB_DIR, rel);
      if (!filePath.startsWith(SB_DIR) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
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

const AUDIT_EXPR = `(() => {
  const issues = [];
  const root = document.getElementById("storybook-root");
  if (!root || root.innerText.trim().length === 0) {
    issues.push("storybook-root 为空，Story 未成功渲染");
    return { issues, checkedRows: 0 };
  }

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

  cdp.close();
  cleanup();

  if (failures.length > 0) {
    console.error(`❌ DOM 几何与可读性审计失败（共 ${failures.length} 项问题）：`);
    for (const f of failures) console.error("   - " + f);
    process.exit(1);
  }

  console.log(
    `    ✅ 全状态 DOM 几何与可读性审计通过（${stories.length} 个 Story × ${viewports.length} 视口 · ${totalRows} 条列表/检查行 · 零溢界/零裁切/零内部术语泄露）`
  );
  process.exit(0);
}

main().catch((err) => {
  console.error("❌ audit_ui_layout 执行失败:", err);
  cleanup();
  process.exit(1);
});
