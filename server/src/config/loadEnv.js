// 轻量 .env 加载器(零依赖): 存在 server/.env 时按 KEY=VALUE 注入 process.env
// 规则: 已设置的环境变量优先, 文件值不覆盖(便于 pm2 / CI 用环境变量覆盖本地配置)
// 文件不存在时静默跳过(生产部署可直接用 DB_PASSWORD 环境变量, 无需 .env 文件)
const fs = require('fs');
const path = require('path');

const envFile = path.join(__dirname, '../../.env');
if (fs.existsSync(envFile)) {
  for (const raw of fs.readFileSync(envFile, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq < 1) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    // 去掉包裹的引号, 支持 DB_PASSWORD="a b"
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    if (process.env[key] === undefined) process.env[key] = value;
  }
}
