//! 启动 HTTP 服务（正式运行与集成测试共用）。

use std::net::SocketAddr;
use std::time::Duration;
use tokio::net::TcpListener;

use crate::app::{AppDeps, St, build_app};

/// 在已绑定的监听器上运行服务，直到 `shutdown` 完成；随后最多等 5 秒让进行中的请求结束。
pub async fn serve_on(
    listener: TcpListener,
    deps: AppDeps,
    shutdown: impl std::future::Future<Output = ()> + Send + 'static,
) -> Result<St, String> {
    let (app, st) = build_app(deps)?;
    // 预先生成登录计时用的假哈希，避免第一次「账号不存在」的登录多花一次哈希时间
    let _ = tokio::task::spawn_blocking(|| {
        crate::auth::dummy_hash();
    })
    .await;
    if let Err(e) = st.enricher.resume_pending().await {
        tracing::warn!("恢复未完成的补全失败：{e}");
    }
    // 图片处理：清掉上次异常退出留下的临时目录，并在后台补处理旧附件
    if let Ok(mut rd) = tokio::fs::read_dir(st.config.data_dir.join("tmp")).await {
        while let Ok(Some(e)) = rd.next_entry().await {
            if e.file_name().to_string_lossy().starts_with("media-") {
                let _ = tokio::fs::remove_dir_all(e.path()).await;
            }
        }
    }
    match &st.config.media.heif_convert {
        Some(p) => tracing::info!("图片：HEIC/AVIF 转换器 {}", p.display()),
        None => tracing::info!("图片：未找到 heif-convert，HEIC/AVIF 只保存原图"),
    }
    tokio::spawn(crate::app::backfill_media(st.clone()));
    let svc = app.into_make_service_with_connect_info::<SocketAddr>();
    let (tx, rx) = tokio::sync::oneshot::channel::<()>();
    let server = axum::serve(listener, svc).with_graceful_shutdown(async move {
        shutdown.await;
        let _ = tx.send(());
    });
    let mut task = tokio::spawn(async move { server.await });
    tokio::select! {
        r = &mut task => { r.map_err(|e| e.to_string())?.map_err(|e| e.to_string())?; }
        _ = rx => {
            if tokio::time::timeout(Duration::from_secs(5), &mut task).await.is_err() {
                tracing::warn!("仍有请求未结束，强制退出");
                task.abort();
            }
        }
    }
    st.db.close();
    Ok(st)
}

/// 测试用：在随机端口启动服务，返回地址、共享状态和停止函数。
pub async fn spawn_test_server(
    deps: AppDeps,
) -> (SocketAddr, St, tokio::sync::oneshot::Sender<()>) {
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .expect("绑定端口失败");
    let addr = listener.local_addr().unwrap();
    let (app, st) = build_app(deps).expect("构建应用失败");
    let (stop_tx, stop_rx) = tokio::sync::oneshot::channel::<()>();
    let svc = app.into_make_service_with_connect_info::<SocketAddr>();
    tokio::spawn(async move {
        let _ = axum::serve(listener, svc)
            .with_graceful_shutdown(async move {
                let _ = stop_rx.await;
            })
            .await;
    });
    (addr, st, stop_tx)
}
