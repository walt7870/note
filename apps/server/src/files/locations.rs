//! 跨存储位置操作。网络 I/O 期间不持有数据库连接。
use super::*;
use std::time::Duration;

pub async fn nodes(State(st): State<St>, headers: HeaderMap) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "read").await?.user.id;
    let cfg = &st.files.0.cfg;
    let mut ids = vec![cfg.default_backend.as_str().to_owned()];
    ids.extend(
        cfg.nodes
            .iter()
            .filter(|(_, n)| n.allows(&uid))
            .map(|(id, _)| id.clone()),
    );
    let used = st.db.run(move |c| {
        let mut q = c.prepare("SELECT backend, SUM(size) FROM files
            WHERE user_id=? AND status='ready' AND kind='file' AND backend IS NOT NULL GROUP BY backend")?;
        Ok(q.query_map([uid], |r| Ok((r.get::<_,String>(0)?, r.get::<_,i64>(1)?)))?
            .collect::<rusqlite::Result<HashMap<_,_>>>()?)
    }).await?;
    let files = &st.files.0;
    let items = futures_util::stream::iter(ids)
        .map(|id| {
            let bytes = used.get(&id).copied().unwrap_or(0);
            async move {
                let mut free = None;
                let status = if id == "local" {
                    free = free_bytes(&files.data_dir)
                        .map(|n| n.saturating_sub(files.cfg.min_free_bytes));
                    if !files.data_dir.is_dir() {
                        "offline"
                    } else if free == Some(0) {
                        "full"
                    } else {
                        "online"
                    }
                } else if let Ok(remote) = files.store.remote(&id) {
                    match tokio::time::timeout(Duration::from_secs(4), remote.probe()).await {
                        Ok(Ok(s)) if s.is_success() => "online",
                        Ok(Ok(StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED)) => "unconfirmed",
                        Ok(Ok(_)) => "error",
                        _ => "offline",
                    }
                } else {
                    "error"
                };
                json!({"id":id,"status":status,"used_bytes":bytes,"free_bytes":free})
            }
        })
        .buffered(4)
        .collect::<Vec<_>>()
        .await;
    Ok(ok_json(200, &json!({"items":items})))
}

fn storage_error() -> ApiError {
    ApiError::new(502, "storage_failed", "无法读写存储位置，请检查节点后重试")
}

fn mismatch() -> ApiError {
    ApiError::new(502, "verification_failed", "文件校验失败，原文件已保留")
}

async fn read_object(store: &ObjStore, backend: &str, key: &str) -> ApiResult<Body> {
    if backend == "local" {
        let file = tokio::fs::File::open(store.local_path(key))
            .await
            .map_err(|_| storage_error())?;
        Ok(Body::from_stream(tokio_util::io::ReaderStream::new(file)))
    } else {
        let remote = store.remote(backend).map_err(|_| storage_error())?;
        let response = remote.get(key).await.map_err(|_| storage_error())?;
        Ok(Body::from_stream(response.bytes_stream()))
    }
}

async fn write_verified(
    st: &St,
    source: &FileRow,
    target: &BackendKind,
    key: &str,
) -> ApiResult<String> {
    let store = &st.files.0.store;
    check_disk(st, source.size)?;
    let input = read_object(
        store,
        source.backend.as_deref().ok_or_else(storage_error)?,
        source.object_key.as_deref().ok_or_else(storage_error)?,
    )
    .await?;
    let got = receive(st, input.into_data_stream(), source.size, None)
        .await
        .map_err(|_| storage_error())?;
    if got.size != source.size
        || source
            .sha256
            .as_ref()
            .is_some_and(|hash| hash != &got.sha256)
    {
        let _ = tokio::fs::remove_file(got.tmp).await;
        return Err(mismatch());
    }
    let mime = source.mime.as_deref().unwrap_or("application/octet-stream");
    if store
        .store(target, key, &got.tmp, got.size as u64, mime)
        .await
        .is_err()
    {
        let _ = tokio::fs::remove_file(got.tmp).await;
        return Err(storage_error());
    }
    let mut output = read_object(store, target.as_str(), key)
        .await?
        .into_data_stream();
    let mut size = 0;
    let mut hash = Sha256::new();
    while let Some(chunk) = output.next().await {
        let bytes = chunk.map_err(|_| storage_error())?;
        size += bytes.len() as i64;
        if size > got.size {
            return Err(mismatch());
        }
        hash.update(bytes);
    }
    if size != got.size || crate::objstore::hex(&hash.finalize()) != got.sha256 {
        return Err(mismatch());
    }
    Ok(got.sha256)
}

#[derive(Clone)]
struct Operation {
    uid: String,
    source: String,
    target: BackendKind,
    copy: bool,
    request: String,
    key: String,
}

impl Operation {
    fn previous(&self, c: &Connection) -> ApiResult<Option<FileRow>> {
        let receipt:Option<(String,String,bool,String)> = c.query_row(
            "SELECT source_id,target,copy,result_id FROM file_operations WHERE user_id=? AND request_id=?",
            params![self.uid,self.request],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?,r.get(3)?))).optional()?;
        let Some((source, target, copy, id)) = receipt else {
            return Ok(None);
        };
        if source != self.source || target != self.target.as_str() || copy != self.copy {
            return Err(bad_request("无效数据"));
        }
        Ok(Some(must_get(c, &self.uid, &id)?))
    }

    fn commit(
        &self,
        c: &Connection,
        original: &FileRow,
        digest: String,
        default_quota: i64,
    ) -> ApiResult<FileRow> {
        if let Some(row) = self.previous(c)? {
            // 另一份同请求已完成，本次暂存对象交由清理队列回收。
            self.discard(c)?;
            return Ok(row);
        }
        let mut row = must_get(c, &self.uid, &self.source)?;
        if row.backend != original.backend
            || row.object_key != original.object_key
            || row.status != "ready"
        {
            return Err(ApiError::new(
                409,
                "file_changed",
                "文件位置已变化，请刷新后重试",
            ));
        }
        row.backend = Some(self.target.as_str().to_owned());
        row.object_key = Some(self.key.clone());
        row.sha256 = Some(digest);
        row.updated_at = now_iso();
        if self.copy {
            let (quota, _) = files_quota(c, &self.uid, default_quota)?;
            if files_used(c, &self.uid)?.0 + row.size > quota {
                return Err(ApiError::new(413, "quota_exceeded", "文件空间不足"));
            }
            row.id = crate::ulid::ulid();
            row.created_at = row.updated_at.clone();
            row.name = unique_name(c, &self.uid, row.parent_id.as_deref(), &row.name, None)?;
            insert_row(c, &row)?;
        } else {
            c.execute("UPDATE files SET backend=?, object_key=?, sha256=?, updated_at=? WHERE user_id=? AND id=?",
                params![row.backend,row.object_key,row.sha256,row.updated_at,self.uid,self.source])?;
            c.execute(
                "INSERT INTO file_deletions(backend,object_key) VALUES(?,?)",
                params![original.backend, original.object_key],
            )?;
        }
        c.execute(
            "DELETE FROM file_deletions WHERE backend=? AND object_key=?",
            params![row.backend, row.object_key],
        )?;
        c.execute("INSERT INTO file_operations(user_id,request_id,source_id,target,copy,result_id) VALUES(?,?,?,?,?,?)",
            params![self.uid,self.request,self.source,row.backend,self.copy,row.id])?;
        Ok(row)
    }

    fn discard(&self, c: &Connection) -> ApiResult<()> {
        c.execute(
            "UPDATE file_deletions SET retry_at=0 WHERE backend=? AND object_key=?",
            params![self.target.as_str(), self.key],
        )?;
        Ok(())
    }

    async fn run(self, st: St) -> ApiResult<FileRow> {
        let op = self.clone();
        let app = st.clone();
        let (source, reservation) = st
            .db
            .run(move |c| {
                crate::db::tx(c, |c| {
                    if let Some(row) = op.previous(c)? {
                        return Ok((row, None));
                    }
                    let row = must_get(c, &op.uid, &op.source)?;
                    if row.kind != "file"
                        || row.status != "ready"
                        || row
                            .parent_id
                            .as_deref()
                            .is_some_and(|p| p.starts_with(REQ_PARENT_PREFIX))
                    {
                        return Err(not_found("文件不存在"));
                    }
                    let from = row.backend.as_deref().ok_or_else(storage_error)?;
                    let cfg = &app.files.0.cfg;
                    destination(cfg, &op.uid, Some(from))?;
                    if from == op.target.as_str() {
                        return Err(bad_request("请选择其他存储位置"));
                    }
                    let (used, quota, want) = if op.copy {
                        (
                            files_used(c, &op.uid)?.0,
                            files_quota(c, &op.uid, cfg.default_quota)?.0,
                            row.size,
                        )
                    } else {
                        (0, i64::MAX, 0)
                    };
                    let guard = reserve(&app, &op.uid, used, quota, Some(want))?;
                    // 独立对象键永不复用。提交前崩溃，启动恢复会释放这条暂挂的删除记录。
                    c.execute(
                        "INSERT INTO file_deletions(backend,object_key,retry_at) VALUES(?,?,?)",
                        params![op.target.as_str(), op.key, i64::MAX],
                    )?;
                    Ok((row, Some(guard)))
                })
            })
            .await?;
        let Some(_reservation) = reservation else {
            return Ok(source);
        };
        let result = async {
            let digest = write_verified(&st, &source, &self.target, &self.key).await?;
            let op = self.clone();
            let quota = st.files.0.cfg.default_quota;
            st.db
                .run(move |c| crate::db::tx(c, |c| op.commit(c, &source, digest, quota)))
                .await
        }
        .await;
        if result.is_err() {
            st.db.run(move |c| self.discard(c)).await?;
        }
        st.files.0.cleanup.notify_one();
        result
    }
}

pub async fn relocate(
    State(st): State<St>,
    headers: HeaderMap,
    Path(source): Path<String>,
    body: Body,
) -> ApiResult<Response> {
    let uid = authenticate(&st, &headers, "write").await?.user.id;
    let input = read_json(body).await?;
    let node = opt_str(&input, "node", 32)?.ok_or_else(|| bad_request("无效数据"))?;
    let target = destination(&st.files.0.cfg, &uid, Some(&node))?;
    let request = opt_str(&input, "request_id", 64)?
        .filter(|s| !s.is_empty())
        .ok_or_else(|| bad_request("无效数据"))?;
    let copy = input
        .get("copy")
        .and_then(Value::as_bool)
        .ok_or_else(|| bad_request("无效数据"))?;
    let key = object_key(&uid, &crate::ulid::ulid());
    let op = Operation {
        uid,
        source,
        target,
        request,
        copy,
        key,
    };
    // 客户端若在提交前后断线，操作照常收尾，重试返回同一条记录。
    let row = tokio::spawn(op.run(st.clone())).await??;
    Ok(ok_json(200, &file_json(&st, &row, crate::i18n::current())))
}
