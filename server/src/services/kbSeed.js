// 知识库初始文档种子: 把部署文档、项目说明和由路由源码生成的接口文档写入知识库。
// 按 source 唯一键幂等更新, 重复执行只刷新内容并递增版本, 不会产生重复文档。

const fs = require('fs');
const path = require('path');
const pool = require('../config/db');
const { reindexAll } = require('./kbIndex');

const ROOT = path.join(__dirname, '../../..'); // server/src/services -> 项目根

// 关键接口的详细出入参说明与示例; 未列出的接口由源码自动提取参数并生成通用示例。
// 字段: desc 说明, params [名称, 位置, 类型, 是否必填, 说明], request/response 示例文本。
// 关键接口的详细出入参说明与示例; 未列出的接口由源码自动提取参数并生成通用示例。
// 字段: desc 说明, params [名称, 位置, 类型, 是否必填, 说明], request/response 示例文本。
// response 示例必须给出 data 的具体字段结构, 不允许用 { ... } 占位。
const API_EXAMPLES = {
  // ==================== 认证 ====================
  'GET /api/auth/public-key': {
    desc: '获取 RSA 登录加密公钥(PEM/SPKI 格式)。前端用它把登录凭据加密成 cipher。',
    params: [],
    request: "curl -X GET 'http://<域名>/api/auth/public-key'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "publicKey": "-----BEGIN PUBLIC KEY-----\\nMIIBIjANBg...\\n-----END PUBLIC KEY-----",',
      '    "algorithm": "RSA-OAEP",',
      '    "hash": "SHA-256"',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/auth/login': {
    desc: '登录。前端先把 {"username":"...","password":"..."} 整体用 RSA-OAEP(SHA-256) 加密, 密文放入 cipher 字段。',
    params: [
      ['cipher', 'body', 'string', '是', 'RSA-OAEP(SHA-256) 加密后的登录凭据密文'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/auth/login' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -d '{\"cipher\":\"<RSA加密后的字符串>\"}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "登录成功",',
      '  "data": {',
      '    "token": "eyJhbGciOiJIUzI1NiJ9.xxx",',
      '    "user": {',
      '      "id": 1,',
      '      "name": "root01",',
      '      "role": 1,',
      '      "roleName": "超级管理员"',
      '    }',
      '  }',
      '}',
    ].join('\n'),
  },
  'GET /api/auth/me': {
    desc: '校验当前登录态并返回用户信息。',
    params: [
      ['Authorization', 'header', 'string', '是', 'Bearer <token>, token 由登录接口返回'],
    ],
    request: [
      "curl -X GET 'http://<域名>/api/auth/me' \\",
      "  -H 'Authorization: Bearer <token>'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "id": 1,',
      '    "name": "root01",',
      '    "role": 1,',
      '    "roleName": "超级管理员"',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/auth/logout': {
    desc: '退出登录。token 无状态, 服务端不处理, 前端清除本地存储即可。',
    params: [],
    request: "curl -X POST 'http://<域名>/api/auth/logout'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "已退出",',
      '  "data": null',
      '}',
    ].join('\n'),
  },

  // ==================== 摄像头 ====================
  'GET /api/camera/all/positions': {
    desc: '获取全部摄像头坐标(仅地图打点所需字段)。返回 version 数据版本号, 前端携带它调用 /changes 做增量同步。',
    params: [],
    request: "curl -X GET 'http://<域名>/api/camera/all/positions'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "list": [',
      '      { "id": 1, "cameraName": "东门摄像头", "longitude": 113.90, "latitude": 22.52, "state": 1, "type": 1, "address": "园区东门" }',
      '    ],',
      '    "version": 42,',
      '    "structure": 2,',
      '    "serverTime": 1764600000000',
      '  }',
      '}',
    ].join('\n'),
  },
  'GET /api/camera/changes': {
    desc: '增量变更查询。?since=上次拿到的 version, 只返回这期间状态变化的摄像头; full=true 表示版本不连续(如服务重启), 前端需重新全量拉取。',
    params: [
      ['since', 'query', 'number', '是', '上次全量/增量拉取返回的 version'],
    ],
    request: [
      "curl -X GET 'http://<域名>/api/camera/changes?since=42' \\",
      "  -H 'Authorization: Bearer <token>'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "version": 45,',
      '    "structure": 2,',
      '    "full": false,',
      '    "list": [',
      '      { "id": 3, "cameraName": "北门摄像头", "longitude": 113.91, "latitude": 22.53, "state": 0, "type": 1, "address": "园区北门" }',
      '    ],',
      '    "serverTime": 1764600001000',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/camera/state/flip': {
    desc: '手动触发一次"随机切换 N 台摄像头状态"(定时任务同款逻辑, 便于联调/演示)。',
    params: [
      ['count', 'body', 'number', '否', '要切换的台数, 默认为系统配置值, 上限 1000'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/camera/state/flip' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -d '{\"count\":5}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "已随机切换 5 台摄像头状态",',
      '  "data": {',
      '    "count": 5,',
      '    "version": 46,',
      '    "at": 1764600002000',
      '  }',
      '}',
    ].join('\n'),
  },
  'GET /api/camera/sync/status': {
    desc: '同步中心运行状态(排查用)。',
    params: [],
    request: "curl -X GET 'http://<域名>/api/camera/sync/status'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "version": 46,',
      '    "structure": 2,',
      '    "logSize": 18,',
      '    "lastFlipAt": 1764600002000,',
      '    "lastFlipCount": 5,',
      '    "running": true',
      '  }',
      '}',
    ].join('\n'),
  },
  'GET /api/camera/': {
    desc: '分页查询摄像头列表, 支持关键字、在线状态、类别筛选。',
    params: [
      ['page', 'query', 'number', '否', '页码, 默认 1'],
      ['pageSize', 'query', 'number', '否', '每页条数, 默认 20, 最大 200'],
      ['keyword', 'query', 'string', '否', '按摄像头名称模糊匹配'],
      ['state', 'query', 'number', '否', '在线状态筛选: 0 离线 / 1 在线'],
      ['type', 'query', 'number', '否', '类别筛选: 1 实时流 / 2 人工上传视频生成'],
    ],
    request: [
      "curl -X GET 'http://<域名>/api/camera?page=1&pageSize=20&keyword=东门' \\",
      "  -H 'Authorization: Bearer <token>'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "list": [',
      '      {',
      '        "id": 1,',
      '        "cameraName": "东门摄像头",',
      '        "videoUrl": "/uploads/videos/xxx.mp4",',
      '        "imgUrl": "",',
      '        "address": "园区东门",',
      '        "addressNum": "D-01",',
      '        "longitude": 113.90,',
      '        "latitude": 22.52,',
      '        "state": 1,',
      '        "type": 1,',
      '        "startTime": "2026-01-01T00:00:00.000Z",',
      '        "endTime": null',
      '      }',
      '    ],',
      '    "total": 1,',
      '    "page": 1,',
      '    "pageSize": 20',
      '  }',
      '}',
    ].join('\n'),
  },
  'GET /api/camera/:id': {
    desc: '查询单个摄像头详情(字段与列表项一致)。',
    params: [
      ['id', 'path', 'number', '是', '摄像头 ID'],
    ],
    request: "curl -X GET 'http://<域名>/api/camera/1'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "id": 1,',
      '    "cameraName": "东门摄像头",',
      '    "videoUrl": "/uploads/videos/xxx.mp4",',
      '    "imgUrl": "",',
      '    "address": "园区东门",',
      '    "addressNum": "D-01",',
      '    "longitude": 113.90,',
      '    "latitude": 22.52,',
      '    "state": 1,',
      '    "type": 1,',
      '    "startTime": "2026-01-01T00:00:00.000Z",',
      '    "endTime": null',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/camera/': {
    desc: '新增摄像头。需要 admin.add 权限。',
    params: [
      ['cameraName', 'body', 'string', '是', '摄像头名称'],
      ['videoUrl', 'body', 'string', '否', '视频地址, 本地上传后形如 /uploads/videos/xxx.mp4'],
      ['imgUrl', 'body', 'string', '否', '封面图地址'],
      ['address', 'body', 'string', '否', '详细地址'],
      ['addressNum', 'body', 'string', '否', '地址编号'],
      ['longitude', 'body', 'number', '否', '经度, 默认 0'],
      ['latitude', 'body', 'number', '否', '纬度, 默认 0'],
      ['state', 'body', 'number', '否', '在线状态: 0 离线 / 1 在线, 默认 1'],
      ['type', 'body', 'number', '否', '类别, 默认 1'],
      ['startTime', 'body', 'string', '否', '开始时间'],
      ['endTime', 'body', 'string', '否', '结束时间'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/camera' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"cameraName\":\"东门摄像头\",\"address\":\"园区东门\",\"longitude\":113.9,\"latitude\":22.5}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "新增成功",',
      '  "data": { "id": 15 }',
      '}',
    ].join('\n'),
  },
  'PUT /api/camera/:id': {
    desc: '修改摄像头(全量字段覆盖)。需要 admin.edit 权限。',
    params: [
      ['id', 'path', 'number', '是', '摄像头 ID'],
      ['cameraName', 'body', 'string', '是', '摄像头名称'],
      ['videoUrl', 'body', 'string', '否', '视频地址'],
      ['imgUrl', 'body', 'string', '否', '封面图地址'],
      ['address', 'body', 'string', '否', '详细地址'],
      ['addressNum', 'body', 'string', '否', '地址编号'],
      ['longitude', 'body', 'number', '否', '经度'],
      ['latitude', 'body', 'number', '否', '纬度'],
      ['state', 'body', 'number', '否', '在线状态'],
      ['type', 'body', 'number', '否', '类别'],
      ['startTime', 'body', 'string', '否', '开始时间'],
      ['endTime', 'body', 'string', '否', '结束时间'],
    ],
    request: [
      "curl -X PUT 'http://<域名>/api/camera/1' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"cameraName\":\"东门摄像头(新)\",\"state\":1,\"type\":1}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "修改成功",',
      '  "data": null',
      '}',
    ].join('\n'),
  },
  'DELETE /api/camera/:id': {
    desc: '删除摄像头。需要 admin.delete 权限。仅当该视频没有其它摄像头引用时才删除物理文件。',
    params: [
      ['id', 'path', 'number', '是', '摄像头 ID'],
    ],
    request: [
      "curl -X DELETE 'http://<域名>/api/camera/1' \\",
      "  -H 'Authorization: Bearer <token>'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "删除成功, 已清理关联视频",',
      '  "data": { "videoDeleted": true }',
      '}',
    ].join('\n'),
  },
  'GET /api/camera/:id/video-url': {
    desc: '获取视频播放地址。需要 admin.playVideo 权限; 本地视频还会校验物理文件是否存在。',
    params: [
      ['id', 'path', 'number', '是', '摄像头 ID'],
    ],
    request: [
      "curl -X GET 'http://<域名>/api/camera/1/video-url' \\",
      "  -H 'Authorization: Bearer <token>'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "id": 1,',
      '    "cameraName": "东门摄像头",',
      '    "videoUrl": "/uploads/videos/xxx.mp4"',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/camera/link': {
    desc: '链接摄像头生成视频: 为指定摄像头设置视频流地址并置为在线。需要 admin.linkVideo 权限。',
    params: [
      ['id', 'body', 'number', '是', '摄像头 ID'],
      ['videoUrl', 'body', 'string', '是', '视频流地址'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/camera/link' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"id\":1,\"videoUrl\":\"http://192.168.1.10:8080/live/1\"}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "链接成功",',
      '  "data": null',
      '}',
    ].join('\n'),
  },
  'POST /api/camera/upload': {
    desc: '手动上传大视频生成离线摄像头(state=0, type=2)。需要 admin.uploadVideo 权限。multipart/form-data。',
    params: [
      ['video', 'form-data', 'file', '是', '视频文件, 保存到服务器 /uploads/videos/'],
      ['cameraName', 'body', 'string', '否', '摄像头名称, 默认「离线摄像头-<时间戳>」'],
      ['address', 'body', 'string', '否', '详细地址'],
      ['addressNum', 'body', 'string', '否', '地址编号'],
      ['longitude', 'body', 'number', '否', '经度'],
      ['latitude', 'body', 'number', '否', '纬度'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/camera/upload' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -F 'video=@./东门录像.mp4' \\",
      "  -F 'cameraName=东门离线摄像头' \\",
      "  -F 'address=园区东门'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "上传成功, 已生成离线摄像头",',
      '  "data": {',
      '    "id": 16,',
      '    "videoUrl": "/uploads/videos/1764600000000-东门录像.mp4"',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/camera/:id/video': {
    desc: '上传视频到指定摄像头: 替换该摄像头的视频源并置为在线。需要 cameras.uploadVideo 权限。',
    params: [
      ['id', 'path', 'number', '是', '摄像头 ID'],
      ['video', 'form-data', 'file', '是', '视频文件'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/camera/1/video' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -F 'video=@./新视频.mp4'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "上传成功, 摄像头已置为在线",',
      '  "data": {',
      '    "id": 1,',
      '    "videoUrl": "/uploads/videos/1764600001000-新视频.mp4",',
      '    "state": 1',
      '  }',
      '}',
    ].join('\n'),
  },
  'PATCH /api/camera/:id/state': {
    desc: '修改摄像头在线状态。需要 cameras.changeState 权限。',
    params: [
      ['id', 'path', 'number', '是', '摄像头 ID'],
      ['state', 'body', 'number', '是', '在线状态: 0 离线 / 1 在线'],
    ],
    request: [
      "curl -X PATCH 'http://<域名>/api/camera/1/state' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"state\":0}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "状态修改成功",',
      '  "data": { "id": 1, "state": 0 }',
      '}',
    ].join('\n'),
  },

  // ==================== 我的博客 ====================
  'GET /api/blog/': {
    desc: '博客列表(按发布时间倒序), 所有登录用户可查看。',
    params: [],
    request: "curl -X GET 'http://<域名>/api/blog'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": [',
      '    {',
      '      "id": 5,',
      '      "title": "部署记录",',
      '      "context": "## 环境\\n...",',
      '      "dateTime": "2026-11-30T10:00:00.000Z"',
      '    }',
      '  ]',
      '}',
    ].join('\n'),
  },
  'GET /api/blog/:id': {
    desc: '博客详情。',
    params: [
      ['id', 'path', 'number', '是', '博客 ID'],
    ],
    request: "curl -X GET 'http://<域名>/api/blog/5'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "id": 5,',
      '    "title": "部署记录",',
      '    "context": "## 环境\\n...",',
      '    "dateTime": "2026-11-30T10:00:00.000Z"',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/blog/': {
    desc: '新增博客文章。需要管理员权限。正文为 Markdown, 保存后自动同步到知识库。返回完整记录。',
    params: [
      ['title', 'body', 'string', '是', '标题, 不超过 255 字符'],
      ['context', 'body', 'string', '是', 'Markdown 正文, 不超过 4MB'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/blog' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"title\":\"部署记录\",\"context\":\"## 环境\\n...\"}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "新增成功",',
      '  "data": {',
      '    "id": 5,',
      '    "title": "部署记录",',
      '    "context": "## 环境\\n...",',
      '    "dateTime": "2026-11-30T10:00:00.000Z"',
      '  }',
      '}',
    ].join('\n'),
  },
  'PUT /api/blog/:id': {
    desc: '修改博客(不改发布时间)。需要管理员权限。返回完整记录。',
    params: [
      ['id', 'path', 'number', '是', '博客 ID'],
      ['title', 'body', 'string', '是', '标题'],
      ['context', 'body', 'string', '是', 'Markdown 正文'],
    ],
    request: [
      "curl -X PUT 'http://<域名>/api/blog/5' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"title\":\"部署记录(修订)\",\"context\":\"## 环境\\n...\"}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "修改成功",',
      '  "data": {',
      '    "id": 5,',
      '    "title": "部署记录(修订)",',
      '    "context": "## 环境\\n...",',
      '    "dateTime": "2026-11-30T10:00:00.000Z"',
      '  }',
      '}',
    ].join('\n'),
  },
  'DELETE /api/blog/:id': {
    desc: '删除博客。需要管理员权限。同步删除知识库中对应文档。',
    params: [
      ['id', 'path', 'number', '是', '博客 ID'],
    ],
    request: [
      "curl -X DELETE 'http://<域名>/api/blog/5' \\",
      "  -H 'Authorization: Bearer <token>'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "删除成功",',
      '  "data": null',
      '}',
    ].join('\n'),
  },

  // ==================== 树屋知识库 ====================
  'GET /api/kb/documents': {
    desc: '获取当前角色可见的知识库文档列表(不含正文)。需登录。',
    params: [
      ['Authorization', 'header', 'string', '是', 'Bearer <token>'],
    ],
    request: [
      "curl -X GET 'http://<域名>/api/kb/documents' \\",
      "  -H 'Authorization: Bearer <token>'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": [',
      '    {',
      '      "id": 1,',
      '      "title": "部署文档",',
      '      "category": "部署运维",',
      '      "source": "deploy/DEPLOY.md",',
      '      "version": 3,',
      '      "visible_role": 2,',
      '      "owner": "system",',
      '      "createdAt": "2026-11-28T09:00:00.000Z",',
      '      "updatedAt": "2026-11-30T09:00:00.000Z"',
      '    }',
      '  ]',
      '}',
    ].join('\n'),
  },
  'GET /api/kb/documents/:id': {
    desc: '文档详情(含 content_md 正文)。',
    params: [
      ['id', 'path', 'number', '是', '文档 ID'],
      ['Authorization', 'header', 'string', '是', 'Bearer <token>'],
    ],
    request: "curl -X GET 'http://<域名>/api/kb/documents/1'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "id": 1,',
      '    "title": "部署文档",',
      '    "category": "部署运维",',
      '    "source": "deploy/DEPLOY.md",',
      '    "content_md": "# 部署文档\\n...",',
      '    "version": 3,',
      '    "visible_role": 2,',
      '    "owner": "system",',
      '    "createdAt": "2026-11-28T09:00:00.000Z",',
      '    "updatedAt": "2026-11-30T09:00:00.000Z"',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/kb/documents': {
    desc: '新增知识库文档, 创建后自动分块并重建该文档索引。需要 kb.kbManage 权限。返回完整记录 + chunkCount。',
    params: [
      ['title', 'body', 'string', '是', '标题'],
      ['content_md', 'body', 'string', '是', 'Markdown 正文'],
      ['category', 'body', 'string', '否', '分类, 默认「通用」'],
      ['source', 'body', 'string', '否', '来源标识, 默认自动生成 manual://<uuid>'],
      ['visible_role', 'body', 'number', '否', '可见角色: 0 仅管理员 / 1 登录用户 / 2 所有人, 默认 2'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/kb/documents' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"title\":\"操作手册\",\"content_md\":\"# 操作手册\\n...\",\"category\":\"使用指南\"}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "文档已创建",',
      '  "data": {',
      '    "id": 10,',
      '    "title": "操作手册",',
      '    "category": "使用指南",',
      '    "source": "manual://xxxx-uuid",',
      '    "content_md": "# 操作手册\\n...",',
      '    "version": 1,',
      '    "visible_role": 2,',
      '    "owner": "root01",',
      '    "createdAt": "2026-11-30T10:00:00.000Z",',
      '    "updatedAt": "2026-11-30T10:00:00.000Z",',
      '    "chunkCount": 12',
      '  }',
      '}',
    ].join('\n'),
  },
  'PUT /api/kb/documents/:id': {
    desc: '编辑文档, 保存后版本号 +1 并重建该文档索引。需要 kb.kbManage 权限。返回完整记录 + chunkCount。',
    params: [
      ['id', 'path', 'number', '是', '文档 ID'],
      ['title', 'body', 'string', '是', '标题'],
      ['content_md', 'body', 'string', '是', 'Markdown 正文'],
      ['category', 'body', 'string', '否', '分类'],
      ['visible_role', 'body', 'number', '否', '可见角色: 0/1/2'],
    ],
    request: [
      "curl -X PUT 'http://<域名>/api/kb/documents/10' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"title\":\"操作手册(修订)\",\"content_md\":\"# 操作手册\\n...\"}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "文档已更新, 索引已刷新",',
      '  "data": {',
      '    "id": 10,',
      '    "title": "操作手册(修订)",',
      '    "category": "使用指南",',
      '    "source": "manual://xxxx-uuid",',
      '    "content_md": "# 操作手册\\n...",',
      '    "version": 2,',
      '    "visible_role": 2,',
      '    "owner": "root01",',
      '    "createdAt": "2026-11-30T10:00:00.000Z",',
      '    "updatedAt": "2026-11-30T11:00:00.000Z",',
      '    "chunkCount": 14',
      '  }',
      '}',
    ].join('\n'),
  },
  'DELETE /api/kb/documents/:id': {
    desc: '删除文档及其全部分块。需要 kb.kbManage 权限。',
    params: [
      ['id', 'path', 'number', '是', '文档 ID'],
    ],
    request: [
      "curl -X DELETE 'http://<域名>/api/kb/documents/10' \\",
      "  -H 'Authorization: Bearer <token>'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "文档已删除",',
      '  "data": null',
      '}',
    ].join('\n'),
  },
  'POST /api/kb/reindex': {
    desc: '全量重建知识库分块索引。需要 kb.kbManage 权限。',
    params: [],
    request: [
      "curl -X POST 'http://<域名>/api/kb/reindex' \\",
      "  -H 'Authorization: Bearer <token>'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "索引已重建, 共 370 个分块",',
      '  "data": { "chunks": 370 }',
      '}',
    ].join('\n'),
  },
  'POST /api/kb/import': {
    desc: '导入文件到知识库。需要 kb.kbManage 权限。multipart/form-data 上传, 服务端解析为 Markdown 后自动重建分块索引。返回完整记录 + chunkCount + warnings。',
    params: [
      ['file', 'form-data', 'file', '是', '支持 .md/.txt/.docx/.xlsx/.xls/.pdf, 单文件上限 20MB'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/kb/import' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -F 'file=@./操作手册.docx'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "《操作手册》已导入并完成索引",',
      '  "data": {',
      '    "id": 11,',
      '    "title": "操作手册",',
      '    "category": "导入文档",',
      '    "source": "/uploads/kb/xxxx-uuid.docx",',
      '    "content_md": "# 操作手册\\n...",',
      '    "version": 1,',
      '    "visible_role": 2,',
      '    "owner": "root01",',
      '    "chunkCount": 18,',
      '    "warnings": []',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/kb/sync-blog': {
    desc: '把博客表全部文章幂等同步到知识库。需要 kb.kbManage 权限。',
    params: [
      ['Authorization', 'header', 'string', '是', 'Bearer <token>'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/kb/sync-blog' \\",
      "  -H 'Authorization: Bearer <token>'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "博客同步完成：共 4 篇，更新 0 篇，清理 0 篇，涉及 192 个分块",',
      '  "data": {',
      '    "total": 4,',
      '    "updated": 0,',
      '    "removed": 0,',
      '    "chunks": 192',
      '  }',
      '}',
    ].join('\n'),
  },
  'GET /api/kb/history': {
    desc: '智能问答历史列表(按时间倒序)。普通用户只看自己的记录; 管理员传 all=1 可看全部用户的记录。preview 为答案前 160 字。',
    params: [
      ['limit', 'query', 'number', '否', '返回条数, 默认 100, 上限 200'],
      ['all', 'query', 'string', '否', '管理员传 1 查看全部用户的记录'],
      ['Authorization', 'header', 'string', '是', 'Bearer <token>'],
    ],
    request: [
      "curl -X GET 'http://<域名>/api/kb/history?limit=20' \\",
      "  -H 'Authorization: Bearer <token>'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": [',
      '    {',
      '      "id": 123,',
      '      "user": "root01",',
      '      "question": "如何部署前端？",',
      '      "preview": "部署前端需要...",',
      '      "createdAt": "2026-11-30T14:00:00.000Z"',
      '    }',
      '  ]',
      '}',
    ].join('\n'),
  },
  'GET /api/kb/history/:id': {
    desc: '问答历史详情(含完整答案与引用列表)。普通用户只能查看自己的记录。',
    params: [
      ['id', 'path', 'number', '是', '问答记录 ID'],
      ['Authorization', 'header', 'string', '是', 'Bearer <token>'],
    ],
    request: "curl -X GET 'http://<域名>/api/kb/history/123'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "id": 123,',
      '    "user": "root01",',
      '    "question": "如何部署前端？",',
      '    "answer": "部署前端需要...",',
      '    "citations": [',
      '      { "index": 1, "documentId": 1, "title": "部署文档", "source": "deploy/DEPLOY.md", "section": "1.3 前端构建", "chunkIndex": 5 }',
      '    ],',
      '    "createdAt": "2026-11-30T14:00:00.000Z"',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/kb/ask': {
    desc: '智能问答。以 SSE 流式返回: meta 事件携带引用列表, delta 事件为答案增量文本, done 事件携带 messageId, error 事件为错误。',
    params: [
      ['question', 'body', 'string', '是', '用户问题'],
      ['Authorization', 'header', 'string', '是', 'Bearer <token>'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/kb/ask' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"question\":\"如何部署前端？\"}'",
    ].join('\n'),
    response: [
      'event: meta',
      'data: {"citations":[{"index":1,"documentId":1,"title":"部署文档","source":"deploy/DEPLOY.md","section":"1.3 前端构建","chunkIndex":5}],"role":1}',
      '',
      'event: delta',
      'data: {"text":"部署前端需要..."}',
      '',
      'event: done',
      'data: {"messageId":123}',
    ].join('\n'),
  },

  // ==================== 角色按钮权限 ====================
  'GET /api/role/': {
    desc: '全量按钮权限配置行(每个按钮 × 两种角色各一行), 供角色菜单页渲染配置界面。',
    params: [],
    request: "curl -X GET 'http://<域名>/api/role'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": [',
      '    { "id": 1, "app": "admin", "buttonKey": "add", "role": 1, "enabled": 1 },',
      '    { "id": 2, "app": "admin", "buttonKey": "add", "role": 0, "enabled": 0 }',
      '  ]',
      '}',
    ].join('\n'),
  },
  'GET /api/role/buttons': {
    desc: '当前登录用户视角的按钮可用 map(app.buttonKey -> bool), 是主应用与两个子应用按钮显隐的统一数据源。无/无效 token 返回全 false。',
    params: [
      ['Authorization', 'header', 'string', '否', 'Bearer <token>, 不传时全部按钮返回 false'],
    ],
    request: [
      "curl -X GET 'http://<域名>/api/role/buttons' \\",
      "  -H 'Authorization: Bearer <token>'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "role": 1,',
      '    "buttons": {',
      '      "admin.add": true,',
      '      "admin.edit": true,',
      '      "admin.delete": true,',
      '      "admin.playVideo": true,',
      '      "cameras.uploadVideo": false',
      '    }',
      '  }',
      '}',
    ].join('\n'),
  },
  'PUT /api/role/:id': {
    desc: '更新某行按钮开关(enabled: 1 可用 / 0 禁用), 仅管理员。变更后广播所有在线客户端实时同步。',
    params: [
      ['id', 'path', 'number', '是', 'role_button 配置行 ID'],
      ['enabled', 'body', 'number', '是', '1 可用 / 0 禁用'],
    ],
    request: [
      "curl -X PUT 'http://<域名>/api/role/2' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"enabled\":1}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "更新成功",',
      '  "data": null',
      '}',
    ].join('\n'),
  },

  // ==================== 按钮状态申请 ====================
  'GET /api/application/': {
    desc: '按钮状态修改申请列表(按 ID 倒序)。',
    params: [],
    request: "curl -X GET 'http://<域名>/api/application'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": [',
      '    {',
      '      "id": 3,',
      '      "app": "cameras",',
      '      "buttonKey": "uploadVideo",',
      '      "buttonLabel": "上传视频",',
      '      "applicant": "user01",',
      '      "role": 0,',
      '      "requestAction": 1,',
      '      "reason": "需要上传巡逻录像",',
      '      "status": 0,',
      '      "createdAt": "2026-11-30T10:00:00.000Z"',
      '    }',
      '  ]',
      '}',
    ].join('\n'),
  },
  'POST /api/application/': {
    desc: '提交按钮状态申请(requestAction: 1 申请启用 / 0 申请禁用)。申请者身份以服务端 token 解出为准。',
    params: [
      ['app', 'body', 'string', '是', '应用标识, 如 admin / cameras'],
      ['buttonKey', 'body', 'string', '是', '按钮标识, 如 uploadVideo'],
      ['buttonLabel', 'body', 'string', '否', '按钮显示名'],
      ['requestAction', 'body', 'number', '是', '1 申请启用 / 0 申请禁用'],
      ['reason', 'body', 'string', '否', '申请理由'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/application' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"app\":\"cameras\",\"buttonKey\":\"uploadVideo\",\"requestAction\":1,\"reason\":\"需要上传巡逻录像\"}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "申请已提交",',
      '  "data": null',
      '}',
    ].join('\n'),
  },
  'PUT /api/application/:id': {
    desc: '审核申请(status: 1 通过 / 2 拒绝), 仅管理员。通过时只更新「申请者角色」对应的按钮配置。',
    params: [
      ['id', 'path', 'number', '是', '申请 ID'],
      ['status', 'body', 'number', '是', '1 通过 / 2 拒绝'],
    ],
    request: [
      "curl -X PUT 'http://<域名>/api/application/3' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"status\":1}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "已通过",',
      '  "data": null',
      '}',
    ].join('\n'),
  },

  // ==================== 我的工具 ====================
  'GET /api/tool/': {
    desc: '工具列表。',
    params: [],
    request: "curl -X GET 'http://<域名>/api/tool'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": [',
      '    {',
      '      "id": 1,',
      '      "name": "JSON 格式化",',
      '      "description": "在线 JSON 校验与格式化",',
      '      "link": "https://jsonlint.com",',
      '      "mdcode": "## 使用说明\\n..."',
      '    }',
      '  ]',
      '}',
    ].join('\n'),
  },
  'GET /api/tool/:id': {
    desc: '工具详情(字段与列表项一致)。',
    params: [
      ['id', 'path', 'number', '是', '工具 ID'],
    ],
    request: "curl -X GET 'http://<域名>/api/tool/1'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "id": 1,',
      '    "name": "JSON 格式化",',
      '    "description": "在线 JSON 校验与格式化",',
      '    "link": "https://jsonlint.com",',
      '    "mdcode": "## 使用说明\\n..."',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/tool/': {
    desc: '新增工具。',
    params: [
      ['name', 'body', 'string', '是', '工具名称'],
      ['description', 'body', 'string', '否', '描述'],
      ['link', 'body', 'string', '否', '跳转链接'],
      ['mdcode', 'body', 'string', '否', '安装使用说明(Markdown)'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/tool' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -d '{\"name\":\"JSON 格式化\",\"link\":\"https://jsonlint.com\"}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "新增成功",',
      '  "data": { "id": 2 }',
      '}',
    ].join('\n'),
  },
  'PUT /api/tool/:id': {
    desc: '修改工具(全量字段覆盖)。',
    params: [
      ['id', 'path', 'number', '是', '工具 ID'],
      ['name', 'body', 'string', '是', '工具名称'],
      ['description', 'body', 'string', '否', '描述'],
      ['link', 'body', 'string', '否', '跳转链接'],
      ['mdcode', 'body', 'string', '否', '安装使用说明'],
    ],
    request: [
      "curl -X PUT 'http://<域名>/api/tool/1' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -d '{\"name\":\"JSON 格式化(新)\",\"link\":\"https://jsonlint.com\"}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "修改成功",',
      '  "data": null',
      '}',
    ].join('\n'),
  },
  'DELETE /api/tool/:id': {
    desc: '删除工具。',
    params: [
      ['id', 'path', 'number', '是', '工具 ID'],
    ],
    request: "curl -X DELETE 'http://<域名>/api/tool/1'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "删除成功",',
      '  "data": null',
      '}',
    ].join('\n'),
  },

  // ==================== 分片上传 ====================
  'POST /api/upload/check': {
    desc: '秒传/断点续传检查(上传第一步)。秒传命中返回 instant=true + finalPath; 否则返回上传会话(含已收分片索引)。',
    params: [
      ['uploadId', 'body', 'string', '是', '本次上传任务 UUID, 客户端生成'],
      ['fingerprint', 'body', 'string', '是', '文件指纹(大小 + 头/中/尾 1MB 采样 hash), 32-64 位十六进制'],
      ['fileName', 'body', 'string', '是', '文件名'],
      ['fileSize', 'body', 'number', '是', '文件字节数'],
      ['mimeType', 'body', 'string', '否', 'MIME 类型, 参与视频格式白名单校验'],
      ['chunkSize', 'body', 'number', '是', '分片大小(字节)'],
      ['totalChunks', 'body', 'number', '是', '总分片数'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/upload/check' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"uploadId\":\"xxxx-uuid\",\"fingerprint\":\"a3f...\",\"fileName\":\"a.mp4\",\"fileSize\":104857600,\"chunkSize\":5242880,\"totalChunks\":20}'",
    ].join('\n'),
    response: [
      '// 秒传命中:',
      '{',
      '  "code": 0,',
      '  "message": "秒传命中, 无需上传分片",',
      '  "data": {',
      '    "instant": true,',
      '    "finalPath": "/uploads/videos/xxx.mp4",',
      '    "uploadId": "xxxx-uuid"',
      '  }',
      '}',
      '',
      '// 全新任务或断点续传:',
      '{',
      '  "code": 0,',
      '  "message": "创建上传任务",',
      '  "data": {',
      '    "instant": false,',
      '    "uploadId": "xxxx-uuid",',
      '    "fileName": "a.mp4",',
      '    "fileSize": 104857600,',
      '    "chunkSize": 5242880,',
      '    "totalChunks": 20,',
      '    "uploadedChunks": [0, 1, 2],',
      '    "fingerprint": "a3f...",',
      '    "fullHash": null,',
      '    "status": 2,',
      '    "paused": false,',
      '    "finalPath": null,',
      '    "cameraId": null',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/upload/chunk': {
    desc: '接收单片(≤6MB), 支持可选分片 hash 校验。multipart/form-data。弱网重传的分片直接跳过落盘。',
    params: [
      ['chunk', 'form-data', 'file', '是', '分片二进制数据'],
      ['uploadId', 'body', 'string', '是', '上传任务 UUID'],
      ['index', 'body', 'number', '是', '分片序号(从 0 开始)'],
      ['chunkHash', 'body', 'string', '否', '分片 SHA-256, 传入即校验, 不一致拒收'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/upload/chunk' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -F 'chunk=@./0.part' \\",
      "  -F 'uploadId=xxxx-uuid' \\",
      "  -F 'index=0'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "ok": true,',
      '    "index": 0,',
      '    "received": 1,',
      '    "total": 20',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/upload/finalize': {
    desc: '合并分片为视频文件(不生成摄像头), 供「先上传、点确定时再批量创建摄像头」新流程使用。',
    params: [
      ['uploadId', 'body', 'string', '是', '上传任务 UUID'],
      ['fullHash', 'body', 'string', '否', '前端 Worker 计算的全量 SHA-256, 服务端比对不一致时以服务端为准'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/upload/finalize' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"uploadId\":\"xxxx-uuid\"}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "上传完成, 等待批量创建摄像头",',
      '  "data": {',
      '    "uploadId": "xxxx-uuid",',
      '    "videoUrl": "/uploads/videos/1764600000000-uuid.mp4"',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/upload/batch-create': {
    desc: '批量创建离线摄像头(「确定」按钮调用), 单次上限 200 个。重复点击不重复建摄像头。',
    params: [
      ['items', 'body', 'array', '是', '元素: { uploadId, cameraName, address, addressNum?, longitude?, latitude? }'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/upload/batch-create' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"items\":[{\"uploadId\":\"xxxx-uuid\",\"cameraName\":\"东门离线摄像头\",\"address\":\"园区东门\"}]}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "批量创建 1 个离线摄像头",',
      '  "data": {',
      '    "list": [',
      '      { "id": 16, "videoUrl": "/uploads/videos/1764600000000-uuid.mp4", "uploadId": "xxxx-uuid" }',
      '    ],',
      '    "count": 1',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/upload/merge': {
    desc: '合并分片并直接生成离线摄像头(旧流程保留, 兼容直接调用)。',
    params: [
      ['uploadId', 'body', 'string', '是', '上传任务 UUID'],
      ['cameraName', 'body', 'string', '否', '摄像头名称, 默认「离线摄像头-<时间戳>」'],
      ['address', 'body', 'string', '否', '详细地址'],
      ['addressNum', 'body', 'string', '否', '地址编号'],
      ['longitude', 'body', 'number', '否', '经度'],
      ['latitude', 'body', 'number', '否', '纬度'],
      ['fullHash', 'body', 'string', '否', '全量 SHA-256'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/upload/merge' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"uploadId\":\"xxxx-uuid\",\"cameraName\":\"东门离线摄像头\",\"address\":\"园区东门\"}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "合并完成, 已生成离线摄像头",',
      '  "data": {',
      '    "id": 16,',
      '    "videoUrl": "/uploads/videos/1764600000000-uuid.mp4",',
      '    "uploadId": "xxxx-uuid"',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/upload/cancel': {
    desc: '取消上传任务并清理分片目录。',
    params: [
      ['uploadId', 'body', 'string', '是', '上传任务 UUID'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/upload/cancel' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"uploadId\":\"xxxx-uuid\"}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "已取消上传",',
      '  "data": null',
      '}',
    ].join('\n'),
  },
  'POST /api/upload/pause': {
    desc: '暂停/继续上传任务。',
    params: [
      ['uploadId', 'body', 'string', '是', '上传任务 UUID'],
      ['paused', 'body', 'number', '是', '1 暂停 / 0 继续'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/upload/pause' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"uploadId\":\"xxxx-uuid\",\"paused\":1}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "已暂停",',
      '  "data": { "paused": true }',
      '}',
    ].join('\n'),
  },
  'GET /api/upload/status/:uploadId': {
    desc: '查询上传任务状态(WS 断线兜底 / 页面刷新恢复用)。',
    params: [
      ['uploadId', 'path', 'string', '是', '上传任务 UUID'],
    ],
    request: [
      "curl -X GET 'http://<域名>/api/upload/status/xxxx-uuid' \\",
      "  -H 'Authorization: Bearer <token>'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "uploadId": "xxxx-uuid",',
      '    "fileName": "a.mp4",',
      '    "fileSize": 104857600,',
      '    "chunkSize": 5242880,',
      '    "totalChunks": 20,',
      '    "uploadedChunks": [0, 1, 2],',
      '    "fingerprint": "a3f...",',
      '    "fullHash": null,',
      '    "status": 2,',
      '    "paused": false,',
      '    "finalPath": null,',
      '    "cameraId": null',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/upload/hash': {
    desc: '全量 hash 回填(前端 Worker 后台算完后补索引)。',
    params: [
      ['uploadId', 'body', 'string', '是', '上传任务 UUID'],
      ['fullHash', 'body', 'string', '是', '全量 SHA-256(64 位十六进制)'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/upload/hash' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -H 'Authorization: Bearer <token>' \\",
      "  -d '{\"uploadId\":\"xxxx-uuid\",\"fullHash\":\"b4f...\"}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "全量 hash 已回填",',
      '  "data": null',
      '}',
    ].join('\n'),
  },

  // ==================== 视频流 ====================
  'GET /api/stream/clock': {
    desc: '服务端时钟(客户端可用它估算时钟偏差, 做更精确的多路同步)。',
    params: [],
    request: "curl -X GET 'http://<域名>/api/stream/clock'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "serverTime": 1764600000000,',
      '    "epochMs": 1764560000000',
      '  }',
      '}',
    ].join('\n'),
  },
  'GET /api/stream/stats': {
    desc: '运行状态(排查转码队列/时间轴用)。',
    params: [],
    request: "curl -X GET 'http://<域名>/api/stream/stats'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "playMode": "vod",',
      '    "epochMs": 1764560000000,',
      '    "syncEveryMs": 30000,',
      '    "toleranceMs": 1500,',
      '    "uptimeMs": 40000000,',
      '    "media": { "ffmpeg": true, "transcodes": 0 }',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/stream/probe': {
    desc: '批量网络测试(单次最多 64 路): 不通的摄像头不会进入播放。',
    params: [
      ['ids', 'body', 'array', '是', '摄像头 ID 数组, 最多 64 个'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/stream/probe' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -d '{\"ids\":[1,2,3]}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "list": [',
      '      { "id": 1, "cameraName": "东门摄像头", "mode": "vod", "codec": "h264", "ok": true, "latencyMs": 12 },',
      '      { "id": 2, "cameraName": "北门摄像头", "mode": "vod", "codec": "h264", "ok": false, "reason": "视频源读取失败", "latencyMs": 0 }',
      '    ],',
      '    "serverTime": 1764600000000',
      '  }',
      '}',
    ].join('\n'),
  },
  'POST /api/stream/batch': {
    desc: '批量取流(单次最多 64 路): 一次往返拿回每路的探活结果 + 播放描述, 避免 64 路各自探活+取流造成 128 次并发请求。',
    params: [
      ['ids', 'body', 'array', '是', '摄像头 ID 数组, 最多 64 个'],
      ['hevc', 'body', 'boolean', '否', '浏览器是否支持 HEVC, true 时免转码直连'],
    ],
    request: [
      "curl -X POST 'http://<域名>/api/stream/batch' \\",
      "  -H 'Content-Type: application/json' \\",
      "  -d '{\"ids\":[1,2]}'",
    ].join('\n'),
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "list": [',
      '      {',
      '        "id": 1,',
      '        "cameraName": "东门摄像头",',
      '        "mode": "vod",',
      '        "type": 1,',
      '        "status": "ready",',
      '        "codec": "h264",',
      '        "playCodec": "h264",',
      '        "transcoded": false,',
      '        "url": "/api/stream/1/media",',
      '        "durationMs": 30000,',
      '        "sizeBytes": 52428800,',
      '        "probeMs": 12,',
      '        "serverTime": 1764600000000',
      '      },',
      '      { "id": 2, "cameraName": "北门摄像头", "mode": "vod", "type": 1, "status": "error", "error": "视频源不可达", "probeMs": 0 }',
      '    ],',
      '    "serverTime": 1764600000000,',
      '    "playMode": "vod"',
      '  }',
      '}',
    ].join('\n'),
  },
  'GET /api/stream/:id/probe': {
    desc: '单路网络测试。',
    params: [
      ['id', 'path', 'number', '是', '摄像头 ID'],
    ],
    request: "curl -X GET 'http://<域名>/api/stream/1/probe'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "id": 1,',
      '    "cameraName": "东门摄像头",',
      '    "mode": "vod",',
      '    "codec": "h264",',
      '    "ok": true,',
      '    "latencyMs": 12',
      '  }',
      '}',
    ].join('\n'),
  },
  'GET /api/stream/:id/play': {
    desc: '单路取流(要求先通过网络测试), 返回播放描述(含实时同步位置与测速耗时)。HEVC 源在浏览器不支持时会先转码, 转码未完成返回 status=preparing。',
    params: [
      ['id', 'path', 'number', '是', '摄像头 ID'],
      ['hevc', 'query', 'string', '否', '传 1 表示浏览器支持 HEVC, 直连原始流'],
    ],
    request: "curl -X GET 'http://<域名>/api/stream/1/play'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "id": 1,',
      '    "cameraName": "东门摄像头",',
      '    "mode": "vod",',
      '    "type": 1,',
      '    "status": "ready",',
      '    "codec": "h264",',
      '    "playCodec": "h264",',
      '    "transcoded": false,',
      '    "url": "/api/stream/1/media",',
      '    "durationMs": 30000,',
      '    "sizeBytes": 52428800,',
      '    "serverTime": 1764600000000,',
      '    "probeMs": 12',
      '  }',
      '}',
    ].join('\n'),
  },
  'GET /api/stream/:id/position': {
    desc: '实时流当前位置(播放中周期性校正漂移用)。',
    params: [
      ['id', 'path', 'number', '是', '摄像头 ID'],
    ],
    request: "curl -X GET 'http://<域名>/api/stream/1/position'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": {',
      '    "id": 1,',
      '    "mode": "vod",',
      '    "serverTime": 1764600000000,',
      '    "durationMs": 30000,',
      '    "positionMs": 12345',
      '  }',
      '}',
    ].join('\n'),
  },
  'GET /api/stream/:id/media': {
    desc: '媒体数据端点, 返回 video/mp4 二进制流(支持 Range 请求, 206 分段), 不是 JSON。远程源 302 重定向, HEVC 源在未声明支持时先转 H264。',
    params: [
      ['id', 'path', 'number', '是', '摄像头 ID'],
      ['hevc', 'query', 'string', '否', '传 1 表示支持 HEVC, 免转码'],
      ['Range', 'header', 'string', '否', '如 bytes=0-1048575, 由浏览器 video 元素自动携带'],
    ],
    request: "curl -X GET 'http://<域名>/api/stream/1/media' -H 'Range: bytes=0-1048575'",
    response: [
      '// 200/206 响应头(非 JSON):',
      'Content-Type: video/mp4',
      'Accept-Ranges: bytes',
      'Content-Length: 52428800',
      'X-Codec: h264',
      '',
      '<二进制视频数据>',
    ].join('\n'),
  },

  // ==================== 实时通知 ====================
  'GET /api/notification/stream': {
    desc: '实时通知 SSE 连接(EventSource 无法自定义请求头, token 从 query 传入)。事件类型: application:changed(权限/申请变更)等, 断线后 5s 自动重连。',
    params: [
      ['token', 'query', 'string', '是', '登录 token'],
    ],
    request: "curl -X GET 'http://<域名>/api/notification/stream?token=<token>'",
    response: [
      '// SSE 流(非 JSON):',
      'retry: 5000',
      '',
      'event: message',
      'data: {"type":"application:changed"}',
      '',
    ].join('\n'),
  },
};

/** 提取路由定义行紧邻上方的注释 (支持 // 与 /** *\/ 两种写法) */
function leadingComments(lines, idx) {
  const out = [];
  let j = idx - 1;
  while (j >= 0 && lines[j].trim().startsWith('//')) {
    out.unshift(lines[j].trim().replace(/^\/\/\s*/, ''));
    j--;
  }
  if (out.length) return out.join(' ');
  j = idx - 1;
  if (j >= 0 && /\*\/\s*$/.test(lines[j].trim())) {
    const buf = [];
    while (j >= 0) {
      const t = lines[j].trim();
      buf.unshift(t.replace(/^\/\*\*\s*/, '').replace(/^\*\s*/, '').replace(/\*\/\s*$/, ''));
      if (t.startsWith('/**')) break;
      j--;
    }
    return buf.filter(Boolean).join(' ');
  }
  return '';
}

/** 从路由代码块中提取请求参数 (body/query/path/file) */
function extractParams(block) {
  const out = [];
  const add = (name, where) => {
    if (!name || !/^\w+$/.test(name)) return;
    if (!out.some((p) => p.name === name && p.where === where)) out.push({ name, where });
  };
  let m;
  const patterns = [
    [/req\.body\.(\w+)/g, 'body'],
    [/req\.query\.(\w+)/g, 'query'],
    [/req\.params\.(\w+)/g, 'path'],
  ];
  for (const [re, where] of patterns) {
    re.lastIndex = 0;
    while ((m = re.exec(block))) add(m[1], where);
  }
  const destructure = /const\s*\{([^}]+)\}\s*=\s*req\.(body|query|params)/g;
  while ((m = destructure.exec(block))) {
    for (const part of m[1].split(',')) {
      const name = part.trim().split(':')[0].trim().split('=')[0].trim();
      add(name, m[2]);
    }
  }
  const files = /upload\.(?:single|array|fields)\(\s*'([^']+)'/g;
  while ((m = files.exec(block))) add(m[1], 'file');
  return out;
}

/** 从路由定义行提取权限要求 */
function extractAuth(line) {
  const perm = line.match(/requirePerm\(\s*'([^']+)'\s*,\s*'([^']+)'\s*\)/);
  if (perm) return `需要 ${perm[1]}.${perm[2]} 权限(需携带 Bearer Token)`;
  if (/requireAdmin/.test(line)) return '需要管理员角色(需携带 Bearer Token)';
  if (/requireLogin/.test(line)) return '需要登录(需携带 Bearer Token)';
  return '无显式权限校验';
}

/** 根据方法、路径、参数生成通用 curl 请求示例 */
function curlExample(method, apiPath, params, auth) {
  const query = params.filter((p) => p.where === 'query').map((p) => `${p.name}=<${p.name}>`);
  const url = `http://<域名>${apiPath}${query.length ? `?${query.join('&')}` : ''}`;
  const lines = [`curl -X ${method.toUpperCase()} '${url}'`];
  if (params.some((p) => p.where === 'body')) {
    lines.push("  -H 'Content-Type: application/json'");
  }
  if (auth !== '无显式权限校验') lines.push("  -H 'Authorization: Bearer <token>'");
  const bodies = params.filter((p) => p.where === 'body');
  if (bodies.length) {
    lines.push(`  -d '{${bodies.map((p) => `"${p.name}": "<${p.name}>"`).join(', ')}}'`);
  }
  const files = params.filter((p) => p.where === 'file');
  if (files.length) {
    lines.push("  -H 'Content-Type: multipart/form-data'");
    for (const f of files) lines.push(`  -F '${f.name}=@<本地文件路径>'`);
  }
  return lines.join(' \\\n');
}

const GENERIC_RESPONSE = [
  '{',
  '  "code": 0,',
  '  "message": "success",',
  '  "data": { ... }',
  '}',
].join('\n');

const WHERE_LABEL = { body: 'body', query: 'query', path: 'path', file: 'form-data' };

/** 从路由源码提取接口清单, 生成含出入参与示例的接口文档 */
function buildApiDoc() {
  const routesDir = path.join(__dirname, '../routes');
  const lines = [
    '# 接口文档',
    '',
    '> 由服务端路由源码自动生成, 执行 init-db 或 seed-kb 时刷新。',
    '',
    '## 通用约定',
    '',
    '- 基础路径: `/api`, 完整地址形如 `http://<域名>/api/camera`。',
    '- 认证方式: 请求头 `Authorization: Bearer <token>`, token 由 `POST /api/auth/login` 返回。',
    '- 响应格式: `{ "code": 0, "message": "success", "data": ... }`;`code=0` 表示成功, 非 0 表示业务失败(HTTP 状态仍为 200)。',
    '- 常见错误码: `401` 未登录或登录过期, `403` 角色无权限, `404` 资源不存在。',
    '- 登录接口较特殊: 需先把 `{"username":"...","password":"..."}` 用 RSA-OAEP(SHA-256) 加密成密文, 再作为 `cipher` 字段提交。',
    '- 智能问答 `POST /api/kb/ask` 返回 SSE 流, 不是普通 JSON。',
    '',
  ];

  const routeRe = /router\.(get|post|put|delete)\(\s*['"]([^'"]+)['"]/;
  for (const file of fs.readdirSync(routesDir).filter((f) => f.endsWith('.js') && f !== 'index.js')) {
    const base = file.replace(/\.js$/, '');
    const src = fs.readFileSync(path.join(routesDir, file), 'utf8').split(/\r?\n/);
    const routes = [];
    for (let i = 0; i < src.length; i++) {
      const matched = src[i].match(routeRe);
      if (!matched) continue;
      let end = i + 1;
      while (end < src.length && !routeRe.test(src[end])) end++;
      routes.push({
        method: matched[1].toUpperCase(),
        path: matched[2],
        note: leadingComments(src, i),
        auth: extractAuth(src[i]),
        params: extractParams(src.slice(i, end).join('\n')),
      });
    }
    if (!routes.length) continue;
    lines.push(`## ${base}`, '');
    for (const r of routes) {
      const key = `${r.method} /api/${base}${r.path}`;
      const custom = API_EXAMPLES[key];
      const params = custom
        ? custom.params.map(([name, where, type, required, desc]) => ({ name, where, type, required, desc }))
        : r.params.map((p) => ({ ...p, type: 'string', required: '视接口而定', desc: '见接口说明' }));
      lines.push(`### ${key}`, '');
      if (custom?.desc || r.note) lines.push(`**说明**: ${custom?.desc || r.note}`, '');
      lines.push(`**权限**: ${r.auth}`, '');
      lines.push('**请求参数**:', '');
      lines.push('| 参数 | 位置 | 类型 | 必填 | 说明 |', '| --- | --- | --- | --- | --- |');
      if (params.length) {
        for (const p of params) {
          lines.push(`| ${p.name} | ${WHERE_LABEL[p.where] || p.where} | ${p.type} | ${p.required} | ${p.desc} |`);
        }
      } else {
        lines.push('| - | - | - | - | 无显式请求参数 |');
      }
      lines.push('', '**请求示例**:', '', '```bash', custom?.request || curlExample(r.method, `/api/${base}${r.path}`, params, r.auth), '```', '');
      lines.push('**响应示例**:', '', '```json', custom?.response || GENERIC_RESPONSE, '```', '');
    }
  }
  return lines.join('\n');
}

function readFile(rel) {
  const full = path.join(ROOT, rel);
  return fs.existsSync(full) ? fs.readFileSync(full, 'utf8') : '';
}

const DOCUMENTS = [
  { source: 'deploy/DEPLOY.md', title: '部署文档', category: '部署运维', visibleRole: 2, content: () => readFile('deploy/DEPLOY.md') },
  { source: 'README.md', title: '项目说明', category: '项目概览', visibleRole: 2, content: () => readFile('README.md') },
  { source: 'generated://api-routes', title: '接口文档', category: '接口文档', visibleRole: 2, content: buildApiDoc },
];

/** 幂等补齐知识库三张表(便于已有数据库升级, 不触碰其它业务表) */
async function ensureKbTables(client = pool) {
  const sql = fs.readFileSync(path.join(ROOT, 'server/sql/init.sql'), 'utf8');
  const matches = sql.match(
    /CREATE TABLE IF NOT EXISTS (?:kb_document|kb_chunk|qa_message)[\s\S]*?\) ENGINE=InnoDB COMMENT='[^']*';/g
  ) || [];
  for (const statement of matches) await client.query(statement);
  return matches.length;
}

/** 写入初始文档并重建索引 */
async function ensureKbDocuments(client = pool) {
  await ensureKbTables(client);
  let count = 0;
  for (const doc of DOCUMENTS) {
    const content = doc.content();
    if (!content) continue;
    await client.query(
      `INSERT INTO kb_document (title, category, source, content_md, version, visible_role, owner)
       VALUES (?, ?, ?, ?, 1, ?, 'system')
       ON DUPLICATE KEY UPDATE
         title = VALUES(title),
         category = VALUES(category),
         content_md = VALUES(content_md),
         version = version + 1,
         visible_role = VALUES(visible_role),
         updatedAt = NOW()`,
      [doc.title, doc.category, doc.source, content, doc.visibleRole]
    );
    count++;
  }
  const chunks = await reindexAll();
  return { documents: count, chunks };
}

module.exports = { ensureKbDocuments, ensureKbTables, buildApiDoc, DOCUMENTS };
