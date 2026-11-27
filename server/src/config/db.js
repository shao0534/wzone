// MySQL 连接池配置
// 支持通过环境变量覆盖(见 server/.env.example)
// 最先加载本地 .env: 任何 require 本模块的脚本(后端服务/初始化/各类 seed)都能自动读到
// 数据库配置, 避免独立脚本因未加载 .env 而回退到占位密码导致 Access denied。
// loadEnv 内部「已设置的环境变量优先」, 不影响 pm2/CI 通过环境变量传参。
require('./loadEnv');
const mysql = require('mysql2/promise');

const pool = mysql.createPool({
  host: process.env.DB_HOST || '127.0.0.1',
  port: Number(process.env.DB_PORT) || 3306,
  user: process.env.DB_USER || 'dashu',
  password: process.env.DB_PASSWORD || 'xxxxxxx',
  database: process.env.DB_NAME || 'shuwu',
  waitForConnections: true,
  connectionLimit: 10,
  charset: 'utf8mb4',
});

module.exports = pool;
