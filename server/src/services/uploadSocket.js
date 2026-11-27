// 分片上传状态通道: WebSocket 单向推送(服务端 -> 浏览器)。
// 与 SSE notifier 分离: 后者推业务事件(申请/审核), 本服务推上传任务状态变更。
// - 协议约定: 浏览器用原生 WebSocket, 无法自定义请求头, token 走 query (与 SSE 同理)
// - 连接池按用户名索引: 同一用户多标签页/多端各自持有连接
// - 心跳: 每 25s 发 ping 帧, 浏览器自动回 pong, 防中间代理空闲断连
// - 断线不影响上传: 进度由前端本地字节统计, 本服务仅推送服务端权威状态
const { WebSocketServer, WebSocket } = require('ws');
const authService = require('./authService');

/** @type {Map<string, Set<import('ws').WebSocket>>} */
const clients = new Map();
let wss = null;

/** 把 WebSocketServer 挂到已有 HTTP server 上, 只接管 /api/upload/ws 路径 */
function attach(server) {
  wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', (req, socket, head) => {
    let pathname;
    try { pathname = new URL(req.url, 'http://localhost').pathname; } catch { return socket.destroy(); }
    if (pathname !== '/api/upload/ws') return socket.destroy(); // 非本服务路径交给其他 upgrade 处理器

    // 鉴权: token 走 query; currentUser 会回查数据库, 用户被删/降级即时失效
    const token = String(new URL(req.url, 'http://localhost').searchParams.get('token') || '');
    authService.currentUser(token).catch(() => null).then((user) => {
      if (!user || !wss) return socket.destroy();
      wss.handleUpgrade(req, socket, head, (ws) => {
        ws.userName = user.name;
        wss.emit('connection', ws, req);
      });
    });
  });

  wss.on('connection', (ws) => {
    let set = clients.get(ws.userName);
    if (!set) { set = new Set(); clients.set(ws.userName, set); }
    set.add(ws);
    send(ws, { type: 'connected', at: Date.now() });
    console.log(`[upload-ws] ${ws.userName} 已连接, 在线: ${count()}`);

    ws.on('close', () => {
      set.delete(ws);
      if (set.size === 0) clients.delete(ws.userName);
      console.log(`[upload-ws] ${ws.userName} 已断开, 在线: ${count()}`);
    });
    ws.on('error', () => { /* 断开由 close 事件统一清理 */ });
  });

  // 心跳: ping 帧, 浏览器自动 pong(原生 WebSocket 协议行为)
  const timer = setInterval(() => {
    if (!wss) return;
    for (const ws of wss.clients) {
      if (ws.readyState === WebSocket.OPEN) {
        try { ws.ping(); } catch { /* 下次推送或 close 时清理 */ }
      }
    }
  }, 25_000);
  if (timer.unref) timer.unref();
}

/** 推送给指定用户的所有连接; 返回送达连接数 */
function pushTo(userName, event) {
  const set = clients.get(userName);
  if (!set) return 0;
  let n = 0;
  for (const ws of set) {
    if (send(ws, event)) n += 1;
  }
  return n;
}

/** 推送上传任务状态(便捷方法) */
function pushStatus(userName, uploadId, status, extra = {}) {
  return pushTo(userName, { type: 'upload:status', uploadId, status, ...extra, at: Date.now() });
}

function send(ws, event) {
  if (ws.readyState !== WebSocket.OPEN) return false;
  try { ws.send(JSON.stringify(event)); return true; } catch { return false; }
}

function count() {
  let n = 0;
  for (const set of clients.values()) n += set.size;
  return n;
}

module.exports = { attach, pushTo, pushStatus, count };
