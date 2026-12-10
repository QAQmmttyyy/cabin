use futures_util::{SinkExt, StreamExt};
use std::collections::HashMap;
use std::sync::{Mutex, MutexGuard};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio_tungstenite::tungstenite::Message;

struct ProxyEntry {
    target_addr: String,
    port: u16,
    shutdown: Option<oneshot::Sender<()>>,
}

#[derive(Default)]
pub struct VncProxyPool {
    inner: Mutex<HashMap<String, ProxyEntry>>,
}

fn lock_or_recover<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    match m.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    }
}

impl VncProxyPool {
    /// 为指定计算舱启动（或复用）本地 127.0.0.1 WebSocket -> TCP(5900) RFB 桥接代理
    pub async fn ensure_proxy(&self, name: &str, ip: &str) -> Result<String, String> {
        let target_addr = format!("{ip}:5900");
        {
            let map = lock_or_recover(&self.inner);
            if let Some(existing) = map.get(name) {
                if existing.target_addr == target_addr {
                    return Ok(format!("ws://127.0.0.1:{}", existing.port));
                }
            }
        }

        // 若 IP 发生变化，先关掉旧代理
        self.close_proxy(name);

        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("无法绑定本地 VNC 代理端口: {e}"))?;
        let port = listener
            .local_addr()
            .map_err(|e| format!("读取本地代理端口失败: {e}"))?
            .port();

        let (tx, mut rx) = oneshot::channel::<()>();
        let target_clone = target_addr.clone();

        tauri::async_runtime::spawn(async move {
            loop {
                tokio::select! {
                    _ = &mut rx => break,
                    accepted = listener.accept() => {
                        let Ok((stream, _)) = accepted else {
                            break;
                        };
                        let _ = stream.set_nodelay(true);
                        let dst = target_clone.clone();
                        tauri::async_runtime::spawn(async move {
                            let _ = bridge_connection(stream, &dst).await;
                        });
                    }
                }
            }
        });

        let mut map = lock_or_recover(&self.inner);
        map.insert(
            name.to_string(),
            ProxyEntry {
                target_addr,
                port,
                shutdown: Some(tx),
            },
        );
        Ok(format!("ws://127.0.0.1:{port}"))
    }

    pub fn close_proxy(&self, name: &str) {
        let mut map = lock_or_recover(&self.inner);
        if let Some(mut entry) = map.remove(name) {
            if let Some(tx) = entry.shutdown.take() {
                let _ = tx.send(());
            }
        }
    }
}

async fn bridge_connection(client_stream: TcpStream, target_addr: &str) -> Result<(), String> {
    let ws = tokio_tungstenite::accept_async(client_stream)
        .await
        .map_err(|e| format!("WebSocket 握手失败: {e}"))?;

    let vnc_stream = TcpStream::connect(target_addr)
        .await
        .map_err(|e| format!("连接舱内 VNC ({target_addr}) 失败: {e}"))?;
    let _ = vnc_stream.set_nodelay(true);

    let (mut ws_write, mut ws_read) = ws.split();
    let (mut vnc_read, mut vnc_write) = vnc_stream.into_split();

    let ws_to_vnc = async {
        while let Some(msg) = ws_read.next().await {
            match msg {
                Ok(Message::Binary(data)) => {
                    if vnc_write.write_all(&data).await.is_err() {
                        break;
                    }
                }
                Ok(Message::Close(_)) | Err(_) => break,
                _ => {}
            }
        }
        let _ = vnc_write.shutdown().await;
    };

    let vnc_to_ws = async {
        let mut buf = vec![0u8; 65536];
        loop {
            match vnc_read.read(&mut buf).await {
                Ok(0) | Err(_) => break,
                Ok(n) => {
                    if ws_write
                        .send(Message::Binary(buf[..n].to_vec().into()))
                        .await
                        .is_err()
                    {
                        break;
                    }
                }
            }
        }
        let _ = ws_write.close().await;
    };

    tokio::select! {
        _ = ws_to_vnc => {}
        _ = vnc_to_ws => {}
    }
    Ok(())
}
