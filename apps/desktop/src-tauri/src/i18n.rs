//! 托盘菜单与窗口标题的中英文案。界面语言由 Web 层决定（本机设置 > 系统语言 > 中文），
//! 页面启动时调用 `set_ui_lang` 告诉壳；在那之前（以及旧界面不调用时）用中文。

use std::sync::Mutex;
use tauri::{menu::MenuItem, AppHandle, Manager, Wry};

pub struct Labels {
    pub app: &'static str,
    pub open: &'static str,
    pub memo: &'static str,
    pub quit: &'static str,
}

pub const ZH: Labels = Labels {
    app: "笔记",
    open: "打开笔记",
    memo: "速记 (Ctrl+Alt+N)",
    quit: "退出",
};
pub const EN: Labels = Labels {
    app: "Note",
    open: "Open Note",
    memo: "Quick note (Ctrl+Alt+N)",
    quit: "Quit",
};

pub fn labels(lang: &str) -> &'static Labels {
    if lang == "en" {
        &EN
    } else {
        &ZH
    }
}

/// 托盘菜单项，切换语言时改文字。
#[derive(Default)]
pub struct TrayItems(pub Mutex<Option<(MenuItem<Wry>, MenuItem<Wry>, MenuItem<Wry>)>>);

#[tauri::command]
pub fn set_ui_lang(app: AppHandle, lang: String) {
    let l = labels(&lang);
    if let Some((open, memo, quit)) = app
        .state::<TrayItems>()
        .0
        .lock()
        .ok()
        .and_then(|g| g.clone())
    {
        let _ = open.set_text(l.open);
        let _ = memo.set_text(l.memo);
        let _ = quit.set_text(l.quit);
    }
    if let Some(tray) = app.tray_by_id("main-tray") {
        let _ = tray.set_tooltip(Some(l.app));
    }
    if let Some(w) = app.get_webview_window(crate::MAIN) {
        let _ = w.set_title(l.app);
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn picks_language() {
        assert_eq!(labels("en").quit, "Quit");
        assert_eq!(labels("zh").quit, "退出");
        assert_eq!(labels("fr").open, "打开笔记");
    }
}
