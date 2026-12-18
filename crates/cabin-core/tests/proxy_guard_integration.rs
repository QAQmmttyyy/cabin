#[cfg(test)]
mod proxy_guard_integration {
    use cabin_core::mcp::handle_request;
    use cabin_core::proxy_guard::{build_snapshot, load_proxy_baseline};
    use cabin_core::{
        CabinError, CabinManager, CabinPaths, CreateCabinRequest, GlobalConfig, HostProxy,
        HostProxySnapshot, StartProxyGuardOptions,
    };
    use serde_json::json;
    use std::fs;
    use std::os::unix::fs::PermissionsExt;
    use std::path::{Path, PathBuf};
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::{Arc, Mutex};
    use std::time::{SystemTime, UNIX_EPOCH};

    static PATH_LOCK: Mutex<()> = Mutex::new(());

    struct PathGuard {
        orig_path: String,
        tart_home: Option<std::ffi::OsString>,
    }

    impl PathGuard {
        fn prepend(dir: &Path) -> Self {
            let orig_path = std::env::var("PATH").unwrap_or_default();
            let next = format!("{}:{}", dir.display(), orig_path);
            std::env::set_var("PATH", next);
            let tart_home = std::env::var_os("TART_HOME");
            std::env::set_var("TART_HOME", dir);
            Self { orig_path, tart_home }
        }
    }

    impl Drop for PathGuard {
        fn drop(&mut self) {
            std::env::set_var("PATH", &self.orig_path);
            match &self.tart_home {
                Some(dir) => std::env::set_var("TART_HOME", dir),
                None => std::env::remove_var("TART_HOME"),
            }
        }
    }

    struct TestEnv {
        root: PathBuf,
        bin_dir: PathBuf,
        paths: CabinPaths,
    }

    impl TestEnv {
        fn new(label: &str) -> Self {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let root = std::env::temp_dir().join(format!(
                "cabin-pg-int-{label}-{}-{nanos}",
                std::process::id()
            ));
            let bin_dir = root.join("bin");
            let cabin_home = root.join("cabin-home");
            fs::create_dir_all(&bin_dir).expect("create bin dir");
            fs::create_dir_all(&cabin_home).expect("create cabin home");

            let state_file = root.join("tart-state.json");
            fs::write(
                &state_file,
                serde_json::to_vec_pretty(&json!({
                    "vms": {
                        "test-gold": {
                            "source": "local",
                            "running": false,
                            "cpu": 4,
                            "memory": 4096,
                            "disk": 50,
                            "size": 20
                        }
                    }
                }))
                .expect("serialize initial tart state"),
            )
            .expect("write initial tart state");

            let fake_tart = bin_dir.join("tart");
            let tart_script = format!(
                r#"#!/usr/bin/env python3
import json, os, sys

STATE_PATH = {state_path:?}

def load():
    with open(STATE_PATH, "r", encoding="utf-8") as f:
        return json.load(f)

def save(data):
    with open(STATE_PATH, "w", encoding="utf-8") as f:
        json.dump(data, f)

args = sys.argv[1:]
if not args:
    sys.exit(2)

cmd = args[0]
if cmd == "--version":
    print("2.28.0-fake")
    sys.exit(0)

data = load()
vms = data["vms"]

if cmd == "list":
    out = []
    for name, v in sorted(vms.items()):
        out.append({{
            "Name": name,
            "Source": v.get("source", "local"),
            "State": "running" if v.get("running") else "stopped",
            "Running": bool(v.get("running")),
            "Disk": int(v.get("disk", 50)),
            "Size": int(v.get("size", 20)),
        }})
    print(json.dumps(out))
elif cmd == "get":
    name = args[1]
    if name not in vms:
        print(f"vm not found: {{name}}", file=sys.stderr)
        sys.exit(1)
    v = vms[name]
    print(json.dumps({{
        "CPU": int(v.get("cpu", 2)),
        "Memory": int(v.get("memory", 4096)),
        "Disk": int(v.get("disk", 50)),
        "Size": str(v.get("size", 20)),
        "State": "running" if v.get("running") else "stopped",
        "Running": bool(v.get("running")),
        "Display": "1440x900",
        "OS": "darwin",
    }}))
elif cmd == "clone":
    src, dst = args[1], args[2]
    if src not in vms:
        print(f"src missing: {{src}}", file=sys.stderr)
        sys.exit(1)
    vms[dst] = dict(vms[src])
    vms[dst]["running"] = False
    save(data)
elif cmd == "set":
    name = args[1]
    if name not in vms:
        sys.exit(1)
    i = 2
    while i < len(args):
        if args[i] == "--cpu":
            vms[name]["cpu"] = int(args[i + 1])
            i += 2
        elif args[i] == "--memory":
            vms[name]["memory"] = int(args[i + 1])
            i += 2
        elif args[i] == "--display":
            i += 2
        else:
            i += 1
    save(data)
elif cmd == "run":
    name = args[-1]
    if name not in vms:
        sys.exit(1)
    vms[name]["running"] = True
    save(data)
elif cmd == "stop":
    name = args[1]
    if name in vms:
        vms[name]["running"] = False
        save(data)
elif cmd == "delete":
    name = args[1]
    vms.pop(name, None)
    save(data)
elif cmd == "rename":
    old, new = args[1], args[2]
    if old not in vms:
        sys.exit(1)
    vms[new] = vms.pop(old)
    save(data)
elif cmd == "ip":
    name = args[1]
    if name in vms and vms[name].get("running"):
        print("192.168.64.55")
        sys.exit(0)
    sys.exit(1)
else:
    print(f"unsupported fake tart cmd: {{args}}", file=sys.stderr)
    sys.exit(2)
"#,
                state_path = state_file.to_string_lossy()
            );
            fs::write(&fake_tart, tart_script).expect("write fake tart");
            fs::set_permissions(&fake_tart, fs::Permissions::from_mode(0o755))
                .expect("chmod fake tart");

            let fake_ssh = bin_dir.join("ssh");
            let ssh_script = r#"#!/usr/bin/env python3
import sys

args = sys.argv[1:]
if 'StrictHostKeyChecking=accept-new' in args:
    import pathlib, shlex
    path = next(v.split('=',1)[1] for v in args if v.startswith('UserKnownHostsFile='))
    pathlib.Path(shlex.split(path)[0]).write_text('cabin ssh-ed25519 fixture')
    sys.exit(0)
if "-O" in args and "exit" in args:
    sys.exit(0)
if "-N" in args and "-R" in args:
    sys.exit(0)

cmd = args[-1] if args else ""
if "sw_vers -productVersion" in cmd:
    print("OS=15.4")
    print("GOOGLE=ok")
    print("VNC=ok")
    print("GIT=2.47.0")
    print("NODE=v22.0.0")
    print("RUST=1.85.0")
    print("PI=1.0.0")
    print("AUDIO_CTL=ok")
    print("BLACKHOLE=ok")
    sys.exit(0)
if "nc -z -w 1 127.0.0.1" in cmd and "echo OK" in cmd:
    print("OK")
    sys.exit(0)
if "curl -sI" in cmd and "google.com" in cmd:
    print("HTTP/2 200")
    sys.exit(0)
if "PROXY_CONFIGURED" in cmd:
    print("PROXY_CONFIGURED")
    sys.exit(0)

print(f"FAKE_SSH_RAN:{cmd}")
sys.exit(0)
"#;
            fs::write(&fake_ssh, ssh_script).expect("write fake ssh");
            fs::set_permissions(&fake_ssh, fs::Permissions::from_mode(0o755))
                .expect("chmod fake ssh");

            let paths = CabinPaths::from_root(cabin_home);
            paths.ensure_dirs().expect("ensure dirs");
            let cfg = GlobalConfig {
                max_active_cabins: 1,
                default_ssh_key: None,
                tart_bin: Some(fake_tart.to_string_lossy().to_string()),
            };
            cfg.save(&paths).expect("save config");

            Self {
                root,
                bin_dir,
                paths,
            }
        }

        fn open_manager(
            &self,
            inspector: impl Fn() -> HostProxySnapshot + Send + Sync + 'static,
        ) -> CabinManager {
            CabinManager::open_with_paths(self.paths.clone())
                .expect("open manager")
                .with_proxy_inspector(Arc::new(inspector))
        }

        fn create_demo(&self, mgr: &CabinManager) {
            mgr.create(CreateCabinRequest {
                name: "demo".into(),
                blueprint: "macos-gui-audio".into(),
                base_image: Some("test-gold".into()),
                cpu: Some(2),
                memory_mb: Some(4096),
                ssh_user: Some("admin".into()),
                ssh_key: None,
                project: None,
                mounts: vec![],
                isolate_audio: true,
                isolate_clipboard: true,
            })
            .expect("create demo cabin");
        }
    }

    impl Drop for TestEnv {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.root);
        }
    }

    fn loopback_snap(port: u16, reachable: bool, clients: Vec<&str>) -> HostProxySnapshot {
        build_snapshot(
            Some(HostProxy {
                host: "127.0.0.1".into(),
                port,
            }),
            None,
            reachable,
            clients.into_iter().map(|s| s.to_string()).collect(),
        )
    }

    fn no_proxy_snap() -> HostProxySnapshot {
        build_snapshot(None, None, false, vec![])
    }

    #[test]
    fn recreate_never_reuses_capture() {
        let _lock = PATH_LOCK.lock().expect("path lock");
        let env = TestEnv::new("preview");
        let _path_guard = PathGuard::prepend(&env.bin_dir);
        let mgr = env.open_manager(no_proxy_snap);
        let files = [env.paths.cabin_thumb("demo"), env.paths.cabin_preview("demo")];
        env.create_demo(&mgr);
        for path in &files { fs::write(path, b"old").unwrap(); }
        let guard = fs::File::open(env.paths.sockets_dir().join("demo.preview.lock")).unwrap();
        guard.try_lock().unwrap();
        assert!(mgr.delete("demo").is_err());
        drop(guard);
        mgr.delete("demo").unwrap();
        assert!(files.iter().all(|p| !p.exists()));
        for path in &files { fs::write(path, b"orphan").unwrap(); }
        env.create_demo(&mgr);
        assert!(files.iter().all(|p| !p.exists()));
        assert!(mgr.status("demo").unwrap().preview_path.is_none());
        fs::create_dir_all(env.bin_dir.join("vms/cabin-demo")).unwrap();
        let log = env.paths.cabin_log("demo");
        fs::write(&log, b"").unwrap();
        let generation = env.paths.preview_generation("demo").unwrap().unwrap();
        for path in [env.paths.cabin_preview("demo"), env.paths.cabin_thumb("demo")] {
            fs::write(&path, b"previous instance").unwrap();
            use std::os::unix::fs::MetadataExt;
            let meta = path.metadata().unwrap();
            use sha2::{Digest, Sha256};
            use base64::Engine;
            let hash = base64::engine::general_purpose::STANDARD.encode(Sha256::digest(b"previous instance"));
            let tag = format!("{generation}:{}:{}:1:{hash}", meta.dev(), meta.ino());
            xattr::set(&path, "user.cabin.publication", tag.as_bytes()).unwrap();
        }
        assert!(mgr.cached_preview("demo").unwrap().is_some());
        let vm = env.bin_dir.join("vms/cabin-demo");
        fs::rename(&vm, env.bin_dir.join("previous")).unwrap();
        fs::create_dir(&vm).unwrap();
        assert!(mgr.cached_preview("demo").unwrap().is_none());
        fs::remove_dir(&vm).unwrap();
        fs::rename(env.bin_dir.join("previous"), &vm).unwrap();
        assert!(mgr.cached_preview("demo").unwrap().is_some());
        fs::remove_file(&log).unwrap(); // Legacy deletion unlinks the log, even within the same second.
        fs::write(&log, b"").unwrap();
        assert_ne!(env.paths.preview_generation("demo").unwrap().unwrap(), generation);
        assert!(mgr.cached_preview("demo").unwrap().is_none());
        assert!(mgr.status("demo").unwrap().preview_id.is_none());
    }

    #[test]
    fn late_legacy_images_after_first_upgrade_are_not_adopted() {
        let _lock = PATH_LOCK.lock().unwrap();
        let env = TestEnv::new("upgrade");
        let _path_guard = PathGuard::prepend(&env.bin_dir);
        let mgr = env.open_manager(no_proxy_snap);
        env.create_demo(&mgr);
        fs::create_dir_all(env.bin_dir.join("vms/cabin-demo")).unwrap();
        fs::write(env.paths.cabin_log("demo"), b"").unwrap();
        let journal = env.paths.events_log();
        mgr.record_activity("cli", "create", Some("demo"), true, 1, "create");
        let valid = fs::read(&journal).unwrap();
        let assert_isolated = || {
            let upgraded = env.open_manager(no_proxy_snap);
            for ext in ["png", "jpg"] {
                for prefix in ["", ".managed-"] {
                    fs::write(env.paths.previews_dir().join(format!("{prefix}demo.{ext}")), b"late").unwrap();
                    assert!(upgraded.cached_preview("demo").unwrap().is_none());
                    let status = upgraded.status("demo").unwrap();
                    assert!(status.preview_path.is_none() && status.preview_id.is_none());
                }
            }
        };
        assert_isolated();
        for bad in [b"\xff\n".as_slice(), b"{\n", b"\n"] {
            fs::write(&journal, [bad, &valid].concat()).unwrap();
            assert_isolated();
        }
        fs::write(&journal, &valid[..valid.len()-1]).unwrap();
        assert_isolated();
        fs::rename(&journal, journal.with_extension("jsonl.1")).unwrap();
        assert_isolated();
        mgr.record_activity("mcp", "cabin_delete", Some("DEMO"), true, 1, "deleted");
        mgr.record_activity("cli", "create", Some("demo"), true, 1, "create");
        assert_isolated();
    }

    #[test]
    fn desktop_mode_is_persistent_and_never_restarts_on_save() {
        let _lock = PATH_LOCK.lock().unwrap();
        let env = TestEnv::new("save-mode");
        let _path_guard = PathGuard::prepend(&env.bin_dir);
        let mgr = env.open_manager(no_proxy_snap);
        env.create_demo(&mgr);
        let key = mgr.status("demo").unwrap().instance_key;
        let mode = cabin_core::LaunchMode { native: true, isolate_audio: false, isolate_clipboard: false };
        assert!(mgr.screen_password("demo", "stale").is_err());
        assert_eq!(mgr.screen_password("demo", &key).unwrap(), "admin");
        assert!(mgr.save_desktop_mode("demo", "stale", mode).is_err());
        assert!(mgr.status("demo").unwrap().desktop_mode.is_none());
        mgr.save_desktop_mode("demo", &key, mode).unwrap();
        let reopened = env.open_manager(no_proxy_snap);
        let state = reopened.status("demo").unwrap();
        assert_eq!(state.desktop_mode, Some(mode));
        assert!(!state.running && state.isolate_audio && state.isolate_clipboard);
        mgr.start_with_guard("demo", false, 0, StartProxyGuardOptions::default()).unwrap();
        let next = cabin_core::LaunchMode { isolate_audio: true, ..mode };
        reopened.save_desktop_mode("demo", &key, next).unwrap();
        assert!(mgr.stop_checked("demo", Some(("stale", None))).is_err());
        assert!(mgr.stop_checked("demo", Some((&key, Some(99)))).is_err());
        assert!(mgr.focus_checked("demo", Some(("stale", 99))).is_err());
        let after = mgr.status("demo").unwrap();
        assert!(!after.window_runtime && !after.detachable);
        assert!(after.running && after.isolate_audio && after.isolate_clipboard);
        assert_eq!(after.desktop_mode, Some(next));
        let blocked = env.open_manager(|| loopback_snap(7890, false, vec!["FlClash"]));
        assert!(matches!(blocked.launch_desktop("demo", &key, next, Some(99), false, StartProxyGuardOptions::default()), Err(CabinError::ProxyStartupBlocked(_))));
        assert!(mgr.launch_desktop("demo", &key, next, Some(99), false, StartProxyGuardOptions::default()).is_err());
        assert!(mgr.status("demo").unwrap().running);
    }

    #[test]
    fn start_blocked_and_allowed_via_manager_and_mcp() {
        let _lock = PATH_LOCK.lock().expect("path lock");
        let env = TestEnv::new("start-guard");
        let _path_guard = PathGuard::prepend(&env.bin_dir);

        let mgr = env.open_manager(|| loopback_snap(7890, false, vec!["FlClash", "FlClashCore"]));
        env.create_demo(&mgr);

        // 0. 即使代理进程存在，持续不可达时仍须确认。
        let pre = mgr.assess_start_proxy_risk("demo").expect("assess pre-start");
        assert!(pre.blocked, "cold start under unreachable proxy must report blocked");
        assert_eq!(pre.snapshot.proxy.as_ref().map(|p| p.port), Some(7890));
        assert!(pre.snapshot.detected_clients.iter().any(|c| c == "FlClash"));

        // 1. CabinManager::start_with_guard 默认拦截
        let err = mgr
            .start_with_guard("demo", false, 5, StartProxyGuardOptions::default())
            .expect_err("must block risky cold start");
        assert!(matches!(err, CabinError::ProxyStartupBlocked(_)));
        let msg = err.to_string();
        assert!(msg.contains("127.0.0.1:7890"), "{msg}");
        assert!(msg.contains("--allow-proxy-risk"), "{msg}");
        assert!(!mgr.status("demo").expect("status").running, "VM must not start when blocked");
        let events = mgr.list_events(Some("demo"), 10);
        assert!(
            events.iter().any(|e| e.action == "proxy_start_blocked" && !e.ok),
            "expected proxy_start_blocked audit event: {events:?}"
        );

        // 2. MCP cabin_start 不带 allow_proxy_risk 同样拦截
        let blocked_resp = handle_request(
            &mgr,
            &json!({
                "jsonrpc": "2.0",
                "id": 1,
                "method": "tools/call",
                "params": {
                    "name": "cabin_start",
                    "arguments": { "name": "demo", "wait_secs": 5 }
                }
            }),
        )
        .expect("mcp response");
        assert_eq!(blocked_resp["result"]["isError"], true, "{blocked_resp}");
        let err_text = blocked_resp["result"]["content"][0]["text"]
            .as_str()
            .unwrap_or("");
        assert!(err_text.contains("宿主机代理保护阻止启动"), "{err_text}");
        assert!(!mgr.status("demo").expect("status").running);

        // 3. 代理恢复后无需放行，桌面预检和 MCP 都应通过，并落盘基线。
        let mgr = env.open_manager(|| loopback_snap(7890, true, vec!["FlClash", "FlClashCore"]));
        assert!(!mgr.assess_start_proxy_risk("demo").unwrap().blocked);
        let report = mgr.doctor().unwrap();
        assert!(report.checks.iter().any(|c| c.id == "host_proxy" && c.status == "ok" && !c.detail.contains("远端")));
        let allowed_resp = handle_request(
            &mgr,
            &json!({
                "jsonrpc": "2.0",
                "id": 2,
                "method": "tools/call",
                "params": {
                    "name": "cabin_start",
                    "arguments": { "name": "demo", "wait_secs": 5 }
                }
            }),
        )
        .expect("mcp response");
        assert!(
            allowed_resp["result"].get("isError").is_none(),
            "expected success: {allowed_resp}"
        );
        // 3b. 运行中的计算舱再次预检不再拦截
        let pre_running = mgr
            .assess_start_proxy_risk("demo")
            .expect("assess running cabin");
        assert!(!pre_running.blocked, "already running cabin must not be blocked");
        assert!(mgr.status("demo").expect("status").running);

        let base = load_proxy_baseline(&env.paths, "demo")
            .expect("load baseline")
            .expect("baseline exists");
        assert!(base.had_active_proxy);
        assert_eq!(
            base.proxy,
            Some(HostProxy {
                host: "127.0.0.1".into(),
                port: 7890
            })
        );
    }

    #[test]
    fn startup_rechecks_transient_proxy_without_overwriting_baseline() {
        let _lock = PATH_LOCK.lock().unwrap();
        let env = TestEnv::new("transient-proxy");
        let _path_guard = PathGuard::prepend(&env.bin_dir);
        let count = AtomicUsize::new(0);
        let mgr = env.open_manager(move || {
            let n = count.fetch_add(1, Ordering::SeqCst);
            loopback_snap(7890, n != 0 && n != 2, vec!["FlClash"])
        });
        env.create_demo(&mgr);
        let started = mgr.start_with_guard("demo", false, 5, StartProxyGuardOptions::default()).unwrap();
        assert!(started.running);
        let base = load_proxy_baseline(&env.paths, "demo").unwrap().unwrap();
        assert!(base.had_active_proxy);
        assert!(!mgr.list_events(Some("demo"), 20).iter().any(|e| e.action == "proxy_interrupted"));
        let changed = env.open_manager(|| loopback_snap(7891, true, vec![]));
        assert!(matches!(changed.start("demo", false, 0), Err(CabinError::HostProxyInterrupted(_))));
        assert_eq!(load_proxy_baseline(&env.paths, "demo").unwrap().unwrap(), base);
    }

    #[test]
    fn startup_interruption_during_wait_ready_aborts_start() {
        let _lock = PATH_LOCK.lock().expect("path lock");
        let env = TestEnv::new("startup-interrupt");
        let _path_guard = PathGuard::prepend(&env.bin_dir);

        // 第 1 次（pre-start）代理正常；第 2 次及之后（wait_ready/post-start）模拟代理进程退出且不可达
        let calls = Arc::new(AtomicUsize::new(0));
        let calls_clone = Arc::clone(&calls);
        let mgr = env.open_manager(move || {
            let n = calls_clone.fetch_add(1, Ordering::SeqCst);
            if n == 0 {
                loopback_snap(7890, true, vec!["FlClashCore"])
            } else {
                loopback_snap(7890, false, vec![])
            }
        });
        env.create_demo(&mgr);

        let err = mgr
            .start_with_guard(
                "demo",
                false,
                5,
                StartProxyGuardOptions {
                    allow_risky_start: true,
                },
            )
            .expect_err("must abort start when proxy drops during startup");
        assert!(matches!(err, CabinError::HostProxyInterrupted(_)));
        let msg = err.to_string();
        assert!(msg.contains("127.0.0.1:7890"), "{msg}");
        assert!(msg.contains("FlClashCore"), "{msg}");
        let events = mgr.list_events(Some("demo"), 10);
        assert!(
            events.iter().any(|e| e.action == "proxy_interrupted" && !e.ok),
            "expected proxy_interrupted event: {events:?}"
        );
    }

    #[test]
    fn snapshot_running_cabin_preserves_running_state_under_active_loopback_proxy() {
        let _lock = PATH_LOCK.lock().expect("path lock");
        let env = TestEnv::new("snapshot-running");
        let _path_guard = PathGuard::prepend(&env.bin_dir);

        // 宿主机持续存在活跃回环代理
        let mgr = env.open_manager(|| loopback_snap(7890, true, vec!["FlClash", "FlClashCore"]));
        env.create_demo(&mgr);

        mgr.start_with_guard(
            "demo",
            false,
            5,
            StartProxyGuardOptions {
                allow_risky_start: true,
            },
        )
        .expect("start demo");
        assert!(mgr.status("demo").expect("status").running);

        // 核心回归验证：对运行中的舱执行 snapshot，必须成功、快照落盘且舱保持 running=true
        let snap = mgr
            .snapshot("demo", "pre-upgrade", Some("before e2e".into()))
            .expect("snapshot on running cabin must not be blocked by proxy guard");
        assert_eq!(snap.tag, "pre-upgrade");
        let st = mgr.status("demo").expect("status after snapshot");
        assert!(st.running, "cabin must remain running after snapshot");
        assert!(
            st.snapshots.iter().any(|s| s.tag == "pre-upgrade"),
            "snapshot must be persisted in registry"
        );

        // MCP cabin_snapshot 路径同样不丢运行态
        let mcp_snap = handle_request(
            &mgr,
            &json!({
                "jsonrpc": "2.0",
                "id": 10,
                "method": "tools/call",
                "params": {
                    "name": "cabin_snapshot",
                    "arguments": { "name": "demo", "tag": "mcp-snap", "note": "via mcp" }
                }
            }),
        )
        .expect("mcp snapshot response");
        assert!(
            mcp_snap["result"].get("isError").is_none(),
            "mcp snapshot failed: {mcp_snap}"
        );
        let st2 = mgr.status("demo").expect("status after mcp snapshot");
        assert!(st2.running, "cabin must remain running after mcp snapshot");
        assert!(st2.snapshots.iter().any(|s| s.tag == "mcp-snap"));
    }

    #[test]
    fn rollback_stops_vm_and_clears_proxy_baseline() {
        let _lock = PATH_LOCK.lock().expect("path lock");
        let env = TestEnv::new("rollback-clean");
        let _path_guard = PathGuard::prepend(&env.bin_dir);

        let mgr = env.open_manager(|| loopback_snap(7890, true, vec!["FlClashCore"]));
        env.create_demo(&mgr);
        mgr.start_with_guard(
            "demo",
            false,
            5,
            StartProxyGuardOptions {
                allow_risky_start: true,
            },
        )
        .expect("start demo");
        mgr.snapshot("demo", "clean", None).expect("snapshot");
        assert!(load_proxy_baseline(&env.paths, "demo")
            .expect("load")
            .is_some());

        let st = mgr.rollback("demo", "clean").expect("rollback");
        assert!(!st.running, "rollback leaves cabin stopped");
        assert!(
            load_proxy_baseline(&env.paths, "demo")
                .expect("load")
                .is_none(),
            "rollback must clear stale proxy baseline"
        );
    }

    #[test]
    fn runtime_proxy_drift_blocks_exec_keeps_check_available_and_supports_recovery() {
        let _lock = PATH_LOCK.lock().expect("path lock");
        let env = TestEnv::new("runtime-recovery");
        let _path_guard = PathGuard::prepend(&env.bin_dir);

        let current_snap = Arc::new(Mutex::new(loopback_snap(7890, true, vec!["FlClashCore"])));
        let snap_reader = Arc::clone(&current_snap);
        let mgr = env.open_manager(move || {
            snap_reader
                .lock()
                .expect("read proxy snap")
                .clone()
        });
        env.create_demo(&mgr);

        mgr.start_with_guard(
            "demo",
            false,
            5,
            StartProxyGuardOptions {
                allow_risky_start: true,
            },
        )
        .expect("start demo");

        // 正常状态：exec 与只读体检均成功
        let ok_exec = mgr.exec("demo", "echo hi", false).expect("exec ok");
        assert_eq!(ok_exec.exit_code, 0);
        let ok_health = mgr.probe_guest("demo").expect("probe_guest ok");
        let pg_ok = ok_health
            .checks
            .iter()
            .find(|c| c.id == "host_proxy_guard")
            .expect("host_proxy_guard check present");
        assert_eq!(pg_ok.status, "ok");

        // 场景 A：用户正常切换宿主机代理端口 7890 -> 7897
        *current_snap.lock().expect("lock") = loopback_snap(7897, true, vec!["FlClashCore"]);

        // exec / dispatch / MCP cabin_exec 均被熔断，并给出清晰脱困指令
        let exec_err = mgr
            .exec("demo", "echo blocked", false)
            .expect_err("exec must block on proxy drift");
        assert!(matches!(exec_err, CabinError::HostProxyInterrupted(_)));
        let exec_msg = exec_err.to_string();
        assert!(exec_msg.contains("7897"), "{exec_msg}");
        assert!(exec_msg.contains("--refresh-cabin demo"), "{exec_msg}");
        assert!(exec_msg.contains("--ack-proxy-change"), "{exec_msg}");

        let dispatch_err = mgr
            .dispatch("demo", "run tests", None, None)
            .expect_err("dispatch must block on proxy drift");
        assert!(matches!(dispatch_err, CabinError::HostProxyInterrupted(_)));

        let mcp_exec_blocked = handle_request(
            &mgr,
            &json!({
                "jsonrpc": "2.0",
                "id": 20,
                "method": "tools/call",
                "params": {
                    "name": "cabin_exec",
                    "arguments": { "name": "demo", "command": "echo nope" }
                }
            }),
        )
        .expect("mcp exec blocked");
        assert_eq!(mcp_exec_blocked["result"]["isError"], true);

        // 只读体检 probe_guest 与 MCP cabin_check 不得被硬锁，且以 warn 如实报告基线漂移
        let drifted_health = mgr
            .probe_guest("demo")
            .expect("read-only probe_guest must stay available after proxy change");
        let pg_warn = drifted_health
            .checks
            .iter()
            .find(|c| c.id == "host_proxy_guard")
            .expect("host_proxy_guard warn present");
        assert_eq!(pg_warn.status, "warn");
        assert!(
            pg_warn
                .hint
                .as_deref()
                .unwrap_or("")
                .contains("--refresh-cabin demo"),
            "{pg_warn:?}"
        );

        let mcp_check_ok = handle_request(
            &mgr,
            &json!({
                "jsonrpc": "2.0",
                "id": 21,
                "method": "tools/call",
                "params": {
                    "name": "cabin_check",
                    "arguments": { "name": "demo" }
                }
            }),
        )
        .expect("mcp check");
        assert!(mcp_check_ok["result"].get("isError").is_none());

        // 脱困路径 1：显式刷新基线 refresh_proxy_baseline（无需停舱）
        let refreshed = mgr
            .refresh_proxy_baseline("demo")
            .expect("refresh proxy baseline");
        assert!(refreshed.had_active_proxy);
        assert_eq!(
            refreshed.proxy,
            Some(HostProxy {
                host: "127.0.0.1".into(),
                port: 7897
            })
        );
        assert!(mgr.status("demo").expect("status").running);
        let recovered_exec = mgr.exec("demo", "echo after-refresh", false).expect("exec recovered");
        assert_eq!(recovered_exec.exit_code, 0);
        assert!(recovered_exec.stdout.contains("after-refresh"));

        // 脱困路径 2：再次发生代理变化（用户退出代理切直连），先确认再次熔断，再经 MCP acknowledge_proxy_change=true 脱困
        *current_snap.lock().expect("lock") = no_proxy_snap();
        assert!(matches!(
            mgr.exec("demo", "echo blocked-again", false),
            Err(CabinError::HostProxyInterrupted(_))
        ));

        let mcp_exec_ack = handle_request(
            &mgr,
            &json!({
                "jsonrpc": "2.0",
                "id": 22,
                "method": "tools/call",
                "params": {
                    "name": "cabin_exec",
                    "arguments": {
                        "name": "demo",
                        "command": "echo ack-ok",
                        "acknowledge_proxy_change": true
                    }
                }
            }),
        )
        .expect("mcp exec ack");
        assert!(
            mcp_exec_ack["result"].get("isError").is_none(),
            "acknowledge_proxy_change must recover exec: {mcp_exec_ack}"
        );
        assert!(
            load_proxy_baseline(&env.paths, "demo")
                .expect("load")
                .is_none(),
            "switching to no-proxy should clear stale baseline"
        );
        // 刷新为无代理后，后续普通 exec 也不再被误锁
        assert_eq!(mgr.exec("demo", "echo direct-ok", false).expect("direct exec").exit_code, 0);

        // 脱困路径 3：原代理短暂不可达 -> 熔断；原代理手动恢复 -> 自动恢复通过
        *current_snap.lock().expect("lock") = loopback_snap(7897, true, vec!["FlClashCore"]);
        mgr.refresh_proxy_baseline("demo").expect("set 7897 baseline");
        *current_snap.lock().expect("lock") = loopback_snap(7897, false, vec!["FlClashCore"]);
        assert!(matches!(
            mgr.exec("demo", "echo temp-down", false),
            Err(CabinError::HostProxyInterrupted(_))
        ));
        *current_snap.lock().expect("lock") = loopback_snap(7897, true, vec!["FlClashCore"]);
        assert_eq!(
            mgr.exec("demo", "echo restored", false)
                .expect("restored proxy auto-recovers")
                .exit_code,
            0
        );
    }
}
