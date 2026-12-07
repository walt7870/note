//! note-server 入口：默认启动服务，其余子命令见 `admin::USAGE`。

use note_server::app::AppDeps;
use note_server::config::{EnvSource, load_config};
use note_server::db::Db;
use tracing_subscriber::EnvFilter;

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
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
        "note-server v{} 监听 http://{addr}{}/  数据目录 {}{}",
        config.version,
        config.base_path,
        config.data_dir.display(),
        if config.password_hash.is_some() {
            ""
        } else {
            "（未配置 NOTE_PASSWORD_HASH，Web 登录不可用）"
        }
    );
    if !config.web_dist.join("index.html").exists() {
        tracing::info!(
            "未找到 Web 构建产物 {}，只提供接口",
            config.web_dist.display()
        );
    }
    let deps = AppDeps {
        db,
        config,
        fetcher: None,
        env: Some(env),
        limiter: None,
    };
    note_server::server::serve_on(listener, deps, shutdown_signal()).await?;
    Ok(())
}
