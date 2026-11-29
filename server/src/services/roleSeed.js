// 按钮权限种子: 与 sql/init.sql 保持一致, 用于已有部署的热增量升级。
// 只补缺失行并刷新 label, 不会覆盖管理员/普通用户已在角色菜单中调整过的 enabled。
const pool = require('../config/db');

const ROLE_BUTTONS = [
  ['cameras', 'viewVideo', '查看视频'],
  ['cameras', 'linkVideo', '链接视频'],
  ['cameras', 'uploadVideo', '上传视频'],
  ['cameras', 'changeState', '修改状态'],
  ['admin', 'add', '新增摄像头'],
  ['admin', 'edit', '修改摄像头'],
  ['admin', 'delete', '删除摄像头'],
  ['admin', 'linkVideo', '链接生成视频'],
  ['admin', 'uploadVideo', '上传视频'],
  ['admin', 'playVideo', '播放视频'],
  ['kb', 'kbManage', '管理知识库'],
];

// 新增按钮的默认策略: 管理员开启, 普通用户禁用; 已有配置保持原值。
async function ensureRoleButtons(targetPool = pool) {
  for (const [app, buttonKey, label] of ROLE_BUTTONS) {
    for (const role of [1, 0]) {
      const enabled = role === 1 ? 1 : 0;
      await targetPool.query(
        `INSERT INTO role_button (app, buttonKey, role, label, enabled)
         VALUES (?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE label = VALUES(label)`,
        [app, buttonKey, role, label, enabled]
      );
    }
  }
}

module.exports = { ensureRoleButtons, ROLE_BUTTONS };
