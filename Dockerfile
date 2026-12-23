# 笔记服务端容器镜像：Web 界面 + Rust note-server（musl 静态链接），数据放在挂载的 /data。
#
# 构建：docker build -t note-server .
# 运行：见 compose.yaml 与 deploy/docker.md
#
# 三个阶段：
#   web   —— Node 构建 apps/web（界面依赖 packages/theme 与根目录 release.json）
#   build —— Alpine 上原生编译 x86_64/aarch64 musl 静态二进制
#   运行  —— Alpine 最小镜像，非 root 用户 note（uid/gid 10001），带 heif-convert 处理 HEIC/AVIF

ARG NODE_VERSION=24
ARG RUST_VERSION=1

FROM node:${NODE_VERSION}-alpine AS web
WORKDIR /src
COPY release.json ./
COPY packages/theme ./packages/theme
COPY apps/web/package.json apps/web/package-lock.json ./apps/web/
RUN cd apps/web && npm ci --no-audit --no-fund
COPY apps/web ./apps/web
RUN cd apps/web && npm run build && test -f dist/index.html

FROM rust:${RUST_VERSION}-alpine AS build
# aws-lc-rs（rustls 加密后端）需要 C 编译器、cmake 与 perl
RUN apk add --no-cache build-base cmake perl clang
WORKDIR /src/apps/server
# 先只拷依赖清单，用占位源码预编译依赖，改业务代码时可复用这一层缓存
COPY apps/server/Cargo.toml apps/server/Cargo.lock ./
RUN mkdir src && echo 'fn main() {}' > src/main.rs && touch src/lib.rs \
 && cargo build --release --locked \
 && rm -rf src target/release/note-server target/release/deps/*note_server* target/release/.fingerprint/note-server-*
COPY apps/server/src ./src
# COPY 保留源文件的原始修改时间，可能早于占位源码，cargo 会误判无需重编：先 touch
RUN touch src/main.rs src/lib.rs \
 && cargo build --release --locked \
 && install -Dm755 target/release/note-server /out/note-server \
 && /out/note-server version | grep -q .

FROM alpine:3
# ca-certificates：来源补全、发信与 S3 走 HTTPS；tzdata：日志时间；libheif-tools：heif-convert
RUN apk add --no-cache ca-certificates tzdata libheif-tools \
 && addgroup -S -g 10001 note && adduser -S -D -H -u 10001 -G note -s /sbin/nologin note \
 && mkdir -p /data && chown note:note /data && chmod 700 /data
COPY --from=build /out/note-server /usr/local/bin/note-server
COPY --from=web /src/apps/web/dist /app/web
ENV HOST=0.0.0.0 \
    PORT=18940 \
    BASE_PATH=/ \
    NOTE_DATA_DIR=/data \
    WEB_DIST=/app/web \
    NOTE_HEIF_CONVERT=/usr/bin/heif-convert
USER note
WORKDIR /data
VOLUME ["/data"]
EXPOSE 18940
# BASE_PATH 为 / 时健康检查地址是 /api/v1/health；改了 BASE_PATH 时这里自动跟随
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT}$(echo "${BASE_PATH}" | sed 's#/$##')/api/v1/health" || exit 1
STOPSIGNAL SIGTERM
ENTRYPOINT ["/usr/local/bin/note-server"]
CMD ["serve"]
