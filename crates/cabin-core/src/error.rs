use thiserror::Error;

pub type Result<T> = std::result::Result<T, CabinError>;

#[derive(Debug, Error)]
pub enum CabinError {
    #[error("名称不合法 '{0}'：仅允许字母、数字、'-'、'_'，长度 1~48 且以字母或数字开头")]
    InvalidName(String),

    #[error("参数错误: {0}")]
    InvalidArgument(String),

    #[error("计算舱 '{0}' 不存在")]
    NotFound(String),

    #[error("计算舱 '{0}' 已存在")]
    AlreadyExists(String),

    #[error("快照 '{1}' 在计算舱 '{0}' 中不存在")]
    SnapshotNotFound(String, String),

    #[error("{0}")]
    Snapshot(String),

    #[error("基础底座镜像 '{0}' 不存在（请先通过 `tart list` 检查可用底座或指定 --base）")]
    BaseImageNotFound(String),

    #[error("活跃计算舱配额已满（当前运行 {active}/{limit}：{running}）。请先保存工作，再单独停止不需要的计算舱")]
    ActiveLimitReached {
        active: usize,
        limit: usize,
        running: String,
    },

    #[error("计算舱 '{0}' 未运行，请先执行 `cabin start {0}`")]
    NotRunning(String),

    #[error("无法确认计算舱的 SSH 主机身份，已阻止连接。请通过可信的计算舱窗口核对主机密钥，不要直接清除记录。")]
    HostIdentity,

    #[error("暂时无法取得计算舱的 SSH 主机密钥，请检查远程登录是否已开启。")]
    HostUnavailable,

    #[error("{0}")]
    Login(&'static str),

    #[error("等待计算舱就绪超时：{0}")]
    BootTimeout(String),

    #[error("宿主机代理保护阻止启动：{0}")]
    ProxyStartupBlocked(String),

    #[error("宿主机代理连接检查未通过：{0}")]
    HostProxyInterrupted(String),

    #[error("找不到可执行文件 '{0}'，请确认已安装并在 PATH 中")]
    BinaryNotFound(String),

    #[error("外部命令失败（{cmd}，退出码 {code:?}）：{stderr}")]
    CommandFailed {
        cmd: String,
        code: Option<i32>,
        stderr: String,
    },

    #[error("IO 错误：{0}")]
    Io(#[from] std::io::Error),

    #[error("JSON 解析错误：{0}")]
    Json(#[from] serde_json::Error),
}
