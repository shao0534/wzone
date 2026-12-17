# 树屋项目打包部署指南

单域名同源部署：主应用 + 两个 qiankun 子应用 + Node 后端，全部收在一个 Nginx/Caddy 入口下。  
同源的好处：登录 token 直接共享（localStorage）、SSE/接口零跨域、无 CORS 配置负担。

> 本文档位于 `deploy/DEPLOY.md`。真实凭据（数据库密码、LLM Key、地图 Key 等）不写入本文件，保存在同目录的  
> `deploy/DEPLOY.local.md`（已加入 .gitignore，只在本机保存）。

## 一、总体架构

```
浏览器
  │
  ▼  https://largetree.online
┌─────────────────────────────────────────────┐
│ Nginx 或 Caddy (80/443)                     │
│  /                → /home/lighthouse/web/shuwu/web/main/
│  /apps/cameras/   → /home/lighthouse/web/shuwu/web/cameras/
│  /apps/admin/     → /home/lighthouse/web/shuwu/web/admin/
│  /api/  /uploads/ → 反代 Node 服务 (127.0.0.1:9000)
└─────────────────────────────────────────────┘
  │
  ▼
Node (/home/lighthouse/web/shuwu/server/)
  → MySQL(shuwu 库, 用户 dashu)
  → /home/lighthouse/web/shuwu/uploads/
```

### 各组件说明

| 组件 | 技术栈 / 版本 | 职责 |
| --- | --- | --- |
| 反向代理 | Nginx 或 Caddy（二选一） | 同源入口、静态托管、/api 与 /uploads 反代、SSE 关闭缓冲 |
| 主应用 | Vite + React19（main-app/dist） | 路由、登录、微应用容器 |
| 摄像头监控 | Vite + Vue3（cameras-app/dist） | 万级列表 + 地图打点 |
| 管理后端 | webpack + Vue2（admin-app/dist） | 摄像头增删改查、大视频上传 |
| 后端服务 | Node.js ≥ 20 + Express + MySQL 8.x | REST API、SSE、WebSocket、定时任务 |
| 进程管理 | pm2 | 守护后端进程、开机自启 |

## 二、本环境参数速查

| 项目 | 值 |
| --- | --- |
| 远程域名 | `largetree.online` |
| 前端根目录 | `/home/lighthouse/web/shuwu/web` |
| 后端目录 | `/home/lighthouse/web/shuwu/server` |
| 上传目录 | `/home/lighthouse/web/shuwu/uploads`（后端自动创建） |
| 数据库库名 | `shuwu` |
| 数据库用户 | `dashu` |
| 数据库密码 | 见 `deploy/DEPLOY.local.md`（本文档只使用 `<DB_PASSWORD>` 占位） |
| 后端端口 | 9000 |
| pm2 进程名 | `shuwu-server` |

## 三、目录结构

```
/home/lighthouse/web/shuwu/
├── web/
│   ├── main/       # 主应用 dist
│   ├── cameras/    # 摄像头监控 dist
│   └── admin/      # 管理后端 dist
├── server/         # 后端代码(.env 在此目录)
└── uploads/        # 上传的视频/图片(后端启动时自动创建)
```

`uploads/` 位置说明：后端 `src/app.js` 使用 `path.join(__dirname, '../../uploads')`，从 `/home/lighthouse/web/shuwu/server/src` 上溯两级正好是 `/home/lighthouse/web/shuwu/uploads`，因此**无需修改代码**，只要后端部署在规划的 server 目录即可。

## 四、本地打包（开发机上执行）

```bash
# 项目统一用 pnpm(锁文件为 pnpm-lock.yaml); 三个前端都需 Node.js ≥ 20
# 主应用
cd main-app && pnpm install --frozen-lockfile && pnpm run build    # 产物: main-app/dist/

# 摄像头监控子应用
cd cameras-app && pnpm install --frozen-lockfile && pnpm run build # 产物: cameras-app/dist/

# 管理后端子应用
cd admin-app && pnpm install --frozen-lockfile && pnpm run build   # 产物: admin-app/dist/
```

构建要点（已配置好，无需额外操作）：

| 项目 | 说明 |
| --- | --- |
| API 地址 | 生产环境自动读取 `.env.production`，API 走相对路径 `/api` |
| 子应用入口 | `/apps/cameras/`、`/apps/admin/` |
| 资源前缀 | cameras `/apps/cameras/`、admin `/apps/admin/`（webpack 通过 `--mode production` 判定） |
| 高德地图 Key | cameras 在 `cameras-app/.env`、智慧园区在主应用 `.env` 的 `VITE_AMAP_KEY`（均 git 忽略），构建时自动注入 |
| three.js 分包 | 主应用中「智慧园区」通过 `React.lazy` 按需加载，构建会额外产出一个园区 chunk（`dist/assets/`），随主应用一起上传即可 |

## 五、服务器准备

| 依赖 | 要求 |
| --- | --- |
| 系统 | 任意 Linux（示例用 Ubuntu/Debian 路径） |
| Node.js | ≥ 20（`node -v` 确认） |
| MySQL | 8.x |
| 反向代理 | Nginx 或 Caddy 二选一，配置见 `deploy/nginx.conf` 与 `deploy/Caddyfile` |
| ffmpeg | npm 包 `@ffmpeg-installer/ffmpeg` 自带二进制，无需单独安装 |

## 六、部署后端

### 1. 上传代码

仓库中 DB 密码已脱敏为 `xxxxxxx`，真实值见 `deploy/DEPLOY.local.md`。

```bash
mkdir -p /home/lighthouse/web/shuwu/server
rsync -av --exclude node_modules --exclude dist --exclude .keys --exclude uploads \
  server/ root@largetree.online:/home/lighthouse/web/shuwu/server/
```

### 2. 安装依赖

```bash
cd /home/lighthouse/web/shuwu/server
pnpm install --prod --frozen-lockfile   # pnpm 场景(仓库锁文件为 pnpm-lock.yaml)
# 若线上 node_modules 是 npm 安装的, 必须用 npm 补依赖, 不要混用 pnpm:
npm install --omit=dev                  # npm 场景; 按 package.json 版本范围解析
```

**包管理器不要混用**：仓库只提供 `pnpm-lock.yaml`，没有 `package-lock.json`。若线上是 npm 装的依赖，执行 `pnpm install` 会按 pnpm 的符号链接结构**重建整个 node_modules**，可能破坏现有运行环境；反之 npm 装过的目录也别突然切 pnpm。判断方法：`ls node_modules/.pnpm`（存在=pnpm）或 `ls node_modules/.package-lock.json`（存在=npm）。升级依赖时始终沿用该环境原先的包管理器。

### 3. 初始化数据库（仅首次）

```bash
mysql -u root -p < sql/init.sql
```

已部署过的环境升级：只需补建分片上传表，不重置已有数据。

```bash
mysql -u root -p shuwu -e "
CREATE TABLE IF NOT EXISTS upload_session (
  id VARCHAR(64) NOT NULL, owner VARCHAR(64) NOT NULL, fingerprint VARCHAR(64) NOT NULL,
  fullHash VARCHAR(64), fileName VARCHAR(255) NOT NULL, fileSize BIGINT NOT NULL,
  mimeType VARCHAR(100), chunkSize INT NOT NULL, totalChunks INT NOT NULL,
  uploadedChunks JSON, status TINYINT NOT NULL DEFAULT 1, paused TINYINT NOT NULL DEFAULT 0,
  finalPath VARCHAR(500), cameraId INT,
  createdAt DATETIME DEFAULT CURRENT_TIMESTAMP,
  updatedAt DATETIME DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP,
  PRIMARY KEY (id), KEY idx_fp_owner (fingerprint, owner), KEY idx_owner (owner)
) ENGINE=InnoDB COMMENT='分片上传会话';
"
```

### 4. 配置环境变量

```bash
cp .env.example .env
vim .env
#   DB_HOST=127.0.0.1
#   DB_PORT=3306
#   DB_USER=dashu
#   DB_PASSWORD=<DB_PASSWORD>
#   DB_NAME=shuwu
#   LLM_BASE_URL=https://api.deepseek.com   # 知识库问答的大模型接口
#   LLM_MODEL=deepseek-flash
#   LLM_API_KEY=<LLM_API_KEY>
chmod 600 .env
```

LLM 三项配在 `server/.env`（真实 Key 只放本地忽略文件）；缺省值时问答会报「请检查 LLM 配置」。智慧园区 GIS 底图的高德 Key 配在**主应用**构建环境的 `VITE_AMAP_KEY`（见 `main-app/.env.example`），不配不影响三维园区与室内漫游。

本地开发（Windows 上设置 DB_PASSWORD 环境变量麻烦）：把 `server/.env.example` 复制为 `server/.env`，填入本机真实 `DB_PASSWORD`（该文件已 gitignore，绝不提交），然后照常 `npm run dev`。服务端启动时会自动加载 `.env`；若已存在环境变量（如 pm2 传入的），则以环境变量为准。

### 5. 启动服务

```bash
npm i -g pm2
pm2 start src/app.js --name shuwu-server
pm2 save && pm2 startup    # 开机自启
```

初始用户 root01 / test01 在启动时自动创建，初始密码 `shuwu`，登录后请修改。

### 6. 后端内置能力

| 能力 | 说明 |
| --- | --- |
| 密钥自动生成 | RSA 密钥对（`server/.keys/`）与 token 签名密钥首次启动自动生成，无需从本地拷贝（服务器本地生成更安全） |
| 上传目录 | `uploads/` 自动创建在 `/home/lighthouse/web/shuwu/uploads`，存放视频/图片；分片暂存在其下 `.tmp/` 子目录（合并后自动清理） |
| 后台任务 | 摄像头状态模拟、视频转码预热等服务启动后自动运行 |
| WebSocket 状态通道 | 分片上传状态推送走 `/api/upload/ws`，Caddy `reverse_proxy` 原生支持 Upgrade；Nginx 需含 `proxy_http_version 1.1` 与 `Upgrade/Connection` 头（当前配置已含） |

**大文件批量上传**：管理后台「上传视频」支持多文件分片上传（默认 5MB/片，弱网 2MB）、秒传、断点续传、离线恢复（IndexedDB）、暂停/取消；选择文件后立即上传，名称前缀与地址为必填，点击「确定」调用批量创建接口一次性生成离线摄像头，成功关闭弹窗、失败弹窗提示；任务行右侧 `×` 可取消上传中的任务，也可移除已上传完成的视频（不创建摄像头、不删除共享视频文件）；全量 SHA-256 在 Web Worker 后台计算，不阻塞 UI；权限受 `admin.uploadVideo` 控制。

**秒传死链防护**：`/upload/check`、`/upload/finalize` 秒传前校验物理文件是否存在，视频文件被手动删除后不再命中死链（会话自动标记失败，重新上传即可）；播放接口 `/api/camera/:id/video-url` 同样校验文件，缺失时返回明确错误而非静默加载失败。注意：删除 `uploads/videos/` 下视频会导致所有引用它的摄像头无法播放。

**删除摄像头联动清理视频**：后台删除摄像头时，服务端先统计该视频是否仍被其它摄像头引用——仍有引用则只删摄像头记录、保留视频；无引用则同时删除物理视频文件，并将指向它的上传会话标记失败（避免秒传死链）。预置的 `sim/`、`cache/` 示例视频不参与自动删除；外部 URL 视频不处理。

**播放视频**：管理后台摄像头列表新增「播放视频」按钮，点击后经 `admin.playVideo` 权限校验获取地址并播放；角色菜单中可分别配置管理员/普通用户，申请页也可提交该权限申请。

**树屋知识库**：

- 顶部菜单「我的智能体」内含「树屋知识库」与「智慧园区」两个 tab。
- 新增 `kb_document` / `kb_chunk` / `qa_message` 三表与 `kb.kbManage` 按钮权限（管理员默认开启、普通用户默认禁用）。
- 执行 `node src/scripts/init-db.js` 或 `node src/scripts/seed-kb.js` 会幂等导入 `deploy/DEPLOY.md`、`README.md` 及由路由源码生成的「接口文档」并重建索引；接口文档覆盖全部 62 个接口，每个接口含出入参表、权限要求与 curl 请求/JSON 响应示例，新增或修改路由后重新执行 seed-kb 即可刷新。
- 文档支持新建/导入文件/编辑/删除/按角色可见：`/api/kb/import` 支持 `.docx`/`.xlsx`/`.xls`/`.pdf`/`.md`/`.txt`，服务端解析为 Markdown 后入库并重建分块索引，原文件保存在 `uploads/kb/`（单文件上限 20MB；暂不支持老式 `.doc` 与扫描版 PDF，后者需先 OCR）。
- 「我的博客」可自动/手动同步到知识库：博客新增/修改/删除会联动 `blog://<id>` 幂等文档，也可点「同步博客」或执行 `npm run sync-blog --prefix server` 全量同步并清理已删除博客的残留文档。
- `/api/kb/ask` 以 SSE 流式返回答案与引用，检索阶段即按角色过滤文档；大模型请求失败会重试 3 次并给出可读错误。聊天区保留最近 5 轮对话（切换文档视图不丢失，刷新后由 localStorage 恢复）。
- `/api/kb/history` 与 `/api/kb/history/:id` 提供问答记录，前端可列表查看并弹窗展示答案/引用，普通用户仅看自己的记录，管理员可勾选查看全部用户。章节标题中的 HTML 锚点与 Markdown 转义会在索引重建时统一清理。
- LLM 走 OpenAI 兼容接口，在 `server/.env` 配置 `LLM_BASE_URL`、`LLM_MODEL`、`LLM_API_KEY`（真实 Key 只放本地忽略文件），默认 `https://api.deepseek.com` + `deepseek-flash`。问答 SSE 需反代关闭缓冲（Caddy `flush_interval -1`、Nginx `proxy_buffering off`，当前配置已满足）。

**智慧园区（白模 → 精模 → 数字孪生，三阶段均已落地）**：

- 「我的智能体」第二个 tab，采用 three.js 三维园区为主视图 + 高德 GIS 底图联动面板，二者共享园区数据模型（`main-app/src/pages/Agent/Park/data/parkData.ts`，14 栋建筑 + 路网 + 绿化 + 水系，局部米制坐标以园区中心为原点、经 `localToLngLat` 换算 GCJ-02）。
- 白模：程序化体块拉伸、轨道漫游（全景/俯视/街景预设）、建筑拾取高亮与详情卡、图层开关（建筑/道路/绿化/水系/标签/网格）、建筑类型筛选、二维地图与三维视图选中联动。建筑外观已升级为精模：玻璃幕墙、楼层分隔线、幕墙竖挺、基座、屋顶设备与入口雨棚。
- 精模室内：单击建筑详情卡「进入建筑 · 逐层逐间看房」或双击建筑进入室内视图。按建筑 footprint 程序化生成每层房间与家具装饰（`Park/data/interiorData.ts`）：房间沿贯通走廊两侧排列，每间有朝走廊的门和朝外墙的窗，西侧设避险楼梯间（台阶、扶手、安全出口标识、应急照明）。支持整层鸟瞰、楼层平面点选、房间列表切换、轨道看房、WASD 第一人称碰撞漫游（可从房门走进走廊再进入其他房间，沿楼梯走到顶/底自动上下楼），以及「自动导览」沿真实路径逐间飞行播放。点击家具/设备可查看装饰与实时指标详情。
- 数字孪生：`Park/data/twinData.ts` 提供房间级设备遥测（温度/湿度/功率/亮度/PM2.5/门禁等），每 4 秒模拟刷新；设备点位按状态着色、告警呼吸闪烁，右侧展示设备详情、全楼统计与实时告警，点击告警定位房间。真实项目实现 `InteriorTwinDataSource` 契约即可替换为 WebSocket/SSE 数据源。
- three.js 通过 `React.lazy` 按需加载，仅进入园区 tab 才下载对应 chunk，不影响知识库首屏；室内场景每次只渲染当前房间，避免整栋楼家具造成的性能问题。
- GIS 底图为可选能力：在**主应用**的 `main-app/.env`（构建时注入，见 `main-app/.env.example` 说明）配置 `VITE_AMAP_KEY`（高德开放平台申请的 Web 端 JS API Key），未配置或加载失败时面板降级为提示，三维视图照常运行。Key 只走环境变量占位，源码不嵌入真实值；生产环境务必在高德控制台配置 Referer 域名白名单。

## 七、部署前端静态文件

```bash
# 本机执行: 上传三个 dist 到服务器 web 子目录
rsync -av main-app/dist/     user@largetree.online:/home/lighthouse/web/shuwu/web/main/
rsync -av cameras-app/dist/  user@largetree.online:/home/lighthouse/web/shuwu/web/cameras/
rsync -av admin-app/dist/    user@largetree.online:/home/lighthouse/web/shuwu/web/admin/
```

## 八、反向代理配置（Nginx 或 Caddy 二选一）

完整配置见 `deploy/nginx.conf` 与 `deploy/Caddyfile`，均已按本环境的域名和目录填好。

### 方式 A：Nginx

```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/wzone
sudo ln -sf /etc/nginx/sites-available/wzone /etc/nginx/sites-enabled/wzone
sudo nginx -t && sudo systemctl reload nginx
```

配置要点（与 deploy/nginx.conf 一致）：

```nginx
server {
    listen 80;
    server_name largetree.online;
    client_max_body_size 50m;

    location / {
        root /home/lighthouse/web/shuwu/web/main;
        try_files $uri /index.html;
    }
    location /apps/cameras/ {
        alias /home/lighthouse/web/shuwu/web/cameras/;
        try_files $uri /apps/cameras/index.html;
    }
    location /apps/admin/ {
        alias /home/lighthouse/web/shuwu/web/admin/;
        try_files $uri /apps/admin/index.html;
    }
    location /api/ {
        proxy_pass http://127.0.0.1:9000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        # SSE 实时通知必须关闭缓冲,否则事件会被攒着不推
        proxy_buffering off;
        proxy_read_timeout 3600s;
    }
    location /uploads/ {
        proxy_pass http://127.0.0.1:9000;
        proxy_set_header Host $host;
    }
}
```

HTTPS（推荐）：

```bash
sudo apt install certbot python3-certbot-nginx
sudo certbot --nginx -d largetree.online
```

### 方式 B：Caddy

```bash
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo caddy fmt --overwrite /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

要点（与 Nginx 等价）：

- 站点地址已填 `largetree.online`，Caddy 自动申请续期 HTTPS 证书（80/443 需可访问）。
- `flush_interval -1` 对应 Nginx 的 `proxy_buffering off`，SSE 必配，否则实时通知不推。
- Caddy 反代默认无读超时，SSE 长连接不会被空闲断开，无需像 Nginx 一样配 `proxy_read_timeout`。
- `request_body max_size 50MB` 对应 `client_max_body_size 50m`。
- 若 Caddy（caddy 用户）读不了 `/home/lighthouse`，执行 `chmod o+x /home/lighthouse`。

## 九、验证清单

| 检查项 | 方法 |
| --- | --- |
| 后端存活 | `curl http://127.0.0.1:9000/api/auth/public-key` 返回 JSON |
| 主应用 | 打开 `https://largetree.online` 出现登录页（scenery.jpg 背景） |
| 登录 | root01 / shuwu（首次密码，建议尽快改） |
| 子应用加载 | 我的项目 → 摄像头监控 / 管理后端 正常渲染（F12 无 404） |
| SSE 实时 | A 浏览器提交申请，B 浏览器管理员铃铛 1s 内出现角标 |
| 视频上传/播放 | 上传一个视频并播放（`/uploads/` 可访问） |
| 分片上传 | 管理后端「上传视频」选 1 个 >10MB 的 MP4，任务行状态到「已完成」，列表新增一台离线摄像头（`uploads/.tmp/` 已清空） |
| 秒传 | 同一文件再次上传，Network 面板无 `/api/upload/chunk` 请求即秒传命中 |
| WS 状态通道 | F12 Network → WS 过滤 `upload/ws`，显示 101 Switching Protocols 且每 25s 有 ping |
| 知识库文档 | 我的智能体 → 树屋知识库，能看到「部署文档/项目说明/接口文档」及博客文章；执行一次「重建索引」 |
| 知识库问答 | 提问一个问题，SSE 流式出答案与引用；点击引用可跳转文档章节；问答记录列表可见 |
| 智慧园区 | 我的智能体 → 智慧园区，渲染 14 栋建筑，切换全景/俯视/街景、点击建筑显示详情卡；「进入建筑」可逐层逐间看房，自动导览与告警定位正常 |
| pm2 | `pm2 list` 状态 online，`pm2 logs shuwu-server` 无报错 |

## 十、常见问题

| 现象 | 原因 | 处理 |
| --- | --- | --- |
| 登录报 502 / `/api/*` 与 `/uploads/*` 全部 502，但静态页正常 | 后端进程未运行或启动即崩溃（上游 `127.0.0.1:9000` 无响应）。**新增智能体模块后最常见**：发布包不含 `node_modules`，若漏执行依赖安装，后端 require 新依赖（`mammoth`/`xlsx`/`pdf-parse`）直接崩溃 | 服务器执行 `bash /home/lighthouse/web/shuwu/deploy/diagnose.sh` 一键定位（自动识别 npm/pnpm）。**若线上 `node_modules` 是 npm 装的**，修复用 `cd /home/lighthouse/web/shuwu/server && npm install --omit=dev && pm2 restart shuwu-server --update-env`（不要用 `pnpm install`，仓库只有 `pnpm-lock.yaml`，混用会重建依赖树）；pnpm 装的才用 `pnpm install --prod --frozen-lockfile`。最后 `curl http://127.0.0.1:9000/api/auth/public-key` 确认 200 |
| `pnpm install` 报 `ERR_PNPM_IGNORED_BUILDS` | pnpm 12 起构建脚本默认被拦截为硬错误（本例会跳过 `@ffmpeg-installer/linux-x64` 的脚本）；在 npm 环境跑 pnpm 更会破坏已有依赖树。**该报错会让 install 失败退出，依赖停在不完整状态，后端随即起不来导致 502** | 线上是 npm 装的就**别用 pnpm**：`cd server && rm -rf node_modules && npm install --omit=dev && pm2 restart shuwu-server --update-env`。若确需在 pnpm 环境安装并保留 ffmpeg：执行 `pnpm approve-builds --all` 批准后重装，或 `pnpm install --prod --frozen-lockfile --config.strict-dep-builds=false`；但本项目 ffmpeg 缺失仅影响 H265 转码，不影响后端启动，关键是别让 install 半途失败 |
| 登录 401 / 公钥获取失败 | 反代的 `/api/` 未生效 | `curl` 服务器本机 9000 排查后端，再看 Nginx/Caddy 日志 |
| 子应用白屏 / F12 一堆 404 | 静态资源前缀与部署路径不一致 | 确认构建用 `npm run build`（而非 dev），Nginx alias 路径与 `/apps/*` 完全对应 |
| 铃铛不实时 | 反代缺 `proxy_buffering off`（Nginx）/ `flush_interval -1`（Caddy），SSE 被缓冲 | 补配置后 reload；症状是请求 pending 很久才一起返回 |
| 上传视频报 413 | `client_max_body_size` 小于文件大小 | 调大 Nginx `client_max_body_size` 或 Caddy `request_body max_size` |
| 数据库连接失败 | pm2 进程环境变量未带上 `DB_PASSWORD` | `pm2 env shuwu-server \| grep DB_PASSWORD`，没有则 `pm2 delete` 后带变量重启 |
| 上传目录找不到 | 后端未部署在规划目录或目录不可写 | 确认后端在 `/home/lighthouse/web/shuwu/server`，且 `/home/lighthouse/web/shuwu/uploads` 对 Node 进程可写 |

## 十一、运维：修改数据库密码

改库密码必须与后端配置**同时**切换，否则后端立刻 `Access denied` 全量报错。标准顺序：

### 1. 确认账号 host

MySQL 按 user + host 区分账号，`localhost` 与 `%` 是两条记录。

```bash
mysql -u root -p -e "SELECT user, host, plugin FROM mysql.user WHERE user='dashu';"
```

### 2. 修改密码

MySQL 8 用 `ALTER USER`；密码需满足 validate_password 策略，否则报 ERROR 1819。用交互方式输入，避免密码进 shell history。

```bash
mysql -u root -p -e "ALTER USER 'dashu'@'localhost' IDENTIFIED BY '新密码'; FLUSH PRIVILEGES;"
# 若第 1 步查到的是 'dashu'@'%',把 localhost 换成 %
```

### 3. 验证新凭据

```bash
mysql -u dashu -p -e "SELECT 1;" shuwu
```

### 4. 更新后端配置（二选一，不要两处都留旧值）

```bash
cd /home/lighthouse/web/shuwu/server
# 方式 A(推荐, 单一来源): 写 .env, 再整进程重建
vim .env          # 修改 DB_PASSWORD=新密码
pm2 delete shuwu-server && pm2 start src/app.js --name shuwu-server && pm2 save

# 方式 B: 用环境变量(注意 --update-env, 否则 pm2 沿用旧值)
DB_PASSWORD='新密码' pm2 restart shuwu-server --update-env
```

### 5. 验证后端并归档

```bash
pm2 logs shuwu-server --lines 20        # 应出现 服务已启动 / 初始用户就绪
curl -s http://127.0.0.1:9000/api/auth/public-key
```

注意事项：

- `loadEnv` 优先使用已存在的环境变量，因此 pm2 进程里若残留旧 `DB_PASSWORD`，只改 `.env` 不会生效——必须 `pm2 delete` 重建，或加 `--update-env`。
- 若有其他脚本（备份、监控）也用该账号，需同步更新。
- 回滚：重复第 2 步把密码改回旧值，并把 `.env` 或 pm2 变量改回旧值重启。
- 改完后同步更新 `deploy/DEPLOY.local.md` 中的记录。

## 十二、部署约定

- 真实凭据只放 `deploy/DEPLOY.local.md` 与服务端 `.env`，本文档与仓库只保留占位符。
- 前端产物只上传 `dist/`，不上传源码与 `node_modules`。
- 后端上传时排除 `node_modules`、`dist`、`.keys`、`uploads`，密钥在服务器本地生成。
- SSE 相关的反代缓冲配置（Nginx `proxy_buffering off` / Caddy `flush_interval -1`）不可省略，否则实时通知与问答流式输出失效。
- 修改路由接口后执行 `node src/scripts/seed-kb.js` 刷新知识库接口文档。

## 十三、生产发布 SOP（一条命令打包 → 上传 → 验证 → 回滚）

本章是把上面分散步骤串起来的**标准发布流程**。日常发版按此执行即可，不必逐章翻阅。

### 1. 发布前检查（开发机）

| 检查项 | 命令 / 动作 |
| --- | --- |
| 工作区干净 | `git status --short`（应为空；有未提交改动先提交） |
| 代码已拉取 | `git pull --ff-only`，确认与远端一致 |
| 敏感扫描 | `node .workbuddy/tmp/secret-scan.js`，确认 `leaks: []` |
| 配置就绪 | `main-app/.env`、`cameras-app/.env`、`server/.env` 均已填真实值（这些文件 git 忽略，不随包走） |
| 依赖已装 | 三个前端与 server 的 `node_modules` 均已安装 |

>  configs 不进包：发布包内只有 `.env.example` 模板；服务器上的 `.env`、`.keys` 保持原样，不会被覆盖。

### 2. 一键打包（开发机）

```bash
# 根目录执行: 自动构建三个前端 + 组装目录 + 打包 + 校验
pnpm run release
# 若三个 dist 已是最新, 可跳过构建只打包:
pnpm run package      # 等价于 bash deploy/package.sh
```

产物：`release/wzone-<时间戳>.tar.gz`（约 2MB）。脚本自动完成：

- 构建 `main-app` / `cameras-app` / `admin-app` 的生产包；
- 按服务器结构组装 `shuwu/web/{main,cameras,admin}`、`shuwu/server`、`shuwu/deploy`，并在根目录附 `README.md`；
- **自动排除** `node_modules`、`.env` 系列、`.keys`、`uploads`、`logs`、`dist`、`DEPLOY.local.md`；
- 校验归档：敏感文件零包含 + 9 个入口文件齐全，任一不满足即报错退出；
- 输出文件大小、文件数与 SHA256，便于核对传输完整性。

### 3. 上传归档到服务器

```bash
PKG=wzone-20261214-215008.tar.gz   # 换成实际文件名
scp release/$PKG root@largetree.online:/tmp/

# 上传后核对哈希(开发机与服务器输出应一致)
sha256sum release/$PKG
ssh root@largetree.online "sha256sum /tmp/$PKG"
```

### 4. 服务器部署

```bash
# 4.1 备份当前版本(回滚用, 保留最近 3 份)
cd /home/lighthouse/web
STAMP=$(date +%Y%m%d-%H%M%S)
tar -czf /tmp/shuwu-backup-$STAMP.tar.gz shuwu/web shuwu/server

# 4.2 解压新版本(归档根为 shuwu/, 直接覆盖静态与后端代码)
tar -xzf /tmp/$PKG -C /home/lighthouse/web/

# 4.3 后端依赖(仅首次或 package.json 变更时) —— 沿用该环境原先的包管理器
cd /home/lighthouse/web/shuwu/server
# pnpm 环境: pnpm install --prod --frozen-lockfile
# npm  环境: npm install --omit=dev   (线上 node_modules 若是 npm 装的, 用这条, 别混用 pnpm)

# 4.4 数据库变更(仅首次或新增表/字段时; 日常发版跳过)
mysql -u root -p < sql/init.sql          # 首次全量初始化
# 或单独补表, 见第六章第 3 节

# 4.5 重启后端(让新代码生效; 前端静态文件解压即生效, 无需重启代理)
pm2 restart shuwu-server --update-env

# 4.6 清理临时归档
rm -f /tmp/$PKG
```

> 注意：`.env` 与 `.keys` 在服务器本地，压缩包不会覆盖它们。若本次新增了配置项，需手动在服务器 `.env` 补上（参照 `server/.env.example`），再执行 `pm2 restart shuwu-server --update-env`。

### 4.7 「我的智能体」模块首次启用的额外步骤

「我的智能体」含**树屋知识库**（RAG 问答）与**智慧园区**（three.js 三维 + 高德 GIS）两个 tab。前端代码随主应用 dist 一起发布、**无需单独部署**；但首次启用需完成以下四项服务端准备，缺一项对应功能即不可用：

**① 数据库三张表 + 权限种子**（仅首次；非首次发版跳过）

`sql/init.sql` 已包含 `kb_document`、`kb_chunk`、`qa_message` 三表和 `kb / kbManage` 按钮权限（管理员 enabled=1、普通用户=0）。首次全量执行第 4.4 步 `mysql -u root -p < sql/init.sql` 即建好。已有库不想重置数据的，单独补表：

```bash
cd /home/lighthouse/web/shuwu/server
node src/scripts/init-db.js       # 幂等: 只补缺失表/权限种子, 不覆盖已有数据
```

**② LLM 配置（知识库问答必需）**

问答走 OpenAI 兼容接口，必须在服务器 `server/.env` 配 `LLM_API_KEY`（真实 Key 只放此处，不进包）：

```bash
cd /home/lighthouse/web/shuwu/server
vim .env
#   LLM_BASE_URL=https://api.deepseek.com   # 默认, 可改其他兼容端点
#   LLM_MODEL=deepseek-flash                # 默认模型
#   LLM_API_KEY=<真实Key>
chmod 600 .env
pm2 restart shuwu-server --update-env
```

未配置时问答接口返回「大模型未配置」，但知识库文档 CRUD、智慧园区均不受影响。

**③ 初始化知识库文档与索引（首次 + 每次修改路由后）**

```bash
cd /home/lighthouse/web/shuwu/server
node src/scripts/seed-kb.js
# 预期输出: [seed-kb] 文档 3 篇, 分块 371 个, 索引已重建
```

脚本按 `source` 唯一键幂等更新，生成三篇文档：`deploy/DEPLOY.md`（部署文档）、`README.md`（项目说明，随发布包放在 `/home/lighthouse/web/shuwu/README.md`）、以及由路由源码动态生成的接口文档（62 个接口含出入参示例）。**注意**：`seed-kb` 从项目根（即 `/home/lighthouse/web/shuwu`）读取前两个文件，发布包已包含；若手动部署漏传 `README.md`，该项目内容会为空。博客文章通过「同步博客」按钮或 `npm run sync-blog --prefix server` 另行导入。

**④ 高德 GIS Key（智慧园区底图，可选）**

三维园区不依赖网络和 Key，开箱即用；仅 GIS 底图面板需要高德 Web 端 JS API Key，且必须在**构建主应用时**注入 `VITE_AMAP_KEY`（运行期改 `.env` 无效，需重新构建）。未配置时面板降级为提示，不影响三维与室内漫游。生产环境在高德控制台配置 Referer 白名单 `largetree.online`。真 Key 不进包、不入库。

**⑤ SSE 反代缓冲配置（问答流式输出 + 通知必需）**

确认 `deploy/nginx.conf` 含 `proxy_buffering off; proxy_read_timeout 3600s;`，或 `deploy/Caddyfile` 含 `flush_interval -1`。缺失时问答答案会"攒着一次性返回"，实时通知角标延迟。配置变更后 reload 代理即可，无需重启后端。

### 5. 发布后验证

按顺序执行第九章验证清单，至少覆盖：

```bash
curl -s http://127.0.0.1:9000/api/auth/public-key | head -c 120   # 后端存活
pm2 list                                                         # shuwu-server online
pm2 logs shuwu-server --lines 30                                 # 无报错
```

浏览器侧（用无痕窗口排除缓存干扰）：

1. 打开 `https://largetree.online` 出现登录页，登录 `test01 / shuwu`（或 `root01`）；
2. 「我的项目」两个子应用正常渲染，F12 无 404；
3. 「我的智能体 → 树屋知识库」提问有流式答案，「智慧园区」三维场景正常；
4. 铃铛实时通知：A 提交申请，B 1 秒内出现角标（验证 SSE 未被缓冲）。

任一项失败 → 按第 6 节回滚。

### 6. 回滚

```bash
cd /home/lighthouse/web
# 用第 4.1 步的备份覆盖回来
tar -xzf /tmp/shuwu-backup-<时间戳>.tar.gz -C /home/lighthouse/web/
cd shuwu/server && pm2 restart shuwu-server --update-env
```

回滚后重复第 5 节验证。若数据库结构已变更，需同时执行对应的逆向 SQL（日常发版不涉及结构变更，通常只需回滚代码）。

### 7. 发布节奏建议

- **日常发版**：走第 2~5 步，全程约 5 分钟；避开访问高峰。
- **含数据库结构变更**：先在测试库验证 init.sql，发布窗口内执行第 4.4 步，并提前备份数据库（`mysqldump -u root -p shuwu > /tmp/shuwu-db-$STAMP.sql`）。
- **密钥轮换**：RSA 密钥与 token 密钥服务器本地生成，删除 `server/.keys/` 后重启即自动重建，但会使所有旧 token 失效，需通知用户重新登录。
