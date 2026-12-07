#!/usr/bin/env bash
# 安卓正式签名密钥：首次运行生成，之后只检查，绝不覆盖。
#
#   ~/.config/note/android/            目录权限 700
#     release.jks                      签名密钥（权限 600）
#     keystore.properties              storeFile / storePassword / keyAlias / keyPassword（权限 600）
#
# 安卓只允许「同一签名」的安装包覆盖安装。密钥丢了，已安装的用户只能先卸载再装新包，
# 本地离线队列会随卸载丢失。所以生成后务必把整个目录备份到仓库外的安全位置（密码管理器 / 加密盘）。
#
# 用法：scripts/android-keystore.sh          生成（如不存在）并打印证书指纹
#       scripts/android-keystore.sh --check  只检查，不存在就报错
# 目录可用 NOTE_ANDROID_KEY_DIR 覆盖（例如在测试里指向临时目录）。
set -euo pipefail
umask 077

KEYDIR="${NOTE_ANDROID_KEY_DIR:-$HOME/.config/note/android}"
JKS="$KEYDIR/release.jks"
PROPS="$KEYDIR/keystore.properties"
ALIAS=note
CHECK_ONLY=0
[[ "${1:-}" == "--check" ]] && CHECK_ONLY=1

say() { printf '\033[1;34m[keystore]\033[0m %s\n' "$*" >&2; }
die() { printf '\033[1;31m[keystore]\033[0m %s\n' "$*" >&2; exit 1; }

command -v keytool >/dev/null || die "找不到 keytool（需要 JDK 17+，见 apps/mobile/README.md）"

prop() { # 读 keystore.properties 的某一项（值里可以有 =）
  sed -n "s/^$1=//p" "$PROPS" | head -1
}

if [[ -f "$JKS" ]]; then
  [[ -f "$PROPS" ]] || die "$JKS 存在但缺少 ${PROPS}。不要重新生成密钥；从备份恢复 keystore.properties。"
  for k in storeFile storePassword keyAlias keyPassword; do
    [[ -n "$(prop "$k")" ]] || die "$PROPS 缺少 ${k}，请从备份恢复。"
  done
  chmod 700 "$KEYDIR"; chmod 600 "$JKS" "$PROPS"
elif [[ $CHECK_ONLY -eq 1 ]]; then
  die "签名密钥不存在：${JKS}。先运行 scripts/android-keystore.sh 生成；如果以前发布过，请从备份恢复，不要新建。"
else
  [[ -f "$PROPS" ]] && die "$PROPS 存在但 $JKS 不存在。密钥可能被误删，请从备份恢复；确认从未发布过再手动删除 properties 后重试。"
  mkdir -p "$KEYDIR"
  chmod 700 "$KEYDIR"
  # 口令只经环境变量传给 keytool，不出现在命令行参数和输出里
  NOTE_KS_PASS="$(openssl rand -base64 33 | tr -d '/+=\n' | cut -c1-40)"
  export NOTE_KS_PASS
  keytool -genkeypair -keystore "$JKS" -storetype PKCS12 -alias "$ALIAS" \
    -keyalg RSA -keysize 4096 -validity 36500 \
    -storepass:env NOTE_KS_PASS -keypass:env NOTE_KS_PASS \
    -dname "CN=Note, O=niuwancheng.cn, C=CN" >/dev/null 2>&1 \
    || { rm -f "$JKS"; die "keytool 生成失败"; }
  {
    echo "# 笔记安卓正式签名。不要提交到仓库，与 release.jks 一起备份。"
    echo "storeFile=$JKS"
    echo "storePassword=$NOTE_KS_PASS"
    echo "keyAlias=$ALIAS"
    echo "keyPassword=$NOTE_KS_PASS"
  } >"$PROPS"
  unset NOTE_KS_PASS
  chmod 600 "$JKS" "$PROPS"
  say "已生成签名密钥：$JKS"
  cat >&2 <<EOF

  ================================================================
  请立即备份整个目录：$KEYDIR
  （release.jks + keystore.properties，放到密码管理器或加密盘）
  丢失后无法再给已安装的「笔记」发覆盖更新，用户只能卸载重装，
  卸载会清掉手机上尚未同步的离线速记。
  ================================================================

EOF
fi

# 打印证书 SHA-256 指纹（stdout 只输出指纹，便于脚本读取）
NOTE_KS_PASS="$(prop storePassword)" ; export NOTE_KS_PASS
FP="$(keytool -list -v -keystore "$(prop storeFile)" -alias "$(prop keyAlias)" -storepass:env NOTE_KS_PASS 2>/dev/null \
  | sed -n 's/^[[:space:]]*SHA256:[[:space:]]*//p' | head -1)"
unset NOTE_KS_PASS
[[ -n "$FP" ]] || die "读取证书指纹失败：口令或别名不对？"
say "证书 SHA-256：$FP"
echo "$FP"
