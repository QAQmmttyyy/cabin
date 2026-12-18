#!/usr/bin/env python3
"""One stdio session across a timeout and a supervisor interval. No boot, switch or screenshot."""
import json
import os
import secrets
import signal
import subprocess
import sys
import time


def main(binary, name):
    if not __debug__:
        raise RuntimeError('Run without -O')
    proc = subprocess.Popen([binary, 'mcp'], start_new_session=True, text=True,
                            stdin=subprocess.PIPE, stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)

    def shutdown(*_):
        if proc.returncode is None:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
        os._exit(124)

    signal.signal(signal.SIGALRM, shutdown)
    signal.signal(signal.SIGTERM, shutdown)
    signal.alarm(105)
    sequence = 0

    def rpc(method, **params):
        nonlocal sequence
        sequence += 1
        request = dict(jsonrpc='2.0', method=method, params=params, id=sequence)
        proc.stdin.write(json.dumps(request) + '\n')
        proc.stdin.flush()
        reply = json.loads(proc.stdout.readline())
        assert reply.get('id') == sequence and not reply['result'].get('isError'), f'failed {method} #{sequence}'
        return reply['result']

    def resource(uri):
        return json.loads(rpc('resources/read', uri=uri)['contents'][0]['text'])

    def identity():
        data = resource(f'cabin://cabin/{name}/status')
        state = data['status']
        assert state['running'] and state['running_pid'] and state['ip'] and 'vnc_password' not in state
        assert data['network']['online']
        return [state[k] for k in ('instance_key', 'running_pid', 'ip', 'running_mode', 'preview_id')]

    def execute(command, timeout=4):
        result = rpc('tools/call', name='cabin_exec', arguments=dict(name=name, command=command, timeout_secs=timeout))
        return json.loads(result['content'][0]['text'])

    try:
        rpc('initialize', protocolVersion='2025-03-26', capabilities={}, clientInfo={'name':'continuity', 'version':'1'})
        proc.stdin.write(json.dumps(dict(jsonrpc='2.0', method='notifications/initialized')) + '\n')
        original = identity()
        proof = 'continuity-' + secrets.token_hex(8)
        start = time.monotonic()
        # timeoutRecovery: exit 124 must be a failed activity, not a broken transport.
        assert execute('/bin/sleep 5', 1)['exit_code'] == 124
        elapsed = time.monotonic() - start
        assert 1 <= elapsed < 4, f'timeout took {elapsed:.2f}s'
        latencies = []
        for i in range(13):
            if i:
                time.sleep(4)
            token = f'{proof}-{i}'
            tick = time.monotonic()
            out = execute(f'printf %s {token}')
            assert out['exit_code'] == 0 and out['stdout'] == token
            latencies.append(round(1000 * (time.monotonic() - tick)))
            if i == 0:
                events = [e for e in resource('cabin://events') if e['action'] == 'cabin_exec' and e['cabin'] == name]
                assert events[0]['ok'] and not events[1]['ok'], 'timeout incorrectly recorded as success'
                assert '124' in events[1]['summary'] and proof not in events[0]['summary'], 'command leaked into activity'
            if i in (6, 12):
                assert identity() == original, 'instance, address, equipment or preview changed'
        proc.stdin.close()
        assert proc.wait(timeout=5) == 0
        print(f'✅ timeoutRecovery：{elapsed:.2f}s 返回超时，同一 MCP 连接连续 {len(latencies)} 次执行正确，耗时 {min(latencies)}–{max(latencies)} ms，实例、网络及预览保持不变')
    finally:
        if proc.returncode is None:
            try:
                os.killpg(proc.pid, signal.SIGKILL)
            except ProcessLookupError:
                pass
            proc.wait(timeout=3)
        signal.alarm(0)


if __name__ == '__main__':
    main(*sys.argv[1:])
    sys.exit(0)
