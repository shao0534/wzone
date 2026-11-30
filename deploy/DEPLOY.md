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
pnpm install --prod --frozen-lockfile   # pnpm 锁文件; 若无 pnpm 可用 npm install --omit=dev
```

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
