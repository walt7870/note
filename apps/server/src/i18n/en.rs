//! English language pack.

use super::Texts;

pub static TEXTS: Texts = Texts {
    mail_subject: "[{site}] {subject}",
    mail_link_text: "{label}:\n{url}\n\n",
    mail_link_fallback: "If the button doesn't work, copy this link into your browser:<br>{url}",
    mail_footer: "— {site} (This is an automated message. Please don't reply.)",
    verify_subject: "Verify your email",
    verify_paras: &[
        "Hi,",
        "You just signed up with this email address. Click the link below within 24 hours to verify it, then you can sign in.",
        "If this wasn't you, ignore this email. The account won't be activated.",
    ],
    verify_button: "Verify email",
    attempt_subject: "Someone tried to sign up with your email",
    attempt_paras: &[
        "Hi,",
        "Someone just tried to sign up for a new account with this email address. An account already exists for it, so no new account was created.",
        "If this was you, just sign in. If you forgot your password, use \"Forgot password\" on the sign-in page. If your email isn't verified yet, you can resend the verification email from the sign-in page.",
        "If this wasn't you, ignore this email. Nothing has changed in your account.",
    ],
    attempt_button: "Open sign-in page",
    reset_subject: "Reset your password",
    reset_paras: &[
        "Hi,",
        "We received a request to reset the password for this account. Click the link below within 30 minutes to set a new password. The link can only be used once. After you set a new password, you'll need to sign in again on all your devices.",
        "If this wasn't you, ignore this email. Your password won't change.",
    ],
    reset_button: "Reset password",
    default_site_name: "Note",
    sso_html_lang: "en",
    sso_title: "Sign in with SSO",
    sso_heading: "Can't sign in with SSO",
    sso_back: "Back to Note sign-in",
};

/// 中文原文 → 英文。`{name}` 为占位符（中英两边集合一致）；英文里写成 `{@name}` 表示该值本身
/// 也是中文消息，需要再翻译一次（例如下层错误、类型名）。用户输入的值（文件名等）不要用 `{@}`。
pub static MESSAGES: &[(&str, &str)] = &[
    // ---------- 通用 ----------
    (
        "服务器内部错误",
        "Something went wrong on the server. Try again later.",
    ),
    ("设备已断开或正在忙", "The device is offline or busy."),
    ("请求过于频繁", "Too many requests."),
    (
        "原资料已修改，请重新生成任务",
        "The source changed. Create a new task.",
    ),
    ("云端工作区暂不可用", "Cloud workspace unavailable."),
    ("会声纪要暂不可用", "Meeting service unavailable."),
    (
        "应用目录暂不可用",
        "App directory is currently unavailable.",
    ),
    ("若已生成网页作品，请附上实际的 Flow 作品详情链接。不要创建公开分享或附上临时预览凭据。链接格式", "If you created a web project, include its actual Flow details URL. Keep it private and omit preview tokens. URL format"),
    ("无效数据", "Invalid data."),
    ("笔记正文合计超过 128 KB，请减少资料", "Note text exceeds 128 KB. Choose fewer sources."),
    ("请选择 1 至 20 份不同的资料", "Choose 1 to 20 distinct sources."),
    ("多份资料需要使用新版客户端", "Update your client to send multiple sources."),
    ("任务轮次或状态已变化", "The turn or task state has changed."),
    ("请先登录", "Sign in first."),
    ("无效设备", "Invalid device."),
    ("无效设置", "Invalid settings."),
    ("无效消息", "Invalid message."),
    ("消息过长", "Message too long."),
    ("接口不存在", "API endpoint not found."),
    ("请求体过大", "Request body is too large."),
    (
        "请求体必须是 JSON 对象",
        "Request body must be a JSON object.",
    ),
    (
        "请求必须是 multipart/form-data",
        "Request must be multipart/form-data.",
    ),
    ("缺少或无效的访问令牌", "Missing or invalid access token."),
    (
        "该令牌没有 {need} 权限",
        "This token doesn't have the {need} scope.",
    ),
    (
        "尝试次数过多，请 {n} 分钟后再试",
        "Too many attempts. Try again in {n} min.",
    ),
    // 字段校验
    (
        "{key} 过长（最多 {max} 字符）",
        "{key} is too long (max {max} characters).",
    ),
    ("{key} 必须是字符串", "{key} must be a string."),
    (
        "{key} 必须是字符串数组",
        "{key} must be an array of strings.",
    ),
    ("{key} 必须是数字", "{key} must be a number."),
    ("{key} 必须是 {list} 之一", "{key} must be one of: {list}."),
    (
        "{key} 必须是 {min}–{max} 的整数",
        "{key} must be an integer from {min} to {max}.",
    ),
    ("{key} 无效", "{key} is invalid."),
    ("{key} 必填", "{key} is required."),
    ("{key} 不能为空", "{key} can't be empty."),
    ("{key} 最多 {n} 个", "{key} can have at most {n} items."),
    ("{field} 不是有效时间", "{field} is not a valid time."),
    ("tags 必须是字符串数组", "tags must be an array of strings."),
    ("limit 必须是数字", "limit must be a number."),
    ("cursor 无效", "Invalid cursor."),
    (
        "space_id 必填（可为 null）",
        "space_id is required (can be null).",
    ),
    (
        "version 必填且为整数",
        "version is required and must be an integer.",
    ),
    (
        "text、subject、url 至少提供一项",
        "Provide at least one of text, subject or url.",
    ),
    (
        "url 必须是 http(s) 链接，最多 4096 字符",
        "url must be an http(s) link of up to 4096 characters.",
    ),
    (
        "ids 必须是节点 id 字符串数组",
        "ids must be an array of node ID strings.",
    ),
    ("ids 最多 1000 个", "ids can have at most 1000 items."),
    (
        "ids 中有重复的节点 {id}",
        "ids contains a duplicate node: {id}.",
    ),
    ("kind 无效：{k}", "Invalid kind: {k}."),
    ("status 无效：{s}", "Invalid status: {s}."),
    ("app 无效：{app}", "Invalid app: {app}."),
    ("source 必须是对象", "source must be an object."),
    (
        "source.url 必须是 http(s) 链接",
        "source.url must be an http(s) link.",
    ),
    ("source.meta 必须是对象", "source.meta must be an object."),
    (
        "source.meta 不支持字段 {k}",
        "source.meta doesn't support the field {k}.",
    ),
    (
        "source.meta.{k} 过长（最多 {max} 字符）",
        "source.meta.{k} is too long (max {max} characters).",
    ),
    (
        "source.meta.{k} 必须是字符串",
        "source.meta.{k} must be a string.",
    ),
    (
        "source.meta.image 必须是 http(s) 链接",
        "source.meta.image must be an http(s) link.",
    ),
    // ---------- 账号 ----------
    ("暂不开放注册", "Sign-ups are closed."),
    ("邮箱格式不正确", "Enter a valid email address."),
    ("需要邀请码", "An invite code is required."),
    (
        "邀请码无效、已过期或已用完",
        "This invite code is invalid, expired or used up.",
    ),
    (
        "验证链接已过期，请在登录页重新发送验证邮件",
        "This verification link has expired. Resend the verification email from the sign-in page.",
    ),
    (
        "验证链接无效或已使用，请在登录页重新发送验证邮件",
        "This verification link is invalid or already used. Resend the verification email from the sign-in page.",
    ),
    ("邮箱或密码错误", "Incorrect email or password."),
    (
        "账号已被停用，请联系管理员",
        "This account has been disabled. Contact your admin.",
    ),
    (
        "邮箱尚未验证，请查收验证邮件",
        "Your email isn't verified yet. Check your inbox for the verification email.",
    ),
    ("需要先通过统一账号登录", "Sign in with SSO first."),
    (
        "该统一账号暂时无法登录笔记。请联系管理员确认是否已开通。",
        "This SSO account can't sign in to Note yet. Ask your admin to check whether it has access.",
    ),
    (
        "服务端未配置邮件，暂不能找回密码，请联系管理员",
        "Email isn't set up on the server, so passwords can't be reset right now. Contact your admin.",
    ),
    (
        "重置链接无效或已使用，请重新申请",
        "This reset link is invalid or already used. Request a new one.",
    ),
    (
        "重置链接已过期（30 分钟有效），请重新申请",
        "This reset link has expired (links are valid for 30 minutes). Request a new one.",
    ),
    ("用户不存在", "User not found."),
    ("当前密码不正确", "Current password is incorrect."),
    (
        "密码至少 {n} 个字符",
        "Password must be at least {n} characters.",
    ),
    (
        "密码最多 {n} 个字符",
        "Password can be at most {n} characters.",
    ),
    ("该邮箱已注册", "This email is already registered."),
    ("不能停用自己", "You can't disable your own account."),
    (
        "不能停用或降级最后一个管理员",
        "You can't disable or demote the last admin.",
    ),
    (
        "display_name 最多 {n} 个字符",
        "display_name can be at most {n} characters.",
    ),
    (
        "email_verified 必须是布尔值",
        "email_verified must be a boolean.",
    ),
    (
        "storage_quota_mb 必须是 1 到 1048576 之间的整数，或 null",
        "storage_quota_mb must be an integer from 1 to 1048576, or null.",
    ),
    (
        "files_quota_mb 必须是 1 到 16777216 之间的整数，或 null",
        "files_quota_mb must be an integer from 1 to 16777216, or null.",
    ),
    (
        "registration 必须是 invite / open / closed 之一",
        "registration must be one of: invite / open / closed.",
    ),
    (
        "site_name 为 1–{max} 个字符",
        "site_name must be 1–{max} characters.",
    ),
    // API 令牌与邀请码
    (
        "scopes 必须是字符串数组",
        "scopes must be an array of strings.",
    ),
    ("scopes 必填", "scopes is required."),
    ("scopes 不能为空", "scopes can't be empty."),
    (
        "scope 只能是 read、usage、write、secrets：{s}",
        "scope must be read, usage, write or secrets: {s}.",
    ),
    (
        "新令牌的 scope 不能超过当前令牌：缺少 {s}",
        "A new token can't have more scopes than the current one. Missing: {s}.",
    ),
    (
        "每个账号最多 {n} 个有效令牌，请先吊销不用的",
        "Each account can have up to {n} active tokens. Revoke the ones you don't use first.",
    ),
    ("令牌不存在", "Token not found."),
    ("邀请码不存在", "Invite code not found."),
    (
        "未知 scope：{s}（可选 {list}）",
        "Unknown scope: {s} (options: {list}).",
    ),
    // ---------- 笔记与知识库 ----------
    ("知识文档参数无效", "Invalid knowledge document parameters."),
    ("笔记不存在", "Note not found."),
    ("知识库不存在", "Space not found."),
    ("kind 必填", "kind is required."),
    ("project 必填", "project is required."),
    ("source.app 必填", "source.app is required."),
    ("name 必填", "name is required."),
    ("view 无效", "Invalid file view."),
    ("offset 无效", "Invalid offset."),
    ("name 不能为空", "name can't be empty."),
    ("space_id 对应的知识库不存在", "No space matches space_id."),
    ("parent_id 对应的节点不存在", "No node matches parent_id."),
    (
        "指定 parent_id 时必须同时指定 space_id",
        "space_id is required when parent_id is set.",
    ),
    (
        "父节点不在该知识库中",
        "The parent node isn't in this space.",
    ),
    (
        "版本冲突：笔记已被其他端修改",
        "Version conflict: this note was changed on another device.",
    ),
    (
        "不能移动到自身或其子节点下",
        "Can't move an item into itself or one of its children.",
    ),
    (
        "知识库不为空（还有 {n} 个节点）",
        "This space isn't empty ({n} items left).",
    ),
    (
        "parent_id 不是该知识库中的节点",
        "parent_id isn't a node in this space.",
    ),
    (
        "{id} 不是该父节点下的直接子节点",
        "{id} isn't a direct child of this parent.",
    ),
    (
        "该笔记没有可补全的来源链接",
        "This note has no source link to fetch details from.",
    ),
    // ---------- 图片附件 ----------
    ("缺少文件字段 file", "Missing file field: file."),
    ("单张图片最大 20 MB", "Each image can be up to 20 MB."),
    ("文件为空", "The file is empty."),
    (
        "只接受图片（JPEG、PNG、GIF、WebP、AVIF、HEIC、BMP）",
        "Only images are accepted (JPEG, PNG, GIF, WebP, AVIF, HEIC, BMP).",
    ),
    (
        "每条笔记最多 {n} 张图片",
        "Each note can have up to {n} images.",
    ),
    (
        "图片空间已用完（已用 {used}，共 {quota}）。删除不用的图片，或联系管理员扩容",
        "Image storage is full ({used} of {quota} used). Delete images you don't need, or ask your admin for more space.",
    ),
    (
        "这张图片暂时无法预览",
        "This image can't be previewed right now.",
    ),
    ("附件不存在", "Attachment not found."),
    ("附件文件缺失", "Attachment file is missing."),
    // ---------- 分类服务 ----------
    (
        "分类服务配置有误：{e}",
        "The classifier is misconfigured: {@e}",
    ),
    ("未找到分类服务 {w}", "Classifier not found: {w}."),
    ("未配置分类服务", "No classifier is configured."),
    ("JSON 解析失败：{e}", "Invalid JSON: {e}"),
    (
        "classifier.json 缺少 providers 数组",
        "classifier.json is missing the providers array.",
    ),
    (
        "分类服务 {p} 缺少 id、model 或 api_key_env",
        "Classifier {p} is missing id, model or api_key_env.",
    ),
    (
        "分类服务 {pid} 的 type 无效：{kind}",
        "Classifier {pid} has an invalid type: {kind}.",
    ),
    (
        "分类服务 {pid} 需要 base_url",
        "Classifier {pid} needs base_url.",
    ),
    (
        "环境变量 {name} 未设置",
        "Environment variable {name} isn't set.",
    ),
    ("请求超时", "The request timed out."),
    ("分类服务请求失败：{e}", "Classifier request failed: {e}"),
    (
        "读取分类服务响应失败：{e}",
        "Couldn't read the classifier response: {e}",
    ),
    (
        "分类服务返回 HTTP {status}：{body}",
        "Classifier returned HTTP {status}: {body}",
    ),
    ("分类服务响应不是 JSON", "Classifier response isn't JSON."),
    ("分类服务没有返回 JSON", "Classifier didn't return JSON."),
    (
        "分类服务返回的 JSON 无法解析",
        "Couldn't parse the JSON returned by the classifier.",
    ),
    (
        "分类服务返回缺少 suggestions",
        "Classifier response is missing suggestions.",
    ),
    // ---------- 收藏同步 ----------
    ("app 必填", "app is required."),
    ("items 必须是数组", "items must be an array."),
    (
        "items 单次最多 {n} 条，请分批提交",
        "Up to {n} items per request. Send them in batches.",
    ),
    ("albums 最多 500 个", "albums can have at most 500 items."),
    (
        "albums 每一项必须是 {name, item_ids}",
        "Each albums entry must be {name, item_ids}.",
    ),
    ("albums.name 必填", "albums.name is required."),
    (
        "albums.item_ids 必须是数组",
        "albums.item_ids must be an array.",
    ),
    (
        "albums.item_ids 必须是字符串数组",
        "albums.item_ids must be an array of strings.",
    ),
    ("albums 必须是数组", "albums must be an array."),
    ("每一项必须是对象", "Each item must be an object."),
    (
        "item_id 必填，只能是 1–64 位字母、数字、下划线或连字符",
        "item_id is required and must be 1–64 letters, digits, underscores or hyphens.",
    ),
    ("url 必填", "url is required."),
    (
        "duration 必须是 0–10000000 的秒数",
        "duration must be 0–10000000 seconds.",
    ),
    (
        "duration 必须是数字（秒）",
        "duration must be a number (seconds).",
    ),
    (
        "专辑名过长（最多 {max} 字符）",
        "Album name is too long (max {max} characters).",
    ),
    ("链接无效", "Invalid link."),
    ("链接必须是 https", "Link must use https."),
    (
        "链接不能带用户名、密码或端口",
        "Link can't include a username, password or port.",
    ),
    (
        "链接域名不在该站点的白名单内",
        "Link domain isn't on this site's allowlist.",
    ),
    (
        "链接路径不是该站点的作品页，或与 item_id 不符",
        "Link path isn't a post page on this site, or doesn't match item_id.",
    ),
    ("封面链接无效", "Invalid cover link."),
    ("封面必须是 https", "Cover must use https."),
    (
        "封面链接不能带用户名或密码",
        "Cover link can't include a username or password.",
    ),
    (
        "封面域名不在该站点的图床白名单内",
        "Cover domain isn't on this site's image host allowlist.",
    ),
    (
        "同一批里重复出现，已忽略后一条",
        "Duplicate in this batch. The later one was skipped.",
    ),
    (
        "还没有知识库「{space}」",
        "The space \"{space}\" doesn't exist yet.",
    ),
    (
        "标题对上 {n} 条旧数据，已按新条目建",
        "Title matched {n} existing items, so a new item was created.",
    ),
    (
        "同一批里有多条收藏标题相同，无法确定对应哪一条旧数据，已按新条目建",
        "Several clips in this batch have the same title, so it's unclear which existing item they match. A new item was created.",
    ),
    (
        "没有标题相同的旧数据，已按新条目建",
        "No existing item has the same title, so a new item was created.",
    ),
    (
        "标题对上 {n} 条，未处理",
        "Title matched {n} items. Skipped.",
    ),
    (
        "没有标题相同的条目，未处理",
        "No item has the same title. Skipped.",
    ),
    ("JSON 必须是数组", "JSON must be an array."),
    (
        "JSON 数组的每一项必须是对象",
        "Each item in the JSON array must be an object.",
    ),
    (
        "CSV 第一行必须是表头，至少包含 title、url 两列",
        "The first CSV row must be a header with at least the title and url columns.",
    ),
    (
        "第 {n} 行：链接不是小红书笔记页（/explore/<id>）",
        "Line {n}: the link isn't a Xiaohongshu post (/explore/<id>).",
    ),
    ("第 {n} 行：{message}", "Line {n}: {@message}"),
    // ---------- 文件 ----------
    ("无法读写存储位置，请检查节点后重试", "Cannot access storage. Check the connection and retry."),
    ("文件校验失败，原文件已保留", "Verification failed. Your original file was kept."),
    ("文件位置已变化，请刷新后重试", "The file moved. Refresh and try again."),
    ("请选择其他存储位置", "Choose another storage location."),
    ("文件空间不足", "Insufficient file storage."),
    ("文件不存在", "File not found."),
    ("文件夹不存在", "Folder not found."),
    ("目标不是文件夹", "The target isn't a folder."),
    ("同名文件过多", "Too many files with the same name."),
    ("文件夹层级过深", "Folders are nested too deeply."),
    (
        "「{name}」是文件，不是文件夹",
        "\"{name}\" is a file, not a folder.",
    ),
    ("文件夹「{name}」不存在", "Folder \"{name}\" not found."),
    (
        "同时最多进行 {n} 个上传或转存，请稍后再试",
        "You can run up to {n} uploads or imports at a time. Try again later.",
    ),
    (
        "文件空间不够（已用 {used}，共 {quota}）。删除不用的文件，或联系管理员扩容",
        "Not enough file storage ({used} of {quota} used). Delete files you don't need, or ask your admin for more space.",
    ),
    (
        "文件空间已用完（共 {quota}）",
        "File storage is full ({quota} total).",
    ),
    (
        "服务器磁盘空间不足，暂时不能接收文件。请联系管理员",
        "The server is low on disk space and can't accept files right now. Contact your admin.",
    ),
    ("接收中断：{e}", "Transfer interrupted: {e}"),
    (
        "文件超过上限（{limit}）",
        "The file exceeds the limit ({limit}).",
    ),
    ("转存已取消", "Import canceled."),
    ("缺少文件名（?name=）", "Missing file name (?name=)."),
    (
        "上传必须带 Content-Length",
        "Uploads must include Content-Length.",
    ),
    ("单个文件最大 {max}", "Each file can be up to {max}."),
    (
        "收到的内容与声明的大小不一致",
        "The received content doesn't match the declared size.",
    ),
    (
        "保存到文件存储失败，请稍后重试",
        "Couldn't save to file storage. Try again later.",
    ),
    ("url 不能为空", "url can't be empty."),
    ("url 不是有效的链接", "url isn't a valid link."),
    (
        "只能转存 http(s) 链接",
        "Only http(s) links can be imported.",
    ),
    (
        "不能转存这个地址：{e}",
        "Can't import from this address: {@e}",
    ),
    (
        "转存太频繁，请稍后再试",
        "Too many imports. Try again later.",
    ),
    (
        "这个地址不允许转存（内网或保留地址）",
        "This address can't be imported from (private or reserved address).",
    ),
    (
        "连接对方服务器超时",
        "Timed out connecting to the remote server.",
    ),
    ("跳转次数超过 {n} 次", "Too many redirects (more than {n})."),
    (
        "无法连接对方服务器，请确认链接能直接打开",
        "Couldn't connect to the remote server. Make sure the link opens directly.",
    ),
    (
        "对方返回 HTTP {status}",
        "The remote server returned HTTP {status}.",
    ),
    (
        "文件 {size} 超过单个文件上限（{limit}）",
        "The file ({size}) exceeds the per-file limit ({limit}).",
    ),
    (
        "文件 {size} 超过剩余空间（{limit}）",
        "The file ({size}) exceeds your remaining space ({limit}).",
    ),
    ("下载中断，请重试", "Download interrupted. Try again."),
    ("下载超时", "Download timed out."),
    (
        "服务重启，转存中断，请重新转存",
        "The server restarted and interrupted the import. Import it again.",
    ),
    ("parent_id 无效", "Invalid parent_id."),
    (
        "不能把文件夹移到它自己里面",
        "Can't move a folder into itself.",
    ),
    ("文件夹不能下载", "Folders can't be downloaded."),
    ("文件还没有准备好", "The file isn't ready yet."),
    (
        "S3 未配置，暂时无法读取这个文件",
        "S3 isn't configured, so this file can't be read right now.",
    ),
    ("存储位置不可用，请重新选择", "Storage location unavailable. Choose another location."),
    ("文件所在的存储节点未配置", "The storage location for this file is not configured."),
    ("存储返回的文件范围无效", "The storage service returned an invalid byte range."),
    ("S3 未配置", "S3 isn't configured."),
    (
        "文件存储暂时无法读取，请稍后重试",
        "File storage can't be read right now. Try again later.",
    ),
    ("文件内容缺失", "File content is missing."),
    (
        "这个文件不是文本（{mime}），请下载后查看",
        "This file isn't text ({mime}). Download it to view.",
    ),
    // 链接安全检查（转存）
    ("重定向超过 {n} 次", "Too many redirects (more than {n})."),
    ("链接格式无效", "Invalid link format."),
    ("不支持的协议 {scheme}:", "Unsupported protocol: {scheme}"),
    (
        "链接不能包含用户名或密码",
        "Links can't include a username or password.",
    ),
    ("缺少主机名", "Missing host name."),
    (
        "禁止访问内网或保留地址 {ip}",
        "Access to private or reserved address {ip} is blocked.",
    ),
    (
        "禁止访问内部主机名 {d}",
        "Access to internal host name {d} is blocked.",
    ),
    ("无法解析 {host}", "Couldn't resolve {host}."),
    (
        "{host} 解析到内网或保留地址 {bad}",
        "{host} resolves to private or reserved address {bad}.",
    ),
    ("重定向地址无效：{loc}", "Invalid redirect address: {loc}."),
    // ---------- 主题 ----------
    (
        "主题模板不能超过 {n} KB",
        "Theme can't be larger than {n} KB.",
    ),
    ("请求体不是合法的 JSON", "Request body isn't valid JSON."),
    (
        "{path} 必须是对象（实际为{t}）",
        "{@path} must be an object (got {@t}).",
    ),
    (
        "未知字段 {full}（允许的字段：{list}）",
        "Unknown field {full} (allowed fields: {list}).",
    ),
    (
        "{path} 必须是 {min}–{max} 之间的整数",
        "{path} must be an integer from {min} to {max}.",
    ),
    (
        "{path} 必须是 {min}–{max} 之间的数字",
        "{path} must be a number from {min} to {max}.",
    ),
    (
        "{path} 必须是 #rrggbb 格式的颜色",
        "{path} must be a color in #rrggbb format.",
    ),
    ("缺少字段 {name}", "Missing field: {name}."),
    ("schema 必须为 1", "schema must be 1."),
    (
        "id 只能由小写字母、数字、连字符组成，以字母或数字开头，1–40 字符",
        "id must be 1–40 lowercase letters, digits or hyphens, starting with a letter or digit.",
    ),
    (
        "name 必须为 1–40 个字符（不含首尾空白）",
        "name must be 1–40 characters (excluding leading and trailing spaces).",
    ),
    (
        "name 不能包含控制字符",
        "name can't contain control characters.",
    ),
    // ---------- 团队 ----------
    ("团队不存在", "Team not found."),
    (
        "只有团队所有者可以这样做",
        "Only the team owner can do this.",
    ),
    ("团队名称不能为空", "Team name can't be empty."),
    ("最多加入 {n} 个团队", "You can join up to {n} teams."),
    (
        "这个团队已满（最多 {n} 人）",
        "This team is full (up to {n} members).",
    ),
    ("请输入邀请码", "Enter an invite code."),
    (
        "邀请码无效，请向团队所有者确认",
        "Invalid invite code. Check it with the team owner.",
    ),
    (
        "所有者不能退出团队；不再需要这个团队时可以解散它",
        "The owner can't leave the team. Delete the team if it's no longer needed.",
    ),
    ("成员不存在", "Member not found."),
    // ---------- 需求 ----------
    ("需求不存在", "Requirement not found."),
    (
        "只有作者可以修改这条需求",
        "Only the author can change this requirement.",
    ),
    (
        "每条需求最多 {n} 个附件",
        "A requirement can have up to {n} attachments.",
    ),
    ("附件不存在", "Attachment not found."),
    ("需求标题不能为空", "Requirement title can't be empty."),
    ("version 必须是整数", "version must be an integer."),
    (
        "版本冲突：需求已在其他地方修改",
        "Version conflict: this requirement was changed somewhere else.",
    ),
    ("{key} 必须是 id 数组", "{key} must be an array of ids."),
    (
        "最多分享给 {n} 个团队或成员",
        "You can share with up to {n} teams or members.",
    ),
    (
        "只能分享给自己所在的团队",
        "You can only share with teams you belong to.",
    ),
    (
        "只能分享给同一团队的成员",
        "You can only share with members of your teams.",
    ),
    ("模板", "Theme"),
    ("布尔值", "boolean"),
    ("数字", "number"),
    ("字符串", "string"),
    ("数组", "array"),
    ("对象", "object"),
    ("内容已被删除", "This item has been deleted."),
    (
        "不支持分享这种内容",
        "This kind of content can't be shared.",
    ),
    ("内容不存在", "Not found."),
    (
        "有效期必须在 1 到 {n} 小时之间",
        "Expiry must be between 1 and {n} hours.",
    ),
    (
        "expires_in_hours 必须是整数",
        "expires_in_hours must be an integer.",
    ),
    (
        "密钥箱的公开链接必须设置有效期",
        "Public links to vault items must have an expiry.",
    ),
    (
        "访问码需要 {a} 到 {b} 个字符",
        "The access code must be {a} to {b} characters.",
    ),
    (
        "查看次数必须在 1 到 {n} 之间",
        "The view limit must be between 1 and {n}.",
    ),
    ("max_views 必须是整数", "max_views must be an integer."),
    (
        "每项内容最多 {n} 个公开链接，请先撤销不用的",
        "Each item can have up to {n} public links. Revoke unused ones first.",
    ),
    ("链接不存在", "This link doesn't exist."),
    ("链接已过期", "This link has expired."),
    (
        "链接的查看次数已用完",
        "This link has reached its view limit.",
    ),
    (
        "访问码错误次数过多，链接已锁定",
        "Too many wrong access codes. This link is locked.",
    ),
    (
        "链接已被分享人撤销",
        "The person who shared this link has revoked it.",
    ),
    (
        "请求太频繁，请稍后再试",
        "Too many requests. Please try again later.",
    ),
    ("缺少链接令牌", "The link token is missing."),
    ("需要访问码", "An access code is required."),
    ("访问码不对", "Wrong access code."),
    (
        "需求和密钥箱请用各自的接口查看",
        "Open requirements and vault items through their own endpoints.",
    ),
    ("条目不存在", "Item not found."),
    (
        "只有所有者可以修改这个条目",
        "Only the owner can change this item.",
    ),
    (
        "解密失败，请联系管理员检查密钥文件",
        "Couldn't decrypt this item. Ask the administrator to check the key file.",
    ),
    (
        "{key} 不能超过 {n} 个字符",
        "{key} can't be longer than {n} characters.",
    ),
    ("名称不能为空", "Name is required."),
    (
        "版本冲突：条目已在其他地方修改",
        "Version conflict: this item was changed elsewhere.",
    ),
    (
        "这个令牌没有读取密码的权限（需要单独授予 secrets 权限）",
        "This token can't read passwords. Grant it the separate secrets permission.",
    ),
];
