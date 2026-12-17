#!/usr/bin/env bash
# 生产 502 诊断脚本(只读, 不修改任何文件)
# 用法: bash diagnose.sh   —— 在服务器任意目录执行即可
# 用途: 定位 Caddy/Nginx 返回 502(上游 127.0.0.1:9000 无响应)的根因
set -u
SRV=/home/lighthouse/web/shuwu/server

line() { echo; echo "================ $* ================"; }

line "1. pm2 进程状态"
pm2 list 2>&1 || echo "[WARN] pm2 不可用"

line "2. pm2 最近日志(关键: 是否有 Error / Cannot find module)"
pm2 logs shuwu-server --lines 40 --nostream 2>&1 || echo "[WARN] 无法读取 pm2 日志"

line "3. 9000 端口监听"
if command -v ss >/dev/null; then ss -tlnp | grep -w 9000 || echo "[FAIL] 9000 未监听";
else netstat -tlnp 2>/dev/null | grep -w 9000 || echo "[FAIL] 9000 未监听"; fi

line "4. 本机直连后端 API"
curl -s -o /dev/null -w "GET /api/auth/public-key -> HTTP %{http_code}  time=%{time_total}s\n" \
  http://127.0.0.1:9000/api/auth/public-key --max-time 5 || echo "[FAIL] 连不上 127.0.0.1:9000"

line "5. 依赖完整性(智能体模块新增依赖)"
# 识别包管理器: 线上可能用 npm 或 pnpm 安装, 两者不可混用命令
if [ -d "$SRV/node_modules/.pnpm" ]; then
  PM="pnpm"; PM_CMD="pnpm install --prod --frozen-lockfile"
elif [ -f "$SRV/node_modules/.package-lock.json" ]; then
  PM="npm";  PM_CMD="npm install --omit=dev"
else
  PM="未知(用 npm ls / pnpm ls 确认)"; PM_CMD="npm install --omit=dev   # 若确认是 npm 装的"
fi
echo "  检测到包管理器: $PM"
echo "  对应补依赖命令: $PM_CMD"
for m in express mysql2 mammoth xlsx pdf-parse ws; do
  if [ -f "$SRV/node_modules/$m/package.json" ]; then echo "  [OK]   $m";
  else echo "  [MISS] $m   <-- 缺失会导致 require 失败、后端启动崩溃"; fi
done
echo "  注: 仓库只有 pnpm-lock.yaml; npm 安装时按 package.json 版本范围解析, 不读 pnpm 锁文件。"
# 混用检测: 两种标记同时存在 = npm/pnpm 混装, node_modules 可能已损坏
NPMLOCK=$([ -f "$SRV/node_modules/.package-lock.json" ] && echo 1 || echo 0)
PNPMDIR=$([ -d "$SRV/node_modules/.pnpm" ] && echo 1 || echo 0)
if [ "$NPMLOCK" = "1" ] && [ "$PNPMDIR" = "1" ]; then
  echo "  [FAIL] 检测到 npm 与 pnpm 混装痕迹(.package-lock.json 与 .pnpm 并存)"
  echo "         依赖树可能已损坏 -> 修复: rm -rf node_modules && npm install --omit=dev"
fi
# ffmpeg 二进制: ERR_PNPM_IGNORED_BUILDS 会跳过它的构建脚本, 但仅影响 H265 转码
FF=$SRV/node_modules/@ffmpeg-installer/linux-x64/ffmpeg
if [ -x "$FF" ]; then echo "  [OK]   ffmpeg 二进制存在(H265 转码可用)";
else echo "  [WARN] ffmpeg 二进制缺失: 多为 pnpm 12 拦截构建脚本所致; 仅影响 H265 转码, 不影响后端启动"; fi

line "6. 配置文件存在性(不打印内容)"
for f in .env .keys/rsa_private.pem .keys/token.secret; do
  if [ -e "$SRV/$f" ]; then echo "  [OK]   $f"; else echo "  [WARN] $f 不存在"; fi
done

line "7. 前台启动测试(5 秒后自动结束; 若端口被占用属正常)"
cd "$SRV" 2>/dev/null || { echo "[FAIL] 目录不存在: $SRV"; exit 1; }
timeout 5 node src/app.js 2>&1 | head -40 || true

line "8. 反向代理进程"
systemctl is-active caddy 2>/dev/null && echo "caddy: active" || echo "caddy: 未运行或未安装"
systemctl is-active nginx 2>/dev/null && echo "nginx: active" || echo "nginx: 未运行或未安装"
