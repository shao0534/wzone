#!/usr/bin/env bash
# 生产发布包制作脚本(在 Windows Git Bash 或 Linux 均可执行)
# 用法: bash deploy/package.sh
# 前置: 三个前端已构建出 dist/(根目录执行 pnpm run release 可自动构建+打包)
# 产物: release/wzone-<时间戳>.tar.gz, 解压后得到 shuwu/ 目录,
#       直接 rsync -av shuwu/ user@host:/home/lighthouse/web/shuwu/ 即可
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

STAMP="$(date +%Y%m%d-%H%M%S)"
PKG="shuwu"
OUT_DIR="$ROOT/release"
STAGE="$OUT_DIR/.stage-$STAMP"
ARCHIVE="$OUT_DIR/wzone-$STAMP.tar.gz"

log() { printf '[package] %s\n' "$*"; }
die() { printf '[package] ERROR: %s\n' "$*" >&2; exit 1; }

# ---------- 1. 前置检查 ----------
for f in main-app/dist/index.html cameras-app/dist/index.html admin-app/dist/index.html; do
  [ -f "$f" ] || die "缺少 $f, 请先执行 pnpm run build:all"
done
command -v tar >/dev/null || die "未找到 tar"

log "前置检查通过(三个前端 dist 均存在)"

# ---------- 2. 组装目录 ----------
rm -rf "$STAGE"
mkdir -p "$STAGE/$PKG/web/main" \
         "$STAGE/$PKG/web/cameras" \
         "$STAGE/$PKG/web/admin" \
         "$STAGE/$PKG/server" \
         "$STAGE/$PKG/deploy"

log "复制前端产物..."
cp -R main-app/dist/.   "$STAGE/$PKG/web/main/"
cp -R cameras-app/dist/. "$STAGE/$PKG/web/cameras/"
cp -R admin-app/dist/.   "$STAGE/$PKG/web/admin/"

log "复制后端源码(排除 node_modules/.env/.keys/uploads/logs/dist)..."
# 保留 .env.example(部署时 cp 成 .env), 排除其余 .env 变体与运行时目录
tar -cf - \
  --exclude='./node_modules' \
  --exclude='./.env' \
  --exclude='./.env.local' \
  --exclude='./.env.development' \
  --exclude='./.env.production' \
  --exclude='./.env.production.local' \
  --exclude='./.env.test' \
  --exclude='./.env.test.local' \
  --exclude='./.env.*.local' \
  --exclude='./.keys' \
  --exclude='./uploads' \
  --exclude='./logs' \
  --exclude='./dist' \
  -C server . | tar -xf - -C "$STAGE/$PKG/server"

log "复制反向代理配置与部署文档(不含 DEPLOY.local.md)..."
cp deploy/nginx.conf deploy/Caddyfile deploy/DEPLOY.md deploy/diagnose.sh "$STAGE/$PKG/deploy/"
# seed-kb 从项目根读取 README.md 与 deploy/DEPLOY.md 生成知识库文档, 两者都必须随包上传
cp README.md "$STAGE/$PKG/README.md"

# ---------- 3. 打包 ----------
mkdir -p "$OUT_DIR"
tar -czf "$ARCHIVE" -C "$STAGE" "$PKG"

# ---------- 4. 校验 ----------
log "校验归档内容..."
# Git Bash 下 tar 输出可能带 \r 行尾, 统一清洗后再匹配
ENTRY_LIST="$(tar -tzf "$ARCHIVE" | tr -d '\r')"
if printf '%s\n' "$ENTRY_LIST" | grep -E '(node_modules/|(^|/)\.keys/|(^|/)uploads/|DEPLOY\.local\.md|(^|/)\.env($|\.(local|production|test|development)))'; then
  rm -rf "$STAGE"
  die "归档包含敏感或排除项, 请检查上方输出"
fi

# 入口文件必须存在
for entry in \
  "$PKG/web/main/index.html" \
  "$PKG/web/cameras/index.html" \
  "$PKG/web/admin/index.html" \
  "$PKG/server/src/app.js" \
  "$PKG/server/.env.example" \
  "$PKG/README.md" \
  "$PKG/deploy/DEPLOY.md" \
  "$PKG/deploy/nginx.conf" \
  "$PKG/deploy/Caddyfile" \
  "$PKG/deploy/diagnose.sh"; do
  printf '%s\n' "$ENTRY_LIST" | grep -qx "$entry" || { rm -rf "$STAGE"; die "归档缺少入口文件: $entry"; }
done

rm -rf "$STAGE"

# ---------- 5. 摘要 ----------
FILE_COUNT="$(tar -tzf "$ARCHIVE" | grep -vc '/$' || true)"
SIZE="$(du -h "$ARCHIVE" | cut -f1)"
log "完成: $ARCHIVE"
log "大小: $SIZE  文件数: $FILE_COUNT"
if command -v sha256sum >/dev/null; then
  log "SHA256: $(sha256sum "$ARCHIVE" | cut -d' ' -f1)"
fi
log "部署: 上传归档到服务器 /tmp 后, tar -xzf $(basename "$ARCHIVE") -C /home/lighthouse/web/ 即完成静态+后端代码更新(详见 DEPLOY.md 第十三章)"
