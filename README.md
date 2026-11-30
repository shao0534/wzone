# 树屋网站 (wzone)

基于 **Qiankun 微前端**整合的个人门户网站，包含四个主菜单：**我的博客**、**我的项目**、**我的工具**、**我的智能体**（树屋知识库 + 智慧园区）。

## 一、总体架构

```
┌───────────────────────────────────────────────────────────────────┐
│                        主应用 (main-app)                            │
│   Vite + React19 + React Router v7 + TanStack Query + Zustand      │
│   + TS + Less + three.js + marked                                   │
│                                                                     │
│   ┌─────────┐  ┌──────────────┐  ┌─────────┐  ┌──────────────┐   │
│   │ 我的博客 │  │   我的项目     │  │ 我的工具 │  │  我的智能体   │   │
│   └─────────┘  └──────┬───────┘  └─────────┘  └──────┬───────┘   │
│                       │ Qiankun (loadMicroApp)          │           │
│            ┌──────────┼──────────────┬──────────┐  ┌───┴────┐      │
│            ▼          ▼              ▼          │  ▼        ▼      │
│      ┌──────────┐ ┌──────────┐ ┌───────────┐   │ ┌──────┐ ┌─────┐ │
│      │ 摄像头监控 │ │ 管理后端  │ │  角色菜单  │   │ │树屋知识库│ │智慧园区│ │
│      │ (cameras) │ │ (admin)  │ │  (React)  │◄──┘ │ RAG问答 │ │三维白模│ │
│      └──────────┘ └──────────┘ └───────────┘     └──────┘ └─────┘ │
└──────────────────────────────┬──────────────────────────────────────┘
                               │ HTTP (REST / SSE / WebSocket)
                        ┌──────▼──────┐
                        │ 后端 server  │
                        │ Node + MySQL │
                        └──────┬──────┘
                               │ OpenAI 兼容接口
                        ┌──────▼──────┐
                        │ 大模型服务   │
                        │ (DeepSeek)  │
                        └─────────────┘
```

### 各子项目技术栈

| 项目                | 技术栈                                                                     | 说明                      |
| ----------------- | ----------------------------------------------------------------------- | ----------------------- |
| 主应用 main-app      | Vite + React19 + React Router v7 + TanStack Query + Zustand + TS + Less + three.js | 四个主菜单 + 角色菜单 + 微应用容器 + 知识库/园区 |
| 摄像头监控 cameras-app | Vite + Vue3 + VueRouter + Pinia + TS + Less + Element Plus              | 万级摄像头列表 + 高德地图打点 + 视频播放 |
| 管理后端 admin-app    | webpack + Vue2 + VueRouter + Vuex + JS + Less + Element UI              | 摄像头增删改查、链接视频、大视频分片上传      |
| 后端 server          | Node.js + Express + MySQL8 + WebSocket + SSE                             | REST API、分片上传、RAG 检索、LLM 流式问答 |

## 二、目录结构

```
wzone/
├── package.json              # 根脚本(一键启动各服务)
├── server/                   # 后端服务
│   ├── sql/init.sql          # 建库建表 + 基础数据
│   └── src/
│       ├── app.js            # 入口
│       ├── config/           # db.js / loadEnv.js / upload.js
│       ├── utils/response.js # 统一响应
│       ├── scripts/          # init-db / seed-kb / sync-blog / 造数据脚本
│       ├── routes/           # blog/tool/camera/role/application/upload/kb/notification
│       └── services/         # kbIndex/kbSeed/kbImport/kbSync/llm/uploadSocket/roleSeed
├── main-app/                 # React 主应用
│   └── src/pages/Agent/      # 我的智能体: TreehouseKB(知识库) + Park(智慧园区)
├── cameras-app/              # Vue3 摄像头监控
└── admin-app/                # Vue2 管理后端
    └── src/utils/            # hashWorker / idb / uploadQueue(分片上传)
```

## 三、数据模型 (Node + MySQL)

| 表                | 字段                                                                                                           |
| ---------------- | ------------------------------------------------------------------------------------------------------------ |
| blog 我的博客        | title, context, dateTime, id                                                                                 |
| tool 我的工具        | name, description, link, id, mdcode(安装使用说明)                                                                  |
| camera 摄像头       | cameraName, id, videoUrl, imgUrl, address, addressNum, longitude, latitude, state(在线/离线), startTime, endTime |
| role_button 角色按钮 | id, app, buttonKey, label, enabled                                                                           |
| application 申请   | id, app, buttonKey, buttonLabel, requestAction, reason, status, createdAt                                    |
| sys_user 系统用户  | id, name, pwd(scrypt 加盐哈希), role(0 普通 / 1 管理员), createdAt                                            |
| upload_session 分片上传 | id, owner, fingerprint, fullHash, fileName, fileSize, chunkSize, totalChunks, uploadedChunks(JSON), status, paused, finalPath, cameraId |
| kb_document 知识库文档 | id, title, category, source(唯一), content_md, source_path, visible_role, version, createdAt, updatedAt       |
| kb_chunk 知识库分块 | id, document_id, title, section_path, chunk_index, content, token_count                                     |
| qa_message 问答记录 | id, user_id, question, answer, citations(JSON), createdAt                                                   |

## 四、快速开始

### 1. 初始化数据库

数据库名为 **shuwu**（`utf8mb4`）。初始化脚本会建库、建表并写入两个初始用户。

```bash
# 方式一: 直接执行 SQL(需要建库权限)
mysql -u root -p < server/sql/init.sql

# 方式二: 使用脚本(应用账号需已具备 shuwu 库权限; 全新环境建议先用方式一建库)
cd server && pnpm install && npm run init-db
```

> 从旧库 `wzone` 迁移时，需要 MySQL 管理员账号先执行：
> `CREATE DATABASE shuwu DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`
> `GRANT ALL PRIVILEGES ON shuwu.* TO 'dashu'@'localhost';`
> 再按库逐表 `CREATE TABLE shuwu.<t> LIKE wzone.<t>` + `INSERT INTO shuwu.<t> SELECT * FROM wzone.<t>`。

### 2. 启动后端

```bash
cd server
pnpm install
# 可选: 配置环境变量(默认 127.0.0.1:3306, 库名 shuwu)
cp .env.example .env
npm run dev            # 端口 9000

# 知识库: 初始化内置文档并重建索引(幂等, 可重复执行)
npm run seed-kb        # 导入 DEPLOY.md / README.md / 接口文档, 重建分块
npm run sync-blog      # 把博客文章同步到知识库(幂等)

# 可选: 造数据
npm run seed-cameras   # 10000 条北京摄像头
npm run seed-adjacent  # 同坐标多摄像头(相邻点位)
npm run gen-samples    # 生成模拟视频流样本(H264 / H265)
npm run seed-h265      # 造名称含 H265 的摄像头 + 补全视频源
```

**知识库 LLM 配置**（`server/.env`，真实 Key 只放本地忽略文件）：`LLM_BASE_URL`（默认 `https://api.deepseek.com`）、`LLM_MODEL`（默认 `deepseek-flash`）、`LLM_API_KEY`。问答走 OpenAI 兼容的 SSE 流式接口。

### 3. 启动主应用

```bash
cd main-app
pnpm install
cp .env.example .env   # 配置 VITE_API_BASE / 微应用入口 / VITE_AMAP_KEY
npm run dev            # 端口 8000
```

`VITE_AMAP_KEY` 用于「智慧园区」GIS 底图（高德开放平台申请的 Web 端 JS API Key），不配置时三维园区与室内漫游照常运行，GIS 面板降级为提示。

### 4. 启动两个子应用

```bash
# 摄像头监控(Vue3)
cd cameras-app
pnpm install
cp .env.example .env   # 填入高德地图 VITE_AMAP_KEY
npm run dev            # 端口 8001

# 管理后端(Vue2)
cd admin-app
pnpm install
npm run dev            # 端口 8002
```

### 5. 登录

浏览器访问 <http://localhost:8000>，未登录会自动跳转 `/login`。登录页使用 `public/scenery.jpg` 全屏背景 + 右侧浮窗。初始账号：

| 用户名 | 密码 | 角色 |
| --- | --- | --- |
| test01 | shuwu | 普通用户 (role=0) |
| root01 | shuwu | 管理员 (role=1) |

**凭据加密**：登录页先取 `GET /api/auth/public-key` 下发的 RSA-2048 公钥，用浏览器原生 WebCrypto 以 `RSA-OAEP(SHA-256)` 将用户名和密码整体加密，**请求体中只有密文**；后端私钥解密后校验，密码在库中以 `scrypt` 加盐哈希存储，不存明文。密钥对与 token 签名密钥自动生成在 `server/.keys/`（已被 `.gitignore` 忽略，切勿提交）。登录态是 HMAC-SHA256 签名的无状态 token，有效期 8 小时，前端存 localStorage，刷新时经 `/auth/me` 复核；同一 IP 连续 5 次失败锁定 60 秒。

> 前端只在主应用做路由守卫；摄像头、管理等既有业务接口保持开放，避免未携带 token 的子应用请求被拦截。

> **端口约定**: 主应用 8000 / 摄像头 8001 / 管理后端 8002 / 后端 9000。

## 五、Qiankun 整合要点

1. **加载方式**：主应用通过 `loadMicroApp` 按需加载子应用，入口在 `main-app/src/micro/qiankun.ts` 配置。两个子应用采用**串行加载**——cameras 先挂载完成，admin 再加载（`Projects/index.tsx` 用 `camerasMounted` 状态控制）。原因：`import-html-entry` 执行脚本时会把全局 `window.proxy` 覆盖为当前子应用的沙箱代理，若并发加载，admin 会覆盖 cameras 的 `window.proxy`，导致 cameras 的 `vite-plugin-qiankun` 生命周期桥接失效（报 single-spa code 31 生命周期超时）。
2. **样式隔离**：子应用开启 `experimentalStyleIsolation`(Scoped CSS 前缀隔离)，为各子应用样式自动加 `div[data-qiankun="应用名"]` 前缀，隔离 Element UI 与 Element Plus 同名 `.el-*` 样式冲突。不使用 `strictStyleIsolation`(Shadow DOM)——它会导致 `container.querySelector('#app')` 穿透不到 shadow root 返回 null，且 Element Plus/UI 的弹层(teleport 到 body)会被 Shadow DOM 吞掉丢失样式；子应用内的弹窗同时设置为**内联渲染**(`teleported: false` / 不挂 body)作为双保险。
3. **开发/生产说明**：开发阶段建议各子应用在自身端口(8001/8002)独立运行调试；`vite-plugin-qiankun` 的 `useDevMode` 支持 Vite 子应用独立运行。生产环境将子应用 `build` 产物托管后，把 `main-app/.env` 中的 `VITE_CAMERAS_ENTRY` / `VITE_ADMIN_ENTRY` 指向对应地址即可完整整合。Vue2(webpack)子应用通过 `output.library`(UMD) 导出生命周期，可直接在开发环境被主应用加载。
4. **通信管理**：主应用通过 `initGlobalState` 创建全局状态，将 `actions` 以 props 注入子应用；子应用通过 `actions.onGlobalStateChange` 监听广播并缓存到本地副本读取（qiankun 的 actions 只有 `onGlobalStateChange`/`setGlobalState`，**无 `getGlobalState`**）。
5. **路由隔离**：子应用在微应用环境下使用**内存路由**（Vue3 用 `createMemoryHistory`、Vue2 用 `abstract` 模式），不操作 URL。避免两个常驻挂载的子应用共用 `window.location.hash` 互相覆盖（如 admin 的 `/camera` 重定向会把 cameras 的 hash 改成 `#/camera`，导致其路由不匹配、列表空白）。

### 按钮权限流转(角色菜单)

```
角色菜单(主应用) ──更新按钮状态──► 后端 role_button ──广播──► 子应用(实时禁用/启用按钮)
        ▲                                                       │
        └──────── 审核通过后同步 ─── 申请 application ◄── 提交申请 ┘
```

## 六、API 清单 (前缀 /api)

| 方法                  | 路径                    | 说明                                   |
| ------------------- | --------------------- | ------------------------------------ |
| GET                 | /auth/public-key      | 获取 RSA 公钥(PEM/SPKI)                 |
| POST                | /auth/login           | 登录, 请求体 `{ cipher }` 为 RSA 密文         |
| GET                 | /auth/me              | 校验 Bearer token 并返回当前用户               |
| POST                | /auth/logout          | 退出(前端清除本地 token)                     |
| GET                 | /blog                 | 博客列表                                 |
| GET/POST/PUT/DELETE | /blog/:id             | 博客详情/新增/修改/删除                        |
| GET                 | /tool                 | 工具列表                                 |
| GET/POST/PUT/DELETE | /tool/:id             | 工具详情/新增/修改/删除                        |
| GET                 | /camera               | 摄像头分页查询(page/pageSize/keyword/state) |
| GET                 | /camera/all/positions | 全部坐标 + 数据版本号(地图打点, 首次全量)             |
| GET                 | /camera/changes       | 增量变更查询(`?since=版本号`), 返回变化摄像头的完整快照 |
| POST                | /camera/state/flip    | 手动触发随机切换 N 台状态(定时任务同款逻辑)             |
| GET                 | /camera/sync/status   | 同步中心运行状态(版本号/日志量/定时任务)               |
| GET/POST/PUT/DELETE | /camera/:id           | 摄像头详情/新增/修改/删除                       |
| GET                 | /camera/:id/video-url | 获取播放地址(校验 `admin.playVideo` 权限与文件存在性)    |
| POST                | /camera/link          | 链接摄像头生成视频                            |
| POST                | /camera/upload        | 上传大视频生成离线摄像头                         |
| POST                | /upload/check         | 秒传检测(指纹/文件存在性校验)                       |
| POST                | /upload/chunk         | 上传单个分片                                  |
| POST                | /upload/merge         | 合并分片                                     |
| POST                | /upload/finalize      | 完成上传(落库/生成视频)                          |
| POST                | /upload/batch-create  | 批量创建离线摄像头                              |
| POST                | /upload/cancel        | 取消上传任务                                  |
| POST                | /upload/pause         | 暂停/恢复上传                                 |
| GET                 | /upload/status/:id    | 查询上传任务状态                                |
| POST                | /upload/hash          | 提交文件哈希                                  |
| GET                 | /notification/stream  | 实时通知 SSE(申请/审核/权限变更)                    |
| GET                 | /stream/clock         | 服务端时钟(实时流同步基准)                       |
| GET                 | /stream/stats         | 流服务状态(时间轴/转码队列/样本数)                  |
| POST                | /stream/probe         | 批量网络测试(≤64): 可达性/延迟/编码              |
| GET                 | /stream/:id/probe     | 单路网络测试                               |
| GET                 | /stream/:id/play      | 单路取流(内部强制先做网络测试, 不通返回 412)          |
| POST                | /stream/batch         | 批量取流(≤64): 一次往返拿回全部播放描述              |
| GET                 | /stream/:id/position  | 实时流当前位置(播放中校正漂移用)                    |
| GET                 | /stream/:id/media     | 媒体数据, 支持 Range(206); H265 可自动返回转码后的 H264 |
| GET                 | /role                 | 按钮状态列表                               |
| PUT                 | /role/:id             | 更新按钮状态                               |
| GET                 | /application          | 申请列表                                 |
| POST                | /application          | 提交申请                                 |
| PUT                 | /application/:id      | 审核申请(通过/拒绝)                          |
| GET                 | /kb/documents         | 知识库文档列表(按角色可见过滤)                   |
| GET                 | /kb/documents/:id     | 文档详情                                 |
| POST/PUT/DELETE     | /kb/documents(/:id)   | 新建/修改/删除文档(需 `kb.kbManage`)         |
| POST                | /kb/import            | 导入文件(.docx/.xlsx/.xls/.pdf/.md/.txt)  |
| POST                | /kb/reindex           | 重建分块索引                               |
| POST                | /kb/sync-blog         | 同步博客文章到知识库                           |
| POST                | /kb/ask               | RAG 智能问答(SSE 流式答案与引用)                |
| GET                 | /kb/history           | 问答记录列表                               |
| GET                 | /kb/history/:id       | 问答记录详情                               |

统一响应格式：`{ code: 0, message, data }`，`code === 0` 表示成功。问答 SSE 与通知 SSE 为流式响应（非统一格式）。

### 摄像头数据的增量同步(30s 轮询 + 跨应用即时推送)

```
后端定时任务(每 30s)                       前端(每 30s)
随机挑 100 台 UPDATE state = 1 - state  ──►  GET /camera/changes?since=本地版本号
        │                                          │  只返回变化的摄像头快照(约 100 条)
        ├─ version +1(数据版本号)                  ▼
        ├─ changeLog 追加(上限 2 万条,          Web Worker: 只改这些 id, 重算受影响点位
        │   每条是点位最小字段快照)                 → 返回"真正变化"的摄像头 + 点位
        └─ 增删摄像头时 structure +1                ▼
                                          Store 按 id 原地替换(其余对象引用不变)
                                                   ▼
                                          列表(虚拟滚动) + 地图(仅重建变化点位的标记)
```

- **变更日志记的是完整字段快照**(`id/cameraName/longitude/latitude/state/type/address`)，不只 `state`：
  管理后台除了改状态，还会改名称、地址、类别、经纬度，只下发 `{id,state}` 会让这些修改永远同步不到监控端。
- **管理后台的任何改动都会推进版本号**：`PUT /camera/:id`、`/link`、`/:id/video`、`PATCH /:id/state` 在落库后统一
  走 `notifyCameras(ids)` 回查最新快照写日志；新增/删除则 `structure +1`，前端发现结构变化自动全量重建。
- **三条即时通道，不必死等 30s**：
  1. 管理后台保存/删除成功后通过 qiankun 全局状态广播 `cameraMutatedAt`，监控子应用（即使当前不可见）立即增量同步；
  2. 切回「摄像头监控」标签时先做一次增量对齐（版本/结构不符会自动降级为全量），而不是无脑重拉 1 万条；
  3. 监控窗口重新获得焦点/回到前台时补一次增量（覆盖"管理后台开在另一个浏览器窗口"的场景）。
- **列表和地图不是每 30s 全量刷新**：两者共用同一份 `positions`(10363 条)，只有首次、结构变化、版本失效时才全量拉取。
- **版本失效自动兜底**：服务重启(`since > version`)、变更日志被裁剪、增删摄像头(structure 变化)、Worker 已休眠，都会触发一次全量重建。
- **清洗全部在 Web Worker 中完成**：字段归一/脏数据剔除/重复 id 去重/坐标精度对齐/同坐标点位聚合/在线统计，主线程只做渲染；
  增量时 Worker 内部逐字段对比（含坐标迁移：摄像头换位置时从旧点位摘除、挂到新点位，旧点位空了返回 `removedSites`），没变化直接丢弃。
- **内存防控**：`AbortController` 中止在途请求、`clearInterval` 停轮询、解绑窗口焦点监听、`worker.terminate()` 销毁 Worker + 撤销 Blob URL；停止轮询(切菜单/关自动刷新)后空闲 30s 自动销毁，下次任务重新初始化并全量播种。

> 关于 qiankun 全局通信：`initGlobalState` 返回的 actions 实例在内部以「实例 id」为键存监听（`deps[id] = callback`），
> 同一实例上重复注册会**后者覆盖前者**。两个子应用共用一个 actions 时，后挂载的 admin 会把 cameras 的监听顶掉。
> 因此主应用给每个子应用单独 `createChannel()` 一个实例（共享同一份 globalState 与 deps 表），监听互不覆盖。

### 视频流: 实时/点播判定 + 网络测试 + 同步播放 + 批量平铺

**流类型由后端判定**（`streamService.modeOf`），前端不重复推导：

| 摄像头类别 | 流类型 | 取流要求 |
| --- | --- | --- |
| `type = 2` 人工上传视频生成 | **点播回放**(vod) | 直接播放视频文件，离线也可播 |
| `type = 1` 普通 / `type = 3` 车辆 | **实时流**(live) | 必须在线 + 网络测试通过 |

```
点击播放
   │
   ├─ 点播 ──────────────────────────► 取流 ──► 播放(从头)
   │
   └─ 实时流 ─► GET /stream/:id/probe(网络测试) ─┬─ 不通 ─► 提示原因(离线/源不可达), 不取流
                                                 └─ 通 ──► 取流 ──► 定位到实时位置播放
```

- **网络测试是真测**：本地源读首个 64KB 数据块并计时，远端源发 Range 请求取首包；返回 `latencyMs`、编码、时长。
- **同步播放**：所有实时流共享同一条时间轴（`LIVE_EPOCH`），后端在播放描述里直接给出 `positionMs`；
  前端按"拿流时刻 + 本地流逝时间"推算应播放位置，播放中每 5s 校正一次漂移（容差 600ms，按**环形最短距离**比较，避免跨循环点抖动）。
  样本画面里烧录了片内时间码，多路平铺时所有格子的时间码完全一致，可直接肉眼验证同步。
- **H265(HEVC)**：浏览器普遍不支持软解。先探测客户端能力（`MediaSource.isTypeSupported` / `canPlayType`），
  支持就直连原始 H265，不支持则由服务端 `ffmpeg` 转成 H264 并**按文件缓存**（`uploads/videos/cache`，同一文件只转一次，
  转码任务限 2 并发、按 `文件+体积+mtime` 去重）；等待超过 8s 返回 `preparing`，前端自动重试。
  H265 直连失败（部分环境声称支持但实际解不了）会自动回退到转码流，只回退一次。
- **批量平铺（≤64 路）**：列表选中摄像头后点「播放选中」，进入全屏 8×8 自适应网格。
  - **接口并发**：`POST /stream/batch` 一次拿回全部播放描述，避免 64 路各自"探活+取流"产生 128 次请求；
  - **拉流分波**：每波 8 路、间隔 250ms 放行，避免 64 个媒体请求同时抢占带宽与解码器；
  - **失败隔离**：单格失败显示原因并可单独重试，不拖垮整墙；H265 转码中的格子自动重试。
  - **内存防控**：退出时逐格 `video.pause()` + `removeAttribute('src')` + `load()` 触发解码器释放、销毁 hls 实例、
    清同步定时器、`AbortController` 中止在途请求；页面切后台时统一暂停，回来重新对齐。

### 模拟视频流样本

样本不入库（`uploads/videos/` 已被 git 忽略），首次运行需生成：

```bash
cd server
pnpm add @ffmpeg-installer/ffmpeg   # ffmpeg 二进制(走 npm 源, 无需访问 github)
npm run gen-samples                 # 生成 5 个 30s 片段(3 个 H264 + 2 个 H265, 带时间码)
npm run seed-h265                   # 造 40 台名称含 H265 的摄像头 + 给空视频源补模拟流
```

`npm run seed-h265` 会创建 24 台实时流 H265（`H265-实时-普通/车辆-xxx`）与 16 台人工上传点播 H265
（`H265-回放-人工上传-xxx`），并给所有 `videoUrl` 为空的摄像头补上 H264 样本（重复执行幂等）。

## 七、我的智能体

顶部菜单「我的智能体」下有两个项目 tab，均由 URL 参数驱动（`?tab=kb|park`），刷新不丢位置。

### 树屋知识库（RAG 问答）

- 文档来源：新建 / 导入文件（Word `.docx`、Excel `.xlsx/.xls`、PDF、Markdown、文本）/ 内置文档（部署文档、项目说明、由路由源码生成的接口文档）/ 博客文章同步。
- 入库流程：文档 → 按标题分块（`kb_chunk`）→ 中文二元组 + 英文词检索 → 问答时按角色过滤后召回 → 拼装上下文交大模型。博客改动自动联动 `blog://<id>` 幂等文档。
- 智能问答：`/kb/ask` 以 SSE 流式返回答案与引用，引用可跳转文档章节；检索阶段即按角色过滤。聊天区保留最近 5 轮对话（切视图不丢、刷新由 localStorage 恢复），并支持问答记录列表与弹窗查看。
- 大模型走 OpenAI 兼容接口（默认 DeepSeek），失败自动重试 3 次并给出可读错误。管理通过 `kb.kbManage` 按钮权限控制。

### 智慧园区（白模 → 精模 → 数字孪生全链路）

- **白模**：three.js 园区主视图 + 高德 GIS 底图联动面板，共享园区数据模型（`Park/data/parkData.ts`：14 栋建筑 + 路网 + 绿化 + 水系）。支持全景/俯视/街景视角、建筑拾取高亮、图层开关、类型筛选与二维/三维选中联动。
- **精模**：建筑玻璃幕墙、楼层分隔线、屋顶设备与入口细节；单击建筑详情卡点「进入建筑」或双击建筑，逐层逐间进入室内（`Park/data/interiorData.ts` 按 footprint 生成楼层/房间/家具装饰）。每层房间沿贯通走廊两侧排列，房门朝走廊开、窗户朝外墙开；西侧设**避险楼梯间**（台阶、扶手、安全出口标识、应急照明）。支持整层鸟瞰、楼层平面点选、房间列表切换、轨道看房、WASD 第一人称碰撞漫游——可从房门走入走廊再进入其他房间（A→B→C），沿楼梯走到顶/底自动上下楼；「自动导览」沿真实路径逐间飞行播放（链家 VCR 式看房）。
- **数字孪生**：`Park/data/twinData.ts` 提供房间级设备遥测（温度/湿度/功率/亮度/PM2.5/门禁等），每 4 秒模拟刷新；室内设备点位按状态着色、告警呼吸闪烁，右侧展示设备详情、全楼统计与实时告警，点击告警可定位到对应房间。真实项目实现 `InteriorTwinDataSource` 契约即可替换为 WebSocket/SSE 数据源。
- three.js 通过 `React.lazy` 按需加载；GIS 底图需配置 `VITE_AMAP_KEY`，未配置不影响三维视图与室内漫游。

## 八、开发约定

- 代码简洁明了，中文注释明确，逻辑严谨准确。
- 前端统一 axios 拦截器解包响应；后端统一 `success/fail` 响应。
- 摄像头列表采用虚拟滚动 + 地图三级渲染(≤12 聚合气泡 / 13 海量点 / ≥14 DOM 点位)应对 10000 条数据。
