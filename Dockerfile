# Stage 1: Build React 19 + TypeScript + Vite + Tailwind v4 single SPA bundle
FROM node:22-alpine AS frontend-builder
WORKDIR /frontend
COPY frontend/package*.json ./
RUN npm ci
COPY frontend/ ./
RUN npm run build -- --outDir /frontend-dist --emptyOutDir

# Stage 2: Python runtime image (zero Node.js dependencies in final image)
FROM python:3.13.14-slim

# 勿使用 RCLONE_* 名：rclone 会把该前缀环境变量映射为 CLI flag。
ARG TRMD_RCLONE_RELEASE=1.74.4
ARG TRMD_GIT_COMMIT=unknown
ARG TRMD_BUILD_TIME=unknown

WORKDIR /app

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    XDG_CONFIG_HOME=/app \
    TERM=xterm-256color \
    TRMD_GIT_COMMIT=${TRMD_GIT_COMMIT} \
    TRMD_BUILD_TIME=${TRMD_BUILD_TIME}

# 安装系统依赖+固定版 rclone+Python 依赖，编译后清理，合并为一个 RUN 层以减小镜像体积。
# requirements.txt 由 uv.lock 导出（uv export --no-dev --no-emit-project --frozen），勿手改。
COPY requirements.txt ./

RUN apt-get update && apt-get install -y --no-install-recommends \
        ca-certificates \
        curl \
        libmediainfo0v5 \
        unzip \
        gcc \
        g++ \
    && arch="$(dpkg --print-architecture)" \
    && case "$arch" in \
         amd64) rclone_arch=amd64 ;; \
         arm64) rclone_arch=arm64 ;; \
         *) echo "unsupported arch: $arch" >&2; exit 1 ;; \
       esac \
    && rclone_zip="rclone-v${TRMD_RCLONE_RELEASE}-linux-${rclone_arch}.zip" \
    && rclone_dir="rclone-v${TRMD_RCLONE_RELEASE}-linux-${rclone_arch}" \
    && curl -fsSL "https://github.com/rclone/rclone/releases/download/v${TRMD_RCLONE_RELEASE}/${rclone_zip}" \
         -o /tmp/rclone.zip \
    && curl -fsSL "https://github.com/rclone/rclone/releases/download/v${TRMD_RCLONE_RELEASE}/SHA256SUMS" \
         -o /tmp/rclone.sha256sums \
    && expected="$(awk -v f="${rclone_zip}" '$2 == f { print $1; exit }' /tmp/rclone.sha256sums)" \
    && test -n "$expected" \
    && echo "${expected}  /tmp/rclone.zip" | sha256sum -c - \
    && unzip -j /tmp/rclone.zip "${rclone_dir}/rclone" -d /usr/local/bin \
    && chmod +x /usr/local/bin/rclone \
    && rm -f /tmp/rclone.zip /tmp/rclone.sha256sums \
    && rclone help backends | grep -E '(^|[[:space:]])pikpak([[:space:]]|$)' \
    && pip install --no-cache-dir --require-hashes -r requirements.txt \
    && apt-get purge -y gcc g++ \
    && apt-get autoremove -y \
    && rm -rf /var/lib/apt/lists/*

# 创建配置目录、下载目录、会话目录、临时目录、统计表目录、rclone配置目录。
RUN mkdir -p /app/TRMD /app/downloads /app/sessions /app/temp /app/form /app/rclone

# 复制项目文件。
COPY main.py .
COPY module/ ./module/
COPY scripts/ ./scripts/

# 拷入 Stage 1 已构建好的 Vite SPA 单页前端产物（零 Node.js 运行时依赖）。
RUN rm -rf /app/module/adapters/webui/dist/webui
COPY --from=frontend-builder /frontend-dist/ /app/module/adapters/webui/dist/webui/

# 设置挂载点。
VOLUME ["/app/TRMD", "/app/downloads", "/app/sessions", "/app/temp", "/app/form", "/app/rclone"]

# 运行应用。
CMD ["python", "main.py", "--config", "/app/TRMD/config.yaml"]
