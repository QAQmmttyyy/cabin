pub mod clients;
pub mod config;
pub mod error;
pub mod events;
pub mod manager;
pub mod mcp;
pub mod net;
pub mod proxy_guard;
pub mod ssh;
pub mod tart;
mod tart_window;
pub use tart_window::LaunchMode;

pub use clients::{
    bootstrap_host_env, configure_mcp_client, detect_mcp_clients, detect_skill_targets,
    embedded_skill_markdown, install_cabin_skill, install_cabin_skill_to_dir, resolve_cabin_bin,
    test_mcp_stdio, BootstrapReport, BootstrapStep, McpClientStatus, McpProbeResult,
    SkillTargetStatus,
};
pub use config::{BlueprintSpec, CabinPaths, CabinRecord, GlobalConfig, Registry, SnapshotRecord};
pub use error::{CabinError, Result};
pub use events::CabinEvent;
pub use manager::{
    CabinManager, CabinStatus, CreateCabinRequest, DoctorReport, EnvCheck, GuestHealth,
    ProxyInspector,
};
pub use net::{HostProxy, NetSyncReport, NetworkState};
pub use proxy_guard::{
    evaluate_pre_start, inspect_host_proxy, load_baseline_from_path, save_baseline_to_path,
    verify_continuity, HostProxyBaseline, HostProxySnapshot, PreStartAssessment,
    ProxyInterruption, ProxyRiskLevel, StartProxyGuardOptions,
};
pub use ssh::ExecOutput;

// A long-lived desktop or MCP server must reap its own VM and SSH children.
// If the parent exits first, launchd adopts them; never join on shutdown.
fn detach_child(mut child: std::process::Child) -> u32 {
    let pid = child.id();
    std::thread::spawn(move || {
        let _ = child.wait();
    });
    pid
}

#[cfg(test)]
#[test]
fn detached_child_is_reaped() -> std::io::Result<()> {
    use std::process::Command;
    let pid = detach_child(Command::new("/usr/bin/true").spawn()?);
    for _ in 0..50 {
        if !Command::new("/bin/ps").args(["-p", &pid.to_string()]).output()?.status.success() {
            return Ok(());
        }
        std::thread::sleep(std::time::Duration::from_millis(20));
    }
    Err(std::io::Error::other("exited child remains in the process table"))
}
