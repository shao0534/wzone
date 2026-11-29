// 数据库初始化脚本: 执行 server/sql/init.sql
const fs = require('fs');
const path = require('path');
const mysql = require('mysql2/promise');
const { ensureSeedUsers } = require('../services/authService');
const { ensureRoleButtons } = require('../services/roleSeed');
const { ensureKbDocuments } = require('../services/kbSeed');
const { syncAll: syncBlogs } = require('../services/kbSync');

async function run() {
  // scripts/ 在 src/scripts/, SQL 文件在 server/sql/, 所以要往上两级
  const sql = fs.readFileSync(path.join(__dirname, '../../sql/init.sql'), 'utf8');
  // 首次连接不指定库, 以便创建数据库
  const conn = await mysql.createConnection({
    host: process.env.DB_HOST || '127.0.0.1',
    port: Number(process.env.DB_PORT) || 3306,
    user: process.env.DB_USER || 'dashu',
    // 真实密码只从环境变量/本地 .env 读取, 不在源码中保留明文默认值
    password: process.env.DB_PASSWORD || '',
    multipleStatements: true,
  });
  await conn.query(sql);
  // init.sql 末尾已 USE shuwu; 幂等写入两个初始用户(密码加盐哈希, 不存明文)
  await ensureSeedUsers(conn);
  await ensureRoleButtons(conn);
  await ensureKbDocuments(conn);
  await syncBlogs();
  await conn.end();
  console.log('[init-db] 数据库初始化完成(含初始用户、按钮权限、知识库文档与博客同步)');
  process.exit(0);
}

run().catch((e) => { console.error('[init-db] 失败:', e.message); process.exit(1); });