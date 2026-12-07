/* 零依赖 Chrome DevTools Protocol 客户端
 * 依赖：Node >= 22（内置 fetch + 全局 WebSocket），无需 npm install
 *
 * 设计原则：这一层只负责"和浏览器说话"，不含任何学习通业务逻辑。
 */
const DEFAULT_HOST = '127.0.0.1';
const DEFAULT_PORT = 9222;

export const endpointOf = ({ host = DEFAULT_HOST, port = DEFAULT_PORT } = {}) =>
  `http://${host}:${port}`;

export class CdpError extends Error {
  constructor(message, hint = '') {
    super(message);
    this.name = 'CdpError';
    this.hint = hint;
  }
}

/** 端口是否已经在监听，并返回浏览器版本 */
export async function probeVersion(opts = {}) {
  let res;
  try {
    res = await fetch(`${endpointOf(opts)}/json/version`, {
      signal: AbortSignal.timeout(3000),
    });
  } catch (e) {
    throw new CdpError(
      `连不上 CDP 端口 ${opts.port ?? DEFAULT_PORT}`,
      '浏览器未以 --remote-debugging-port 启动，或端口不一致。先跑 scripts/launch.mjs 拉起浏览器。'
    );
  }
  if (!res.ok) throw new CdpError(`CDP 返回 HTTP ${res.status}`);
  return res.json();
}

/** 列出所有可调试目标（tab / iframe / service worker） */
export async function listTargets(opts = {}) {
  const res = await fetch(`${endpointOf(opts)}/json/list`, {
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new CdpError(`/json/list 返回 HTTP ${res.status}`);
  return res.json();
}

/** 新建 tab（新版 Chrome 要求 PUT） */
export async function newPage(url = 'about:blank', opts = {}) {
  const res = await fetch(
    `${endpointOf(opts)}/json/new?${encodeURIComponent(url)}`,
    { method: 'PUT', signal: AbortSignal.timeout(10000) }
  );
  if (!res.ok) throw new CdpError(`新建 tab 失败: HTTP ${res.status}`);
  return res.json();
}

export async function closePage(id, opts = {}) {
  try {
    await fetch(`${endpointOf(opts)}/json/close/${id}`);
  } catch {
    /* 关不掉不算错误 */
  }
}

/** 单条 CDP 连接的封装：负责 id 匹配、事件订阅、超时与错误归一 */
export class CdpConnection {
  #ws;
  #nextId = 0;
  #pending = new Map();
  #handlers = new Map();
  #closed = false;

  static async attach(wsUrl, { timeout = 15000 } = {}) {
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        try { ws.close(); } catch {}
        reject(new CdpError(`WebSocket 连接超时 ${timeout}ms`, wsUrl));
      }, timeout);
      ws.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
      ws.addEventListener('error', () => {
        clearTimeout(timer);
        reject(new CdpError(`WebSocket 连接失败: ${wsUrl}`, '目标 tab 可能已关闭，重新跑一次。'));
      }, { once: true });
    });
    return new CdpConnection(ws);
  }

  constructor(ws) {
    this.#ws = ws;
    ws.addEventListener('message', (e) => this.#dispatch(e));
    ws.addEventListener('close', () => {
      this.#closed = true;
      for (const p of this.#pending.values()) {
        p.reject(new CdpError('CDP 连接已关闭', '浏览器被关掉或 tab 崩溃。'));
      }
      this.#pending.clear();
    });
  }

  get closed() { return this.#closed; }

  #dispatch(event) {
    let msg;
    try { msg = JSON.parse(event.data); } catch { return; }
    if (msg.id !== undefined) {
      const p = this.#pending.get(msg.id);
      if (!p) return;
      this.#pending.delete(msg.id);
      if (msg.error) {
        p.reject(new CdpError(`${msg.error.message} (code ${msg.error.code})`, msg.error.data || ''));
      } else {
        p.resolve(msg.result);
      }
      return;
    }
    for (const h of this.#handlers.get(msg.method) || []) {
      try { h(msg.params); } catch { /* handler 异常不污染主流程 */ }
    }
  }

  on(method, handler) {
    if (!this.#handlers.has(method)) this.#handlers.set(method, new Set());
    this.#handlers.get(method).add(handler);
    return () => this.#handlers.get(method)?.delete(handler);
  }

  /** 等某个事件，超时抛错 */
  waitFor(method, { timeout = 30000, filter = () => true } = {}) {
    return new Promise((resolve, reject) => {
      const off = this.on(method, (params) => {
        if (!filter(params)) return;
        clearTimeout(timer);
        off();
        resolve(params);
      });
      const timer = setTimeout(() => {
        off();
        reject(new CdpError(`等待事件超时 ${timeout}ms: ${method}`));
      }, timeout);
    });
  }

  send(method, params = {}, { timeout = 30000 } = {}) {
    if (this.#closed) return Promise.reject(new CdpError('CDP 连接已关闭'));
    const id = ++this.#nextId;
    const payload = JSON.stringify({ id, method, params });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        reject(new CdpError(`CDP 调用超时 ${timeout}ms: ${method}`, '页面可能卡死，或该 frame 已卸载。'));
      }, timeout);
      this.#pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.#ws.send(payload);
    });
  }

  /**
   * 在指定执行上下文里求值并取回结构化结果。
   * contextId 省略时用主 world（能访问页面自己的 JS 变量）。
   */
  async evaluate(expression, { contextId, awaitPromise = true, timeout = 60000, returnByValue = true } = {}) {
    const params = { expression, awaitPromise, returnByValue };
    if (contextId !== undefined) params.contextId = contextId;
    const r = await this.send('Runtime.evaluate', params, { timeout });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails;
      const desc =
        d.exception?.description ||
        d.exception?.value ||
        d.text ||
        '未知异常';
      throw new CdpError(`页面脚本抛错: ${String(desc).split('\n')[0]}`, String(desc).slice(0, 500));
    }
    if (returnByValue && r.result?.unserializableValue) {
      throw new CdpError(`结果无法序列化: ${r.result.unserializableValue}`);
    }
    return r.result?.value;
  }

  close() {
    try { this.#ws.close(); } catch {}
  }
}

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
