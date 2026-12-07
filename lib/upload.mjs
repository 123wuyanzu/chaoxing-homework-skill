/* 文件上传（学习通"上传作品"这类 Vue 上传组件）
 *
 * 为什么单独抽出来：这个环节今天翻了三次车，原因是把"页面显示上传成功"当成成功。
 * 真实判据有三层：接口返回的 objectId 非空 → 点确定后 DOM 出现已保存标志 → reload 后仍在。
 *
 * 四层设计：
 *   1. 绝不主动开 Page.setInterceptFileChooserDialog —— 开了不关会让 Vue 拿到空选择结果，
 *      表现是"弹窗关了、文件却没了"。
 *   2. 不点"选择本地文件"：input[type=file] 通常一直存在，点它只是多余动作 + 引入风险。
 *   3. 判据用接口返回（state=SUCCESS 且 url 非空），不用 UI 文案。
 *   4. 点确定后用 reload 复核，前端残留不算保存成功。
 */

import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { UPLOAD } from './selectors.mjs';
import { pythonCmd } from './env.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OCR_SCRIPT = resolve(HERE, '..', 'scripts', 'ocr.py');
// 自动探测 py / python3 / python，不再硬编码 'py'（消除「必须有 py 启动器」的限制）
const PY = pythonCmd() || 'py';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export const DEFAULT_PROFILE = { ...UPLOAD };

/** 对截图做 OCR，判断是否出现指定短词 */
function ocrMatch(imagePath, expect, lang = 'zh-Hans-CN') {
  const r = spawnSync(PY, [OCR_SCRIPT, '--image', imagePath, '--expect', expect, '--lang', lang], {
    encoding: 'utf8',
    timeout: 60000,
  });
  try {
    const j = JSON.parse((r.stdout || '').trim());
    if (j.error) return { ok: false, error: j.error };
    return { ok: j.matched === true, chars: j.chars, coverage: j.charCoverage };
  } catch {
    return { ok: false, error: `OCR 无法解析: ${(r.stdout || r.stderr || '').slice(0, 80)}` };
  }
}

async function textOf(conn) {
  try {
    return (await conn.evaluate('document.body.innerText')) || '';
  } catch {
    return '';
  }
}

async function waitForText(conn, re, timeout = 20000, interval = 500) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (re.test(await textOf(conn))) return true;
    await sleep(interval);
  }
  return false;
}

/** 真实鼠标点击：click() 与 dispatchEvent 都可能被框架忽略 */
async function realClick(conn, selector) {
  const pos = await conn.evaluate(`(() => {
    const el = [...document.querySelectorAll(${JSON.stringify(selector)})]
      .filter((e) => e.offsetWidth || e.offsetHeight).pop();
    if (!el) return null;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) };
  })()`);
  if (!pos) return false;
  await conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y, buttons: 0 });
  await sleep(120);
  await conn.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(90);
  await conn.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', buttons: 0, clickCount: 1 });
  return true;
}

/** 上传成功检测：DOM 快判优先（几十毫秒），OCR 兜底（约 0.5s/次）。
 *  为什么要 OCR：判据全押在 DOM 文案上时，组件一改版（文案换节点、挪进 canvas）就全瞎。
 *  有 OCR 兜底，只要画面上还显示"上传成功"，就能判出来。 */
async function waitForUploadSuccess(session, p, timeout = 20000) {
  const conn = session.conn;
  const t0 = Date.now();
  let lastOcr = null;
  let ocrTried = 0;

  while (Date.now() - t0 < timeout) {
    // 1) DOM 快判
    if (p.successTextRe.test(await textOf(conn))) {
      return { ok: true, via: 'dom', ocrTried };
    }
    // 2) OCR 兜底：首次 1.2s 后介入，之后每 2.5s 一次，避免频繁截图拖慢
    const now = Date.now();
    if (now - t0 > 1200 && (!lastOcr || now - lastOcr.at > 2500)) {
      const png = join(tmpdir(), `cx-upload-${now}.png`);
      try {
        await session.screenshot(png);
        const r = ocrMatch(png, p.successTextOcr);
        ocrTried++;
        lastOcr = { at: Date.now(), ...r };
        if (r.ok) return { ok: true, via: 'ocr', chars: r.chars, ocrTried };
      } catch {
        /* 截图失败就继续等 DOM */
      }
    }
    await sleep(400);
  }
  return { ok: false, via: 'timeout', lastOcr, ocrTried };
}

async function findFileInput(conn) {
  await conn.send('DOM.enable');
  const { root } = await conn.send('DOM.getDocument', { depth: -1 });
  const { nodeId } = await conn.send('DOM.querySelector', { nodeId: root.nodeId, selector: 'input[type=file]' });
  return nodeId || null;
}

/**
 * @param {PageSession} session
 * @param {string} filePath 绝对路径
 * @param {object} options 覆盖 DEFAULT_PROFILE
 * @returns {Promise<{ok:boolean, stage:string, objectId:string|null, apiOk:boolean|null,
 *                    domSaved:boolean, persisted:boolean, reason:string|null, evidence:object}>}
 */
export async function uploadReport(session, filePath, options = {}) {
  const p = { ...DEFAULT_PROFILE, ...options };
  const conn = session.conn;

  const result = {
    ok: false, stage: 'init', objectId: null, apiOk: null,
    domSaved: false, persisted: false, reason: null, evidence: {},
  };

  // 第 1 层：确保没有残留的文件选择器拦截
  try {
    await conn.send('Page.setInterceptFileChooserDialog', { enabled: false });
  } catch {
    /* 老版本 Chrome 可能不支持，忽略 */
  }

  // 抓上传接口响应
  let uploadReqId = null;
  const off = conn.on('Network.responseReceived', (ev) => {
    if (p.uploadApiRe.test(ev.response.url)) uploadReqId = ev.requestId;
  });
  await conn.send('Network.enable');

  try {
    // 第 2 层：直接注入，不点按钮
    let nodeId = await findFileInput(conn);
    if (!nodeId) {
      // 兜底：某些组件的 input 是点击后才插入的，此时才点（仍不开拦截）
      const fired = await conn.evaluate(`(() => {
        const el = [...document.querySelectorAll('a,div,span,button')]
          .find((e) => ${p.triggerTextRe}.test((e.innerText || '').trim()) && (e.offsetWidth || e.offsetHeight));
        if (el) { el.click(); return true; }
        return false;
      })()`);
      if (!fired) {
        result.stage = 'inject';
        result.reason = '页面上没有 input[type=file]，也没找到"选择本地文件"按钮';
        return result;
      }
      await sleep(900);
      nodeId = await findFileInput(conn);
      if (!nodeId) {
        result.stage = 'inject';
        result.reason = '点击后仍找不到 input[type=file]';
        return result;
      }
    }

    await conn.send('DOM.setFileInputFiles', { files: [filePath], nodeId });

    // 第 3 层：判据优先级 = 接口响应 > DOM 文案 > OCR
    //
    // 教训（来自真实新用户反馈）：注入后 UI 可能显示「等待上传…」然后列表变「共 0 个」，
    // 看着就是失败；实际服务端已返回 state=SUCCESS 并自动把卡片插进编辑器。
    // 因此 **DOM 文案不能作为唯一判据**，接口才是真相。反过来，接口明确失败时也不该再等 DOM。
    const uiUp = await waitForUploadSuccess(session, p, 20000);
    result.evidence.uploadDetectedVia = uiUp.via;
    if (uiUp.ocrTried) result.evidence.ocrTried = uiUp.ocrTried;

    // 先读接口响应（不等 DOM 结果）
    if (uploadReqId) {
      try {
        const body = await conn.send('Network.getResponseBody', { requestId: uploadReqId });
        const j = JSON.parse(body.body);
        result.evidence.uploadResponse = {
          state: j.state, size: j.size, fileSize: j.fileSize,
          url: j.url, fileType: j.fileType,
        };
        result.objectId = j.url || null;
        result.apiOk = j.state === 'SUCCESS' && !!j.url;
      } catch (e) {
        result.evidence.uploadResponseError = String(e.message).slice(0, 120);
      }
    } else {
      result.apiOk = null;
    }

    // 接口明确失败 → 立刻失败，不必再看 DOM
    if (result.apiOk === false) {
      result.stage = 'upload-api';
      const r = result.evidence.uploadResponse || {};
      result.reason = `上传接口返回 state=${r.state || '?'}，url=${r.url || '(空)'}（url 为空表示服务端没接收文件）`;
      return result;
    }

    // 接口成功但 DOM 未命中 → 正常现象（前端渲染延迟 / 列表显示"共 0 个"），继续往下点确定
    // 接口未捕获且 DOM 也未命中 → 两边都无法确认，才判失败
    if (!uiUp.ok && result.apiOk !== true) {
      result.stage = 'upload-api';
      result.reason = `20s 内未检测到"上传成功"，且未捕获到上传接口响应（DOM 未命中，OCR 尝试 ${uiUp.ocrTried} 次）`;
      if (uiUp.lastOcr) result.evidence.lastOcr = uiUp.lastOcr;
      return result;
    }

    // 第 4 层：点确定 → DOM 校验 → reload 复核
    const clicked = await realClick(conn, p.confirmSelector);
    if (!clicked) {
      result.stage = 'confirm';
      result.reason = '找不到"确定"按钮';
      return result;
    }
    await sleep(3200);
    result.domSaved = p.persistedRe.test(await textOf(conn));

    await session.reload();
    await sleep(3000);
    result.persisted = p.persistedRe.test(await textOf(conn));

    result.ok = result.persisted;
    result.stage = result.persisted ? 'persist' : 'persist-failed';
    if (!result.persisted) {
      result.reason = result.domSaved
        ? '点确定后 DOM 有保存标志，但刷新后消失：前端假保存'
        : '点确定后既无保存标志，刷新也无：确定未生效';
    }
    return result;
  } finally {
    off();
  }
}

/* ============================================================
 * 路径 B：UEditor 编辑器内嵌附件
 *
 * 与路径 A（页面级 Vue 上传组件）的差别：
 *   - 入口在 UEditor 工具栏，按钮是运行期生成的 edui 类名
 *   - 点击必须真实鼠标事件（element.click() 完全无效）
 *   - 上传控件在独立 iframe（attachment.html）里，主文档查询看不到
 *   - 有两个同名 input[name=file]，注两个会插两张卡片
 *   - UI 显示「等待上传…」→「共 0 个」是假失败，成功判据只有接口
 * ============================================================ */

/** 按坐标真实点击（UEditor 按钮和弹窗按钮都只认这个） */
async function clickAt(conn, pos) {
  await conn.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: pos.x, y: pos.y, buttons: 0 });
  await sleep(100);
  await conn.send('Input.dispatchMouseEvent', { type: 'mousePressed', x: pos.x, y: pos.y, button: 'left', buttons: 1, clickCount: 1 });
  await sleep(80);
  await conn.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: pos.x, y: pos.y, button: 'left', buttons: 0, clickCount: 1 });
}

/** 找文件输入框，含 iframe 内部的。
 *
 *  为什么不能只用 DOM.getDocument({pierce:true})：
 *  pierce 展开的是 shadow DOM，iframe 的内容需要用 DOM.describeNode 拿 contentDocument 再查。
 *  实测 pierce 方式在附件弹窗上拿不到 input，必须走 contentDocument。
 *
 *  优先查 src 含 attachment/upload 的 iframe，没有再退回全部 iframe——
 *  避免页面上的广告/统计 iframe 拖慢遍历。 */
async function findFileInputsPierce(conn) {
  await conn.send('DOM.enable');
  const { root } = await conn.send('DOM.getDocument', { depth: 0 });

  const query = async (nodeId, selector) => {
    try {
      const { nodeIds } = await conn.send('DOM.querySelectorAll', { nodeId, selector });
      return nodeIds || [];
    } catch {
      return [];
    }
  };

  const found = [];

  // 主文档自己的 input（不在 iframe 里的场景）
  for (const nodeId of await query(root.nodeId, 'input[type=file]')) {
    found.push({ nodeId, scope: 'main' });
  }

  // iframe 内部：先精确匹配，再退回全部
  let iframeIds = await query(root.nodeId, 'iframe[src*="attachment"], iframe[src*="upload"]');
  if (!iframeIds.length) iframeIds = await query(root.nodeId, 'iframe');

  for (const iframeId of iframeIds) {
    try {
      const { node } = await conn.send('DOM.describeNode', { nodeId: iframeId, depth: 1 });
      const docNodeId = node.contentDocument && node.contentDocument.nodeId;
      if (!docNodeId) continue; // 跨域隔离时拿不到，跳过
      for (const nodeId of await query(docNodeId, 'input[type=file]')) {
        found.push({ nodeId, scope: 'iframe' });
      }
    } catch {
      /* 单个 iframe 读不到不影响其他 */
    }
  }

  // 补属性，供调用方判断该注哪个
  for (const f of found) {
    try {
      const { node } = await conn.send('DOM.describeNode', { nodeId: f.nodeId, depth: 0 });
      const a = node.attributes || [];
      const map = {};
      for (let i = 0; i < a.length; i += 2) map[a[i]] = a[i + 1];
      f.name = map.name || '';
      f.accept = map.accept || '';
      f.type = (map.type || '').toLowerCase();
    } catch {
      /* ignore */
    }
  }

  return found.filter((f) => !f.type || f.type === 'file');
}

/** 找工具栏附件按钮，返回中心坐标（按选择器优先级依次试） */
async function findEditorAttachButton(conn, selectorList) {
  return conn.evaluate(`(() => {
    const sels = ${JSON.stringify(selectorList)};
    for (const s of sels) {
      const el = [...document.querySelectorAll(s)].find((e) => e.offsetWidth || e.offsetHeight);
      if (el) {
        el.scrollIntoView({ block: 'center' });
        const r = el.getBoundingClientRect();
        return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), sel: s };
      }
    }
    return null;
  })()`);
}

/** 在弹窗内按文字找按钮（UEditor 弹窗按钮没有稳定 class） */
async function findDialogButtonByText(conn, dialogSel, textRe) {
  return conn.evaluate(`(() => {
    const re = ${textRe};
    const dlgs = [...document.querySelectorAll(${JSON.stringify(dialogSel)})]
      .filter((d) => d.offsetWidth || d.offsetHeight);
    const dlg = dlgs[dlgs.length - 1];
    if (!dlg) return null;
    const btns = [...dlg.querySelectorAll('a, button, .edui-button, span')]
      .filter((b) => (b.offsetWidth || b.offsetHeight) && !b.querySelector('a, button'));
    const hit = btns.find((b) => re.test((b.innerText || '').trim()));
    if (!hit) return null;
    hit.scrollIntoView({ block: 'center' });
    const r = hit.getBoundingClientRect();
    return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2), text: (hit.innerText || '').trim() };
  })()`);
}

/** 数编辑器里已插入的附件卡片数（幂等用：重复上传会插多张） */
async function countEditorCards(conn) {
  try {
    return await conn.evaluate(`(() => {
      const box = document.querySelector('.questionLi') || document.body;
      const insts = Object.values((window.UE && window.UE.instants) || {});
      const ed = insts.find((e) => e.textarea && box.contains(e.textarea));
      if (!ed) return -1;
      const html = ed.getContent() || '';
      const re = ${UPLOAD.editorCardRe};
      return (html.match(re) || []).length;
    })()`);
  } catch {
    return -1;
  }
}

/** 等上传接口返回。UEditor 弹窗不会显示"上传成功"，接口是唯一判据。 */
async function waitUploadResponse(conn, getReqId, timeout = 30000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    const id = getReqId();
    if (id) {
      try {
        const body = await conn.send('Network.getResponseBody', { requestId: id });
        const j = JSON.parse(body.body);
        return {
          got: true, state: j.state, url: j.url || null,
          raw: { size: j.size, fileSize: j.fileSize, fileType: j.fileType },
        };
      } catch {
        /* body 还没就绪，继续等 */
      }
    }
    await sleep(500);
  }
  return { got: false };
}

/**
 * 路径 B：上传到 UEditor 编辑器内嵌附件。
 * @returns {Promise<{ok:boolean, stage:string, objectId:string|null, apiOk:boolean|null,
 *                    cardsBefore:number, cardsAfter:number, duplicate:boolean,
 *                    reason:string|null, evidence:object}>}
 */
export async function uploadToEditor(session, filePath, options = {}) {
  const p = { ...DEFAULT_PROFILE, ...options };
  const conn = session.conn;
  const result = {
    ok: false, stage: 'init', objectId: null, apiOk: null,
    cardsBefore: -1, cardsAfter: -1, duplicate: false, reason: null, evidence: {},
  };

  try {
    await conn.send('Page.setInterceptFileChooserDialog', { enabled: false });
  } catch { /* 旧版 Chrome 忽略 */ }

  let uploadReqId = null;
  const off = conn.on('Network.responseReceived', (ev) => {
    if (p.uploadApiRe.test(ev.response.url)) uploadReqId = ev.requestId;
  });
  await conn.send('Network.enable');

  try {
    // 幂等：先数已有卡片，避免重复插入
    result.cardsBefore = await countEditorCards(conn);
    if (result.cardsBefore > 0) {
      result.duplicate = true;
      result.evidence.duplicateWarning =
        `编辑器里已有 ${result.cardsBefore} 张附件卡片，本次上传会再插一张。先确认是否真的需要再传。`;
    }

    // 找工具栏按钮并真实点击
    const sels = p.editorAttachBtn.split(',').map((s) => s.trim()).filter(Boolean);
    const btnPos = await findEditorAttachButton(conn, sels);
    if (!btnPos) {
      result.stage = 'no-toolbar';
      result.reason = 'UEditor 工具栏里没找到附件按钮（.edui-for-attachment_new）';
      return result;
    }
    result.evidence.button = btnPos.sel;
    await clickAt(conn, btnPos);
    await sleep(1600);

    // 穿透 iframe 找 input
    const inputs = await findFileInputsPierce(conn);
    if (!inputs.length) {
      result.stage = 'no-input';
      result.reason = '附件弹窗里没找到 input[type=file]（弹窗未打开或结构变了）';
      return result;
    }
    result.evidence.inputCount = inputs.length;
    result.evidence.inputs = inputs.map((i) => ({ name: i.name, accept: i.accept }));

    // 只注第一个：两个同名 input 都注会插两张卡片
    try {
      await conn.send('DOM.setFileInputFiles', { files: [filePath], nodeId: inputs[0].nodeId });
    } catch (e) {
      // 备用：pierce 出来的 nodeId 某些版本不认，转 objectId 再试
      const { object } = await conn.send('DOM.resolveNode', { nodeId: inputs[0].nodeId });
      await conn.send('DOM.setFileInputFiles', { files: [filePath], objectId: object.objectId });
      result.evidence.nodeIdFallback = String(e.message).slice(0, 80);
    }

    // 等接口（DOM 的"共 0 个"不可信）
    const api = await waitUploadResponse(conn, () => uploadReqId, 30000);
    if (!api.got) {
      result.stage = 'upload-api';
      result.reason = '30s 内没抓到上传接口响应（文件可能没进 input，或接口路径变了）';
      return result;
    }
    result.evidence.uploadResponse = { state: api.state, url: api.url, ...api.raw };
    result.objectId = api.url;
    result.apiOk = api.state === 'SUCCESS' && !!api.url;

    if (!result.apiOk) {
      result.stage = 'upload-api';
      result.reason = `上传接口返回 state=${api.state}，url=${api.url || '(空)'}（url 为空表示服务端没接收）`;
      return result;
    }

    // 点确定
    const okPos = await findDialogButtonByText(conn, p.editorDialog, p.editorConfirmTextRe);
    if (!okPos) {
      result.stage = 'confirm';
      result.reason = '弹窗里找不到"确定"按钮';
      return result;
    }
    await clickAt(conn, okPos);
    await sleep(2500);

    // 校验卡片是否真的插进编辑器
    result.cardsAfter = await countEditorCards(conn);
    const inserted = result.cardsAfter > result.cardsBefore;
    result.ok = inserted;
    result.stage = inserted ? 'inserted' : 'insert-failed';
    if (!inserted) {
      result.reason = `接口成功但编辑器卡片数没增加（before=${result.cardsBefore}, after=${result.cardsAfter}）`;
    }
    return result;
  } finally {
    off();
  }
}
