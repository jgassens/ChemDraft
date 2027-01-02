//! A fake server on 127.0.0.1 for the tests of this module. It speaks just enough HTTP/1.1 for
//! reqwest, writes down every request it gets, and answers from a function. Tests never reach
//! beyond this computer.

use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::{Arc, Mutex};

use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream};
use tokio::task::JoinHandle;

#[derive(Clone)]
pub struct Recorded {
    pub method: String,
    pub path: String,
    /// Names in lower case.
    pub headers: Vec<(String, String)>,
    pub body: Vec<u8>,
}

impl std::fmt::Debug for Recorded {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Recorded({} bytes)", self.body.len())
    }
}

impl Recorded {
    pub fn header(&self, name: &str) -> Option<&str> {
        self.headers
            .iter()
            .find(|(n, _)| n == name)
            .map(|(_, v)| v.as_str())
    }

    pub fn json(&self) -> serde_json::Value {
        serde_json::from_slice(&self.body).unwrap_or(serde_json::Value::Null)
    }
}

#[derive(Clone)]
enum Body {
    Full(Vec<u8>),
    Chunked(Vec<Vec<u8>>),
    /// One chunk, then nothing until the client hangs up.
    Stalled(Vec<u8>),
}

#[derive(Clone)]
pub struct Response {
    status: u16,
    headers: Vec<(String, String)>,
    body: Body,
}

impl Response {
    pub fn json(status: u16, body: &str) -> Response {
        Response {
            status,
            headers: vec![("content-type".into(), "application/json".into())],
            body: Body::Full(body.as_bytes().to_vec()),
        }
    }

    pub fn text(status: u16, body: &str) -> Response {
        Response {
            status,
            headers: vec![("content-type".into(), "text/html".into())],
            body: Body::Full(body.as_bytes().to_vec()),
        }
    }

    pub fn redirect(status: u16, location: &str) -> Response {
        Response {
            status,
            headers: vec![("location".into(), location.into())],
            body: Body::Full(Vec::new()),
        }
    }

    pub fn chunked(parts: &[String]) -> Response {
        Response {
            status: 200,
            headers: vec![("content-type".into(), "application/json".into())],
            body: Body::Chunked(parts.iter().map(|p| p.as_bytes().to_vec()).collect()),
        }
    }

    pub fn stalled(status: u16, first: &str) -> Response {
        Response {
            status,
            headers: vec![("content-type".into(), "text/plain".into())],
            body: Body::Stalled(first.as_bytes().to_vec()),
        }
    }
}

pub struct Fake {
    port: u16,
    seen: Arc<Mutex<Vec<Recorded>>>,
    hung_up: Arc<AtomicUsize>,
    task: Mutex<Option<JoinHandle<()>>>,
}

impl Fake {
    pub async fn start<F>(handler: F) -> Fake
    where
        F: Fn(&Recorded) -> Response + Send + Sync + 'static,
    {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let seen = Arc::new(Mutex::new(Vec::new()));
        let handler = Arc::new(handler);
        let log = seen.clone();
        let hung_up = Arc::new(AtomicUsize::new(0));
        let hangups = hung_up.clone();
        let task = tokio::spawn(async move {
            loop {
                let Ok((stream, _)) = listener.accept().await else {
                    return;
                };
                let (handler, log, hangups) = (handler.clone(), log.clone(), hangups.clone());
                tokio::spawn(async move {
                    let _ = serve(stream, handler, log, hangups).await;
                });
            }
        });
        Fake {
            port,
            seen,
            hung_up,
            task: Mutex::new(Some(task)),
        }
    }

    /// `http://127.0.0.1:<port>`.
    pub fn address(&self) -> String {
        format!("http://127.0.0.1:{}", self.port)
    }

    pub fn requests(&self) -> Vec<Recorded> {
        self.seen.lock().unwrap().clone()
    }

    /// How many stalled replies the client dropped.
    pub fn hung_up(&self) -> usize {
        self.hung_up.load(Ordering::SeqCst)
    }
}

impl Drop for Fake {
    fn drop(&mut self) {
        if let Some(task) = self.task.get_mut().unwrap().take() {
            task.abort();
        }
    }
}

async fn serve(
    mut stream: TcpStream,
    handler: Arc<dyn Fn(&Recorded) -> Response + Send + Sync>,
    log: Arc<Mutex<Vec<Recorded>>>,
    hangups: Arc<AtomicUsize>,
) -> std::io::Result<()> {
    let mut bytes = Vec::new();
    let mut buffer = [0u8; 4096];
    let head_end = loop {
        if let Some(at) = bytes.windows(4).position(|w| w == b"\r\n\r\n") {
            break at + 4;
        }
        let n = stream.read(&mut buffer).await?;
        if n == 0 {
            return Ok(());
        }
        bytes.extend_from_slice(&buffer[..n]);
    };
    let head = String::from_utf8_lossy(&bytes[..head_end]).into_owned();
    let mut lines = head.split("\r\n");
    let mut first = lines.next().unwrap_or_default().split(' ');
    let method = first.next().unwrap_or_default().to_owned();
    let path = first.next().unwrap_or_default().to_owned();
    let headers: Vec<(String, String)> = lines
        .filter_map(|l| l.split_once(':'))
        .map(|(n, v)| (n.trim().to_ascii_lowercase(), v.trim().to_owned()))
        .collect();
    let length: usize = headers
        .iter()
        .find(|(n, _)| n == "content-length")
        .and_then(|(_, v)| v.parse().ok())
        .unwrap_or(0);
    let mut body = bytes[head_end..].to_vec();
    while body.len() < length {
        let n = stream.read(&mut buffer).await?;
        if n == 0 {
            break;
        }
        body.extend_from_slice(&buffer[..n]);
    }
    let request = Recorded {
        method,
        path,
        headers,
        body,
    };
    log.lock().unwrap().push(request.clone());
    let response = handler(&request);
    let mut out = format!("HTTP/1.1 {} X\r\nconnection: close\r\n", response.status);
    for (name, value) in &response.headers {
        out.push_str(&format!("{name}: {value}\r\n"));
    }
    match &response.body {
        Body::Full(body) => {
            out.push_str(&format!("content-length: {}\r\n\r\n", body.len()));
            stream.write_all(out.as_bytes()).await?;
            stream.write_all(body).await?;
        }
        Body::Chunked(parts) => {
            out.push_str("transfer-encoding: chunked\r\n\r\n");
            stream.write_all(out.as_bytes()).await?;
            for part in parts {
                stream
                    .write_all(format!("{:x}\r\n", part.len()).as_bytes())
                    .await?;
                stream.write_all(part).await?;
                stream.write_all(b"\r\n").await?;
            }
            stream.write_all(b"0\r\n\r\n").await?;
        }
        Body::Stalled(first) => {
            out.push_str("transfer-encoding: chunked\r\n\r\n");
            stream.write_all(out.as_bytes()).await?;
            stream
                .write_all(format!("{:x}\r\n", first.len()).as_bytes())
                .await?;
            stream.write_all(first).await?;
            stream.write_all(b"\r\n").await?;
            while stream.read(&mut buffer).await? != 0 {}
            hangups.fetch_add(1, Ordering::SeqCst);
            return Ok(());
        }
    }
    stream.shutdown().await
}
