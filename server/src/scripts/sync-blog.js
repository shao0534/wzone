// 手动全量同步博客到知识库: npm run sync-blog --prefix server
require('../config/loadEnv');
const { syncAll } = require('../services/kbSync');

syncAll()
  .then(({ total, updated, removed, chunks }) => {
    console.log(`[sync-blog] 博客 ${total} 篇，更新 ${updated} 篇，清理 ${removed} 篇，分块 ${chunks} 个`);
    process.exit(0);
  })
  .catch((e) => {
    console.error('[sync-blog] 失败:', e.message);
    process.exit(1);
  });
