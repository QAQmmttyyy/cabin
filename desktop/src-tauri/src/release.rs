//! Explicit, anonymous check. Only an official stable release tag may be opened.
use semver::Version;
use std::process::Command;

const RELEASES: &str = "https://github.com/QAQmmttyyy/cabin/releases";
const FAILED: &str = "暂时无法从 GitHub 确认最新版本，请稍后重试。";

fn stable(tag: &str) -> Option<Version> {
    let version = Version::parse(tag).ok()?;
    (version.pre.is_empty() && version.build.is_empty()).then_some(version)
}

fn parse_redirect(reply: &str) -> Option<Version> {
    let (code, url) = reply.split_once(' ')?;
    if !matches!(code, "301" | "302" | "307" | "308") {
        return None;
    }
    stable(url.strip_prefix(RELEASES)?.strip_prefix("/tag/v")?)
}

#[derive(serde::Serialize)]
pub struct Release {
    version: String,
    newer: bool,
}

pub fn latest() -> Result<Release, String> {
    // Avoid the shared anonymous API rate limit. Don't follow or open a server-provided URL.
    let out = Command::new("/usr/bin/curl")
        .args([
            "-q",
            "-fsSI",
            "--proto",
            "=https",
            "--max-time",
            "12",
            "-o",
            "/dev/null",
            "-w",
            "%{http_code} %{redirect_url}",
        ])
        .arg(format!("{RELEASES}/latest"))
        .output()
        .map_err(|_| FAILED)?;
    if !out.status.success() {
        return Err(FAILED.into());
    }
    let version = parse_redirect(&String::from_utf8_lossy(&out.stdout)).ok_or(FAILED)?;
    let newer = version > Version::parse(env!("CARGO_PKG_VERSION")).map_err(|_| FAILED)?;
    Ok(Release {
        version: version.to_string(),
        newer,
    })
}

pub fn open(version: &str) -> Result<(), String> {
    let tag = stable(version).ok_or(FAILED)?;
    if tag <= Version::parse(env!("CARGO_PKG_VERSION")).map_err(|_| FAILED)? {
        return Err("无需下载旧版本。".into());
    }
    let ok = Command::new("/usr/bin/open")
        .arg(format!("{RELEASES}/tag/v{tag}"))
        .status()
        .is_ok_and(|s| s.success());
    if ok {
        Ok(())
    } else {
        Err("无法打开浏览器，请前往 Cabin 的 GitHub 发布页。".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn official_stable_only() {
        let base = format!("302 {RELEASES}/tag/v");
        assert_eq!(
            parse_redirect(&format!("{base}0.10.0")),
            Some(Version::new(0, 10, 0))
        );
        for bad in [
            "",
            "1.0",
            "0.2.1-rc.2",
            "1.0.0+extra",
            "1.0.0/other",
            "1.0.0?target=test",
        ] {
            assert!(parse_redirect(&format!("{base}{bad}")).is_none());
        }
        for bad in [
            "200 https://github.com/QAQmmttyyy/cabin/releases/tag/v1.0.0",
            "302 https://github.com/other/cabin/releases/tag/v1.0.0",
            "403 ",
        ] {
            assert!(parse_redirect(bad).is_none());
        }
        assert!(open("0.1.0").is_err());
    }
}
