use tauri::{AppHandle, State};
use tauri_plugin_opener::reveal_item_in_dir;

use crate::config::{AppConfig, AppState};

#[tauri::command]
pub fn get_config(state: State<'_, AppState>) -> Result<AppConfig, String> {
    let cfg = state.config.lock().map_err(|e| e.to_string())?;
    Ok(cfg.clone())
}

#[tauri::command]
pub fn save_config(
    app: AppHandle,
    state: State<'_, AppState>,
    config: AppConfig,
) -> Result<(), String> {
    {
        let mut cfg = state.config.lock().map_err(|e| e.to_string())?;
        *cfg = config;
        cfg.save(&app)?;
    }
    Ok(())
}

#[tauri::command]
pub async fn pick_directory(app: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, mut rx) = tauri::async_runtime::channel::<Option<String>>(1);
    app.dialog().file().pick_folder(move |path| {
        let _ = tx.blocking_send(path.map(|p| p.to_string()));
    });
    rx.recv()
        .await
        .ok_or_else(|| "dialog_channel_closed".to_string())
}

#[tauri::command]
pub async fn pick_image_file(app: AppHandle) -> Result<Option<String>, String> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, mut rx) = tauri::async_runtime::channel::<Option<String>>(1);
    app.dialog()
        .file()
        .add_filter(
            "Images",
            &["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg"],
        )
        .pick_file(move |path| {
            let _ = tx.blocking_send(path.map(|p| p.to_string()));
        });
    rx.recv()
        .await
        .ok_or_else(|| "dialog_channel_closed".to_string())
}

/// Save exported file bytes (base64, e.g. drawio SVG/PNG export) via a
/// native save dialog. Returns the written path, or None when cancelled.
#[tauri::command]
pub async fn export_file_as(
    app: AppHandle,
    data_base64: String,
    suggested_name: String,
    filter_name: String,
    extensions: Vec<String>,
) -> Result<Option<String>, String> {
    use base64::Engine;
    use tauri_plugin_dialog::DialogExt;
    let data = base64::engine::general_purpose::STANDARD
        .decode(data_base64.as_bytes())
        .map_err(|e| e.to_string())?;
    let exts: Vec<String> = extensions
        .iter()
        .map(|e| e.trim_start_matches('.').to_lowercase())
        .filter(|e| !e.is_empty())
        .collect();
    let fallback_ext = exts.first().cloned().unwrap_or_else(|| "svg".into());

    let (tx, mut rx) = tauri::async_runtime::channel::<Option<String>>(1);
    let filter_refs: Vec<&str> = exts.iter().map(String::as_str).collect();
    app.dialog()
        .file()
        .set_file_name(&suggested_name)
        .add_filter(&filter_name, &filter_refs)
        .save_file(move |file_path| {
            let _ = tx.blocking_send(file_path.map(|p| p.to_string()));
        });
    let picked = rx
        .recv()
        .await
        .ok_or_else(|| "dialog_channel_closed".to_string())?;
    let Some(picked) = picked else {
        return Ok(None); // cancelled
    };
    let mut target = std::path::PathBuf::from(&picked);
    if target.extension().is_none() {
        target.set_extension(&fallback_ext);
    }
    std::fs::write(&target, data).map_err(|e| e.to_string())?;
    Ok(Some(target.to_string_lossy().to_string()))
}

#[tauri::command]
pub fn reveal_in_explorer(path: String) -> Result<(), String> {
    reveal_item_in_dir(&path).map_err(|e| e.to_string())
}

/// App version from Cargo.toml (single source of truth, About dialog).
#[tauri::command]
pub fn get_version() -> String {
    env!("CARGO_PKG_VERSION").to_string()
}

/// Open a URL in the system browser (About dialog homepage link).
///
/// Linux 不直接走 opener 插件：其首选 xdg-open 在 Xfce 下转调 exo-open，
/// 默认浏览器配置损坏时会弹 "Failed to execute default Web Browser" 系统报错框。
/// 改用 gio → kde-open → 常见浏览器探测 → xdg-open 兜底的静默回退链
/// （OS 调用失败不弹系统报错框，与打印功能同一原则）。
#[tauri::command]
pub fn open_url(url: String) -> Result<(), String> {
    #[cfg(target_os = "linux")]
    {
        return open_url_linux(&url);
    }
    #[cfg(not(target_os = "linux"))]
    {
        tauri_plugin_opener::open_url(&url, None::<&str>).map_err(|e| e.to_string())
    }
}

/// 简版 which：PATH 下存在同名文件即视为可用（spawn 时再兜底校验）。
#[cfg(target_os = "linux")]
fn which(prog: &str) -> bool {
    match std::env::var_os("PATH") {
        Some(path) => std::env::split_paths(&path).any(|dir| dir.join(prog).is_file()),
        None => false,
    }
}

#[cfg(target_os = "linux")]
fn open_url_linux(url: &str) -> Result<(), String> {
    use std::process::{Command, Stdio};

    // gio / kde-open：失败只返回非零退出码，不会弹系统对话框；按退出码判断成败。
    let mut gio = Command::new("gio");
    gio.args(["open", url]);
    let mut launchers: Vec<Command> = vec![gio];
    for kde in ["kde-open6", "kde-open5", "kde-open"] {
        let mut cmd = Command::new(kde);
        cmd.arg(url);
        launchers.push(cmd);
    }
    for mut cmd in launchers {
        match cmd.stdout(Stdio::null()).stderr(Stdio::null()).status() {
            Ok(status) if status.success() => return Ok(()),
            _ => continue,
        }
    }

    // 常见浏览器直接探测：命中即分离启动（后台线程回收子进程避免僵尸）。
    const BROWSERS: &[&str] = &[
        "firefox",
        "firefox-esr",
        "librewolf",
        "chromium",
        "chromium-browser",
        "google-chrome-stable",
        "google-chrome",
        "brave-browser",
        "microsoft-edge-stable",
        "microsoft-edge",
        "vivaldi-stable",
        "opera",
        "epiphany",
        "falkon",
        "qutebrowser",
    ];
    for prog in BROWSERS {
        if !which(prog) {
            continue;
        }
        if let Ok(child) = Command::new(prog)
            .arg(url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
        {
            std::thread::spawn(move || {
                let mut child = child;
                let _ = child.wait();
            });
            return Ok(());
        }
    }

    // 最后手段才用 xdg-open：前几级都不可用的极简系统。正常配置下无副作用；
    // Xfce 配置损坏时最多弹一次 exo 报错框——此时系统本来就打不开任何浏览器。
    if which("xdg-open") {
        if let Ok(status) = Command::new("xdg-open")
            .arg(url)
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
        {
            if status.success() {
                return Ok(());
            }
        }
    }

    Err("未找到可用的浏览器，请安装浏览器或设置系统默认打开方式".to_string())
}
