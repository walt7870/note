//! note-server 入口：默认启动服务，其余子命令见 `admin::USAGE`。

use note_server::app::AppDeps;
use note_server::config::{EnvSource, load_config};
use note_server::db::Db;
use tracing_subscriber::EnvFilter;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // 图片处理子进程（服务内部调用）
    if args.first().map(String::as_str) == Some("media-process") {
        std::process::exit(note_server::media::run_subcommand(&args));
    }
    if !(args.is_empty() || args[0] == "serve") {
        std::process::exit(note_server::admin::run(&args));
    }
    tracing_subscriber::fmt()
        .with_env_filter(
            EnvFilter::try_from_env("NOTE_LOG").unwrap_or_else(|_| EnvFilter::new("info")),
        )
        .with_target(false)
        .init();
    let rt = tokio::runtime::Builder::new_multi_thread()
        .worker_threads(
            std::thread::available_parallelism()
                .map(|n| n.get().min(4))
                .unwrap_or(2),
        )
        .max_blocking_threads(32)
        .enable_all()
        .build()
        .expect("无法创建异步运行时");
    if let Err(e) = rt.block_on(serve()) {
        tracing::error!("{e}");
        std::process::exit(1);
    }
}

async fn shutdown_signal() {
    let ctrl_c = async {
        let _ = tokio::signal::ctrl_c().await;
    };
    #[cfg(unix)]
    let term = async {
        if let Ok(mut s) = tokio::signal::unix::signal(tokio::signal::unix::SignalKind::terminate())
        {
            s.recv().await;
        }
    };
    #[cfg(not(unix))]
    let term = std::future::pending::<()>();
    tokio::select! {
        _ = ctrl_c => tracing::info!("收到 SIGINT，正在退出"),
        _ = term => tracing::info!("收到 SIGTERM，正在退出"),
    }
}

async fn serve() -> Result<(), String> {
    let env = EnvSource::Process;
    let config = load_config(&env).map_err(|e| format!("配置错误：{e}"))?;
    let db = Db::open(&config.data_dir.join("note.db"), 4)?;
    let listener = tokio::net::TcpListener::bind((config.host.as_str(), config.port))
        .await
        .map_err(|e| format!("无法监听 {}:{}：{e}", config.host, config.port))?;
    let addr = listener.local_addr().map_err(|e| e.to_string())?;
    tracing::info!(
        "note-server v{} 监听 http://{addr}{}/  数据目录 {}",
        config.version,
        config.base_path,
        config.data_dir.display(),
    );
    if config.legacy_password_hash {
        tracing::warn!(
            "NOTE_PASSWORD_HASH 已废弃，不再用于登录（改为邮箱 + 密码）。请用 `note-server user create --email <邮箱> --admin` 创建管理员，然后从 note.env 删除这一行"
        );
    }
    if !config.web_dist.join("index.html").exists() {
        tracing::info!(
            "未找到 Web 构建产物 {}，只提供接口",
            config.web_dist.display()
        );
    }
    let mailer = note_server::mail::Mailer::from_config(&config.mail)?;
    tracing::info!("邮件：{}", mailer.describe());
    if mailer.enabled() && config.public_url.is_none() {
        tracing::warn!("未设置 NOTE_PUBLIC_URL，邮件里的链接只有相对路径，无法直接点击");
    }
    // 账号数量提示：还没有管理员时提示如何创建（单人版升级后的数据也要靠它认领）
    {
        let c = db.get().map_err(|e| e.message)?;
        let admins = note_server::users::count_admins(&c).map_err(|e| e.message)?;
        if admins == 0 {
            tracing::warn!(
                "还没有管理员账号：运行 `note-server user create --email <邮箱> --admin`（密码从标准输入读取）创建，已有的笔记与令牌会归到他名下"
            );
        }
    }
    let mut deps = AppDeps::new(db, config);
    deps.env = Some(env);
    deps.mailer = Some(mailer);
    note_server::server::serve_on(listener, deps, shutdown_signal()).await?;
    Ok(())
}
