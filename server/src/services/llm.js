// 大模型调用封装: 只读取环境变量, 源码不保留任何凭据。
// 使用 OpenAI 兼容的 /chat/completions, 因此接入 DeepSeek 等厂商无需新增 SDK。
// 流式输出逐块回调给路由层, 由路由层写成 SSE 事件推送到浏览器。

require('../config/loadEnv');

const DEFAULT_BASE_URL = 'https://api.deepseek.com';
const DEFAULT_MODEL = 'deepseek-flash';
const REQUEST_TIMEOUT = 120_000;

function getConfig() {
  return {
    baseUrl: (process.env.LLM_BASE_URL || DEFAULT_BASE_URL).replace(/\/+$/, ''),
    model: process.env.LLM_MODEL || DEFAULT_MODEL,
    apiKey: process.env.LLM_API_KEY || '',
  };
}

// 强约束 Prompt: 只能依据检索片段作答, 必须标注来源, 无依据时明确拒绝。
function buildMessages(question, chunks) {
  const context = (chunks || []).map((c, i) => (
    `[${i + 1}] 来源: ${c.source || '未知文件'} | 章节: ${c.section || '正文'}\n${c.content}`
  )).join('\n\n');

  const system = [
    '你是「树屋知识库」助手, 只依据下面提供的知识片段回答用户问题。',
    '规则:',
    '1. 不得使用知识片段之外的信息, 不得编造事实、接口、路径或参数;',
    '2. 每个结论后用 [来源: 序号] 标注依据, 序号对应片段编号;',
    '3. 若片段不足以回答, 直接回复「知识库中未找到相关内容, 请补充文档后重试」;',
    '4. 使用简体中文, 用 Markdown 输出, 保持简洁。',
    '',
    '知识片段:',
    context || '（无可用片段）',
  ].join('\n');

  return [
    { role: 'system', content: system },
    { role: 'user', content: String(question || '').slice(0, 4000) },
  ];
}

/**
 * 流式提问
 * @param {object} options
 * @param {string} options.question 用户问题
 * @param {Array} options.chunks 检索到的知识片段
 * @param {Function} options.onDelta 每次模型输出增量时调用 delta => void
 * @param {AbortSignal} [options.signal] 客户端断开信号
 * @returns {Promise<string>} 完整回答
 */
async function askStream({ question, chunks = [], onDelta = () => {}, signal }) {
  const { baseUrl, model, apiKey } = getConfig();
  if (!apiKey || apiKey === 'xxxxxxx') {
    throw new Error('大模型未配置: 请在 server/.env 设置 LLM_API_KEY');
  }

  const controller = new AbortController();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  let timedOut = false;
  const timer = setTimeout(() => { timedOut = true; controller.abort(); }, REQUEST_TIMEOUT);

  try {
    const payload = JSON.stringify({
      model,
      stream: true,
      temperature: 0.2,
      messages: buildMessages(question, chunks),
    });

    // 网络抖动是暂时性故障: 最多重试 3 次, 避免偶发 fetch failed 直接暴露给前端
    let resp;
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        resp = await fetch(`${baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${apiKey}`,
          },
          body: payload,
          signal: controller.signal,
        });
        break;
      } catch (e) {
        if (timedOut) throw new Error(`大模型请求超时（${REQUEST_TIMEOUT / 1000} 秒）`);
        if (controller.signal.aborted) throw e;
        if (attempt === 3) {
          throw new Error(`连接大模型失败：${e.message}。请检查服务器网络、LLM_BASE_URL 与 LLM_API_KEY`);
        }
        await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
      }
    }

    if (!resp.ok || !resp.body) {
      const text = await resp.text().catch(() => '');
      throw new Error(`大模型请求失败(${resp.status}): ${text.slice(0, 300)}`);
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder('utf-8');
    let buffer = '';
    let full = '';
    let finished = false;

    while (!finished) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true }).replace(/\r\n/g, '\n');

      let pos;
      while ((pos = buffer.indexOf('\n\n')) >= 0) {
        const block = buffer.slice(0, pos);
        buffer = buffer.slice(pos + 2);
        for (const line of block.split('\n')) {
          if (!line.startsWith('data:')) continue;
          const raw = line.slice(5).trim();
          if (raw === '[DONE]') { finished = true; continue; }
          try {
            const json = JSON.parse(raw);
            const delta = json.choices && json.choices[0] && json.choices[0].delta;
            const text = delta && delta.content;
            if (text) {
              full += text;
              onDelta(text);
            }
          } catch { /* 忽略非 JSON 心跳行 */ }
        }
      }
    }
    buffer += decoder.decode();

    if (!full) throw new Error('大模型未返回内容, 请稍后重试');
    return full;
  } finally {
    clearTimeout(timer);
  }
}

module.exports = { askStream, getConfig, buildMessages };
