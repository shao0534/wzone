# 树屋项目打包部署指南

单域名同源部署:主应用 + 两个 qiankun 子应用 + Node 后端,全部收在一个 Nginx/Caddy 入口下。  
同源的好处:登录 token 直接共享(localStorage)、SSE/接口零跨域、无 CORS 配置负担。

> 本文档位于 `deploy/DEPLOY.md`。真实凭据(数据库密码等)不写入本文件,保存在同目录的  
> `deploy/DEPLOY.local.md`(已加入 .gitignore,只在本机保存)。

## 零、本环境实际参数速查

| 项目      | 值                                                     |
| ------- | ----------------------------------------------------- |
| 远程域名    | `largetree.online`                                    |
| 前端根目录   | `/home/lighthouse/web/shuwu/web`                      |
| 后端目录    | `/home/lighthouse/web/shuwu/server`                   |
| 上传目录    | `/home/lighthouse/web/shuwu/uploads`(后端自动创建)          |
| 数据库库名   | `shuwu`                                               |
| 数据库用户   | `dashu`                                               |
| 数据库密码   | 见 `deploy/DEPLOY.local.md`(本文档只使用 `<DB_PASSWORD>` 占位) |
| 后端端口    | 9000                                                  |
| pm2 进程名 | `shuwu-server`                                        |

## 一、整体架构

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

## 二、本地打包(开发机上执行)

```bash
# 主应用
cd main-app && npm ci && npm run build        # 产物: main-app/dist/

# 摄像头监控子应用
cd cameras-app && npm ci && npm run build     # 产物: cameras-app/dist/

# 管理后端子应用
cd admin-app && npm ci && npm run build       # 产物: admin-app/dist/
```

构建要点(已配置好,无需额外操作):

- 生产环境自动读取 `.env.production`:API 走相对路径 `/api`,子应用入口为 `/apps/cameras/`、`/apps/admin/`
- cameras 资源前缀 `/apps/cameras/`、admin 资源前缀 `/apps/admin/`(webpack 通过 `--mode production` 判定)
- 高德地图 Key 在 `cameras-app/.env`(git 忽略),构建时自动注入

## 三、服务器准备

- 系统:任意 Linux(示例用 Ubuntu/Debian 路径)
- Node.js ≥ 20(`node -v` 确认)
- MySQL 8.x
- Nginx 或 Caddy(二选一,配置分别在 `deploy/nginx.conf` 与 `deploy/Caddyfile`)
- npm 包 `@ffmpeg-installer/ffmpeg` 会自动带 ffmpeg 二进制,无需单独安装

目录规划:

```
/home/lighthouse/web/shuwu/
├── web/
│   ├── main/       # 主应用 dist
│   ├── cameras/    # 摄像头监控 dist
│   └── admin/      # 管理后端 dist
├── server/         # 后端代码(.env 在此目录)
└── uploads/        # 上传的视频/图片(后端启动时自动创建)
```

`uploads/` 位置说明:后端 `src/app.js` 使用 `path.join(__dirname, '../../uploads')`,  
从 `/home/lighthouse/web/shuwu/server/src` 上溯两级正好是 `/home/lighthouse/web/shuwu/uploads`,  
因此**无需修改代码**,只要后端部署在规划的 server 目录即可。

## 四、部署后端

```bash
# 1. 上传代码(仓库中 DB 密码已脱敏为 xxxxxxx,真实值见 deploy/DEPLOY.local.md)
mkdir -p /home/lighthouse/web/shuwu/server
rsync -av --exclude node_modules --exclude dist --exclude .keys --exclude uploads \
  server/ root@largetree.online:/home/lighthouse/web/shuwu/server/

# 2. 安装依赖(pnpm 锁文件;若无 pnpm 可用 npm install --omit=dev)
cd /home/lighthouse/web/shuwu/server
pnpm install --prod --frozen-lockfile

# 3. 初始化数据库(仅首次)
mysql -u root -p < sql/init.sql

# 3b. 已部署过的环境升级: 只需补建分片上传表(不重置已有数据)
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

# 4. 编辑 .env,填入本环境数据库账号(真实密码见 deploy/DEPLOY.local.md)
cp .env.example .env
vim .env
#   DB_HOST=127.0.0.1
#   DB_PORT=3306
#   DB_USER=dashu
#   DB_PASSWORD=<DB_PASSWORD>
#   DB_NAME=shuwu
chmod 600 .env

# 5. 启动(初始用户 root01/test01 在启动时自动创建,初始密码 shuwu,登录后请修改)
npm i -g pm2
pm2 start src/app.js --name shuwu-server
pm2 save && pm2 startup    # 开机自启
```

说明:

- RSA 密钥对(`server/.keys/`)与 token 签名密钥**首次启动自动生成**,无需从本地拷贝(服务器本地生成更安全)
- `uploads/` 目录自动创建在 `/home/lighthouse/web/shuwu/uploads`,存放上传的视频/图片;分片暂存在其下 `.tmp/` 子目录(合并后自动清理)
- 摄像头状态模拟、视频转码预热等服务启动后自动运行
- **WebSocket 状态通道**: 分片上传的状态推送走 `/api/upload/ws`,Caddy 的 `reverse_proxy` 原生支持 Upgrade,无需额外配置;Nginx 需确认含 `proxy_http_version 1.1` 与 `Upgrade/Connection` 头(当前 nginx.conf 已含)
- **大文件批量上传**: 管理后台「上传视频」支持多文件分片上传(默认 5MB/片,弱网 2MB)、秒传、断点续传、离线恢复(IndexedDB)、暂停/取消;选择文件后立即上传,名称前缀与地址为必填,点击「确定」调用批量创建接口一次性生成离线摄像头,成功关闭弹窗、失败弹窗提示;任务行右侧 `×` 可取消上传中的任务,也可移除已上传完成的视频(不创建摄像头、不删除共享视频文件);全量 SHA-256 在 Web Worker 后台计算,不阻塞 UI;权限仍受 `admin.uploadVideo` 控制
- **秒传死链防护**: `/upload/check`、`/upload/finalize` 秒传前校验物理文件是否存在,视频文件被手动删除后不再命中死链(会话自动标记失败,重新上传即可);播放接口 `/api/camera/:id/video-url` 同样校验文件,缺失时返回明确错误而非静默加载失败。注意:删除 `uploads/videos/` 下视频会导致所有引用它的摄像头无法播放,需一并处理数据库记录或重新上传
- **删除摄像头联动清理视频**: 后台删除摄像头时,服务端先统计该视频是否仍被其它摄像头引用——仍有引用则只删摄像头记录、保留视频;无引用则同时删除物理视频文件,并将指向它的上传会话标记失败(避免秒传死链)。预置的 `sim/`、`cache/` 示例视频不参与自动删除;外部 URL 视频不处理
- **播放视频**: 管理后台摄像头列表新增「播放视频」按钮,点击后经 `admin.playVideo` 权限校验获取地址并播放;角色菜单中可分别配置管理员/普通用户,申请页也可提交该权限申请
- **我的智能体 / 树屋知识库**: 顶部菜单新增「我的智能体」,内含「树屋知识库」(本次实现)与「智慧园区」(后续开发占位,白模→精模→数字孪生,WebGIS+三维)。知识库新增 `kb_document`/`kb_chunk`/`qa_message` 三表与 `kb.kbManage` 按钮权限(管理员默认开启、普通用户默认禁用);执行 `node src/scripts/init-db.js` 或 `node src/scripts/seed-kb.js` 会幂等导入 `deploy/DEPLOY.md`、`README.md` 及由路由源码生成的「接口文档」并重建索引;接口文档覆盖全部 62 个接口,每个接口含出入参表、权限要求与 curl 请求/JSON 响应示例(登录、问答、文件导入等关键接口有详细示例),新增或修改路由后重新执行 seed-kb 即可刷新。文档支持新建/导入文件/编辑/删除/按角色可见:导入接口 `/api/kb/import` 支持 `.docx`/`.xlsx`/`.xls`/`.pdf`/`.md`/`.txt`,服务端解析为 Markdown 后入库并重建分块索引,原文件保存在 `uploads/kb/`(单文件上限 20MB;暂不支持老式 `.doc` 与扫描版 PDF,后者需先 OCR)。「我的博客」可自动/手动同步到知识库:博客新增/修改/删除会联动 `blog://<id>` 幂等文档,也可点「同步博客」或执行 `npm run sync-blog --prefix server` 全量同步并清理已删除博客的残留文档。`/api/kb/ask` 以 SSE 流式返回答案与引用,检索阶段即按角色过滤文档;大模型请求失败会重试 3 次并给出可读错误。聊天区保留最近 5 轮对话(切换文档视图不丢失,刷新后由 localStorage 恢复);新增 `/api/kb/history` 与 `/api/kb/history/:id`,前端「问答记录」可列表查看历史并弹窗展示答案/引用,普通用户仅看自己的记录,管理员可勾选查看全部用户。章节标题中的 HTML 锚点与 Markdown 转义会在索引重建时统一清理。LLM 走 OpenAI 兼容接口,在 `server/.env` 配置 `LLM_BASE_URL`、`LLM_MODEL`、`LLM_API_KEY`(真实 Key 只放本地忽略文件,源码与示例仅占位),默认 `https://api.deepseek.com` + `deepseek-flash`;问答 SSE 同样需要反代关闭缓冲(Caddy `flush_interval -1`、Nginx `proxy_buffering off`,当前配置已满足)

本地开发时(Windows 上设置 DB_PASSWORD 环境变量麻烦):把 `server/.env.example` 复制为 `server/.env`,  
填入本机真实 `DB_PASSWORD`(该文件已 gitignore,绝不提交),然后照常 `npm run dev`。  
服务端启动时会自动加载 `.env`;若已存在环境变量(如 pm2 传入的),则以环境变量为准。

## 五、部署前端静态文件

```bash
# 本机执行:上传三个 dist 到服务器 web 子目录
rsync -av main-app/dist/     user@largetree.online:/home/lighthouse/web/shuwu/web/main/
rsync -av cameras-app/dist/  user@largetree.online:/home/lighthouse/web/shuwu/web/cameras/
rsync -av admin-app/dist/    user@largetree.online:/home/lighthouse/web/shuwu/web/admin/
```

## 六、反向代理配置(Nginx 或 Caddy 二选一)

完整配置见 `deploy/nginx.conf` 与 `deploy/Caddyfile`,均已按本环境的域名和目录填好。

### 方式 A: Nginx

```bash
sudo cp deploy/nginx.conf /etc/nginx/sites-available/wzone
sudo ln -sf /etc/nginx/sites-available/wzone /etc/nginx/sites-enabled/wzone
sudo nginx -t && sudo systemctl reload nginx
```

配置要点(与 deploy/nginx.conf 一致):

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

HTTPS(推荐):

```bash
sudo apt install certbot python3-certbot-nginx
sudo certbot --nginx -d largetree.online
```

### 方式 B: Caddy

```bash
sudo cp deploy/Caddyfile /etc/caddy/Caddyfile
sudo caddy fmt --overwrite /etc/caddy/Caddyfile
sudo systemctl reload caddy
```

要点(与 Nginx 等价):

- 站点地址已填 `largetree.online`,Caddy 自动申请续期 HTTPS 证书(80/443 需可访问)
- `flush_interval -1` 对应 Nginx 的 `proxy_buffering off`,SSE 必配,否则实时通知不推
- Caddy 反代默认无读超时,SSE 长连接不会被空闲断开,无需像 Nginx 一样配 `proxy_read_timeout`
- `request_body max_size 50MB` 对应 `client_max_body_size 50m`
- 若 Caddy(caddy 用户)读不了 /home/lighthouse,执行 `chmod o+x /home/lighthouse`

## 七、验证清单

| 检查项     | 方法                                                       |
| ------- | -------------------------------------------------------- |
| 后端存活    | `curl http://127.0.0.1:9000/api/auth/public-key` 返回 JSON |
| 主应用     | 打开 `https://largetree.online` 出现登录页(scenery.jpg 背景)      |
| 登录      | root01 / shuwu(首次密码,建议尽快改)                               |
| 子应用加载   | 我的项目 → 摄像头监控 / 管理后端 正常渲染(F12 无 404)                      |
| SSE 实时  | A 浏览器提交申请,B 浏览器管理员铃铛 1s 内出现角标                            |
| 视频上传/播放 | 上传一个视频并播放(`/uploads/` 可访问)                               |
| 分片上传    | 管理后端「上传视频」选 1 个 >10MB 的 MP4,任务行状态到「已完成」,列表新增一台离线摄像头(检查 `uploads/.tmp/` 已清空) |
| 秒传      | 同一文件再次上传,Network 面板无 `/api/upload/chunk` 请求即秒传命中        |
| WS 状态通道  | F12 Network → WS 过滤 `upload/ws`,显示 101 Switching Protocols 且每 25s 有 ping |
| pm2     | `pm2 list` 状态 online,`pm2 logs shuwu-server` 无报错         |

## 八、常见问题

- **登录 401/公钥获取失败** → 反代的 `/api/` 未生效,`curl` 服务器本机 9000 排查后端,再看 Nginx/Caddy 日志
- **子应用白屏/F12 一堆 404** → 静态资源前缀与部署路径不一致:确认构建时是 `npm run build`(而非 dev),Nginx alias 路径与 `/apps/*` 完全对应
- **铃铛不实时** → 反代缺 `proxy_buffering off`(Nginx)/ `flush_interval -1`(Caddy),SSE 被缓冲;还会看到请求 pending 很久才一起返回
- **上传视频报 413** → `client_max_body_size` 小于文件大小  
  |  |  |  
  | --- | --- |
- **数据库连接失败** → `pm2 env shuwu-server | grep DB_PASSWORD`,环境变量没带上就 `pm2 delete` 后带变量重启
- **上传目录找不到** → 确认后端部署在 `/home/lighthouse/web/shuwu/server`,且 `/home/lighthouse/web/shuwu/uploads` 对 Node 进程可写

## 九、修改数据库密码(运维)

改库密码必须与后端配置**同时**切换,否则后端立刻 `Access denied` 全量报错。标准顺序:

```bash
# 1. 先确认账号的 host 部分(MySQL 按 user+host 区分账号, localhost 与 % 是两条记录)
mysql -u root -p -e "SELECT user, host, plugin FROM mysql.user WHERE user='dashu';"

# 2. 改密码(MySQL 8 用 ALTER USER; 密码需满足 validate_password 策略, 否则报 ERROR 1819)
#    用交互方式输入, 避免密码进 shell history
mysql -u root -p -e "ALTER USER 'dashu'@'localhost' IDENTIFIED BY '新密码'; FLUSH PRIVILEGES;"
#    若第 1 步查到的是 'dashu'@'%',把 localhost 换成 %

# 3. 立即验证新凭据
mysql -u dashu -p -e "SELECT 1;" shuwu
```

```bash
# 4. 更新后端配置(二选一, 不要两处都留旧值)
cd /home/lighthouse/web/shuwu/server
#    方式 A(推荐, 单一来源): 写 .env, 再整进程重建
vim .env          # 修改 DB_PASSWORD=新密码
pm2 delete shuwu-server && pm2 start src/app.js --name shuwu-server && pm2 save

#    方式 B: 用环境变量(注意 --update-env, 否则 pm2 沿用旧值)
DB_PASSWORD='新密码' pm2 restart shuwu-server --update-env

# 5. 验证后端
pm2 logs shuwu-server --lines 20        # 应出现 服务已启动 / 初始用户就绪
curl -s http://127.0.0.1:9000/api/auth/public-key
```

注意:

- `loadEnv` 优先使用已存在的环境变量,因此 pm2 进程里若残留旧 `DB_PASSWORD`,只改 `.env` 不会生效 —— 必须 `pm2 delete` 重建,或加 `--update-env`
- 若有其他脚本(备份、监控)也用该账号,需同步更新
- 回滚:重复第 2 步把密码改回旧值,并把 `.env` 或 pm2 变量改回旧值重启
- 改完后同步更新 `deploy/DEPLOY.local.md` 中的记录
