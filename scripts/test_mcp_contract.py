#!/usr/bin/env python3
"""
Cabin MCP 全协议契约测试（独立临时 CABIN_HOME，零污染本机数据）
覆盖：协议版本协商、通知零回包、ping、tools/list、resources/list+read、
prompts/list+get、以及标准 JSON-RPC / Tool 错误码契约。
"""
import json
import os
from pathlib import Path
import re
import socket
import stat
import subprocess
import sys
import tempfile
import threading


def send_batch(
    cabin_bin: str,
    cabin_home: str,
    payloads: list[str],
    extra_env: dict[str, str] | None = None,
) -> list[dict]:
    env = os.environ.copy()
    env["CABIN_HOME"] = cabin_home
    env.pop("CABIN_ALLOW_PROXY_RISK", None)
    if extra_env:
        env.update(extra_env)
    p = subprocess.Popen(
        [cabin_bin, "mcp"],
        stdin=subprocess.PIPE,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        text=True,
        env=env,
    )
    out, err = p.communicate("\n".join(payloads) + "\n", timeout=20)
    assert p.returncode == 0, f"cabin mcp exited {p.returncode}: {err}"
    return [json.loads(line) for line in out.splitlines() if line.strip()]


class EphemeralLoopbackProxy:
    def __init__(self) -> None:
        self.sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        self.sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        self.sock.bind(("127.0.0.1", 0))
        self.sock.listen(8)
        self.sock.settimeout(0.2)
        self.port = self.sock.getsockname()[1]
        self._stop = threading.Event()
        self._thread = threading.Thread(target=self._serve, daemon=True)
        self._thread.start()

    def _serve(self) -> None:
        while not self._stop.is_set():
            try:
                conn, _ = self.sock.accept()
                conn.close()
            except socket.timeout:
                continue
            except OSError:
                break

    def close(self) -> None:
        self._stop.set()
        try:
            self.sock.close()
        except OSError:
            pass
        self._thread.join(timeout=1.0)


def write_exec(path: str, content: str) -> None:
    with open(path, "w", encoding="utf-8") as f:
        f.write(content)
    os.chmod(path, os.stat(path).st_mode | stat.S_IXUSR | stat.S_IXGRP | stat.S_IXOTH)


def verify_proxy_guard_mcp_wiring(cabin_bin: str) -> None:
    with tempfile.TemporaryDirectory(prefix="cabin-mcp-proxy-guard-") as tmp:
        fake_bin = os.path.join(tmp, "fake-bin")
        os.makedirs(fake_bin, exist_ok=True)
        state_file = os.path.join(tmp, "tart-state.json")
        with open(state_file, "w", encoding="utf-8") as f:
            json.dump(
                {
                    "vms": {
                        "test-gold": {
                            "source": "local",
                            "running": False,
                            "cpu": 2,
                            "memory": 4096,
                            "disk": 50,
                            "size": 20,
                        }
                    }
                },
                f,
            )
        fake_tart = os.path.join(fake_bin, "tart")
        write_exec(
            fake_tart,
            f"""#!/usr/bin/env python3
import json, sys
STATE = {state_file!r}
def load():
    with open(STATE, "r", encoding="utf-8") as f: return json.load(f)
def save(d):
    with open(STATE, "w", encoding="utf-8") as f: json.dump(d, f)
a = sys.argv[1:]
if a[0] == "--version": print("2.28.0-fake"); sys.exit(0)
d = load(); vms = d["vms"]
if a[0] == "list":
    print(json.dumps([{{"Name": k, "Source": v["source"], "State": "running" if v["running"] else "stopped", "Running": v["running"], "Disk": v["disk"], "Size": v["size"]}} for k, v in sorted(vms.items())]))
elif a[0] == "get":
    v = vms[a[1]]
    print(json.dumps({{"CPU": v["cpu"], "Memory": v["memory"], "Disk": v["disk"], "Size": str(v["size"]), "State": "running" if v["running"] else "stopped", "Running": v["running"], "Display": "1440x900", "OS": "darwin"}}))
elif a[0] == "clone":
    vms[a[2]] = dict(vms[a[1]]); vms[a[2]]["running"] = False; save(d)
elif a[0] == "set":
    save(d)
elif a[0] == "run":
    vms[a[-1]]["running"] = True; save(d)
elif a[0] == "stop":
    vms[a[1]]["running"] = False; save(d)
elif a[0] == "delete":
    vms.pop(a[1], None); save(d)
elif a[0] == "rename":
    vms[a[2]] = vms.pop(a[1]); save(d)
elif a[0] == "ip":
    if vms.get(a[1], {{}}).get("running"): print("192.168.64.88"); sys.exit(0)
    sys.exit(1)
""",
        )
        fake_ssh = os.path.join(fake_bin, "ssh")
        write_exec(
            fake_ssh,
            """#!/usr/bin/env python3
import sys, os, pathlib
a = sys.argv[1:]
if 'StrictHostKeyChecking=accept-new' in a:
    import shlex
    path = next(v.split('=',1)[1] for v in a if v.startswith('UserKnownHostsFile='))
    pathlib.Path(shlex.split(path)[0]).write_text('cabin ssh-ed25519 fixture')
    sys.exit(0)
probe = os.getenv('QA_NETWORK')
if probe and '-N' in a:
    (pathlib.Path(os.environ['CABIN_HOME'])/'unwanted-rebuild').touch()
if ("-O" in a and "exit" in a) or ("-N" in a and "-R" in a): sys.exit(0)
cmd = a[-1] if a else ""
if "sw_vers -productVersion" in cmd:
    print("OS=15.4\\nGOOGLE=ok\\nVNC=ok\\nGIT=2.47.0\\nNODE=v22.0.0\\nRUST=1.85.0\\nPI=1.0.0\\nAUDIO_CTL=ok\\nBLACKHOLE=ok")
elif "nc -z -w 1 127.0.0.1" in cmd and "echo OK" in cmd:
    if probe == 'ssh': sys.exit(255)
    if probe == 'boot':
        samples = pathlib.Path(os.environ['CABIN_HOME'])/'boot-port'
        with samples.open('a') as f: f.write('p')
        if samples.read_text() == 'p': sys.exit(255)
    print("OK")
elif "curl -sI" in cmd:
    if probe == 'dns': sys.exit(6)
    if probe == 'timeout' or (probe and 'google.com' in cmd): sys.exit(28)
    if probe and 'github.com' not in cmd: sys.exit(1)
    print("HTTP/2 200")
else:
    print(f"MCP_FAKE_SSH:{cmd}")
""",
        )
        with open(os.path.join(tmp, "config.json"), "w", encoding="utf-8") as f:
            json.dump({"max_active_cabins": 1, "default_ssh_key": None, "tart_bin": fake_tart}, f)

        listener = EphemeralLoopbackProxy()
        try:
            extra_env = {
                "PATH": f"{fake_bin}:{os.environ.get('PATH', '')}",
                "HTTPS_PROXY": f"http://127.0.0.1:{listener.port}",
                "HTTP_PROXY": f"http://127.0.0.1:{listener.port}",
            }
            # Use a private scutil fixture, never the developer's live system proxy.
            write_exec(os.path.join(fake_bin, 'scutil'), '#!/bin/sh\necho HTTPSEnable : 1\necho HTTPSProxy : 127.0.0.1\necho HTTPSPort : "$QA_PORT"\n')
            down = socket.socket()
            down.bind(('127.0.0.1', 0))
            extra_env['QA_PORT'] = str(down.getsockname()[1])
            # 1. An explicit risky start authorizes only that boot. A snapshot
            # must not stop the running VM if it cannot safely restart it.
            resps = send_batch(
                cabin_bin,
                tmp,
                [
                    json.dumps(
                        {
                            "jsonrpc": "2.0",
                            "id": 1,
                            "method": "tools/call",
                            "params": {
                                "name": "cabin_create",
                                "arguments": {"name": "demo", "base_image": "test-gold"},
                            },
                        }
                    ),
                    json.dumps(
                        {
                            "jsonrpc": "2.0",
                            "id": 2,
                            "method": "tools/call",
                            "params": {
                                "name": "cabin_start",
                                "arguments": {"name": "demo", "wait_secs": 5},
                            },
                        }
                    ),
                    json.dumps(
                        {
                            "jsonrpc": "2.0",
                            "id": 3,
                            "method": "tools/call",
                            "params": {
                                "name": "cabin_start",
                                "arguments": {
                                    "name": "demo",
                                    "wait_secs": 5,
                                    "allow_proxy_risk": True,
                                },
                            },
                        }
                    ),
                    json.dumps({'jsonrpc':'2.0', 'id':40, 'method':'tools/call', 'params':{
                        'name':'cabin_snapshot', 'arguments':{'name':'demo','tag':'snap1'}}}),
                    json.dumps({'jsonrpc':'2.0', 'id':50, 'method':'resources/read', 'params':{'uri':'cabin://cabins'}}),
                ],
                extra_env=extra_env,
            )
            by_id = {r["id"]: r["result"] for r in resps}
            assert "isError" not in by_id[1], by_id[1]
            assert by_id[2].get("isError") is True and "宿主机代理保护阻止启动" in by_id[2]["content"][0]["text"], by_id[2]
            assert "isError" not in by_id[3], by_id[3]
            # snapshotPreflight: no baseline exists after the explicitly allowed start.
            assert by_id[40].get('isError') and '未停止' in by_id[40]['content'][0]['text']
            kept = json.loads(by_id[50]['contents'][0]['text'])[0]
            assert kept['running'] and not kept['snapshots']
            down.close()
            extra_env['QA_PORT'] = str(listener.port)
            resps.extend(send_batch(cabin_bin, tmp, [
                json.dumps({'jsonrpc':'2.0','id':4,'method':'tools/call','params':{
                    'name':'cabin_snapshot','arguments':{'name':'demo','tag':'snap1'}}}),
                json.dumps({'jsonrpc':'2.0','id':5,'method':'resources/read','params':{'uri':'cabin://cabins'}}),
            ], extra_env))
            by_id = {r['id']:r['result'] for r in resps}
            assert "isError" not in by_id[4], by_id[4]
            cabins_after_snap = json.loads(by_id[5]["contents"][0]["text"])
            assert cabins_after_snap[0]["running"] is True, cabins_after_snap
            assert any(s["tag"] == "snap1" for s in cabins_after_snap[0]["snapshots"]), cabins_after_snap

            assert 'vnc_password' not in json.dumps(resps), '普通 MCP 响应不应包含密码字段'
            registry = os.path.join(tmp, 'registry.json')
            with open(registry) as f:
                saved = json.load(f)
            sentinel = 'credential-test-only'
            saved['cabins']['demo']['vnc_password'] = sentinel
            with open(registry, 'w') as f:
                json.dump(saved, f)
            queries = [('tools/call', {'name':'cabin_list','arguments':{}}),
                       ('resources/read', {'uri':'cabin://cabins'}),
                       ('resources/read', {'uri':'cabin://cabin/demo/status'})]
            results = send_batch(cabin_bin, tmp, [json.dumps({'jsonrpc':'2.0','id':i,'method':method,'params':params})
                                                   for i,(method,params) in enumerate(queries, 1)], extra_env)
            assert len(results) == len(queries)
            for response in results:
                text = json.dumps(response['result'])
                assert 'demo' in text and 'instance_key' in text and 'vnc_password' not in text and sentinel not in text
            with open(registry) as f:
                assert json.load(f)['cabins']['demo']['vnc_password'] == sentinel

            healthy = send_batch(cabin_bin, tmp, [json.dumps({
                'jsonrpc':'2.0', 'id':i, 'method':'tools/call',
                'params':{'name':tool, 'arguments':args},
            }) for i, tool, args in [(6,'cabin_stop',{'name':'demo'}), (7,'cabin_start',{'name':'demo','wait_secs':5})]], extra_env)
            assert len(healthy)==2 and all('isError' not in r['result'] for r in healthy), healthy
            with open(os.path.join(tmp, 'logs', 'demo-proxy-guard.json')) as f:
                base = json.load(f)
            assert base['had_active_proxy'] and base['proxy']['port']==listener.port, base

            # coldPortRecovery: a successful login can precede a transient SSH failure.
            restarted = send_batch(cabin_bin, tmp, [json.dumps({
                'jsonrpc':'2.0', 'id':i, 'method':'tools/call',
                'params':{'name':tool, 'arguments':args},
            }) for i, tool, args in [(1,'cabin_stop',{'name':'demo'}), (2,'cabin_start',{'name':'demo','wait_secs':5})]],
                {**extra_env, 'QA_NETWORK':'boot'})
            assert len(restarted)==2 and all('isError' not in r['result'] for r in restarted)
            with open(os.path.join(tmp, 'boot-port')) as f:
                assert f.read() == 'pp', 'coldPortRecovery: first SSH failure skipped a read-only retry'
            assert not os.path.exists(os.path.join(tmp, 'unwanted-rebuild'))

            # defaultNoSwitch: the ordinary start tool must not stop another project's VM.
            quota = send_batch(cabin_bin, tmp, [json.dumps({
                'jsonrpc':'2.0', 'id':i, 'method':'tools/call', 'params':{'name':tool, 'arguments':args},
            }) for i,tool,args in [(1,'cabin_create',{'name':'other','base_image':'test-gold'}),
                                   (2,'cabin_start',{'name':'other','wait_secs':1}), (3,'cabin_list',{})]], extra_env)
            assert not quota[0]['result'].get('isError') and quota[1]['result'].get('isError')
            guests = json.loads(quota[2]['result']['content'][0]['text'])
            assert {guest['name']:guest['running'] for guest in guests} == {'demo':True,'other':False}
            # scopedSwitch: even an explicit switch cannot stop an external VM, multiple
            # projects or a process whose ownership cannot be established.
            with open(state_file) as f:
                original = json.load(f)
            for case in ('mixed', 'external', 'unverified'):
                before = json.loads(json.dumps(original))
                if case != 'unverified':
                    before['vms']['personal'] = dict(before['vms']['test-gold'], running=True)
                if case == 'external':
                    before['vms']['cabin-demo']['running'] = False
                with open(state_file, 'w') as f:
                    json.dump(before, f)
                result = send_batch(cabin_bin, tmp, [json.dumps({
                    'jsonrpc':'2.0', 'id':4, 'method':'tools/call', 'params':{'name':'cabin_start',
                    'arguments':{'name':'other','auto_switch':True,'wait_secs':1}},
                })], extra_env)
                with open(state_file) as f:
                    assert json.load(f) == before, f'{case}: explicit switch stopped an unconfirmed VM'
                assert result[0]['result'].get('isError'), case
            # multiSiteContinuity: an external check failing is not a broken SSH bridge.
            for scenario, online, expected in [('fallback',True,'外网正常'), ('dns',False,'域名解析'),
                                                ('timeout',False,'两个站点'), ('ssh',False,'未能确认')]:
                result = send_batch(cabin_bin, tmp, [json.dumps({
                    'jsonrpc':'2.0', 'id':8, 'method':'tools/call',
                    'params':{'name':'cabin_net_sync','arguments':{'name':'demo'}},
                })], {**extra_env, 'QA_NETWORK':scenario})
                state = json.loads(result[0]['result']['content'][0]['text'])
                assert state['online'] == online and expected in state['summary'], (scenario,state)
                assert not os.path.exists(os.path.join(tmp, 'unwanted-rebuild'))
            # 2. 注入漂移基线 -> cabin_exec 拦截 -> cabin_check 可用 -> cabin_exec(acknowledge_proxy_change=true) 脱困
            guard_file = os.path.join(tmp, "logs", "demo-proxy-guard.json")
            with open(guard_file, "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "cabin": "demo",
                        "recorded_at": 1,
                        "had_active_proxy": True,
                        "proxy": {"host": "127.0.0.1", "port": 1},
                        "system_proxy_enabled": True,
                        "detected_clients": ["FlClashCore"],
                    },
                    f,
                )
            resps2 = send_batch(
                cabin_bin,
                tmp,
                [
                    json.dumps(
                        {
                            "jsonrpc": "2.0",
                            "id": 10,
                            "method": "tools/call",
                            "params": {
                                "name": "cabin_exec",
                                "arguments": {"name": "demo", "command": "echo nope"},
                            },
                        }
                    ),
                    json.dumps(
                        {
                            "jsonrpc": "2.0",
                            "id": 11,
                            "method": "tools/call",
                            "params": {"name": "cabin_check", "arguments": {"name": "demo"}},
                        }
                    ),
                    json.dumps(
                        {
                            "jsonrpc": "2.0",
                            "id": 12,
                            "method": "tools/call",
                            "params": {
                                "name": "cabin_exec",
                                "arguments": {
                                    "name": "demo",
                                    "command": "echo recovered-via-mcp",
                                    "acknowledge_proxy_change": True,
                                },
                            },
                        }
                    ),
                ],
                extra_env=extra_env,
            )
            by_id2 = {r["id"]: r["result"] for r in resps2}
            assert by_id2[10].get("isError") is True and "acknowledge_proxy_change" in by_id2[10]["content"][0]["text"], by_id2[10]
            assert "isError" not in by_id2[11], by_id2[11]
            check_payload = json.loads(by_id2[11]["content"][0]["text"])
            assert any(c["id"] == "host_proxy_guard" and c["status"] == "warn" for c in check_payload["checks"]), check_payload
            assert "isError" not in by_id2[12], by_id2[12]
            exec_payload = json.loads(by_id2[12]["content"][0]["text"])
            assert exec_payload["exit_code"] == 0 and "recovered-via-mcp" in exec_payload["stdout"], exec_payload
        finally:
            listener.close()


def check_release_guides(binary, version, tools, resources, templates, prompts):
    root = Path(__file__).resolve().parents[1]
    help_text = subprocess.check_output([binary, '--help'], text=True, timeout=5)
    commands = set(re.findall(r'^  ([a-z][a-z-]*)\s', help_text.split('子命令:\n')[-1], re.M))
    assert {'login-check', 'snapshot', 'rollback', 'open'} <= commands
    fixture = (root / 'desktop/src/stories/fixtures.ts').read_text().split('const MOCK_MCP_PROBE_OK:')[1].split('};')[0]
    assert f'server_version: "{version}"' in fixture
    # The Agent & MCP story shows one cabin, which adds its own status resource.
    for key, count in [('tool', len(tools)), ('resource', len(resources) + 1), ('prompt', len(prompts))]:
        assert f'{key}_count: {count},' in fixture, f'Storybook {key} count differs from MCP'
    assert (root / 'docs/INSTALL.txt').read_text().startswith(f'Cabin {version} ·')
    base = f'https://github.com/QAQmmttyyy/cabin/releases/download/v{version}/'
    for file in ['README.md', 'README.en.md']:
        text = (root / file).read_text()
        for asset in [f'Cabin-{version}-macos-arm64.dmg', 'SHA256SUMS.txt']:
            assert f']({base}{asset})' in text, f'{file}: missing {asset}'
        for link in re.findall(r'\]\(([^)]+)\)|src="([^"]+)"', text):
            path = ''.join(link).split('#')[0]
            if path and '://' not in path:
                assert (root / path).is_file(), f'{file}: missing {path}'
        assert re.search(rf'<summary>{len(tools)} (?:个 )?MCP ', text)
        config = json.loads(re.search(r'```json\n(.*?)\n```', text, re.S)[1])['mcpServers']['cabin']
        assert config == {'command': '/Users/demo/.local/bin/cabin', 'args': ['mcp']}
        for item in [*tools, *resources, *templates, *prompts, *commands]:
            assert f'`{item}`' in text, f'{file}: missing {item}'
        assert not re.search(r'cabin (?:pull \S+ |dispatch [^`\n]*--workdir )~/', text), f'{file}: host expands guest path'
        # A rollback leaves the VM stopped. Check the actual order, including across fenced blocks.
        running = set()
        steps = re.findall(r'^cabin (start|stop|rollback|snapshot|exec|dispatch|open|screen|pull|login-check) ([\w-]+)', text, re.M)
        assert {'snapshot', 'rollback', 'login-check', 'exec'} <= {op for op, _ in steps}
        for op, name in steps:
            if op == 'start':
                running.add(name)
            elif op in ('stop', 'rollback'):
                running.discard(name)
            elif op != 'snapshot':
                assert name in running, f'{file}: {op} requires a running {name}'
    print('    ✅ releaseGuides：双语下载、命令顺序、资源、MCP 与示例数据一致')


def check_snapshot_guidance(binary, tools, dev, gui):
    help_text = subprocess.check_output([binary, '--help'], text=True, timeout=5)
    skill = subprocess.check_output([binary, 'skill', 'show'], text=True, timeout=5)
    assert skill.strip() == (Path(__file__).resolve().parents[1] / 'skills/cabin/SKILL.md').read_text().strip()
    for text in [help_text, skill, tools['cabin_snapshot']['description'], dev, gui]:
        assert '短暂停机' in text and '秒级' not in text, 'missing snapshot downtime warning'
    for text in [help_text, skill, tools['cabin_rollback']['description'], gui]:
        assert '保持停止' in text, 'missing stopped state after rollback'
    assert '明确授权' in dev and '明确授权' in gui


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
                json.dumps({"jsonrpc": "2.0", "id": 12, "method": "tools/call", "params": {"name": "cabin_open", "arguments": {"name": "demo"}}}),
                json.dumps({"jsonrpc": "2.0", "id": 13, "method": "tools/call", "params": {"name": "cabin_open", "arguments": {"name": "demo", "user_requested": False}}}),
                "{not-valid-json",
            ],
        )

        # notifications/initialized 不得回包，共 14 个响应
        assert len(resps) == 14, f"expected 14 responses, got {len(resps)}"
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
            "cabin_open",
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
        assert "user_requested" in tools["cabin_open"]["inputSchema"]["required"]
        assert tools["cabin_open"]["inputSchema"]["properties"]["user_requested"]["const"] is True
        assert "allow_proxy_risk" in tools["cabin_start"]["inputSchema"]["properties"], tools["cabin_start"]
        assert tools['cabin_start']['inputSchema']['properties']['auto_switch']['default'] is False
        assert "acknowledge_proxy_change" in tools["cabin_exec"]["inputSchema"]["properties"], tools["cabin_exec"]
        assert "acknowledge_proxy_change" in tools["cabin_dispatch"]["inputSchema"]["properties"], tools["cabin_dispatch"]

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

        templates = [t['uriTemplate'] for t in by_id[5]['result']['resourceTemplates']]
        check_release_guides(cabin_bin, init['serverInfo']['version'], tools, res_uris, templates, prompts)

        gui = send_batch(cabin_bin, tmp, [json.dumps({
            'jsonrpc': '2.0', 'id': 14, 'method': 'prompts/get',
            'params': {'name': 'gui-e2e-verify', 'arguments': {'cabin': 'demo'}},
        })])[0]['result']['messages'][0]['content']['text']
        check_snapshot_guidance(cabin_bin, tools, prompt_text, gui)

        # 错误契约校验
        assert by_id[9]["error"]["code"] == -32601, by_id[9]
        assert by_id[10]["error"]["code"] == -32602, by_id[10]
        assert by_id[11]["result"]["isError"] is True, by_id[11]
        for index in (12, 13):
            result = by_id[index]["result"]
            assert result["isError"] and "仅在用户明确要求接管" in result["content"][0]["text"], result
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

        # 3. MCP 代理保护真实进程接线端到端验收（start 拦截/放行 · snapshot 保活 · exec 熔断与脱困 · check 可用）
        verify_proxy_guard_mcp_wiring(cabin_bin)

        print(
            f"    ✅ MCP 全协议契约与代理保护接线通过（{len(tools)} 工具 · {len(res_uris)} 基础资源 · {len(prompts)} 工作流 · 错误码完备）"
        )


if __name__ == "__main__":
    main()
