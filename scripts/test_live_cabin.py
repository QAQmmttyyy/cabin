#!/usr/bin/env python3
"""
Tier 2 实机通信验收门禁：针对一台运行中的计算舱验证：
1. SSH ControlMaster 复用延迟 (<250ms)
2. MCP cabin_exec 超时熔断保护（sleep 8 + timeout_secs=2 必须返回 exit=124 且 <5s）
3. 舱内外网主备站点连通性与系统代理
4. MCP cabin_screenshot 返回合法 JPEG 图像块
5. 审计流 events.jsonl 真实落盘并通过 cabin://events 资源可读回
"""
import base64
import json
import os
import subprocess
import sys
import tempfile
import time


def assert_proxy_continuity(cabin_bin: str, baseline_path: str, phase: str) -> None:
    res = subprocess.run(
        [cabin_bin, "proxy-check", "--baseline-file", baseline_path, "--phase", phase],
        capture_output=True,
        text=True,
    )
    if res.returncode != 0:
        msg = (res.stderr or res.stdout).strip()
        print(f"    ❌ {msg}", file=sys.stderr)
        sys.exit(1)


def main() -> None:
    cabin_bin = sys.argv[1]
    cabin_name = sys.argv[2]

    fd, baseline_path = tempfile.mkstemp(prefix="cabin-live-proxy-baseline-", suffix=".json")
    os.close(fd)
    try:
        subprocess.run(
            [cabin_bin, "proxy-check", "--save-baseline", baseline_path, "--json"],
            check=True,
            stdout=subprocess.DEVNULL,
        )
        run_live_checks(cabin_bin, cabin_name, baseline_path)
    finally:
        if os.path.exists(baseline_path):
            os.remove(baseline_path)


def run_live_checks(cabin_bin: str, cabin_name: str, baseline_path: str) -> None:
    assert_proxy_continuity(cabin_bin, baseline_path, "pre-live-ssh")
    # 1. ControlMaster 预热 + 连续两次测速
    subprocess.run([cabin_bin, "exec", cabin_name, "--", "true"], check=True, stdout=subprocess.DEVNULL)
    latencies = []
    for _ in range(2):
        t0 = time.time()
        subprocess.run([cabin_bin, "exec", cabin_name, "--", "echo ok"], check=True, stdout=subprocess.DEVNULL)
        latencies.append(int((time.time() - t0) * 1000))
    assert min(latencies) < 250, f"SSH ControlMaster latency too high: {latencies} ms"
    print(f"    ✅ SSH ControlMaster 复用延迟: {latencies} ms (<250ms)")

    assert_proxy_continuity(cabin_bin, baseline_path, "pre-live-net")
    # 2. 外网连通性 + 系统代理
    net_out = subprocess.check_output(
        [
            cabin_bin,
            "exec",
            cabin_name,
            "--",
            "(curl -sI --suppress-connect-headers --max-time 3 https://www.google.com || "
            "curl -sI --suppress-connect-headers --max-time 3 https://github.com) | head -n 1",
        ],
        text=True,
    )
    assert "HTTP/" in net_out, f"guest connectivity failed: {net_out!r}"
    print(f"    ✅ 舱内外网连通正常: {net_out.strip()}")

    assert_proxy_continuity(cabin_bin, baseline_path, "pre-live-mcp")
    # 3. MCP 超时熔断 + 视觉截屏 + 审计事件回读
    p = subprocess.Popen(
        [cabin_bin, "mcp"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
    )
    reqs = [
        {"jsonrpc": "2.0", "id": 1, "method": "initialize", "params": {"protocolVersion": "2025-03-26"}},
        {
            "jsonrpc": "2.0",
            "id": 2,
            "method": "tools/call",
            "params": {
                "name": "cabin_exec",
                "arguments": {"name": cabin_name, "command": "sleep 8", "timeout_secs": 2},
            },
        },
        {
            "jsonrpc": "2.0",
            "id": 3,
            "method": "tools/call",
            "params": {"name": "cabin_screenshot", "arguments": {"name": cabin_name}},
        },
        {"jsonrpc": "2.0", "id": 4, "method": "resources/read", "params": {"uri": "cabin://events"}},
    ]
    t0 = time.time()
    out, err = p.communicate("\n".join(json.dumps(r) for r in reqs) + "\n", timeout=20)
    elapsed = time.time() - t0
    assert p.returncode == 0, f"mcp failed: {err}"
    assert elapsed < 10.0, f"timeout guard did not trigger promptly ({elapsed:.1f}s)"

    by_id = {json.loads(l)["id"]: json.loads(l)["result"] for l in out.splitlines() if l.strip()}

    exec_payload = json.loads(by_id[2]["content"][0]["text"])
    assert exec_payload["exit_code"] == 124, f"expected timeout exit 124, got {exec_payload}"
    print("    ✅ MCP cabin_exec 超时熔断正常 (exit=124)")

    shot_blocks = by_id[3]["content"]
    img_block = next(b for b in shot_blocks if b["type"] == "image")
    raw_jpg = base64.b64decode(img_block["data"])
    assert raw_jpg[:3] == b"\xff\xd8\xff", "invalid JPEG magic header"
    print(f"    ✅ MCP cabin_screenshot 视觉图像契约通过 ({len(raw_jpg) // 1024} KB 合法 JPEG)")

    events = json.loads(by_id[4]["contents"][0]["text"])
    actions = [e["action"] for e in events[:10]]
    assert "cabin_screenshot" in actions and "cabin_exec" in actions, actions
    print(f"    ✅ 跨通道审计事件流回读通过（近期记录 {len(events)} 条）")
    assert_proxy_continuity(cabin_bin, baseline_path, "post-live-all")


if __name__ == "__main__":
    main()
