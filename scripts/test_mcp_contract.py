#!/usr/bin/env python3
"""
Cabin MCP 全协议契约测试（独立临时 CABIN_HOME，零污染本机数据）
覆盖：协议版本协商、通知零回包、ping、tools/list、resources/list+read、
prompts/list+get、以及标准 JSON-RPC / Tool 错误码契约。
"""
import json
import os
import subprocess
import sys
import tempfile


def send_batch(cabin_bin: str, cabin_home: str, payloads: list[str]) -> list[dict]:
    env = os.environ.copy()
    env["CABIN_HOME"] = cabin_home
    p = subprocess.Popen(
        [cabin_bin, "mcp"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    out, err = p.communicate("\n".join(payloads) + "\n", timeout=15)
    assert p.returncode == 0, f"cabin mcp exited {p.returncode}: {err}"
    return [json.loads(line) for line in out.splitlines() if line.strip()]


def main() -> None:
    cabin_bin = sys.argv[1]
    with tempfile.TemporaryDirectory(prefix="cabin-mcp-contract-") as tmp:
        # 1. 协议版本协商 + notifications/initialized 不回包 + ping + tools/resources/prompts
        resps = send_batch(
            cabin_bin,
            tmp,
            [
                json.dumps(
                    {
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "initialize",
                        "params": {"protocolVersion": "2025-06-18"},
                    }
                ),
                json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"}),
                json.dumps({"jsonrpc": "2.0", "id": 2, "method": "ping"}),
                json.dumps({"jsonrpc": "2.0", "id": 3, "method": "tools/list"}),
                json.dumps({"jsonrpc": "2.0", "id": 4, "method": "resources/list"}),
                json.dumps({"jsonrpc": "2.0", "id": 5, "method": "resources/templates/list"}),
                json.dumps({"jsonrpc": "2.0", "id": 6, "method": "resources/read", "params": {"uri": "cabin://cabins"}}),
                json.dumps({"jsonrpc": "2.0", "id": 7, "method": "prompts/list"}),
                json.dumps(
                    {
                        "jsonrpc": "2.0",
                        "id": 8,
                        "method": "prompts/get",
                        "params": {
                            "name": "isolated-dev-workflow",
                            "arguments": {"cabin": "demo", "task": "run tests"},
                        },
                    }
                ),
                # 错误契约：未知方法 / 未知资源 / 工具缺参 / 非法 JSON
                json.dumps({"jsonrpc": "2.0", "id": 9, "method": "unknown/method"}),
                json.dumps({"jsonrpc": "2.0", "id": 10, "method": "resources/read", "params": {"uri": "cabin://invalid"}}),
                json.dumps({"jsonrpc": "2.0", "id": 11, "method": "tools/call", "params": {"name": "cabin_exec", "arguments": {}}}),
                "{not-valid-json",
            ],
        )

        # notifications/initialized 不得回包，共 12 个响应
        assert len(resps) == 12, f"expected 12 responses, got {len(resps)}"
        by_id = {r.get("id"): r for r in resps}

        # initialize
        init = by_id[1]["result"]
        assert init["protocolVersion"] == "2025-06-18", init
        assert init["serverInfo"]["name"] == "cabin", init
        assert "tools" in init["capabilities"] and "resources" in init["capabilities"] and "prompts" in init["capabilities"]

        # ping
        assert by_id[2]["result"] == {}, by_id[2]

        # tools/list
        tools = {t["name"]: t for t in by_id[3]["result"]["tools"]}
        required_tools = {
            "cabin_doctor",
            "cabin_list",
            "cabin_create",
            "cabin_start",
            "cabin_stop",
            "cabin_exec",
            "cabin_dispatch",
            "cabin_screenshot",
            "cabin_snapshot",
            "cabin_rollback",
            "cabin_push",
            "cabin_pull",
            "cabin_check",
            "cabin_net_sync",
            "cabin_events",
            "cabin_delete",
        }
        missing = required_tools - set(tools.keys())
        assert not missing, f"missing MCP tools: {missing}"
        assert "allow_proxy_risk" in tools["cabin_start"]["inputSchema"]["properties"], tools["cabin_start"]

        # resources
        res_uris = {r["uri"] for r in by_id[4]["result"]["resources"]}
        assert (
            "cabin://cabins" in res_uris
            and "cabin://blueprints" in res_uris
            and "cabin://events" in res_uris
        ), res_uris
        assert len(by_id[5]["result"]["resourceTemplates"]) >= 2
        cabins_json = json.loads(by_id[6]["result"]["contents"][0]["text"])
        assert isinstance(cabins_json, list)

        # prompts
        prompts = {p["name"] for p in by_id[7]["result"]["prompts"]}
        assert "isolated-dev-workflow" in prompts and "gui-e2e-verify" in prompts
        prompt_text = by_id[8]["result"]["messages"][0]["content"]["text"]
        assert "demo" in prompt_text and "run tests" in prompt_text

        # 错误契约校验
        assert by_id[9]["error"]["code"] == -32601, by_id[9]
        assert by_id[10]["error"]["code"] == -32602, by_id[10]
        assert by_id[11]["result"]["isError"] is True, by_id[11]
        assert by_id[None]["error"]["code"] == -32700, by_id[None]

        # 2. 确认旧版本客户端协商回退正常
        old = send_batch(
            cabin_bin,
            tmp,
            [
                json.dumps(
                    {
                        "jsonrpc": "2.0",
                        "id": 1,
                        "method": "initialize",
                        "params": {"protocolVersion": "2024-11-05"},
                    }
                )
            ],
        )
        assert old[0]["result"]["protocolVersion"] == "2024-11-05"

        print(
            f"    ✅ MCP 全协议契约通过（{len(tools)} 工具 · {len(res_uris)} 基础资源 · {len(prompts)} 工作流 · 错误码完备）"
        )


if __name__ == "__main__":
    main()
