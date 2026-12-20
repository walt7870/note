//! Signed UI bundles remain local Tauri assets. Never navigate a privileged window to a server.
use base64::{engine::general_purpose::STANDARD, Engine};
use ring::{digest, signature};
use serde_json::{json, Value};
use std::{
    borrow::Cow,
    collections::HashMap,
    fs,
    io::{Cursor, Read},
    path::PathBuf,
    sync::{Arc, OnceLock},
    time::Duration,
};
use tauri::{
    utils::assets::{AssetKey, AssetsIter, CspHash},
    AppHandle, Assets, Manager, State, Wry,
};

const BASE: &str = "https://www.niuwancheng.cn/note/app-update/";
const MAX: usize = 8 * 1024 * 1024;
const PREFIX: &[u8] = b"note-desktop-v1\0";
type Result<T> = std::result::Result<T, String>;

struct Bundle {
    at: u64,
    id: String,
    files: HashMap<String, Vec<u8>>,
    scripts: Vec<String>,
}

fn validate(data: &[u8], key: &[u8]) -> Result<Bundle> {
    if data.len() <= 64 || data.len() > MAX + 64 {
        return Err("size".into());
    }
    let (sig, bytes) = data.split_at(64);
    signature::UnparsedPublicKey::new(&signature::ED25519, key)
        .verify(&[PREFIX, bytes].concat(), sig)
        .map_err(|_| "signature")?;
    let mut zip = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "zip")?;
    if zip.len() > 512 {
        return Err("entries".into());
    }
    let mut files = HashMap::new();
    let mut remaining = 32_u64 * 1024 * 1024;
    for i in 0..zip.len() {
        let entry = zip.by_index(i).map_err(|_| "entry")?;
        if entry.is_dir() {
            continue;
        }
        let path = entry.name().map_err(|_| "name")?.into_owned();
        if !entry.is_file()
            || path.contains('\\')
            || path.split('/').any(|s| matches!(s, "" | ".." | "."))
        {
            return Err("path".into());
        }
        let mut content = vec![];
        entry
            .take(remaining + 1)
            .read_to_end(&mut content)
            .map_err(|_| "read")?;
        remaining = remaining
            .checked_sub(content.len() as u64)
            .ok_or("expanded size")?;
        if files.insert(format!("/{path}"), content).is_some() {
            return Err("duplicate".into());
        }
    }
    let info: Value =
        serde_json::from_slice(files.get("/build-info.json").ok_or("info")?).map_err(|_| "json")?;
    let at = info["built_at"].as_u64().ok_or("time")?;
    let id = info["id"].as_str().ok_or("id")?.to_string();
    if !valid_id(&id, at) || info["min_desktop_api"].as_u64() != Some(1) {
        return Err("incompatible".into());
    }
    let html = std::str::from_utf8(files.get("/index.html").ok_or("index")?).map_err(|_| "utf8")?;
    if !html.contains("type=\"module\"") {
        return Err("entry point".into());
    }
    for path in html
        .split("\"./assets/")
        .skip(1)
        .filter_map(|s| s.split_once('"').map(|x| x.0))
    {
        if !files.contains_key(&format!("/assets/{path}")) {
            return Err("incomplete".into());
        }
    }
    let scripts = html
        .split("<script>")
        .skip(1)
        .filter_map(|s| s.split_once("</script>"))
        .map(|(s, _)| {
            format!(
                "'sha256-{}'",
                STANDARD.encode(digest::digest(&digest::SHA256, s.as_bytes()))
            )
        })
        .collect();
    Ok(Bundle {
        at,
        id,
        files,
        scripts,
    })
}
fn valid_id(id: &str, at: u64) -> bool {
    at > 0
        && id.strip_prefix(&format!("{at}-")).is_some_and(|s| {
            (4..=40).contains(&s.len()) && s.bytes().all(|c| c.is_ascii_alphanumeric())
        })
}
fn key() -> Vec<u8> {
    let der = STANDARD
        .decode(
            include_str!("../../../../scripts/ui-public.pem")
                .lines()
                .nth(1)
                .unwrap(),
        )
        .unwrap();
    der[12..].to_vec()
}

#[derive(Default)]
pub struct Ui {
    builtin: OnceLock<Box<dyn Assets<Wry>>>,
    active: OnceLock<Bundle>,
    root: OnceLock<PathBuf>,
    floor: OnceLock<u64>,
    checking: tokio::sync::Mutex<()>,
}

struct Provider(Arc<Ui>);
impl Assets<Wry> for Provider {
    fn setup(&self, app: &tauri::App) {
        let builtin = self.0.builtin.get().unwrap();
        builtin.setup(app);
        let Some(info) = builtin
            .get(&AssetKey::from("build-info.json"))
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        else {
            return;
        };
        let Some(at) = info["built_at"].as_u64() else {
            return;
        };
        self.0.floor.set(at).ok();
        let Ok(dir) = app.path().app_cache_dir().map(|p| p.join("signed-ui")) else {
            return;
        };
        if fs::create_dir_all(&dir).is_err() {
            return;
        }
        self.0.root.set(dir.clone()).ok();
        // A pending package gets one trial. If ready never arrives, fall back to the last confirmed bundle.
        let trial = dir.join("trial");
        if let Ok(old) = fs::read_to_string(&trial) {
            let _ = fs::write(dir.join("failed"), old);
            let _ = fs::remove_file(&trial);
        }
        let load = |slot: &str| {
            let p = dir.join(slot);
            if fs::metadata(&p).ok()?.len() > MAX as u64 + 64 {
                return None;
            }
            validate(&fs::read(p).ok()?, &key())
                .ok()
                .filter(|b| b.at > at)
        };
        let current = load("current");
        if let Some(b) = load("pending").filter(|b| b.at > current.as_ref().map_or(at, |c| c.at)) {
            if fs::read_to_string(dir.join("failed")).ok().as_ref() != Some(&b.id)
                && fs::write(&trial, &b.id).is_ok()
            {
                self.0.active.set(b).ok();
                return;
            }
        }
        if let Some(b) = current {
            self.0.active.set(b).ok();
        }
    }
    fn get(&self, k: &AssetKey) -> Option<Cow<'_, [u8]>> {
        match self.0.active.get() {
            Some(b) => b.files.get(k.as_ref()).map(|v| Cow::Borrowed(v.as_slice())),
            None => self.0.builtin.get()?.get(k),
        }
    }
    fn iter(&self) -> Box<AssetsIter<'_>> {
        if let Some(b) = self.0.active.get() {
            return Box::new(
                b.files
                    .iter()
                    .map(|(k, v)| (Cow::Borrowed(k.as_str()), Cow::Borrowed(v.as_slice()))),
            );
        }
        self.0.builtin.get().unwrap().iter()
    }
    fn csp_hashes(&self, k: &AssetKey) -> Box<dyn Iterator<Item = CspHash<'_>> + '_> {
        if let Some(b) = self.0.active.get() {
            return Box::new(b.scripts.iter().map(|s| CspHash::Script(s)));
        }
        self.0.builtin.get().unwrap().csp_hashes(k)
    }
}

pub fn attach(context: &mut tauri::Context<Wry>) -> Arc<Ui> {
    let ui = Arc::new(Ui::default());
    let builtin = context.set_assets(Box::new(Provider(ui.clone())));
    ui.builtin.set(builtin).ok();
    ui
}

#[tauri::command]
pub fn ui_ready(ui: State<'_, Arc<Ui>>, id: String) -> Result<()> {
    if let (Some(dir), Some(b)) = (ui.root.get(), ui.active.get()) {
        if b.id == id && fs::read_to_string(dir.join("trial")).ok().as_ref() == Some(&id) {
            fs::rename(dir.join("pending"), dir.join("current")).map_err(|_| "commit")?;
            let _ = fs::remove_file(dir.join("trial"));
        }
    }
    Ok(())
}
async fn fetch(c: &reqwest::Client, name: &str, max: usize) -> Result<Vec<u8>> {
    let mut res = c
        .get(format!("{BASE}{name}"))
        .send()
        .await
        .map_err(|_| "fetch")?
        .error_for_status()
        .map_err(|_| "status")?;
    let mut buf = vec![];
    while let Some(chunk) = res.chunk().await.map_err(|_| "download")? {
        if buf.len() + chunk.len() > max {
            return Err("size".into());
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(buf)
}

#[tauri::command]
pub async fn ui_check(ui: State<'_, Arc<Ui>>) -> Result<Value> {
    let _lock = ui.checking.lock().await;
    let dir = ui.root.get().ok_or("no cache")?;
    if dir.join("trial").exists() {
        return Err("trial".into());
    }
    let _ = rustls::crypto::ring::default_provider().install_default();
    let c = reqwest::Client::builder()
        .timeout(Duration::from_secs(20))
        .redirect(reqwest::redirect::Policy::none())
        .build()
        .map_err(|_| "client")?;
    let meta: Value =
        serde_json::from_slice(&fetch(&c, "bundle.json", 65536).await?).map_err(|_| "metadata")?;
    let at = meta["built_at"].as_u64().ok_or("time")?;
    let id = meta["id"].as_str().ok_or("id")?;
    if !valid_id(id, at) {
        return Err("id".into());
    }
    let floor = ui
        .active
        .get()
        .map_or(*ui.floor.get().ok_or("builtin")?, |b| b.at);
    if at <= floor {
        return Ok(json!({"status":"latest"}));
    }
    if fs::read_to_string(dir.join("failed")).ok().as_deref() == Some(id) {
        return Err("previously failed".into());
    }
    let name = format!("bundle-{id}.zip");
    let sig = fetch(&c, &format!("{name}.sig"), 256).await?;
    let mut data = STANDARD
        .decode(std::str::from_utf8(&sig).map_err(|_| "text")?.trim())
        .map_err(|_| "base64")?;
    data.extend(fetch(&c, &name, MAX).await?);
    let bundle = validate(&data, &key())?;
    if bundle.id != id || bundle.at != at {
        return Err("mismatch".into());
    }
    fs::write(dir.join("temp"), data).map_err(|_| "write")?;
    fs::rename(dir.join("temp"), dir.join("pending")).map_err(|_| "stage")?;
    Ok(json!({"status":"ready","id":id}))
}

#[tauri::command]
pub fn ui_apply(app: AppHandle, ui: State<'_, Arc<Ui>>) -> Result<()> {
    if !ui.root.get().is_some_and(|d| d.join("pending").is_file()) {
        return Err("not staged".into());
    }
    app.request_restart();
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::signature::KeyPair;
    use std::io::Write;

    #[test]
    fn signed_only() {
        let keys = signature::Ed25519KeyPair::from_seed_unchecked(&[3; 32]).unwrap();
        let mut zip = zip::ZipWriter::new(Cursor::new(vec![]));
        for (file, b) in [
            (
                "index.html",
                r#"<script type="module" src="./assets/app.js"></script>"#,
            ),
            ("assets/app.js", "ok"),
            (
                "build-info.json",
                r#"{"id":"1234-test","built_at":1234,"min_desktop_api":1}"#,
            ),
        ] {
            zip.start_file(file, zip::write::SimpleFileOptions::default())
                .unwrap();
            zip.write_all(b.as_bytes()).unwrap();
        }
        let bytes = zip.finish().unwrap().into_inner();
        let sig = keys.sign(&[PREFIX, bytes.as_slice()].concat());
        let mut data = [sig.as_ref(), &bytes].concat();
        let pk = keys.public_key().as_ref();
        assert_eq!(validate(&data, pk).unwrap().id, "1234-test");
        assert!(validate(&data, &key()).is_err());
        data[80] ^= 1;
        assert!(validate(&data, pk).is_err());
        assert!(!valid_id("1234-../z", 1234));
    }
    #[test]
    fn verify_release_if_supplied() {
        if let Ok(path) = std::env::var("NOTE_TEST_SIGNED_UI") {
            let mut data = STANDARD
                .decode(fs::read_to_string(format!("{path}.sig")).unwrap().trim())
                .unwrap();
            data.extend(fs::read(path).unwrap());
            let b = validate(&data, &key()).unwrap();
            assert!(b.files.len() > 3);
            assert!(!b.scripts.is_empty());
        }
    }
}
