// 知识库初始文档种子: 把部署文档、项目说明和由路由源码生成的接口文档写入知识库。
// 按 source 唯一键幂等更新, 重复执行只刷新内容并递增版本, 不会产生重复文档。

const fs = require('fs');
const path = require('path');
const pool = require('../config/db');
const { reindexAll } = require('./kbIndex');

const ROOT = path.join(__dirname, '../../..'); // server/src/services -> 项目根

// 关键接口的详细出入参说明与示例; 未列出的接口由源码自动提取参数并生成通用示例。
// 字段: desc 说明, params [名称, 位置, 类型, 是否必填, 说明], request/response 示例文本。
const API_EXAMPLES = {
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
      '    "token": "<Bearer Token>",',
      '    "user": { "name": "root01", "role": 1 }',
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
      '  "data": { "name": "root01", "role": 1 }',
      '}',
    ].join('\n'),
  },
  'GET /api/camera/': {
    desc: '分页查询摄像头列表, 支持关键字、在线状态、类别筛选。',
    params: [
      ['page', 'query', 'number', '否', '页码, 默认 1'],
      ['pageSize', 'query', 'number', '否', '每页条数, 默认 20, 最大 200'],
      ['keyword', 'query', 'string', '否', '按摄像头名称模糊匹配'],
      ['state', 'query', 'number', '否', '在线状态筛选'],
      ['type', 'query', 'string', '否', '类别筛选'],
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
      '    "list": [{ "id": 1, "cameraName": "东门摄像头", "state": 1, "type": "园区" }],',
      '    "total": 1,',
      '    "page": 1,',
      '    "pageSize": 20',
      '  }',
      '}',
    ].join('\n'),
  },
  'GET /api/camera/:id': {
    desc: '查询单个摄像头详情。',
    params: [
      ['id', 'path', 'number', '是', '摄像头 ID'],
    ],
    request: "curl -X GET 'http://<域名>/api/camera/1'",
    response: [
      '{',
      '  "code": 0,',
      '  "message": "success",',
      '  "data": { "id": 1, "cameraName": "东门摄像头", "videoUrl": "/uploads/videos/xxx.mp4", "address": "东门" }',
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
      ['longitude', 'body', 'number', '否', '经度'],
      ['latitude', 'body', 'number', '否', '纬度'],
      ['state', 'body', 'number', '否', '在线状态'],
      ['type', 'body', 'string', '否', '类别'],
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
      '  "data": { "id": 1, "cameraName": "东门摄像头" }',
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
      '  "data": { "id": 1, "cameraName": "东门摄像头", "videoUrl": "/uploads/videos/xxx.mp4" }',
      '}',
    ].join('\n'),
  },
  'GET /api/kb/documents': {
    desc: '获取当前角色可见的知识库文档列表。需登录。',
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
      '  "data": [{ "id": 1, "title": "部署文档", "category": "部署运维", "source": "deploy/DEPLOY.md", "version": 1 }]',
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
      'data: {"citations":[{"index":1,"documentId":1,"title":"部署文档","chunkIndex":0}],"role":1}',
      '',
      'event: delta',
      'data: {"text":"部署前端需要..."}',
      '',
      'event: done',
      'data: {"messageId":123}',
    ].join('\n'),
  },
  'POST /api/kb/import': {
    desc: '导入文件到知识库。需要 kb.kbManage 权限。multipart/form-data 上传, 服务端解析为 Markdown 后自动重建分块索引。',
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
      '  "message": "导入成功",',
      '  "data": { "id": 10, "title": "操作手册", "chunkCount": 12, "warnings": [] }',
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
      '  "message": "同步完成",',
      '  "data": { "total": 4, "updated": 0, "chunks": 192 }',
      '}',
    ].join('\n'),
  },
  'POST /api/blog/': {
    desc: '新增博客文章。需要管理员权限。正文为 Markdown, 保存后自动同步到知识库。',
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
      '  "data": { "id": 5, "title": "部署记录" }',
      '}',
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
