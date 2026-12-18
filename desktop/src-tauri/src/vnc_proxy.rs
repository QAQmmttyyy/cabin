use futures_util::{SinkExt, StreamExt};
use std::sync::Mutex;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::oneshot;
use tokio::time::{timeout, Duration};
use tokio_tungstenite::tungstenite::{
    handshake::server::{Request, Response},
    Message,
};

// Only the currently visible workspace may own a preview. Dropping the sender
// cancels the entire connection, not just the listening socket.
#[derive(Default)]
pub struct VncProxyPool {
    current: Mutex<Option<(u32, oneshot::Sender<()>)>>,
}

impl VncProxyPool {
    pub fn begin(&self, id: u32) -> oneshot::Receiver<()> {
        let (tx, rx) = oneshot::channel();
        *self.current.lock().unwrap_or_else(|e| e.into_inner()) = Some((id, tx));
        rx
    }

    pub fn close(&self, id: Option<u32>) {
        let mut current = self.current.lock().unwrap_or_else(|e| e.into_inner());
        if id.is_none() || current.as_ref().map(|(key, _)| *key) == id {
            *current = None;
        }
    }
}

pub async fn open(target: String, mut cancel: oneshot::Receiver<()>) -> Result<String, String> {
    let mut bytes = [0; 24];
    std::io::Read::read_exact(
        &mut std::fs::File::open("/dev/urandom").map_err(|_| "无法准备安全连接")?,
        &mut bytes,
    )
    .map_err(|_| "无法准备安全连接")?;
    let secret = format!(
        "/{}",
        bytes.iter().map(|b| format!("{b:02x}")).collect::<String>()
    );
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|_| "无法准备本地画面连接")?;
    let addr = listener.local_addr().map_err(|_| "无法读取本地画面地址")?;
    if cancel.try_recv() != Err(oneshot::error::TryRecvError::Empty) {
        return Err("已取消实时画面".into());
    }
    let url = format!("ws://{addr}{secret}");
    tokio::spawn(async move {
        tokio::select! {
            biased;
            _ = cancel => (),
            _ = serve(listener, &secret, &target) => (),
        }
    });
    Ok(url)
}

async fn serve(listener: TcpListener, secret: &str, target: &str) {
    // Issue one connection per explicit request. A bare loopback address is
    // not sufficient authorization, and an unused reservation expires.
    let handshake = async {
        loop {
            let (stream, _) = listener.accept().await.ok()?;
            let _ = stream.set_nodelay(true);
            let accept =
                tokio_tungstenite::accept_hdr_async(stream, |req: &Request, response: Response| {
                    if req.uri().path() == secret && req.uri().query().is_none() {
                        Ok(response)
                    } else {
                        let mut denied = response.map(|_| None);
                        *denied.status_mut() =
                            tokio_tungstenite::tungstenite::http::StatusCode::FORBIDDEN;
                        denied.headers_mut().clear();
                        Err(denied)
                    }
                });
            if let Ok(Ok(ws)) = timeout(Duration::from_secs(2), accept).await {
                return Some(ws);
            }
        }
    };
    let Ok(Some(ws)) = timeout(Duration::from_secs(10), handshake).await else {
        return;
    };
    drop(listener);
    let Ok(Ok(vnc)) = timeout(Duration::from_secs(5), TcpStream::connect(target)).await else {
        return;
    };
    let _ = vnc.set_nodelay(true);
    let (mut ws_write, mut ws_read) = ws.split();
    let (mut vnc_read, mut vnc_write) = vnc.into_split();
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
    };
    let vnc_to_ws = async {
        let mut buf = vec![0u8; 65536];
        while let Ok(n) = vnc_read.read(&mut buf).await {
            if n == 0
                || ws_write
                    .send(Message::Binary(buf[..n].to_vec().into()))
                    .await
                    .is_err()
            {
                break;
            }
        }
    };
    tokio::select! {
        _ = ws_to_vnc => (),
        _ = vnc_to_ws => (),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio_tungstenite::connect_async;

    #[tokio::test]
    async fn close_active_stream() {
        let guest = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let target = guest.local_addr().unwrap().to_string();
        let pool = VncProxyPool::default();
        let old = pool.begin(1);
        let url = open(target.clone(), pool.begin(2)).await.unwrap();
        assert!(open(target, old).await.is_err());
        let bare = url.rsplit_once('/').unwrap().0;
        assert!(connect_async(bare).await.is_err());
        assert!(timeout(Duration::from_millis(50), guest.accept())
            .await
            .is_err());
        let (mut client, _) = connect_async(&url).await.unwrap();
        let (mut peer, _) = timeout(Duration::from_secs(2), guest.accept())
            .await
            .unwrap()
            .unwrap();
        assert!(connect_async(&url).await.is_err());
        pool.close(Some(1)); // a delayed close cannot cancel the new stream
        peer.write_all(b"RFB 003.008\n").await.unwrap();
        let msg = timeout(Duration::from_secs(2), client.next())
            .await
            .unwrap()
            .unwrap()
            .unwrap();
        assert_eq!(msg.into_data(), &b"RFB 003.008\n"[..]);
        pool.close(Some(2));
        assert_eq!(
            timeout(Duration::from_secs(1), peer.read(&mut [0]))
                .await
                .expect("guest stream survived close")
                .unwrap(),
            0
        );
    }
}
