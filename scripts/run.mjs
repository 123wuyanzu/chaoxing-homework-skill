#!/usr/bin/env node
/* 学习通作业 CLI —— 通道层
 *
 * 页面逻辑在 scripts/cx-page.js，本文件只负责：连浏览器 → 选对 frame → 注入 → 取回结果。
 *
 * 用法：
 *   node scripts/run.mjs info
 *   node scripts/run.mjs frames
 *   node scripts/run.mjs probe
 *   node scripts/run.mjs fill    --answers answers.json
 *   node scripts/run.mjs audit   --answers answers.json
 *   node scripts/run.mjs cycle   --answers answers.json    # 推荐：一条命令走完 P0 协议
 *   node scripts/run.mjs shot    --out 01_作答页.png
 *
 * 通用参数：--port 9222  --host 127.0.0.1  --quiet
 *
 * 退出码：0 成功 / 1 业务失败（审计不一致、被拦截）/ 2 环境或连接错误
 */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdpError, probeVersion } from '../lib/cdp.mjs';
import { PageSession } from '../lib/session.mjs';
import { uploadReport, uploadToEditor } from '../lib/upload.mjs';
import { DOM, forPage } from '../lib/selectors.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const PAGE_SRC = resolve(HERE, 'cx-page.js');
const PROBE_EXPR = `document.querySelectorAll('${DOM.questionRoot}').length`;

/* ---------- 参数 ---------- */
function parseArgs(argv) {
  const [cmd = 'info', ...rest] = argv;
  const opts = { cmd, port: 9222, host: '127.0.0.1', quiet: false, answers: null, out: null, file: null, mode: 'auto' };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--port') opts.port = Number(rest[++i]);
    else if (a === '--host') opts.host = rest[++i];
    else if (a === '--answers') opts.answers = rest[++i];
    else if (a === '--out') opts.out = rest[++i];
    else if (a === '--file') opts.file = rest[++i];
    else if (a === '--mode') opts.mode = rest[++i]; // upload: auto | page | editor
    else if (a === '--quiet') opts.quiet = true;
    else if (a.startsWith('--')) throw new CdpError(`未知参数 ${a}`);
    else if (!opts.out) opts.out = a; // 允许 shot 后面直接跟路径
  }
  return opts;
}

function loadAnswers(path) {
  if (!path) throw new CdpError('缺少 --answers answers.json', '答案表格式：{"1":"D","2":"AC","3":"true"}');
  let raw;
  try {
    raw = readFileSync(resolve(process.cwd(), path), 'utf8');
  } catch (e) {
    throw new CdpError(`读不到答案表: ${path}`, '先按 SKILL.md 的格式把答案落盘再跑。');
  }
  let data;
  try {
    data = JSON.parse(raw.replace(/^\uFEFF/, ''));
  } catch (e) {
    throw new CdpError(`答案表不是合法 JSON: ${e.message}`);
  }
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new CdpError('答案表必须是一个对象，键为页面题号');
  }
  const bad = Object.entries(data).filter(([, v]) => typeof v !== 'string' && typeof v !== 'boolean');
  if (bad.length) {
    throw new CdpError(`答案值必须是字符串: ${bad.map(([k]) => k).join(', ')}`);
  }
  return data;
}

/* ---------- 注入 ---------- */
const PREVIEW_RE = /exam\/preview|examRelationId=/;

/** 顶层页面地址：必须在主 world 读，frame 内的 location.href 只是 iframe 自己的地址 */
async function topUrlOf(session) {
  try {
    return await session.conn.evaluate('location.href', { timeout: 5000 });
  } catch {
    return null;
  }
}

let pageSrcCache = null;
async function callPageLogic(session, mode, answers) {
  pageSrcCache ??= readFileSync(PAGE_SRC, 'utf8');
  const expr = `(${pageSrcCache})(${JSON.stringify(mode)}, ${JSON.stringify(answers || {})}, ${JSON.stringify(forPage())})`;
  let res;
  try {
    res = await session.runInBestFrame(PROBE_EXPR, expr, {
      timeout: 180000,
      probeTimeout: 4000,
    });
  } catch (e) {
    // "没找到题目"属于正常探测结果，不当作环境错误
    if (e instanceof CdpError && /都没找到目标节点/.test(e.message)) {
      res = {
        result: { mode, pageType: 'no-question', canAnswer: false, reason: e.message, hint: e.hint },
        frame: null,
        frameHits: [],
      };
    } else {
      throw e;
    }
  }
  res.result.topUrl = await topUrlOf(session);
  return res;
}

const BLOCKED_TYPES = new Set(['preview', 'unknown', 'no-question']);

/** 主观题：UEditor 实例注册在主世界（UE.instants），隔离 world 里访问不到。
 *  正确实例的判据是 textarea 归属本题块——不能按 'ueditor_0' 取，那是 iframe 内部 id，
 *  会拿到一个孤立的错误实例（写入后页面读不到）。 */
async function writeSubjectiveInMainWorld(session, frameId, items) {
  const payload = JSON.stringify(items.map((i) => ({ no: i.no, qid: i.qid, ans: i.ans })));
  const expr = `(async () => {
    const items = ${payload};
    const insts = Object.values((window.UE && window.UE.instants) || {});
    const results = [];
    for (const it of items) {
      let box = it.qid ? document.querySelector('.questionLi[data="' + it.qid + '"]') : null;
      if (!box) box = document.querySelector('.questionLi');
      const ed = insts.find((e) => e.textarea && box && box.contains(e.textarea));
      if (!ed) {
        /* 没有 UEditor 实例：退回普通 textarea（作业页常见，考试页少见）。
           注意 cx-page.js 已把主观题挂起不写，所以这里必须兜住，否则该题等于没填。 */
        const ta = box && box.querySelector(${JSON.stringify(DOM.textarea)});
        if (ta) {
          ta.value = String(it.ans);
          ta.dispatchEvent(new Event('input', { bubbles: true }));
          ta.dispatchEvent(new Event('change', { bubbles: true }));
          ta.blur();
          results.push({ no: it.no, ok: (ta.value || '').length > 0, kind: 'textarea', len: (ta.value || '').length });
        } else {
          results.push({ no: it.no, ok: false, why: 'no-editor-and-no-textarea' });
        }
        continue;
      }
      const html = String(it.ans).split('\\n')
        .map((l) => '<p>' + (l ? l.replace(/ /g, '&nbsp;') : '<br>') + '</p>')
        .join('');
      ed.setContent(html);
      await new Promise((r) => setTimeout(r, 400));
      ed.sync();
      const len = ((ed.textarea && ed.textarea.value) || '').length;
      results.push({ no: it.no, ok: len > 0, editorKey: ed.key, len });
    }
    return results;
  })()`;
  try {
    return await session.evalInMainWorld(frameId, expr, { timeout: 60000 });
  } catch (e) {
    return items.map((i) => ({ no: i.no, ok: false, why: 'error: ' + String(e.message).split('\n')[0] }));
  }
}

/** 回到 frame 主世界触发页面自己的保存。
 *
 *  学习通有三套落库入口，必须按顺序探测。**「找不到入口」是失败，不是正常**：
 *    1) 考试页：window.submitForm 是函数 → submitForm(true, false, cb)，回调返回 lastUpdateTime|remainTime|enc
 *    2) 作业页：window.saveWork 是函数 → 内部 syncAnswer 写 #answer{qid} 再发 AJAX（回调不可靠，靠 audit 复核）
 *    3) 同名不同型：window.submitForm 是 <form> 元素而不是函数 → 明确报错，不静默放过
 *    4) 全都没有：no-save-hook → 必须当失败处理
 *
 *  返回值语义（cmdCycle 据此判定 ok）：
 *    submitForm: ...   考试页保存成功（有回调）
 *    hook: <函数名>     作业页/变体页已触发保存，最终以 audit 回读为准
 *    no-save-hook      找不到任何保存入口 —— 失败（会附带候选函数名）
 *    timeout / *-error 保存未完成 —— 失败
 */
async function saveInMainWorld(session, frameId) {
  const expr = `new Promise((resolve) => {
    let done = false;
    const finish = (v) => { if (done) return; done = true; clearTimeout(timer); resolve(v); };
    const timer = setTimeout(() => finish('timeout'), 15000);

    // 优先级 1：考试页 —— submitForm 是函数
    if (typeof window.submitForm === 'function') {
      try {
        window.submitForm(true, false, (d) => {
          finish(d ? 'submitForm: ' + String(d).slice(0, 80) : 'submitForm: empty-callback');
        });
      } catch (e) {
        finish('submitForm-error: ' + e.message);
      }
      return;
    }

    // 优先级 2：作业页及常见变体 —— 白名单内的保存函数，按顺序试
    // 只调「明确是保存」的名字，绝不扫 submit* 前缀（submitExam / finalSubmit 会交卷）
    const HOOKS = ['saveWork', 'saveAnswer', 'saveQuestion', 'saveDraft', 'saveStuAnswer'];
    for (const name of HOOKS) {
      if (typeof window[name] === 'function') {
        try {
          window[name]();
          setTimeout(() => finish('hook: ' + name), 2000);
        } catch (e) {
          finish('hook-error: ' + name + ' ' + e.message);
        }
        return;
      }
    }

    // 优先级 3：同名不同型 —— submitForm 是表单元素，不是函数
    const el = document.querySelector('#submitForm, form[name="submitForm"]');
    if (el && el.tagName === 'FORM') {
      finish('no-save-hook: submitForm 是 <form> 元素而非函数，无法直接调用，需人工确认落库方式');
      return;
    }

    // 优先级 4：一个都没有 —— 失败，但把候选函数列出来供人工判断
    // 只列 save / sync 前缀，避免把交卷类函数暴露成"可尝试"的选项
    const cands = Object.keys(window).filter((k) => {
      try {
        return /^(save|sync)/i.test(k) && typeof window[k] === 'function' && k.length < 30;
      } catch (e) { return false; }
    }).slice(0, 8);
    finish('no-save-hook' + (cands.length ? ' | 候选: ' + cands.join(',') : ''));
  })`;
  try {
    return await session.evalInMainWorld(frameId, expr, { timeout: 25000 });
  } catch (e) {
    return 'save-error: ' + String(e.message).split('\n')[0];
  }
}

/** 保存结果是否属于「硬失败」——这类结果不允许 ok:true，哪怕 audit 碰巧通过 */
function isSaveHardFail(saveResult) {
  if (!saveResult) return false; // 没触发保存动作（例如只填了主观题走编辑器）
  return /^(no-save-hook|timeout|save-error|submitForm-error|hook-error)/.test(String(saveResult));
}

/** P0 准入闸门：预览页优先判断，因为它在顶层 URL 上、题目却在 iframe 里 */
function blockedReason(result) {
  if (result.topUrl && PREVIEW_RE.test(result.topUrl)) {
    return {
      blocked: 'preview',
      message: '整卷预览页只渲染答案、不发保存请求，禁止在此填答。请回正式作答页。',
      evidence: { topUrl: result.topUrl, frameUrl: result.url },
    };
  }
  if (BLOCKED_TYPES.has(result.pageType)) {
    return { blocked: result.pageType, message: result.reason || '页面不可作答' };
  }
  return null;
}

/* ---------- 命令 ---------- */
async function cmdInfo(session, opts) {
  const v = await probeVersion(opts);
  const url = await session.currentUrl();
  return {
    browser: v.Browser,
    protocol: v['Protocol-Version'],
    endpoint: `ws://${opts.host}:${opts.port}`,
    attached: { url, title: await session.title() },
    otherTabs: session.candidates.filter((c) => c.url !== url).slice(0, 5),
  };
}

async function cmdFrames(session) {
  const frames = await session.frames();
  const scanned = [];
  for (const f of frames) {
    let count = null;
    let err = null;
    try {
      count = await session.evalInFrame(f.id, PROBE_EXPR, { timeout: 3000 });
    } catch (e) {
      err = e.message.split('\n')[0];
    }
    scanned.push({ depth: f.depth, url: f.url, name: f.name, questions: count, error: err });
  }
  return { total: frames.length, frames: scanned };
}

async function cmdProbe(session) {
  return callPageLogic(session, 'probe', {});
}

/** 读整页正文，替代原来的剪贴板方案。
 *  这里选的是"正文最长的 frame"而不是"题目最多的 frame"——
 *  作业要求页、实验说明页往往没有题块，按题目数选会选空。 */
async function cmdText(session) {
  const { result, frame } = await session.runInBestFrame(
    'document.body.innerText.length',
    'document.body.innerText',
    { timeout: 20000 }
  );
  // 整卷复制会带出几十段"姓名+学号"水印，先清掉再交给模型读
  const clean = String(result || '')
    .replace(/[^\s]*\d{9,}/g, '')
    .replace(/[ \t]{2,}/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
  return {
    url: await topUrlOf(session),
    frame: { url: frame.url, depth: frame.depth },
    length: clean.length,
    text: clean,
  };
}

async function cmdFill(session, opts) {
  const answers = loadAnswers(opts.answers);
  const probe = await callPageLogic(session, 'probe', answers);
  const block = blockedReason(probe.result);
  if (block) {
    return { ok: false, cancelled: true, ...block, probe: probe.result };
  }
  const { result, frame, frameHits } = await callPageLogic(session, 'fill', answers);
  if (frame) {
    if (result.pendingSubjective?.length) {
      result.subjectiveResults = await writeSubjectiveInMainWorld(session, frame.id, result.pendingSubjective);
    }
    if (result.requiresRemoteSave) {
      result.saveResult = await saveInMainWorld(session, frame.id);
    }
  }
  return { ok: result.failed.length === 0, frame, frameHits, probe: probe.result, fill: result };
}

async function cmdAudit(session, opts) {
  const answers = opts.answers ? loadAnswers(opts.answers) : {};
  const { result, frame } = await callPageLogic(session, 'audit', answers);
  return { ok: result.failed.length === 0, frame, audit: result };
}

/** 一条命令走完 P0 协议：probe → 拦截 → fill → reload → audit → 比对 */
async function cmdCycle(session, opts) {
  const answers = loadAnswers(opts.answers);
  const t0 = Date.now();

  const probe = await callPageLogic(session, 'probe', answers);
  const block = blockedReason(probe.result);
  if (block) {
    return { ok: false, stage: 'probe', cancelled: true, ...block, elapsedMs: Date.now() - t0 };
  }

  const fill = await callPageLogic(session, 'fill', answers);
  if (fill.frame) {
    if (fill.result.pendingSubjective?.length) {
      fill.result.subjectiveResults = await writeSubjectiveInMainWorld(
        session, fill.frame.id, fill.result.pendingSubjective
      );
    }
    if (fill.result.requiresRemoteSave) {
      fill.result.saveResult = await saveInMainWorld(session, fill.frame.id);
    }
  }
  const tFill = Date.now();

  await session.reload();
  const audit = await callPageLogic(session, 'audit', answers);

  // 语义：这一轮真的点过、但刷新后审计没通过的题。
  // 注意 audit 模式不会往 filled 里写，所以不能拿 audit.filled 做集合。
  const filledNotPersisted = fill.result.filled.filter((no) => audit.result.failed.includes(no));
  // 保存入口缺失（no-save-hook）等硬失败不允许被 audit 的"碰巧通过"掩盖
  const saveHardFail = isSaveHardFail(fill.result.saveResult);
  const ok =
    !saveHardFail &&
    audit.result.failed.length === 0 &&
    filledNotPersisted.length === 0 &&
    fill.result.failed.length === 0;

  return {
    ok,
    stage: ok ? 'done' : (saveHardFail ? 'save-failed' : 'mismatch'),
    elapsedMs: Date.now() - t0,
    timing: { fillMs: tFill - t0, reloadAuditMs: Date.now() - tFill },
    frame: { probe: probe.frame, fill: fill.frame, audit: audit.frame },
    summary: {
      pageType: probe.result.pageType,
      total: probe.result.total,
      filled: fill.result.filled.length,
      skipped: fill.result.skipped,
      fillFailed: fill.result.failed,
      auditFailed: audit.result.failed,
      filledNotPersisted,
      needSave: fill.result.needSave,
      saveResult: fill.result.saveResult,
      saveHardFail,
      saveHint: saveHardFail
        ? '保存入口缺失或未完成（见 saveResult）。答案大概率没落库，不要进入提交环节；先按 SKILL 的「保存入口探测」确认本页用哪个函数。'
        : null,
      subjective: fill.result.subjectiveResults,
    },
    detail: audit.result.detail,
    fillDetail: fill.result.detail,
    probeQuestions: probe.result.questions,
  };
}

async function cmdShot(session, opts) {
  const out = opts.out || `shot-${Date.now()}.png`;
  const path = await session.screenshot(resolve(process.cwd(), out), { fullPage: true });
  return { ok: true, path };
}

/** 上传文件到"上传作品"区域。
 *  成功判据是 reload 后仍显示已保存标志，不是页面上的"上传成功"文案。 */
async function cmdUpload(session, opts) {
  if (!opts.file) {
    throw new CdpError('缺少 --file <文件路径>', '例：node scripts/run.mjs upload --file "C:/x/报告.docx"');
  }
  const file = resolve(process.cwd(), opts.file);
  const mode = opts.mode || 'auto';
  const conn = session.conn;

  // auto：按页面结构判断走哪条路径，用户不需要知道
  //   UEditor 工具栏存在 → 编辑器内嵌附件（路径 B）
  //   否则 → 页面级上传组件（路径 A）
  let probe = null;
  let chosen = mode;
  if (mode === 'auto') {
    probe = await conn.evaluate(`(() => {
      const vis = (e) => !!(e.offsetWidth || e.offsetHeight);
      const toolbar = [...document.querySelectorAll('.edui-for-attachment_new, .edui-for-attachment')].some(vis);
      return {
        toolbar,
        pageFileInputs: document.querySelectorAll('input[type=file]').length,
        hasEditor: !!document.querySelector('.edui-toolbar'),
      };
    })()`);
    chosen = probe.toolbar ? 'editor' : 'page';
  }

  const r = chosen === 'editor'
    ? await uploadToEditor(session, file)
    : await uploadReport(session, file);

  return {
    ok: r.ok,
    stage: r.stage,
    mode: chosen,
    probe,
    file,
    objectId: r.objectId,
    apiOk: r.apiOk,
    domSaved: r.domSaved,
    persisted: r.persisted,
    cardsBefore: r.cardsBefore,
    cardsAfter: r.cardsAfter,
    duplicate: r.duplicate,
    reason: r.reason,
    evidence: r.evidence,
  };
}

const COMMANDS = {
  info: cmdInfo,
  frames: cmdFrames,
  text: cmdText,
  probe: cmdProbe,
  fill: cmdFill,
  audit: cmdAudit,
  cycle: cmdCycle,
  shot: cmdShot,
  upload: cmdUpload,
};

/* ---------- 主流程 ---------- */
async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const handler = COMMANDS[opts.cmd];
  if (!handler) {
    process.stderr.write(`未知命令 ${opts.cmd}\n可用: ${Object.keys(COMMANDS).join(', ')}\n`);
    process.exit(2);
  }

  await probeVersion(opts); // 快速失败：端口不通时直接给可读原因
  const session = await PageSession.attach(opts);
  try {
    const data = await handler(session, opts);
    process.stdout.write(JSON.stringify(data, null, 2) + '\n');
    if (opts.cmd === 'cycle' || opts.cmd === 'fill' || opts.cmd === 'audit') {
      process.stderr.write(
        data.ok ? `✔ ${opts.cmd} 通过\n` : `✘ ${opts.cmd} 未通过（见 stdout 的 failed / blocked）\n`
      );
    }
    process.exit(data && data.ok === false ? 1 : 0);
  } finally {
    session.close();
  }
}

main().catch((e) => {
  const isEnv = e instanceof CdpError;
  process.stderr.write(`\n[${isEnv ? 'CdpError' : 'Error'}] ${e.message}\n`);
  if (e.hint) process.stderr.write(`提示: ${e.hint}\n`);
  if (!isEnv && e.stack) process.stderr.write(e.stack.split('\n').slice(1, 5).join('\n') + '\n');
  process.exit(2);
});
