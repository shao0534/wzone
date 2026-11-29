// 手动刷新知识库初始文档与索引: node src/scripts/seed-kb.js
require('../config/loadEnv');
const { ensureKbDocuments } = require('../services/kbSeed');

ensureKbDocuments()
  .then(({ documents, chunks }) => {
    console.log(`[seed-kb] 文档 ${documents} 篇, 分块 ${chunks} 个, 索引已重建`);
    process.exit(0);
  })
  .catch((e) => {
    console.error('[seed-kb] 失败:', e.message);
    process.exit(1);
  });
