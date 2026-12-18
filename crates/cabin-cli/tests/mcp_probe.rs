use cabin_core::clients::test_mcp_stdio_at;
use std::fs;
use std::os::unix::fs::PermissionsExt;

#[test]
fn bounded_handshake() -> std::io::Result<()> {
    let dir = std::env::temp_dir().join(format!("cabin-probe-{}", std::process::id()));
    fs::create_dir(&dir)?;
    let entry = dir.join("cabin");
    let probe = |script: &str| -> std::io::Result<_> {
        fs::write(&entry, format!("#!/bin/sh\nset -eu\nexport HOME=\"${{0%/*}}\"\nexport CABIN_HOME=\"$HOME/.cabin\" TART_HOME=\"$HOME/store\"\n{script}\n"))?;
        fs::set_permissions(&entry, fs::Permissions::from_mode(0o700))?;
        Ok(test_mcp_stdio_at(entry.to_string_lossy().into_owned()))
    };
    let real = format!("\"{}\" mcp", env!("CARGO_BIN_EXE_cabin"));
    let good = probe(&real)?;
    assert!(good.ok && good.error.is_none());
    assert_eq!(good.server_version, env!("CARGO_PKG_VERSION"));
    assert_eq!((good.tool_count, good.resource_count, good.prompt_count), (17, 3, 2));
    for extra in ["exit 7", "echo PRIVATE_RESPONSE", "echo '{\"jsonrpc\":\"2.0\",\"id\":2,\"result\":{}}'"] {
        let bad = probe(&format!("{real}\n{extra}"))?;
        assert!(!bad.ok && bad.error.is_some_and(|e| e.contains("响应不完整") && !e.contains("PRIVATE_RESPONSE")));
    }
    let large = probe("/usr/bin/perl -e 'print \"x\" x 1100000'")?;
    assert!(!large.ok && large.error.is_some_and(|e| e.contains("响应过大")));
    let late = probe(&format!("{real}\nexec 1>&-\nexec sleep 15"))?;
    assert!(!late.ok && late.error.is_some_and(|e| e.contains("超时")));
    assert!((4900..8000).contains(&late.latency_ms));
    fs::remove_dir_all(dir)
}
