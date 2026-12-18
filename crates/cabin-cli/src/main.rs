use cabin_core::{
    bootstrap_host_env, embedded_skill_markdown, evaluate_pre_start, inspect_host_proxy,
    install_cabin_skill, install_cabin_skill_to_dir, load_baseline_from_path, mcp,
    save_baseline_to_path, verify_continuity, CabinManager, CabinStatus, CreateCabinRequest,
    HostProxyBaseline, StartProxyGuardOptions,
};
use std::path::PathBuf;
use std::process::ExitCode;

const VERSION: &str = env!("CARGO_PKG_VERSION");

fn print_help() {
    println!(
        r#"Cabin v{VERSION} — 给 AI Agent 的独立隔离计算舱
默认硬件四隔离（后台无窗 / 音频屏蔽 / 剪贴板屏蔽 / 独立系统），绝不抢宿主机键鼠与声音。

用法:
  cabin [--json] <子命令> [参数...]

子命令:
  setup                                    一键初始化本机目录、免密 SSH 密钥与通用 Agent Skill
  skill <show|install> [--dir PATH]        查看或一键安装 Cabin Agent Skill（SKILL.md）
  doctor                                   检查宿主机虚拟化底座、活跃配额与系统镜像
  blueprints                               列出内置使用场景模板
  list                                     列出所有计算舱
  status <name>                            查看单个计算舱详情
  login-check <name>                       新建 SSH 连接核对真实账号，不授予权限
  check <name>                             体检运行中计算舱内的环境依赖（外网/VNC/Git/Node/Rust/Pi/声卡）
  net-sync <name>                          同步宿主机代理到舱内（浏览器与终端直通外网/Google）
  create <name> [--blueprint <id>]         按配方创建隔离计算舱
                [--base <vm>] [--cpu N] [--memory MB] [--project <p>]
                [--ssh-user U] [--ssh-key K] [--mount tag:/path[:ro]]
                [--share-audio] [--share-clipboard]
  proxy-check [--save-baseline FILE]       只读检查宿主机代理风险、校验基线连续性或刷新舱基线
              [--baseline-file FILE] [--phase NAME] [--refresh-cabin NAME]
  start <name> [--switch] [--wait SEC]     默认后台；--switch 仅在单舱配额下停止唯一受管舱，会中断任务
               [--allow-proxy-risk] [--native [--share-audio] [--share-clipboard]]
                                           --native 启动并接管；默认隔离声音和剪贴板，共享仅本次，音频含输入和输出
  stop <name>                              优雅停止计算舱，释放宿主机内存
  snapshot <name> <tag> [--note TEXT]      创建 APFS 快照；运行中会短暂停机并尝试重启，请先保存工作
  rollback <name> <tag>                    用快照替换当前磁盘，完成后保持停止；请先导出所需文件
  exec <name> [-A|--forward-agent]         在舱内执行 shell 命令
              [--ack-proxy-change] -- CMD
  dispatch <name> <prompt>                 向舱内 Agent（默认 pi -p）派发任务
                [--workdir DIR] [--agent-cmd CMD] [--ack-proxy-change]
  push <name> <local> <remote>             推送文件/目录到舱内
  pull <name> <remote> [--out PATH]        提取舱内产物到 ~/.cabin/artifacts/<name>/
  screen <name> [--out PATH]               零打扰抓取舱内桌面 PNG 预览图
  open <name> [--vnc]                      接管计算舱；--vnc 显式使用系统屏幕共享
  delete <name>                            彻底删除计算舱及其全部快照
  mcp                                      启动标准 stdio MCP Server（供任意 Agent 挂载）"#
    );
}

fn main() -> ExitCode {
    let raw: Vec<String> = std::env::args().skip(1).collect();
    match run(&raw) {
        Ok(code) => code,
        Err(msg) => {
            eprintln!("❌ {msg}");
            ExitCode::FAILURE
        }
    }
}

fn run(raw: &[String]) -> Result<ExitCode, String> {
    if raw.is_empty() {
        print_help();
        return Ok(ExitCode::SUCCESS);
    }

    let mut as_json = false;
    let mut args: Vec<String> = Vec::with_capacity(raw.len());
    let mut after_sep = false;
    for a in raw {
        if !after_sep && a == "--" {
            after_sep = true;
            args.push(a.clone());
            continue;
        }
        if !after_sep && a == "--json" {
            as_json = true;
            continue;
        }
        args.push(a.clone());
    }

    let Some(cmd) = args.first().map(|s| s.as_str()) else {
        print_help();
        return Ok(ExitCode::SUCCESS);
    };

    if matches!(cmd, "-h" | "--help" | "help")
        || args.iter().skip(1).take_while(|a| *a != "--").any(|a| a == "-h" || a == "--help")
    {
        print_help();
        return Ok(ExitCode::SUCCESS);
    }
    if matches!(cmd, "-V" | "--version") {
        println!("cabin {VERSION}");
        return Ok(ExitCode::SUCCESS);
    }

    let rest = &args[1..];

    // setup / skill 不依赖 Tart 已安装，可在全新机器首次自举时直接运行
    if cmd == "setup" {
        let report = bootstrap_host_env().map_err(|e| e.to_string())?;
        if as_json {
            print_json(&report)?;
        } else {
            for s in &report.steps {
                let mark = if s.ok { "✅" } else { "⚠️" };
                println!("{mark} {} — {}", s.label, s.detail);
            }
        }
        return Ok(if report.ok {
            ExitCode::SUCCESS
        } else {
            ExitCode::FAILURE
        });
    }
    if cmd == "skill" {
        let sub = rest.first().map(|s| s.as_str()).unwrap_or("show");
        match sub {
            "show" => {
                print!("{}", embedded_skill_markdown());
                return Ok(ExitCode::SUCCESS);
            }
            "install" => {
                let custom_dir = match &rest[1..] {
                    [] => None,
                    [flag, dir] if flag == "--dir" && !dir.trim().is_empty() && !dir.starts_with('-') => Some(dir),
                    _ => return Err("用法：cabin skill install [--dir PATH]".into()),
                };
                if let Some(dir) = custom_dir {
                    let dest =
                        install_cabin_skill_to_dir(&PathBuf::from(dir)).map_err(|e| e.to_string())?;
                    if as_json {
                        print_json(&serde_json::json!({ "installed": dest }))?;
                    } else {
                        println!("✅ 已安装 Cabin Skill 到 {}", dest.display());
                    }
                    return Ok(ExitCode::SUCCESS);
                }
                let list = install_cabin_skill("all").map_err(|e| e.to_string())?;
                if as_json {
                    print_json(&list)?;
                } else {
                    for item in &list {
                        println!("✅ {} -> {}", item.name, item.path);
                    }
                }
                return Ok(ExitCode::SUCCESS);
            }
            other => return Err(format!("未知 skill 子命令: {other}（支持 show / install）")),
        }
    }

    if cmd == "proxy-check" {
        let mut save_baseline: Option<PathBuf> = None;
        let mut baseline_file: Option<PathBuf> = None;
        let mut refresh_cabin: Option<String> = None;
        let mut phase = "pre-test".to_string();
        let mut allow_risk = StartProxyGuardOptions::from_env().allow_risky_start;
        let mut i = 0;
        while i < rest.len() {
            match rest[i].as_str() {
                "--save-baseline" => {
                    save_baseline = Some(PathBuf::from(next_val(rest, &mut i, "--save-baseline")?))
                }
                "--baseline-file" => {
                    baseline_file = Some(PathBuf::from(next_val(rest, &mut i, "--baseline-file")?))
                }
                "--refresh-cabin" => {
                    refresh_cabin = Some(next_val(rest, &mut i, "--refresh-cabin")?.to_string())
                }
                "--phase" => phase = next_val(rest, &mut i, "--phase")?.to_string(),
                "--allow-proxy-risk" => allow_risk = true,
                other => return Err(format!("未知参数: {other}")),
            }
            i += 1;
        }

        if let Some(cabin_name) = refresh_cabin {
            let mgr = CabinManager::open().map_err(|e| e.to_string())?;
            let baseline = mgr
                .refresh_proxy_baseline(&cabin_name)
                .map_err(|e| e.to_string())?;
            if as_json {
                print_json(&baseline)?;
            } else if let Some(p) = &baseline.proxy {
                println!(
                    "✅ 已刷新计算舱 '{}' 的宿主机代理基线为 {}:{} (active={})",
                    cabin_name, p.host, p.port, baseline.had_active_proxy
                );
            } else {
                println!(
                    "✅ 宿主机当前无活跃代理，已清除计算舱 '{}' 的旧代理基线",
                    cabin_name
                );
            }
            return Ok(ExitCode::SUCCESS);
        }

        let snapshot = if save_baseline.is_none() && baseline_file.is_none() {
            cabin_core::proxy_guard::startup_proxy(inspect_host_proxy, None)
        } else {
            inspect_host_proxy()
        };

        if let Some(save_path) = save_baseline {
            let baseline = HostProxyBaseline::from_snapshot(None, &snapshot);
            save_baseline_to_path(&save_path, &baseline).map_err(|e| e.to_string())?;
            if as_json {
                print_json(&baseline)?;
            } else if let Some(p) = &baseline.proxy {
                println!(
                    "✅ 已记录宿主机代理基线 {}:{} (active={})",
                    p.host, p.port, baseline.had_active_proxy
                );
            } else {
                println!("✅ 宿主机未配置代理，已记录无代理基线");
            }
            return Ok(ExitCode::SUCCESS);
        }

        if let Some(base_path) = baseline_file {
            let baseline = load_baseline_from_path(&base_path).map_err(|e| e.to_string())?;
            match verify_continuity(&baseline, &snapshot, &phase) {
                Ok(()) => {
                    if as_json {
                        print_json(&serde_json::json!({
                            "ok": true,
                            "phase": phase,
                            "had_active_proxy": baseline.had_active_proxy,
                            "snapshot": snapshot,
                        }))?;
                    } else {
                        println!("✅ 宿主机代理连续性校验通过（阶段：{phase}）");
                    }
                    return Ok(ExitCode::SUCCESS);
                }
                Err(interrupted) => {
                    let msg = interrupted.format_message();
                    if as_json {
                        print_json(&serde_json::json!({
                            "ok": false,
                            "interrupted": interrupted,
                            "message": msg,
                            "snapshot": snapshot,
                        }))?;
                        return Ok(ExitCode::FAILURE);
                    }
                    return Err(msg);
                }
            }
        }

        let assessment = evaluate_pre_start(
            &snapshot,
            false,
            StartProxyGuardOptions {
                allow_risky_start: allow_risk,
            },
        );
        if as_json {
            print_json(&assessment)?;
        } else {
            let icon = if assessment.blocked { "⛔" } else { "✅" };
            println!("{icon} {}", assessment.reason);
            if let Some(h) = &assessment.hint {
                println!("   建议: {h}");
            }
        }
        return Ok(if assessment.blocked {
            ExitCode::FAILURE
        } else {
            ExitCode::SUCCESS
        });
    }

    let mgr = if matches!(cmd, "doctor" | "mcp") {
        CabinManager::open_for_inspection()
    } else {
        CabinManager::open()
    }.map_err(|e| e.to_string())?;

    match cmd {
        "doctor" => {
            let report = mgr.doctor().map_err(|e| e.to_string())?;
            if as_json {
                print_json(&report)?;
            } else {
                println!("Cabin Home  : {}", report.cabin_home);
                let unknown = !report.inventory_available;
                println!("Tart        : {} ({})", if report.tart_version.is_empty() { "未就绪" } else { &report.tart_version }, report.tart_bin);
                println!("活跃配额上限: {} 台", report.max_active_cabins);
                println!("已登记计算舱: {} 台", report.registered_cabins);
                println!(
                    "当前运行中  : {}",
                    if unknown { "未能确认".to_string() } else if report.running_vms.is_empty() {
                        "无".to_string()
                    } else {
                        report.running_vms.join(", ")
                    }
                );
                println!(
                    "可用黄金底座: {}",
                    if unknown { "未能确认".to_string() } else if report.available_bases.is_empty() {
                        "无".to_string()
                    } else {
                        report.available_bases.join(", ")
                    }
                );
                println!("\n环境与依赖检查:");
                for c in &report.checks {
                    let icon = match c.status.as_str() {
                        "ok" => "✅",
                        "warn" => "⚠️",
                        _ => "❌",
                    };
                    println!("  {icon} {:<22} {}", c.label, c.detail);
                    if let Some(h) = &c.hint {
                        println!("     建议: {h}");
                    }
                }
            }
        }
        "check" => {
            let name = req_pos(rest, 0, "check <name>")?;
            let health = mgr.probe_guest(name).map_err(|e| e.to_string())?;
            if as_json {
                print_json(&health)?;
            } else {
                println!("计算舱 '{}' 内部体检 (macOS {}):", health.name, health.macos_version);
                for c in &health.checks {
                    let icon = match c.status.as_str() {
                        "ok" => "✅",
                        "warn" => "⚠️",
                        _ => "❌",
                    };
                    println!("  {icon} {:<22} {}", c.label, c.detail);
                    if let Some(h) = &c.hint {
                        println!("     安装建议: {h}");
                    }
                }
            }
        }
        "blueprints" => {
            let bps = mgr.blueprints();
            if as_json {
                print_json(&bps)?;
            } else {
                for bp in bps {
                    println!(
                        "{:<18} ({}c / {}MB)  {}",
                        bp.id, bp.default_cpu, bp.default_memory_mb, bp.description
                    );
                }
            }
        }
        "list" | "ls" => {
            let items = mgr.list().map_err(|e| e.to_string())?;
            if as_json {
                print_json(&items)?;
            } else if items.is_empty() {
                println!("暂无计算舱。使用 `cabin create <name>` 创建一个硬件隔离计算舱。");
            } else {
                println!(
                    "{:<18} {:<10} {:<16} {:<14} {:<8} IP",
                    "NAME", "STATE", "BLUEPRINT", "RESOURCES", "SNAPS"
                );
                for st in items {
                    print_status_row(&st);
                }
            }
        }
        "status" => {
            let name = req_pos(rest, 0, "status <name>")?;
            let st = mgr.status(name).map_err(|e| e.to_string())?;
            if as_json {
                print_json(&st)?;
            } else {
                print_status_detail(&st);
            }
        }
        "login-check" => {
            let name = req_pos(rest, 0, "login-check <name>")?;
            let user = mgr.verify_login(name, None).map_err(|e| e.to_string())?;
            if as_json {
                print_json(&serde_json::json!({"verified":true, "user":user}))?;
            } else {
                println!("已通过新连接验证登录：{user}（{name}）");
            }
        }
        "net-sync" => {
            let name = req_pos(rest, 0, "net-sync <name>")?;
            let t0 = std::time::Instant::now();
            let res = mgr.sync_network(name);
            mgr.record_activity(
                "cli",
                "net-sync",
                Some(name),
                res.as_ref().map(|r| r.outer_net_ok).unwrap_or(false),
                t0.elapsed().as_millis() as u64,
                match &res {
                    Ok(r) => r.detail.clone(),
                    Err(e) => e.to_string(),
                },
            );
            let report = res.map_err(|e| e.to_string())?;
            if as_json {
                print_json(&report)?;
            } else {
                let icon = if report.outer_net_ok { "✅" } else { "⚠️" };
                println!("{icon} {}", report.detail);
            }
        }
        "create" => {
            let req = parse_create(rest)?;
            let name = req.name.clone();
            let t0 = std::time::Instant::now();
            let res = mgr.create(req);
            mgr.record_activity(
                "cli",
                "create",
                Some(&name),
                res.is_ok(),
                t0.elapsed().as_millis() as u64,
                match &res {
                    Ok(st) => format!("创建计算舱（底座 {}）", st.base_image),
                    Err(e) => e.to_string(),
                },
            );
            let st = res.map_err(|e| e.to_string())?;
            if as_json {
                print_json(&st)?;
            } else {
                println!(
                    "✅ 已创建隔离计算舱 '{}'（底座 {}，{}c / {}MB，键鼠/音频/剪贴板默认全隔离）",
                    st.name, st.base_image, st.cpu, st.memory_mb
                );
                println!("   启动命令: cabin start {}", st.name);
            }
        }
        "start" => {
            let name = req_pos(rest, 0, "start <name>")?.to_string();
            let mut switch = false;
            let mut native = false;
            let mut share_audio = false;
            let mut share_clipboard = false;
            let mut wait: u64 = 90;
            let mut allow_proxy_risk = StartProxyGuardOptions::from_env().allow_risky_start;
            let mut i = 1;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--switch" => switch = true,
                    "--native" => native = true,
                    "--share-audio" => share_audio = true,
                    "--share-clipboard" => share_clipboard = true,
                    "--wait" => {
                        wait = next_val(rest, &mut i, "--wait")?
                            .parse()
                            .map_err(|_| "--wait 必须是整数秒".to_string())?;
                    }
                    "--allow-proxy-risk" => allow_proxy_risk = true,
                    other => return Err(format!("未知参数: {other}")),
                }
                i += 1;
            }
            let t0 = std::time::Instant::now();
            if !native && (share_audio || share_clipboard) {
                return Err("本次共享参数需与 --native 同用".into());
            }
            let res = mgr.start_with_mode(
                &name,
                switch,
                wait,
                StartProxyGuardOptions {
                    allow_risky_start: allow_proxy_risk,
                },
                native.then_some(cabin_core::LaunchMode {
                    native: true,
                    isolate_audio: !share_audio,
                    isolate_clipboard: !share_clipboard,
                }),
            );
            mgr.record_activity(
                "cli",
                "start",
                Some(&name),
                res.is_ok(),
                t0.elapsed().as_millis() as u64,
                match &res {
                    Ok(st) => format!("计算舱就绪 ({})", st.ip.as_deref().unwrap_or("-")),
                    Err(e) => e.to_string(),
                },
            );
            let st = res.map_err(|e| e.to_string())?;
            if as_json {
                print_json(&st)?;
            } else {
                println!(
                    "✅ 计算舱 '{}' 已启动（IP={}）",
                    st.name,
                    st.ip.as_deref().unwrap_or("-")
                );
                if st.detachable || st.running_mode.is_some_and(|m| m.native) {
                    println!("   接管: cabin open {}", st.name);
                } else if st.vnc_url.is_some() {
                    println!("   屏幕共享: cabin open {} --vnc", st.name);
                }
            }
        }
        "stop" => {
            let name = req_pos(rest, 0, "stop <name>")?;
            let st = mgr.stop(name).map_err(|e| e.to_string())?;
            if as_json {
                print_json(&st)?;
            } else {
                println!("✅ 计算舱 '{}' 已停止，宿主机内存已释放", st.name);
            }
        }
        "snapshot" => {
            let name = req_pos(rest, 0, "snapshot <name> <tag>")?;
            let tag = req_pos(rest, 1, "snapshot <name> <tag>")?;
            let mut note = None;
            let mut i = 2;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--note" => note = Some(next_val(rest, &mut i, "--note")?.to_string()),
                    other => return Err(format!("未知参数: {other}")),
                }
                i += 1;
            }
            let snap = mgr.snapshot(name, tag, note).map_err(|e| e.to_string())?;
            if as_json {
                print_json(&snap)?;
            } else {
                println!(
                    "✅ 已为 '{}' 创建 APFS 快照 '{}' ({})",
                    name, snap.tag, snap.vm_name
                );
            }
        }
        "rollback" => {
            let name = req_pos(rest, 0, "rollback <name> <tag>")?;
            let tag = req_pos(rest, 1, "rollback <name> <tag>")?;
            let st = mgr.rollback(name, tag).map_err(|e| e.to_string())?;
            if as_json {
                print_json(&st)?;
            } else {
                println!("✅ 计算舱 '{}' 已回滚到快照 '{}'，保持停止。需要继续工作时请重新启动。", st.name, tag);
            }
        }
        "exec" => {
            let name = req_pos(rest, 0, "exec <name> [-A] [--ack-proxy-change] -- <cmd...>")?
                .to_string();
            let mut forward_agent = false;
            let mut ack_proxy_change = false;
            let mut i = 1;
            let mut cmd_parts: Vec<String> = Vec::new();
            while i < rest.len() {
                let s = rest[i].as_str();
                if s == "--" {
                    cmd_parts.extend(rest[i + 1..].iter().cloned());
                    break;
                } else if cmd_parts.is_empty() && (s == "-A" || s == "--forward-agent") {
                    forward_agent = true;
                } else if cmd_parts.is_empty() && s == "--ack-proxy-change" {
                    ack_proxy_change = true;
                } else {
                    cmd_parts.push(rest[i].clone());
                }
                i += 1;
            }
            if cmd_parts.is_empty() {
                return Err("用法: cabin exec <name> [-A] [--ack-proxy-change] -- <command>".into());
            }
            let started = std::time::Instant::now();
            let result = mgr
                .exec_with_guard(
                    &name,
                    &cmd_parts.join(" "),
                    forward_agent,
                    None,
                    None,
                    ack_proxy_change,
                );
            mgr.record_execution("cli", "exec", &name, started, &result);
            let out = result.map_err(|e| e.to_string())?;
            if as_json {
                print_json(&out)?;
            } else {
                if !out.stdout.is_empty() {
                    print!("{}", out.stdout);
                }
                if !out.stderr.is_empty() {
                    eprint!("{}", out.stderr);
                }
            }
            if out.exit_code != 0 {
                return Ok(ExitCode::from(u8::try_from(out.exit_code).unwrap_or(1)));
            }
        }
        "dispatch" => {
            let name = req_pos(rest, 0, "dispatch <name> <prompt>")?;
            let prompt = req_pos(rest, 1, "dispatch <name> <prompt>")?;
            let mut workdir = None;
            let mut agent_cmd = None;
            let mut ack_proxy_change = false;
            let mut i = 2;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--workdir" => workdir = Some(next_val(rest, &mut i, "--workdir")?.to_string()),
                    "--agent-cmd" => {
                        agent_cmd = Some(next_val(rest, &mut i, "--agent-cmd")?.to_string())
                    }
                    "--ack-proxy-change" => ack_proxy_change = true,
                    other => return Err(format!("未知参数: {other}")),
                }
                i += 1;
            }
            let started = std::time::Instant::now();
            let result = mgr.dispatch_with_guard(name, prompt, workdir.as_deref(), agent_cmd.as_deref(), ack_proxy_change);
            mgr.record_execution("cli", "dispatch", name, started, &result);
            let out = result.map_err(|e| e.to_string())?;
            if as_json {
                print_json(&out)?;
            } else {
                if !out.stdout.is_empty() {
                    print!("{}", out.stdout);
                }
                if !out.stderr.is_empty() {
                    eprint!("{}", out.stderr);
                }
            }
            if out.exit_code != 0 {
                return Ok(ExitCode::from(u8::try_from(out.exit_code).unwrap_or(1)));
            }
        }
        "push" => {
            let name = req_pos(rest, 0, "push <name> <local_path> <remote_path>")?;
            let local_path = PathBuf::from(req_pos(
                rest,
                1,
                "push <name> <local_path> <remote_path>",
            )?);
            let remote_path = req_pos(rest, 2, "push <name> <local_path> <remote_path>")?;
            mgr.push(name, &local_path, remote_path)
                .map_err(|e| e.to_string())?;
            if as_json {
                print_json(&serde_json::json!({ "pushed": remote_path }))?;
            } else {
                println!(
                    "✅ 已推送 {} -> {}:{}",
                    local_path.display(),
                    name,
                    remote_path
                );
            }
        }
        "pull" => {
            let name = req_pos(rest, 0, "pull <name> <remote_path> [--out PATH]")?;
            let remote_path = req_pos(rest, 1, "pull <name> <remote_path> [--out PATH]")?;
            let mut out = None;
            let mut i = 2;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--out" => out = Some(PathBuf::from(next_val(rest, &mut i, "--out")?)),
                    other => return Err(format!("未知参数: {other}")),
                }
                i += 1;
            }
            let dest = mgr
                .pull(name, remote_path, out.as_deref())
                .map_err(|e| e.to_string())?;
            if as_json {
                print_json(&serde_json::json!({ "local_path": dest }))?;
            } else {
                println!("✅ 已拉取产物到宿主机收件箱: {}", dest.display());
            }
        }
        "screen" => {
            let name = req_pos(rest, 0, "screen <name> [--out PATH]")?;
            let mut out = None;
            let mut i = 1;
            while i < rest.len() {
                match rest[i].as_str() {
                    "--out" => out = Some(PathBuf::from(next_val(rest, &mut i, "--out")?)),
                    other => return Err(format!("未知参数: {other}")),
                }
                i += 1;
            }
            let dest = mgr.screen(name, out.as_deref()).map_err(|e| e.to_string())?;
            if as_json {
                print_json(&serde_json::json!({ "preview_path": dest }))?;
            } else {
                println!("✅ 已无感抓取舱内桌面截图: {}", dest.display());
            }
        }
        "open" => {
            let name = req_pos(rest, 0, "open <name>")?;
            let url = match rest.get(1).map(String::as_str) {
                None => {
                    mgr.focus_native(name).map_err(|e| e.to_string())?;
                    "native".to_string()
                }
                Some("--vnc") if rest.len() == 2 => mgr.open_desktop(name).map_err(|e| e.to_string())?,
                _ => return Err("用法: cabin open <name> [--vnc]".into()),
            };
            if as_json {
                print_json(&serde_json::json!({ "opened": url }))?;
            } else {
                if url == "native" {
                    println!("🖥️ 已接管计算舱 {name}");
                } else {
                    println!("🖥️ 已打开屏幕共享: {url}");
                }
            }
        }
        "delete" | "rm" => {
            let name = req_pos(rest, 0, "delete <name>")?;
            mgr.delete(name).map_err(|e| e.to_string())?;
            if as_json {
                print_json(&serde_json::json!({ "deleted": name }))?;
            } else {
                println!("🗑️ 已彻底删除计算舱 '{name}' 及其全部快照");
            }
        }
        "mcp" => {
            mcp::serve_stdio(&mgr).map_err(|e| e.to_string())?;
        }
        other => {
            return Err(format!("未知子命令 '{other}'，运行 `cabin --help` 查看帮助"));
        }
    }
    Ok(ExitCode::SUCCESS)
}

fn parse_create(rest: &[String]) -> Result<CreateCabinRequest, String> {
    let name = req_pos(rest, 0, "create <name> [options]")?.to_string();
    let mut req = CreateCabinRequest {
        name,
        blueprint: "macos-gui-audio".to_string(),
        base_image: None,
        cpu: None,
        memory_mb: None,
        ssh_user: None,
        ssh_key: None,
        project: None,
        mounts: vec![],
        isolate_audio: true,
        isolate_clipboard: true,
    };
    let mut i = 1;
    while i < rest.len() {
        match rest[i].as_str() {
            "--blueprint" => req.blueprint = next_val(rest, &mut i, "--blueprint")?.to_string(),
            "--base" => req.base_image = Some(next_val(rest, &mut i, "--base")?.to_string()),
            "--cpu" => {
                req.cpu = Some(
                    next_val(rest, &mut i, "--cpu")?
                        .parse()
                        .map_err(|_| "--cpu 必须是正整数".to_string())?,
                )
            }
            "--memory" => {
                req.memory_mb = Some(
                    next_val(rest, &mut i, "--memory")?
                        .parse()
                        .map_err(|_| "--memory 必须是整数 MB".to_string())?,
                )
            }
            "--project" => req.project = Some(next_val(rest, &mut i, "--project")?.to_string()),
            "--ssh-user" => req.ssh_user = Some(next_val(rest, &mut i, "--ssh-user")?.to_string()),
            "--ssh-key" => req.ssh_key = Some(next_val(rest, &mut i, "--ssh-key")?.to_string()),
            "--mount" => req
                .mounts
                .push(next_val(rest, &mut i, "--mount")?.to_string()),
            "--share-audio" => req.isolate_audio = false,
            "--share-clipboard" => req.isolate_clipboard = false,
            other => return Err(format!("未知参数: {other}")),
        }
        i += 1;
    }
    Ok(req)
}

fn req_pos<'a>(args: &'a [String], idx: usize, usage: &str) -> Result<&'a str, String> {
    args.get(idx)
        .filter(|s| !s.starts_with('-'))
        .map(|s| s.as_str())
        .ok_or_else(|| format!("缺少参数，用法: cabin {usage}"))
}

fn next_val<'a>(args: &'a [String], i: &mut usize, flag: &str) -> Result<&'a str, String> {
    *i += 1;
    args.get(*i)
        .map(|s| s.as_str())
        .ok_or_else(|| format!("参数 {flag} 缺少值"))
}

fn print_json<T: serde::Serialize>(val: &T) -> Result<(), String> {
    let s = serde_json::to_string_pretty(val).map_err(|e| e.to_string())?;
    println!("{s}");
    Ok(())
}

fn print_status_row(st: &CabinStatus) {
    let icon = if st.running { "● running" } else { &st.state };
    println!(
        "{:<18} {:<10} {:<16} {:<14} {:<8} {}",
        st.name,
        icon,
        st.blueprint,
        format!("{}c/{}MB", st.cpu, st.memory_mb),
        st.snapshots.len(),
        st.ip.as_deref().unwrap_or("-")
    );
}

fn print_status_detail(st: &CabinStatus) {
    println!("Name       : {} (vm: {})", st.name, st.vm_name);
    println!("State      : {}", st.state);
    println!("Blueprint  : {} (base: {})", st.blueprint, st.base_image);
    println!(
        "Resources  : {} CPU / {} MB RAM / {} GB disk",
        st.cpu, st.memory_mb, st.disk_size_gb
    );
    if let Some(m) = st.running_mode {
        println!("本次启动   : {} · 音频{} · 剪贴板{}",
            if st.detachable { "随时接管，关窗不停机" } else if m.native { "可接管，关窗会停机" } else { "后台运行" },
            if m.isolate_audio { "隔离" } else { "共享" },
            if m.isolate_clipboard { "隔离" } else { "共享" });
    } else if st.running {
        println!("本次启动   : 无法确认当前窗口及隔离状态");
    }
    println!("后台默认   : 音频{} · 剪贴板{}",
        if st.isolate_audio { "隔离" } else { "共享" },
        if st.isolate_clipboard { "隔离" } else { "共享" });
    if let Some(ip) = &st.ip {
        println!("IP         : {ip}");
    }
    if let Some(vnc) = &st.vnc_url {
        println!("屏幕共享   : {vnc}  (cabin open {} --vnc)", st.name);
    }
    println!("Artifacts  : {}", st.artifacts_dir);
    if !st.snapshots.is_empty() {
        let tags: Vec<&str> = st.snapshots.iter().map(|s| s.tag.as_str()).collect();
        println!("Snapshots  : {}", tags.join(", "));
    }
}
