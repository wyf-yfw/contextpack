//! ContextPack Tauri v2 桌面壳核心逻辑。
//!
//! 职责：
//! 1. 启动并托管本地 Python Sidecar（`contextpack-sidecar`），解析 stdout 上的
//!    `CONTEXTPACK_READY {...}` 就绪行，把 `http://{host}:{port}` 写入 [`SidecarState`]；
//! 2. 应用退出时主动 `kill()` 子进程，杜绝孤儿进程；
//! 3. 对外暴露两个 IPC 命令：`get_api_base`、`save_export_file`。

use std::io::{Read, Write};
use std::net::{TcpListener, TcpStream};
use std::path::PathBuf;
use std::sync::Mutex;
use std::time::{Duration, Instant};

use base64::Engine as _;
use tauri::{AppHandle, Manager, RunEvent, State};
use tauri_plugin_dialog::{DialogExt, FilePath};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

/// Sidecar 名称（对应 tauri.conf.json 中 `bundle.externalBin` 的 `binaries/contextpack-sidecar`）。
pub const SIDECAR_NAME: &str = "contextpack-sidecar";
/// 开发模式覆盖后端地址的环境变量：非空时直接使用该地址，不拉起 Sidecar。
pub const DEV_API_BASE_ENV: &str = "CONTEXTPACK_DEV_API_BASE";
/// Sidecar 就绪行前缀，后接 JSON：`{"host":"127.0.0.1","port":12345,"version":"1.0.0"}`。
pub const READY_PREFIX: &str = "CONTEXTPACK_READY ";
/// 前端轮询 `get_api_base` 时用于识别「仍在启动」的错误码。
pub const NOT_READY_ERROR: &str = "SIDECAR_STARTING";

/// 获取一个当前空闲的本地 TCP 端口（绑定 127.0.0.1:0 后立即释放）。
fn pick_free_port() -> Result<u16, String> {
    let listener = TcpListener::bind("127.0.0.1:0")
        .map_err(|err| format!("SIDECAR_PORT_BIND_FAILED: {err}"))?;
    let port = listener
        .local_addr()
        .map_err(|err| format!("SIDECAR_PORT_LOOKUP_FAILED: {err}"))?
        .port();
    drop(listener);
    Ok(port)
}

/// 单次探测 `/api/health`，响应包含 `200 OK` 即视为就绪。
fn probe_health(port: u16) -> bool {
    let Ok(mut stream) = TcpStream::connect(("127.0.0.1", port)) else {
        return false;
    };
    let _ = stream.set_read_timeout(Some(Duration::from_millis(500)));
    let _ = stream.set_write_timeout(Some(Duration::from_millis(500)));
    let request = "GET /api/health HTTP/1.1\r\nHost: 127.0.0.1\r\nConnection: close\r\n\r\n";
    if stream.write_all(request.as_bytes()).is_err() {
        return false;
    }
    let mut response = Vec::new();
    let mut buf = [0u8; 256];
    loop {
        match stream.read(&mut buf) {
            Ok(0) => break,
            Ok(n) => {
                response.extend_from_slice(&buf[..n]);
                if response.windows(6).any(|window| window == b"200 OK") {
                    return true;
                }
                if response.len() > 4096 {
                    break;
                }
            }
            Err(_) => break,
        }
    }
    response.windows(6).any(|window| window == b"200 OK")
}

/// Windows `--noconsole` 可能吞掉 stdout：每 250ms 探测一次健康接口，最长 60 秒。
fn spawn_port_probe(app: &AppHandle, port: u16) {
    let app_handle = app.clone();
    std::thread::spawn(move || {
        let deadline = Instant::now() + Duration::from_secs(60);
        while Instant::now() < deadline {
            let state = app_handle.state::<SidecarState>();
            if state.api_base().is_some() {
                break;
            }
            if probe_health(port) {
                if state.api_base().is_none() {
                    let base = format!("http://127.0.0.1:{port}");
                    state.set_api_base(base.clone());
                    eprintln!("[contextpack] sidecar ready at {base}");
                }
                break;
            }
            std::thread::sleep(Duration::from_millis(250));
        }
    });
}

/// 桌面壳共享状态。
#[derive(Default)]
pub struct SidecarState {
    /// Sidecar 就绪后的 API base，例如 `http://127.0.0.1:51234`。
    pub api_base: Mutex<Option<String>>,
    /// Sidecar 子进程句柄，用于应用退出时主动 kill。
    pub child: Mutex<Option<CommandChild>>,
}

impl SidecarState {
    /// 当前 API base（未就绪返回 `None`）。
    pub fn api_base(&self) -> Option<String> {
        self.api_base.lock().ok().and_then(|guard| guard.clone())
    }

    fn set_api_base(&self, base: String) {
        if let Ok(mut guard) = self.api_base.lock() {
            *guard = Some(base);
        }
    }

    fn clear_api_base(&self) {
        if let Ok(mut guard) = self.api_base.lock() {
            *guard = None;
        }
    }
}

/// 解析 Sidecar 就绪行；成功时写入 `SidecarState.api_base` 并返回 `true`。
fn parse_ready_line(line: &str, state: &SidecarState) -> bool {
    let trimmed = line.trim();
    let Some(payload) = trimmed.strip_prefix(READY_PREFIX) else {
        return false;
    };
    let Ok(value) = serde_json::from_str::<serde_json::Value>(payload.trim()) else {
        return false;
    };
    let host = value
        .get("host")
        .and_then(|item| item.as_str())
        .filter(|item| !item.is_empty())
        .unwrap_or("127.0.0.1");
    let Some(port) = value.get("port").and_then(|item| item.as_u64()) else {
        return false;
    };
    if port == 0 || port > u16::MAX as u64 {
        return false;
    }
    // IPv6 字面量需要方括号包裹才能拼成合法 URL。
    let authority = if host.contains(':') && !host.starts_with('[') {
        format!("[{host}]")
    } else {
        host.to_string()
    };
    state.set_api_base(format!("http://{authority}:{port}"));
    true
}

/// 拉起 Sidecar 并异步监听其输出，直到就绪或进程终止。
fn spawn_sidecar(app: &AppHandle) -> Result<(), String> {
    let command = app
        .shell()
        .sidecar(SIDECAR_NAME)
        .map_err(|err| format!("SIDECAR_NOT_FOUND: {err}"))?;

    let chosen_port = pick_free_port()?;
    let port_text = chosen_port.to_string();
    let sidecar_args = [
        "--host",
        "127.0.0.1",
        "--port",
        port_text.as_str(),
        "--watch-stdin",
    ];
    let (mut rx, child) = command
        .args(sidecar_args)
        .spawn()
        .map_err(|err| format!("SIDECAR_SPAWN_FAILED: {err}"))?;

    {
        let state = app.state::<SidecarState>();
        let mut guard = state
            .child
            .lock()
            .map_err(|_| "SIDECAR_STATE_POISONED".to_string())?;
        *guard = Some(child);
    }

    spawn_port_probe(app, chosen_port);

    let app_handle = app.clone();
    tauri::async_runtime::spawn(async move {
        while let Some(event) = rx.recv().await {
            match event {
                CommandEvent::Stdout(bytes) => {
                    let text = String::from_utf8_lossy(&bytes);
                    let state = app_handle.state::<SidecarState>();
                    for line in text.lines() {
                        if !line.trim().is_empty() && parse_ready_line(line, &state) {
                            if let Some(base) = state.api_base() {
                                eprintln!("[contextpack] sidecar ready at {base}");
                            }
                        }
                    }
                }
                CommandEvent::Stderr(bytes) => {
                    let text = String::from_utf8_lossy(&bytes);
                    for line in text.lines() {
                        if !line.trim().is_empty() {
                            eprintln!("[contextpack-sidecar] {line}");
                        }
                    }
                }
                CommandEvent::Error(err) => {
                    eprintln!("[contextpack-sidecar] error: {err}");
                }
                CommandEvent::Terminated(_) => {
                    let state = app_handle.state::<SidecarState>();
                    if let Ok(mut guard) = state.child.lock() {
                        *guard = None;
                    }
                    state.clear_api_base();
                    break;
                }
                _ => {}
            }
        }
    });

    Ok(())
}

/// 主动结束 Sidecar，避免应用退出后残留孤儿进程。
fn shutdown_sidecar(app: &AppHandle) {
    let state = app.state::<SidecarState>();
    if let Ok(mut guard) = state.child.lock() {
        if let Some(child) = guard.take() {
            if let Err(err) = child.kill() {
                eprintln!("[contextpack] failed to kill sidecar: {err}");
            }
        }
    }
    state.clear_api_base();
}

/// 读取 Sidecar 就绪后的 API base；未就绪时返回 `SIDECAR_STARTING` 供前端重试。
#[tauri::command]
fn get_api_base(state: State<'_, SidecarState>) -> Result<String, String> {
    state.api_base().ok_or_else(|| NOT_READY_ERROR.to_string())
}

/// 解码前端传来的 base64 内容（允许 `data:*;base64,` 前缀与换行空白）。
fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let mut payload = input.trim();
    if let Some(index) = payload.find(";base64,") {
        payload = &payload[index + ";base64,".len()..];
    }
    let cleaned: String = payload.chars().filter(|ch| !ch.is_whitespace()).collect();
    if cleaned.is_empty() {
        return Err("EMPTY_CONTENT".to_string());
    }
    let standard = base64::engine::general_purpose::STANDARD;
    standard
        .decode(cleaned.as_bytes())
        .or_else(|_| base64::engine::general_purpose::STANDARD_NO_PAD.decode(cleaned.as_bytes()))
        .map_err(|err| format!("INVALID_BASE64: {err}"))
}

/// 清理「另存为」默认文件名，去掉路径分隔符与控制字符。
fn sanitize_file_name(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|ch| !ch.is_control() && *ch != '/' && *ch != '\\' && *ch != '\0')
        .collect();
    let trimmed = cleaned.trim().trim_matches('.').trim();
    if trimmed.is_empty() {
        "contextpack-export.md".to_string()
    } else {
        trimmed.to_string()
    }
}

/// 把对话框返回的 [`FilePath`] 统一转换为本地 [`PathBuf`]。
fn resolve_save_path(path: FilePath) -> Result<PathBuf, String> {
    path.into_path()
        .map_err(|err| format!("INVALID_EXPORT_PATH: {err}"))
}

/// 弹出原生「另存为」对话框并写入文件；用户取消时返回 `Ok(None)`。
///
/// `base64_content` 支持原始 base64 或 `data:*;base64,...` 形式。
#[tauri::command]
async fn save_export_file(
    app: AppHandle,
    default_name: String,
    base64_content: String,
) -> Result<Option<String>, String> {
    let bytes = decode_base64(&base64_content)?;
    let file_name = sanitize_file_name(&default_name);
    let dialog_app = app.clone();

    tauri::async_runtime::spawn_blocking(move || -> Result<Option<String>, String> {
        let picked = dialog_app
            .dialog()
            .file()
            .set_file_name(file_name.as_str())
            .blocking_save_file();
        let Some(file_path) = picked else {
            return Ok(None);
        };
        let target = resolve_save_path(file_path)?;
        if let Some(parent) = target.parent() {
            if !parent.as_os_str().is_empty() {
                std::fs::create_dir_all(parent)
                    .map_err(|err| format!("EXPORT_DIR_FAILED: {err}"))?;
            }
        }
        std::fs::write(&target, &bytes).map_err(|err| format!("EXPORT_WRITE_FAILED: {err}"))?;
        Ok(Some(target.to_string_lossy().into_owned()))
    })
    .await
    .map_err(|err| format!("EXPORT_TASK_FAILED: {err}"))?
}

/// 弹出原生多选文档对话框，返回选中文档的本地路径；用户取消时返回空列表。
#[tauri::command]
async fn pick_files(app: AppHandle) -> Result<Vec<String>, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<Vec<String>, String> {
        let picked = app
            .dialog()
            .file()
            .set_title("选择要清洗的文档")
            .add_filter(
                "常用文档",
                &[
                    "pdf", "docx", "doc", "xlsx", "xls", "pptx", "ppt", "md", "markdown",
                    "txt", "csv", "html", "htm", "epub", "json", "xml", "log",
                ],
            )
            .add_filter("所有文件", &["*"])
            .blocking_pick_files();
        let Some(file_paths) = picked else {
            return Ok(Vec::new());
        };
        let mut paths = Vec::with_capacity(file_paths.len());
        for file_path in file_paths {
            if let Ok(path_buf) = file_path.into_path() {
                paths.push(path_buf.to_string_lossy().into_owned());
            }
        }
        Ok(paths)
    })
    .await
    .map_err(|err| format!("PICK_FILES_TASK_FAILED: {err}"))?
}

/// 读取本地文件原始字节供前端构造 `File`，限制目录与 50 MB 大小。
#[tauri::command]
async fn read_local_file(path: String) -> Result<tauri::ipc::Response, String> {
    tauri::async_runtime::spawn_blocking(move || -> Result<tauri::ipc::Response, String> {
        let metadata = std::fs::metadata(&path)
            .map_err(|err| format!("无法读取文件信息：{err}"))?;
        if metadata.is_dir() {
            return Err("不支持直接拖入文件夹，请选择具体文档文件".to_string());
        }
        let max_size = 50 * 1024 * 1024;
        if metadata.len() > max_size {
            let size_mb = metadata.len() as f64 / (1024.0 * 1024.0);
            return Err(format!("文件超过 50 MB 大小限制：{size_mb:.1} MB"));
        }
        let bytes = std::fs::read(&path).map_err(|err| format!("读取文件失败：{err}"))?;
        Ok(tauri::ipc::Response::new(bytes))
    })
    .await
    .map_err(|err| format!("READ_LOCAL_FILE_TASK_FAILED: {err}"))?
}

/// 读取并规范化开发模式 API base（去掉首尾空白与末尾斜杠）。
fn dev_api_base_from_env() -> Option<String> {
    let raw = std::env::var(DEV_API_BASE_ENV).ok()?;
    let trimmed = raw.trim().trim_end_matches('/');
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// 构建并运行 Tauri 应用（由 `main.rs` 调用）。
pub fn run() {
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        .manage(SidecarState::default())
        .invoke_handler(tauri::generate_handler![
            get_api_base,
            save_export_file,
            pick_files,
            read_local_file
        ])
        .setup(|app| {
            let handle = app.handle().clone();
            // 开发模式：直接复用已有后端，不拉起 Sidecar。
            if let Some(base) = dev_api_base_from_env() {
                eprintln!("[contextpack] using dev api base from env: {base}");
                handle.state::<SidecarState>().set_api_base(base);
                return Ok(());
            }
            spawn_sidecar(&handle)?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("failed to build ContextPack application");

    app.run(|app_handle, event| match event {
        RunEvent::ExitRequested { .. } => shutdown_sidecar(app_handle),
        RunEvent::Exit => shutdown_sidecar(app_handle),
        _ => {}
    });
}
