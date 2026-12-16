//! 中文语言包：邮件与服务端页面的固定文案。错误消息的中文原文写在代码里（作为键）。

use super::Texts;

pub static TEXTS: Texts = Texts {
    mail_subject: "【{site}】{subject}",
    mail_link_text: "{label}：\n{url}\n\n",
    mail_link_fallback: "如果按钮无法点击，请复制以下链接到浏览器打开：<br>{url}",
    mail_footer: "—— {site}（此邮件由系统自动发送，请勿直接回复）",
    verify_subject: "请验证你的邮箱",
    verify_paras: &[
        "你好，",
        "你刚刚用这个邮箱注册了账号。请在 24 小时内点击下面的链接完成验证，验证后即可登录。",
        "如果不是你本人操作，忽略这封邮件即可，账号不会被激活。",
    ],
    verify_button: "验证邮箱",
    attempt_subject: "有人尝试用你的邮箱注册",
    attempt_paras: &[
        "你好，",
        "刚刚有人尝试用这个邮箱注册新账号，但这个邮箱已经有账号了，所以没有创建新账号。",
        "如果是你本人：直接登录即可；忘记密码可以在登录页使用「找回密码」。如果邮箱还没验证，可以在登录页重新发送验证邮件。",
        "如果不是你本人操作，忽略这封邮件即可，你的账号没有任何变化。",
    ],
    attempt_button: "打开登录页",
    reset_subject: "重置密码",
    reset_paras: &[
        "你好，",
        "我们收到了重置这个账号密码的请求。请在 30 分钟内点击下面的链接设置新密码，链接只能使用一次。设置新密码后，所有已登录的设备都需要重新登录。",
        "如果不是你本人操作，忽略这封邮件即可，密码不会改变。",
    ],
    reset_button: "重置密码",
    default_site_name: crate::users::DEFAULT_SITE_NAME,
    sso_html_lang: "zh-CN",
    sso_title: "统一账号登录",
    sso_heading: "无法使用统一账号登录",
    sso_back: "返回笔记登录页",
};
