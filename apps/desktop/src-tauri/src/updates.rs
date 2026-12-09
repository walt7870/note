//! Windows 自动更新（tauri-plugin-updater）。
//!
//! - 版本信息：https://www.niuwancheng.cn/note/download/latest.json（scripts/release-clients.sh 生成）。
//! - 安装包必须用 ~/.config/note/updater 里的私钥签名（tauri.conf.json 里是对应公钥），签名不对就不会安装。
//! - 启动 10 秒后检查一次，之后每 6 小时检查一次；有新版本就在后台下载好，等用户点「重启更新」或从托盘退出时安装。
//! - 只在 Windows 上检查：目前只发布 Windows 安装包。

use std::sync::Mutex;
use tauri::{AppHandle, Manager, State};
use tauri_plugin_updater::{Update, UpdaterExt};
use tauri_plugin_window_state::AppHandleExt;

/// 已下载、等待安装的新版本。
#[derive(Default)]
pub struct Pending(Mutex<Option<(Update, Vec<u8>)>>);

pub fn start(app: &AppHandle) {
    if !cfg!(target_os = "windows") {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(10)).await;
        loop {
            if let Err(e) = check_and_download(&app).await {
                eprintln!("检查更新失败: {e}");
            }
            tokio::time::sleep(std::time::Duration::from_secs(6 * 60 * 60)).await;
        }
    });
}

async fn check_and_download(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    if app.state::<Pending>().0.lock().map(|p| p.is_some()).unwrap_or(false) {
        return Ok(()); // 已经下载好了，等安装
    }
    let Some(update) = app.updater()?.check().await? else {
        return Ok(());
    };
    eprintln!("发现新版本 {}，后台下载", update.version);
    // download 会校验签名，签名不对直接报错
    let bytes = update.download(|_, _| {}, || {}).await?;
    if let Ok(mut p) = app.state::<Pending>().0.lock() {
        *p = Some((update, bytes));
    }
    Ok(())
}

/// Web 横幅用：已下载好的新版本号，没有时为 null。
#[tauri::command]
pub fn update_status(pending: State<'_, Pending>) -> Option<String> {
    pending.0.lock().ok().and_then(|p| p.as_ref().map(|(u, _)| u.version.clone()))
}

/// Web 横幅「重启更新」：立即安装（Windows 上安装程序接管，当前进程退出）。
#[tauri::command]
pub fn install_update(app: AppHandle) -> Result<(), String> {
    let _ = app.save_window_state(crate::state_flags());
    if install_if_ready(&app) {
        Ok(())
    } else {
        Err("没有已下载的新版本".into())
    }
}

/// 有已下载的新版本就安装，返回是否开始安装。
pub fn install_if_ready(app: &AppHandle) -> bool {
    let taken = app.state::<Pending>().0.lock().ok().and_then(|mut p| p.take());
    let Some((update, bytes)) = taken else {
        return false;
    };
    match update.install(bytes) {
        Ok(()) => true,
        Err(e) => {
            eprintln!("安装更新失败: {e}");
            false
        }
    }
}
