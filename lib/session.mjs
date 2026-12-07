/* 页面会话层：连接到一个已打开的 tab，并在正确的 frame 里执行页面逻辑
 *
 * 解决的核心问题：学习通答题页是多层 iframe 套娃
 *   studentstudy > knowledge/cards > ananas/work > iframe#frame_content
 * 往顶层注入脚本读不到题。本层遍历全部 frame，用隔离 world 定向求值，
 * 自动定位到真正含题目的那一层，无需人工"点进 iframe"。
 *
 * 用 Page.createIsolatedWorld 而不是主 world 的原因：
 *  1. 能拿到确定的 contextId，不受 Runtime.executionContextCreated 事件时序影响
 *  2. grantUniveralAccess 允许跨域 iframe，绕开同源限制
 *  3. 隔离环境不污染页面全局变量；DOM 是共享的，事件照常冒泡到页面自己的委托处理器
 */
import { writeFileSync } from 'node:fs';
import { CdpConnection, CdpError, listTargets, sleep } from './cdp.mjs';

const WORLD_NAME = 'cx-skill';
const CHAOXING_URL = /chaoxing|mooc-ans|mooc2|edu\.chaoxing/i;

export class PageSession {
  constructor(conn, target) {
    this.conn = conn;
    this.target = target;
  }

  /** 连到最像作业页的那个 tab */
  static async attach({ port = 9222, host, urlMatch = CHAOXING_URL, titleMatch } = {}) {
    const all = await listTargets({ port, host });
    const pages = all.filter((t) => t.type === 'page' && !/^(devtools|chrome-extension):/.test(t.url));
    if (!pages.length) {
      throw new CdpError(
        '浏览器里没有可用的页面',
        '请先在浏览器中打开学习通作业页，再执行本命令。'
      );
    }
    const scored = pages
      .map((t) => ({ t, score: scoreTarget(t, urlMatch, titleMatch) }))
      .sort((a, b) => b.score - a.score);
    const best = scored[0];
    const conn = await CdpConnection.attach(best.t.webSocketDebuggerUrl);
    const session = new PageSession(conn, best.t);
    await session.init();
    session.candidates = scored.map((s) => ({ url: s.t.url, score: s.score, id: s.t.id }));
    return session;
  }

  async init() {
    /* 隔离 world 能操作 DOM，但看不到页面主世界定义的函数（submitForm / addChoice 等）。
       页面级的保存调用必须回到主世界，所以这里维护 frameId -> 主世界 contextId 的映射。
       Runtime.enable 会为所有已存在的执行上下文补发 created 事件，不需要额外手段。 */
    this._mainCtx = new Map();
    this.conn.on('Runtime.executionContextCreated', (p) => {
      const aux = p.context?.auxData || {};
      if (aux.frameId && aux.isDefault) this._mainCtx.set(aux.frameId, p.context.id);
    });
    this.conn.on('Runtime.executionContextDestroyed', (p) => {
      for (const [fid, cid] of this._mainCtx) {
        if (cid === p.executionContextId) this._mainCtx.delete(fid);
      }
    });
    await this.conn.send('Page.enable');
    await this.conn.send('Runtime.enable');
    await sleep(150);
  }

  /** 连接那一刻的地址快照。要实时地址用 currentUrl() */
  get url() { return this.target.url; }

  async currentUrl() {
    try {
      return await this.conn.evaluate('location.href', { timeout: 5000 });
    } catch {
      return this.target.url;
    }
  }

  /** 扁平化 frame 树，带上深度与父节点，便于报错时说明层级 */
  async frames() {
    const { frameTree } = await this.conn.send('Page.getFrameTree');
    const out = [];
    const walk = (node, depth, parentId) => {
      if (!node?.frame) return;
      out.push({
        id: node.frame.id,
        url: node.frame.url,
        name: node.frame.name || '',
        depth,
        parentId,
        securityOrigin: node.frame.securityOrigin,
      });
      for (const child of node.childFrames || []) walk(child, depth + 1, node.frame.id);
    };
    walk(frameTree, 0, null);
    return out;
  }

  /** 为一个 frame 建/取隔离 world，返回 executionContextId */
  async worldOf(frameId) {
    const { executionContextId } = await this.conn.send('Page.createIsolatedWorld', {
      frameId,
      worldName: WORLD_NAME,
      grantUniveralAccess: true, // Chrome 的历史拼写，少一个 s，不要"修正"
    });
    return executionContextId;
  }

  async evalInFrame(frameId, expression, opts = {}) {
    const contextId = await this.worldOf(frameId);
    return this.conn.evaluate(expression, { ...opts, contextId });
  }

  /** 在 frame 的主世界求值，能访问页面自己定义的函数与变量 */
  async evalInMainWorld(frameId, expression, opts = {}) {
    let contextId = this._mainCtx?.get(frameId);
    if (contextId === undefined) {
      await sleep(300); // frame 可能刚导航完，context 还在重建
      contextId = this._mainCtx?.get(frameId);
    }
    if (contextId === undefined) {
      throw new CdpError(
        '找不到该 frame 的主世界执行上下文',
        'frame 可能刚导航完成。重试一次；仍失败就改用 reload 后的新 frame id。'
      );
    }
    return this.conn.evaluate(expression, { ...opts, contextId });
  }

  /**
   * 在所有 frame 上试一个探测表达式，返回命中的 frame 列表。
   * 探测表达式必须返回 falsy / 数字 0 表示"这里没有"。
   */
  async scanFrames(probeExpr, { timeout = 4000 } = {}) {
    const frames = await this.frames();
    const hits = [];
    for (const f of frames) {
      try {
        const value = await this.evalInFrame(f.id, probeExpr, { timeout });
        if (value) hits.push({ frame: f, value });
      } catch {
        // 跨域 / 已卸载 / about:blank 的 frame 会失败，属于正常情况
      }
    }
    return hits;
  }

  /**
   * 在命中最多的那个 frame 里执行正式逻辑。
   * probeExpr 返回一个数字权重（通常是题目数量），取最大者。
   */
  async runInBestFrame(probeExpr, expression, opts = {}) {
    const hits = await this.scanFrames(probeExpr, { timeout: opts.probeTimeout ?? 4000 });
    if (!hits.length) {
      throw new CdpError(
        '所有 frame 都没找到目标节点',
        '页面可能不是作答页（列表页/结果页/首页），或结构已改版。先跑 frames 子命令看结构。'
      );
    }
    const weight = (v) => (typeof v === 'number' ? v : Array.isArray(v) ? v.length : 1);
    hits.sort((a, b) => weight(b.value) - weight(a.value));
    const best = hits[0];
    const result = await this.evalInFrame(best.frame.id, expression, opts);
    return {
      result,
      frame: { id: best.frame.id, url: best.frame.url, depth: best.frame.depth, name: best.frame.name },
      frameHits: hits.map((h) => ({
        url: h.frame.url,
        depth: h.frame.depth,
        weight: weight(h.value),
      })),
    };
  }

  async reload({ timeout = 45000, settle = 400 } = {}) {
    /* 考试页常挂 beforeunload 确认框，不处理会让 reload 一直卡到超时。
       只在 reload 期间自动接受，不全局接管——提交确认框仍必须由人/上层决策。 */
    const off = this.conn.on('Page.javascriptDialogOpening', async () => {
      try { await this.conn.send('Page.handleJavaScriptDialog', { accept: true }); } catch {}
    });
    try {
      const loaded = this.conn.waitFor('Page.loadEventFired', { timeout });
      await this.conn.send('Page.reload', { ignoreCache: false });
      await loaded;
      await sleep(settle); // 给页面的异步渲染留一点时间
    } finally {
      off();
    }
  }

  async goto(url, { timeout = 45000 } = {}) {
    const loaded = this.conn.waitFor('Page.loadEventFired', { timeout });
    await this.conn.send('Page.navigate', { url });
    await loaded;
  }

  /** 走 CDP 截图，不依赖系统截图通道（避开 GUI 截图上传失败那类问题） */
  async screenshot(path, { fullPage = false, clip } = {}) {
    const params = { format: 'png', captureBeyondViewport: fullPage };
    if (clip) params.clip = { ...clip, scale: 1 };
    const { data } = await this.conn.send('Page.captureScreenshot', params, { timeout: 30000 });
    writeFileSync(path, Buffer.from(data, 'base64'));
    return path;
  }

  async title() {
    try {
      return await this.conn.evaluate('document.title', { timeout: 5000 });
    } catch {
      return '';
    }
  }

  close() { this.conn.close(); }
}

function scoreTarget(t, urlMatch, titleMatch) {
  let s = 0;
  if (urlMatch && urlMatch.test(t.url)) s += 100;
  if (/dowork|work\/dowork|exam\/test|reVersionTestStartNew|knowledge\/cards/.test(t.url)) s += 50;
  if (/work\/list|mycourse|i\.chaoxing\.com\/?$/.test(t.url)) s -= 30;
  if (t.url === 'about:blank') s -= 100;
  if (titleMatch && titleMatch.test(t.title || '')) s += 40;
  if (t.attached) s -= 5;
  return s;
}
