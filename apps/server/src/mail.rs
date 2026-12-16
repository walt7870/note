//! 邮件：SMTP 发送（lettre + rustls，不依赖 OpenSSL），后台异步发送，不阻塞请求，失败只记日志。
//!
//! 配置（环境变量，见 deploy/note.env.example）：
//! - `NOTE_SMTP_HOST`、`NOTE_SMTP_PORT`（默认 587）、`NOTE_SMTP_USER`、`NOTE_SMTP_PASS_FILE`（密码文件路径）、
//!   `NOTE_SMTP_FROM`（发件人，如 `笔记 <noreply@example.com>`）；
//! - `NOTE_SMTP_TLS`：`starttls`（587 默认）、`tls`（465 默认，连接即 TLS）、`none`（明文，仅限本机回环）；
//! - `NOTE_SMTP_TLS_NAME`：校验证书时使用的域名，默认等于 HOST。连接 127.0.0.1 上的发信服务时，
//!   证书通常签给邮件域名（如 mail.example.com），这里填那个域名；
//! - `NOTE_SMTP_TLS_INSECURE=1`：不校验证书（只在本机回环且证书无法匹配时使用）；
//! - `NOTE_MAIL_LOG=1`：不发送，把邮件内容（含链接）打印到日志，开发与测试用；
//! - `NOTE_PUBLIC_URL`：邮件里链接的前缀，如 `https://www.example.com/note/`。

use lettre::message::{Mailbox, MultiPart};
use lettre::transport::smtp::authentication::Credentials;
use lettre::transport::smtp::client::{Tls, TlsParameters};
use lettre::{AsyncSmtpTransport, AsyncTransport, Message, Tokio1Executor};
use std::sync::{Arc, Mutex};
use std::time::Duration;

use crate::config::EnvSource;
use crate::i18n::{Lang, fill};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TlsMode {
    StartTls,
    Wrapper,
    None,
}

#[derive(Debug, Clone)]
pub struct SmtpConfig {
    pub host: String,
    pub port: u16,
    pub user: Option<String>,
    pub password: Option<String>,
    pub from: String,
    pub tls: TlsMode,
    pub tls_name: String,
    pub tls_insecure: bool,
}

#[derive(Debug, Clone, Default)]
pub struct MailConfig {
    pub smtp: Option<SmtpConfig>,
    pub log_only: bool,
}

/// 从环境变量读取邮件配置。只配置了一部分（例如有 HOST 没有 FROM）时报错，避免静默不发信。
pub fn mail_config_from(env: &EnvSource) -> Result<MailConfig, String> {
    let log_only = env.non_empty("NOTE_MAIL_LOG").is_some_and(|v| v != "0");
    let Some(host) = env.non_empty("NOTE_SMTP_HOST") else {
        return Ok(MailConfig {
            smtp: None,
            log_only,
        });
    };
    let port: u16 = match env.non_empty("NOTE_SMTP_PORT") {
        Some(p) => p
            .trim()
            .parse()
            .map_err(|_| format!("NOTE_SMTP_PORT 无效：{p}"))?,
        None => 587,
    };
    let tls = match env.non_empty("NOTE_SMTP_TLS").as_deref().map(str::trim) {
        None | Some("") => {
            if port == 465 {
                TlsMode::Wrapper
            } else {
                TlsMode::StartTls
            }
        }
        Some("starttls") => TlsMode::StartTls,
        Some("tls") => TlsMode::Wrapper,
        Some("none") => TlsMode::None,
        Some(o) => {
            return Err(format!(
                "NOTE_SMTP_TLS 无效：{o}（可选 starttls / tls / none）"
            ));
        }
    };
    let from = env
        .non_empty("NOTE_SMTP_FROM")
        .ok_or("设置了 NOTE_SMTP_HOST 但缺少 NOTE_SMTP_FROM")?;
    from.parse::<Mailbox>()
        .map_err(|e| format!("NOTE_SMTP_FROM 无效：{e}"))?;
    let password = match env.non_empty("NOTE_SMTP_PASS_FILE") {
        Some(f) => {
            let raw = std::fs::read_to_string(&f)
                .map_err(|e| format!("无法读取 NOTE_SMTP_PASS_FILE（{f}）：{e}"))?;
            let p = raw.trim_end_matches(['\r', '\n']).to_string();
            if p.is_empty() {
                return Err(format!("SMTP 密码文件 {f} 是空的"));
            }
            Some(p)
        }
        None => None,
    };
    let user = env.non_empty("NOTE_SMTP_USER");
    if user.is_some() != password.is_some() {
        return Err("NOTE_SMTP_USER 与 NOTE_SMTP_PASS_FILE 需要同时设置".into());
    }
    Ok(MailConfig {
        smtp: Some(SmtpConfig {
            tls_name: env
                .non_empty("NOTE_SMTP_TLS_NAME")
                .unwrap_or_else(|| host.clone()),
            host,
            port,
            user,
            password,
            from,
            tls,
            tls_insecure: env
                .non_empty("NOTE_SMTP_TLS_INSECURE")
                .is_some_and(|v| v != "0"),
        }),
        log_only,
    })
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Mail {
    pub to: String,
    pub subject: String,
    pub text: String,
    pub html: String,
}

enum Backend {
    Disabled,
    Log,
    Smtp {
        transport: Box<AsyncSmtpTransport<Tokio1Executor>>,
        from: Mailbox,
        /// 启动日志用的摘要（不含密码）
        summary: String,
    },
    /// 测试用：只收集，不发送
    Capture(Mutex<Vec<Mail>>),
}

#[derive(Clone)]
pub struct Mailer(Arc<Backend>);

/// 按配置构建 SMTP 传输（不连接服务器）。
pub fn build_transport(cfg: &SmtpConfig) -> Result<AsyncSmtpTransport<Tokio1Executor>, String> {
    let params = || -> Result<TlsParameters, String> {
        TlsParameters::builder(cfg.tls_name.clone())
            .dangerous_accept_invalid_certs(cfg.tls_insecure)
            .build_rustls()
            .map_err(|e| format!("SMTP TLS 配置失败：{e}"))
    };
    let tls = match cfg.tls {
        TlsMode::StartTls => Tls::Required(params()?),
        TlsMode::Wrapper => Tls::Wrapper(params()?),
        TlsMode::None => Tls::None,
    };
    let mut b = AsyncSmtpTransport::<Tokio1Executor>::builder_dangerous(cfg.host.as_str())
        .port(cfg.port)
        .tls(tls)
        .timeout(Some(Duration::from_secs(20)));
    if let (Some(u), Some(p)) = (&cfg.user, &cfg.password) {
        b = b.credentials(Credentials::new(u.clone(), p.clone()));
    }
    Ok(b.build())
}

impl Mailer {
    pub fn disabled() -> Self {
        Mailer(Arc::new(Backend::Disabled))
    }

    pub fn log_only() -> Self {
        Mailer(Arc::new(Backend::Log))
    }

    pub fn capture() -> Self {
        Mailer(Arc::new(Backend::Capture(Mutex::new(Vec::new()))))
    }

    pub fn from_config(cfg: &MailConfig) -> Result<Self, String> {
        if cfg.log_only {
            return Ok(Self::log_only());
        }
        let Some(smtp) = &cfg.smtp else {
            return Ok(Self::disabled());
        };
        let from: Mailbox = smtp
            .from
            .parse()
            .map_err(|e| format!("NOTE_SMTP_FROM 无效：{e}"))?;
        let summary = format!(
            "SMTP {}:{}（{}{}），发件人 {}",
            smtp.host,
            smtp.port,
            match smtp.tls {
                TlsMode::StartTls => "STARTTLS",
                TlsMode::Wrapper => "TLS",
                TlsMode::None => "明文",
            },
            if smtp.tls_insecure {
                "，不校验证书"
            } else {
                ""
            },
            from
        );
        Ok(Mailer(Arc::new(Backend::Smtp {
            transport: Box::new(build_transport(smtp)?),
            from,
            summary,
        })))
    }

    /// 能否发信（未配置 SMTP 且未开启 NOTE_MAIL_LOG 时为 false）。
    pub fn enabled(&self) -> bool {
        !matches!(*self.0, Backend::Disabled)
    }

    pub fn describe(&self) -> String {
        match &*self.0 {
            Backend::Disabled => "未配置 SMTP，不发邮件".into(),
            Backend::Log => "NOTE_MAIL_LOG=1，邮件只打印到日志".into(),
            Backend::Smtp { summary, .. } => summary.clone(),
            Backend::Capture(_) => "测试收集".into(),
        }
    }

    /// 测试用：取出已收集的邮件。
    pub fn captured(&self) -> Vec<Mail> {
        match &*self.0 {
            Backend::Capture(m) => m.lock().unwrap_or_else(|e| e.into_inner()).clone(),
            _ => Vec::new(),
        }
    }

    /// 后台发送，立即返回。失败只记日志（日志里不含链接，避免令牌进日志；NOTE_MAIL_LOG 模式除外）。
    pub fn send(&self, mail: Mail) {
        match &*self.0 {
            Backend::Disabled => {
                tracing::warn!("未配置 SMTP，未发送邮件「{}」", mail.subject)
            }
            Backend::Log => tracing::info!(
                "[NOTE_MAIL_LOG] 收件人 {}\n主题：{}\n{}",
                mail.to,
                mail.subject,
                mail.text
            ),
            Backend::Capture(m) => m.lock().unwrap_or_else(|e| e.into_inner()).push(mail),
            Backend::Smtp { .. } => {
                let me = self.clone();
                tokio::spawn(async move {
                    if let Err(e) = me.send_now(&mail).await {
                        tracing::error!("发送邮件「{}」失败：{e}", mail.subject);
                    } else {
                        tracing::info!("已发送邮件「{}」", mail.subject);
                    }
                });
            }
        }
    }

    /// 立即发送并等待结果（只对 SMTP 有意义）。
    pub async fn send_now(&self, mail: &Mail) -> Result<(), String> {
        let Backend::Smtp {
            transport, from, ..
        } = &*self.0
        else {
            return Ok(());
        };
        let msg = build_message(from.clone(), mail)?;
        transport
            .send(msg)
            .await
            .map(|_| ())
            .map_err(|e| e.to_string())
    }
}

pub fn build_message(from: Mailbox, mail: &Mail) -> Result<Message, String> {
    let to: Mailbox = mail
        .to
        .parse()
        .map_err(|e| format!("收件人地址无效：{e}"))?;
    Message::builder()
        .from(from)
        .to(to)
        .subject(mail.subject.clone())
        .multipart(MultiPart::alternative_plain_html(
            mail.text.clone(),
            mail.html.clone(),
        ))
        .map_err(|e| e.to_string())
}

// ---------- 邮件内容 ----------

fn esc(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}

/// 纯文本 + 简单 HTML（无外部资源、无追踪像素）。文案来自语言包（`i18n/zh.rs`、`i18n/en.rs`）。
fn compose(
    lang: Lang,
    to: &str,
    site: &str,
    subject: &str,
    paras: &[&str],
    link: Option<(&str, &str)>,
) -> Mail {
    let t = lang.texts();
    // 站点名没改过（默认「笔记」）时，英文邮件用英文产品名
    let site = if site == crate::users::DEFAULT_SITE_NAME {
        t.default_site_name
    } else {
        site
    };
    let mut text = String::new();
    let mut html = String::from(
        "<!DOCTYPE html><html><body style=\"font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;line-height:1.7;color:#17191c\">",
    );
    for p in paras {
        text.push_str(p);
        text.push_str("\n\n");
        html.push_str(&format!("<p>{}</p>", esc(p)));
    }
    if let Some((label, url)) = link {
        text.push_str(&fill(t.mail_link_text, &[("label", label), ("url", url)]));
        html.push_str(&format!(
            "<p><a href=\"{u}\">{l}</a></p><p style=\"color:#6b7280;font-size:13px\">{fallback}</p>",
            u = esc(url),
            l = esc(label),
            fallback = fill(t.mail_link_fallback, &[("url", &esc(url))]),
        ));
    }
    let footer = fill(t.mail_footer, &[("site", site)]);
    text.push_str(&footer);
    text.push('\n');
    html.push_str(&format!(
        "<p style=\"color:#6b7280;font-size:13px\">{}</p></body></html>",
        esc(&footer)
    ));
    Mail {
        to: to.to_string(),
        subject: fill(t.mail_subject, &[("site", site), ("subject", subject)]),
        text,
        html,
    }
}

/// 注册验证邮件。`lang` 取触发发信的请求语言（默认中文）。
pub fn verify_mail(lang: Lang, to: &str, site: &str, link: &str) -> Mail {
    let t = lang.texts();
    compose(
        lang,
        to,
        site,
        t.verify_subject,
        t.verify_paras,
        Some((t.verify_button, link)),
    )
}

pub fn register_attempt_mail(lang: Lang, to: &str, site: &str, login_hint: &str) -> Mail {
    let t = lang.texts();
    compose(
        lang,
        to,
        site,
        t.attempt_subject,
        t.attempt_paras,
        Some((t.attempt_button, login_hint)),
    )
}

pub fn reset_mail(lang: Lang, to: &str, site: &str, link: &str) -> Mail {
    let t = lang.texts();
    compose(
        lang,
        to,
        site,
        t.reset_subject,
        t.reset_paras,
        Some((t.reset_button, link)),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

    fn env(pairs: &[(&str, &str)]) -> EnvSource {
        EnvSource::Map(
            pairs
                .iter()
                .map(|(k, v)| (k.to_string(), v.to_string()))
                .collect::<HashMap<_, _>>(),
        )
    }

    #[test]
    fn config_parsing() {
        let c = mail_config_from(&env(&[])).unwrap();
        assert!(c.smtp.is_none() && !c.log_only);
        assert!(
            mail_config_from(&env(&[("NOTE_MAIL_LOG", "1")]))
                .unwrap()
                .log_only
        );
        // 有 HOST 没 FROM
        assert!(mail_config_from(&env(&[("NOTE_SMTP_HOST", "127.0.0.1")])).is_err());
        let c = mail_config_from(&env(&[
            ("NOTE_SMTP_HOST", "127.0.0.1"),
            ("NOTE_SMTP_PORT", "465"),
            ("NOTE_SMTP_FROM", "笔记 <noreply@example.com>"),
            ("NOTE_SMTP_TLS_NAME", "mail.example.com"),
        ]))
        .unwrap()
        .smtp
        .unwrap();
        assert_eq!(c.tls, TlsMode::Wrapper);
        assert_eq!(c.tls_name, "mail.example.com");
        let c = mail_config_from(&env(&[
            ("NOTE_SMTP_HOST", "smtp.example.com"),
            ("NOTE_SMTP_FROM", "noreply@example.com"),
        ]))
        .unwrap()
        .smtp
        .unwrap();
        assert_eq!((c.port, c.tls), (587, TlsMode::StartTls));
        assert_eq!(c.tls_name, "smtp.example.com");
        assert!(
            mail_config_from(&env(&[
                ("NOTE_SMTP_HOST", "h"),
                ("NOTE_SMTP_FROM", "a@b.co"),
                ("NOTE_SMTP_TLS", "ssl3"),
            ]))
            .is_err()
        );
        // 只给用户名不给密码文件
        assert!(
            mail_config_from(&env(&[
                ("NOTE_SMTP_HOST", "h"),
                ("NOTE_SMTP_FROM", "a@b.co"),
                ("NOTE_SMTP_USER", "u"),
            ]))
            .is_err()
        );
        // 密码文件
        let dir = tempfile::tempdir().unwrap();
        let f = dir.path().join("pass");
        std::fs::write(&f, "s3cret\n").unwrap();
        let c = mail_config_from(&env(&[
            ("NOTE_SMTP_HOST", "h"),
            ("NOTE_SMTP_FROM", "a@b.co"),
            ("NOTE_SMTP_USER", "u"),
            ("NOTE_SMTP_PASS_FILE", f.to_str().unwrap()),
        ]))
        .unwrap()
        .smtp
        .unwrap();
        assert_eq!(c.password.as_deref(), Some("s3cret"));
    }

    /// 真实的 rustls TLS 传输能构建（STARTTLS 与直接 TLS 两种），确认加密后端可用。
    #[tokio::test]
    async fn real_tls_transport_builds() {
        for (port, tls) in [(587, TlsMode::StartTls), (465, TlsMode::Wrapper)] {
            let cfg = SmtpConfig {
                host: "127.0.0.1".into(),
                port,
                user: Some("noreply@example.com".into()),
                password: Some("x".into()),
                from: "noreply@example.com".into(),
                tls,
                tls_name: "mail.example.com".into(),
                tls_insecure: false,
            };
            build_transport(&cfg).unwrap();
            let m = Mailer::from_config(&MailConfig {
                smtp: Some(cfg),
                log_only: false,
            })
            .unwrap();
            assert!(m.enabled());
        }
    }

    /// 用本地明文假 SMTP 服务完整走一遍 SMTP 会话。
    #[tokio::test]
    async fn sends_through_plain_fake_smtp() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let port = listener.local_addr().unwrap().port();
        let server = tokio::spawn(async move {
            let (sock, _) = listener.accept().await.unwrap();
            let (r, mut w) = sock.into_split();
            let mut lines = BufReader::new(r).lines();
            w.write_all(b"220 fake ESMTP\r\n").await.unwrap();
            let mut data = String::new();
            let mut in_data = false;
            let mut cmds = Vec::new();
            while let Ok(Some(line)) = lines.next_line().await {
                if in_data {
                    if line == "." {
                        in_data = false;
                        w.write_all(b"250 queued\r\n").await.unwrap();
                    } else {
                        data.push_str(&line);
                        data.push('\n');
                    }
                    continue;
                }
                let up = line.to_ascii_uppercase();
                cmds.push(up.clone());
                if up.starts_with("EHLO") {
                    w.write_all(b"250-fake\r\n250 8BITMIME\r\n").await.unwrap();
                } else if up.starts_with("DATA") {
                    in_data = true;
                    w.write_all(b"354 go\r\n").await.unwrap();
                } else if up.starts_with("QUIT") {
                    w.write_all(b"221 bye\r\n").await.unwrap();
                    break;
                } else {
                    w.write_all(b"250 ok\r\n").await.unwrap();
                }
            }
            (cmds, data)
        });
        let m = Mailer::from_config(&MailConfig {
            smtp: Some(SmtpConfig {
                host: "127.0.0.1".into(),
                port,
                user: None,
                password: None,
                from: "笔记 <noreply@example.com>".into(),
                tls: TlsMode::None,
                tls_name: "127.0.0.1".into(),
                tls_insecure: false,
            }),
            log_only: false,
        })
        .unwrap();
        let mail = verify_mail(
            Lang::Zh,
            "u@example.com",
            "笔记",
            "https://x.example/note/#/verify?token=abc",
        );
        m.send_now(&mail).await.unwrap();
        drop(m);
        let (cmds, data) = server.await.unwrap();
        assert!(
            cmds.iter()
                .any(|c| c.starts_with("MAIL FROM:<NOREPLY@EXAMPLE.COM>"))
        );
        assert!(
            cmds.iter()
                .any(|c| c.starts_with("RCPT TO:<U@EXAMPLE.COM>"))
        );
        assert!(data.contains("multipart/alternative"), "{data}");
        assert!(data.contains("text/html"));
    }

    #[test]
    fn content() {
        let m = reset_mail(
            Lang::Zh,
            "a@b.co",
            "笔<记>",
            "https://x/#/reset?token=t&x=1",
        );
        assert_eq!(m.subject, "【笔<记>】重置密码");
        assert!(m.text.contains("https://x/#/reset?token=t&x=1"));
        assert!(m.html.contains("token=t&amp;x=1"));
        assert!(m.html.contains("笔&lt;记&gt;"));
        assert!(!m.html.contains("<img"));
    }

    #[test]
    fn content_zh_unchanged() {
        // 中文邮件与改为语言包之前逐字相同
        let m = verify_mail(Lang::Zh, "a@b.co", "笔记", "https://x/#/verify?token=t");
        assert_eq!(m.subject, "【笔记】请验证你的邮箱");
        assert_eq!(
            m.text,
            "你好，\n\n你刚刚用这个邮箱注册了账号。请在 24 小时内点击下面的链接完成验证，验证后即可登录。\n\n如果不是你本人操作，忽略这封邮件即可，账号不会被激活。\n\n验证邮箱：\nhttps://x/#/verify?token=t\n\n—— 笔记（此邮件由系统自动发送，请勿直接回复）\n"
        );
        assert!(m.html.contains(
            "如果按钮无法点击，请复制以下链接到浏览器打开：<br>https://x/#/verify?token=t</p>"
        ));
    }

    #[test]
    fn content_en() {
        let m = reset_mail(Lang::En, "a@b.co", "笔记", "https://x/#/reset?token=t&x=1");
        assert_eq!(m.subject, "[Note] Reset your password");
        assert!(
            m.text
                .contains("Reset password:\nhttps://x/#/reset?token=t&x=1\n")
        );
        assert!(
            m.text
                .ends_with("— Note (This is an automated message. Please don't reply.)\n")
        );
        assert!(
            m.html
                .contains("copy this link into your browser:<br>https://x/#/reset?token=t&amp;x=1")
        );
        // 自定义站点名保留原样
        let m = verify_mail(Lang::En, "a@b.co", "团队笔记", "https://x/#/verify?token=t");
        assert_eq!(m.subject, "[团队笔记] Verify your email");
    }
}
