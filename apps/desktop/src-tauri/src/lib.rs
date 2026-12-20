//! 笔记 桌面壳：加载打包进来的 apps/web/dist，补上桌面端需要的原生能力。
//!
//! - 单实例：再次启动只把已有窗口调到前台。
//! - 系统托盘：打开、速记、退出；关闭窗口只是隐藏到托盘。
//! - 全局快捷键 Ctrl+Alt+N：打开窗口并进入 Web 的速记路由 `#/memo`。
//! - 记住窗口大小、位置、最大化状态（不记可见性，避免下次启动直接隐藏）。
//! - 外站链接交给系统浏览器，应用内只允许停留在自身资源。
//!
//! 注意：tauri.conf.json 的 identifier（cn.niuwancheng.note）决定 WebView2 用户数据目录
//! %LOCALAPPDATA%\cn.niuwancheng.note，登录令牌和离线速记队列都在里面，永远不能改；
//! use_https_scheme 决定页面来源，同样不能改。
//!
//! - 自动更新（Windows）：启动后和每 6 小时在后台检查 latest.json，有新版本就静默下载并校验签名，
//!   Web 横幅提示「重启更新」；从托盘退出时自动安装。
//!
//! Web 页面只调用 plugin:app|version（读版本号做更新提示）、update_status / install_update 和 i18n::set_ui_lang（托盘与标题跟随界面语言）；
//! 其余能力都在 Rust 侧完成，所以 capabilities 只授予读版本号这一项（应用自己的命令默认允许）。

use tauri::{
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent},
    webview::NewWindowResponse,
    AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindowBuilder, WindowEvent,
};
use tauri_plugin_global_shortcut::{Code, GlobalShortcutExt, Modifiers, Shortcut, ShortcutState};
use tauri_plugin_opener::OpenerExt;
use tauri_plugin_window_state::{AppHandleExt, StateFlags};

mod i18n;
mod updates;
mod ui_update;

const MAIN: &str = "main";
const MEMO_ROUTE: &str = "#/memo";

/// 记住的窗口状态：不包括 VISIBLE（隐藏到托盘时退出，下次也要正常显示）。
fn state_flags() -> StateFlags {
    StateFlags::SIZE | StateFlags::POSITION | StateFlags::MAXIMIZED
}

fn memo_shortcut() -> Shortcut {
    Shortcut::new(Some(Modifiers::CONTROL | Modifiers::ALT), Code::KeyN)
}

/// 让 Web 层按「原生壳」处理（`Capacitor.isNativePlatform()` 为真），从而默认使用线上绝对接口地址。
/// 依赖 @capacitor/core 读取 `window.CapacitorCustomPlatform` 的行为；Web 层没有注册任何插件实现，
/// `ShareReceiver` 等原生插件在这里不可用，Web 会自动降级。
fn platform_script() -> String {
    let name = if cfg!(target_os = "windows") {
        "windows"
    } else if cfg!(target_os = "macos") {
        "macos"
    } else {
        "linux"
    };
    format!(
        "Object.defineProperty(window, 'CapacitorCustomPlatform', {{ value: Object.freeze({{ name: '{name}', plugins: {{}} }}), configurable: false, writable: false }});"
    )
}

/// 应用自身资源：macOS/Linux 为 `tauri://localhost`，Windows 为 `https://tauri.localhost`。
fn is_app_url(url: &Url) -> bool {
    match url.scheme() {
        "tauri" => url.host_str() == Some("localhost"),
        "http" | "https" => {
            url.host_str() == Some("tauri.localhost")
                // `cargo tauri dev` 指定 devUrl 时的本地开发服务
                || (cfg!(dev) && matches!(url.host_str(), Some("localhost") | Some("127.0.0.1")))
        }
        "about" => url.as_str() == "about:blank",
        _ => false,
    }
}

/// 外部链接只交给系统浏览器打开 http/https，其他协议（file:、javascript:、自定义协议）一律丢弃。
fn open_external(app: &AppHandle, url: &Url) {
    if matches!(url.scheme(), "http" | "https") {
        if let Err(e) = app.opener().open_url(url.as_str(), None::<&str>) {
            eprintln!("打开外部链接失败: {e}");
        }
    } else {
        eprintln!("已拦截非 http(s) 链接: {}", url.scheme());
    }
}

fn show_main(app: &AppHandle) {
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}

fn open_memo(app: &AppHandle) {
    show_main(app);
    if let Some(w) = app.get_webview_window(MAIN) {
        let _ = w.eval(format!("location.hash = '{MEMO_ROUTE}';"));
    }
}

fn quit(app: &AppHandle) {
    let _ = app.save_window_state(state_flags());
    // 已下载好新版本：退出时顺带安装（安装程序以 passive 模式运行，结束后程序已是新版本）
    updates::install_if_ready(app);
    app.exit(0);
}

fn build_main_window(app: &AppHandle) -> tauri::Result<()> {
    let nav_app = app.clone();
    let popup_app = app.clone();
    WebviewWindowBuilder::new(app, MAIN, WebviewUrl::App("index.html".into()))
        .title(i18n::ZH.app)
        .inner_size(1200.0, 800.0)
        .min_inner_size(420.0, 560.0)
        .center()
        // 先隐藏，窗口状态插件恢复大小位置后再显示，避免闪一下默认位置
        .visible(false)
        // Windows 上页面来源固定为 https://tauri.localhost（改动会丢 localStorage 里的登录信息）
        .use_https_scheme(true)
        .initialization_script(platform_script())
        .on_navigation(move |url| {
            if is_app_url(url) {
                return true;
            }
            open_external(&nav_app, url);
            false
        })
        // target="_blank" 与 window.open：不开应用内新窗口，交给系统浏览器
        .on_new_window(move |url, _features| {
            open_external(&popup_app, &url);
            NewWindowResponse::Deny
        })
        .build()?;
    Ok(())
}

pub fn run() {
    let mut context = tauri::generate_context!();
    let ui = ui_update::attach(&mut context);
    let app = tauri::Builder::default()
        // 单实例必须最先注册
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| {
            show_main(app);
        }))
        .plugin(
            tauri_plugin_window_state::Builder::new()
                .with_state_flags(state_flags())
                .build(),
        )
        // 不注入 opener 的前端点击拦截脚本：链接由上面的 on_navigation / on_new_window 处理
        .plugin(
            tauri_plugin_opener::Builder::new()
                .open_js_links_on_click(false)
                .build(),
        )
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(ui)
        .manage(updates::Pending::default())
        .manage(i18n::TrayItems::default())
        .invoke_handler(tauri::generate_handler![
            ui_update::ui_ready,
            ui_update::ui_check,
            ui_update::ui_apply,
            updates::update_status,
            updates::install_update,
            i18n::set_ui_lang
        ])
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, shortcut, event| {
                    if event.state() == ShortcutState::Pressed && shortcut == &memo_shortcut() {
                        open_memo(app);
                    }
                })
                .build(),
        )
        .setup(|app| {
            let handle = app.handle().clone();
            build_main_window(&handle)?;
            if let Some(w) = handle.get_webview_window(MAIN) {
                w.show()?;
            }

            // 托盘
            // 文字先用中文，页面启动后按界面语言调用 i18n::set_ui_lang 更新
            let l = i18n::labels("zh");
            let open_i = MenuItem::with_id(app, "open", l.open, true, None::<&str>)?;
            let memo_i = MenuItem::with_id(app, "memo", l.memo, true, None::<&str>)?;
            let sep = PredefinedMenuItem::separator(app)?;
            let quit_i = MenuItem::with_id(app, "quit", l.quit, true, None::<&str>)?;
            if let Ok(mut g) = app.state::<i18n::TrayItems>().0.lock() {
                *g = Some((open_i.clone(), memo_i.clone(), quit_i.clone()));
            }
            let menu = Menu::with_items(app, &[&open_i, &memo_i, &sep, &quit_i])?;
            let mut tray = TrayIconBuilder::with_id("main-tray")
                .tooltip(i18n::ZH.app)
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, event| match event.id.as_ref() {
                    "open" => show_main(app),
                    "memo" => open_memo(app),
                    "quit" => quit(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click {
                        button: MouseButton::Left,
                        button_state: MouseButtonState::Up,
                        ..
                    } = event
                    {
                        show_main(tray.app_handle());
                    }
                });
            if let Some(icon) = app.default_window_icon() {
                tray = tray.icon(icon.clone());
            }
            tray.build(app)?;

            updates::start(&handle);

            // 全局快捷键：被其他程序占用时只记日志，不影响启动
            if let Err(e) = app.global_shortcut().register(memo_shortcut()) {
                eprintln!("注册全局快捷键 Ctrl+Alt+N 失败（可能被其他程序占用）: {e}");
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            // 关闭窗口 = 隐藏到托盘；真正退出走托盘菜单「退出」
            if let WindowEvent::CloseRequested { api, .. } = event {
                if window.label() == MAIN {
                    let _ = window.app_handle().save_window_state(state_flags());
                    api.prevent_close();
                    let _ = window.hide();
                }
            }
        })
        .build(context)
        .expect("启动 笔记 桌面端失败");

    app.run(|app, event| {
        match event {
            RunEvent::ExitRequested { .. } | RunEvent::Exit => {
                let _ = app.save_window_state(state_flags());
            }
            // macOS 点 Dock 图标时重新显示窗口
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { .. } => show_main(app),
            _ => {}
        }
    });
}
