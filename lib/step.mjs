/* 实验步骤执行器
 *
 * 一步 = 一条命令（或一次界面操作）+ 一组断言 + 若干证据 + 一条 manifest 记录。
 *
 * 设计要点：
 *   1. 没有断言的步骤不算证据。跑完命令只看退出码不够，要能声明"输出里必须出现什么"。
 *   2. 证据落盘而不是留在内存：stdout 写 .log，界面截图写 .png，路径记进 manifest。
 *   3. 失败不中断默认流程，但会标 passed=false，最终由 exp.mjs 汇总决定退出码。
 */
import { execSync, spawnSync } from 'node:child_process';
import { existsSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pythonCmd } from './env.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const OCR_SCRIPT = resolve(HERE, '..', 'scripts', 'ocr.py');
// 自动探测 py / python3 / python，不再硬编码 'py'（消除「必须有 py 启动器」的限制）
const PY = pythonCmd() || 'py';

/** Windows 控制台输出多为 GBK；先切 UTF-8 再跑，避免中文乱码进 manifest */
function wrapCmd(cmd, noChcp) {
  if (noChcp) return cmd;
  return `chcp 65001>nul & (${cmd})`;
}

function decode(buf) {
  if (!buf) return '';
  const s = buf.toString('utf8');
  const bad = (s.match(/\uFFFD/g) || []).length;
  // 替换字符过多说明不是 UTF-8，退回单字节解码，至少保留 ASCII 结构
  return bad > 5 ? buf.toString('latin1') : s;
}

function execCmd(cmd, { cwd, timeout = 60000, noChcp = false }) {
  const t0 = Date.now();
  try {
    const out = execSync(wrapCmd(cmd, noChcp), {
      cwd,
      timeout,
      encoding: 'buffer',
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    return { code: 0, stdout: decode(out), stderr: '', durationMs: Date.now() - t0 };
  } catch (e) {
    return {
      code: typeof e.status === 'number' ? e.status : -1,
      stdout: decode(e.stdout),
      stderr: decode(e.stderr) || String(e.message || '').split('\n')[0],
      durationMs: Date.now() - t0,
    };
  }
}

/** 对截图做 OCR 校验（Windows 自带引擎，中文可用，实测 0.2s/张） */
function ocrCheck(imagePath, expect, lang) {
  if (!existsSync(OCR_SCRIPT)) return { ok: false, error: 'scripts/ocr.py 不存在' };
  if (!existsSync(imagePath)) return { ok: false, error: `截图不存在: ${imagePath}` };

  const args = [OCR_SCRIPT, '--image', imagePath, '--expect', expect];
  if (lang) args.push('--lang', lang);
  const r = spawnSync(PY, args, { encoding: 'utf8', timeout: 60000 });

  let parsed = null;
  try {
    parsed = JSON.parse((r.stdout || '').trim());
  } catch {
    return { ok: false, error: `OCR 输出无法解析: ${(r.stdout || r.stderr || '').slice(0, 120)}` };
  }
  if (parsed.error) return { ok: false, error: parsed.error };
  return {
    ok: parsed.matched === true,
    actual: parsed.matched ? 'matched' : `not matched (字符覆盖率 ${parsed.charCoverage ?? '?'})`,
    chars: parsed.chars,
  };
}

/** 把简写断言展开成数组 */
function normalizeAsserts(assert) {
  if (!assert) return [];
  if (Array.isArray(assert)) return assert;
  const out = [];
  if ('exitCode' in assert) out.push({ type: 'exitCode', expect: assert.exitCode });
  if ('stdoutMatch' in assert) out.push({ type: 'stdoutMatch', pattern: assert.stdoutMatch });
  if ('stdoutNotMatch' in assert) out.push({ type: 'stdoutNotMatch', pattern: assert.stdoutNotMatch });
  if ('stderrMatch' in assert) out.push({ type: 'stderrMatch', pattern: assert.stderrMatch });
  if ('fileExists' in assert) out.push({ type: 'fileExists', path: assert.fileExists });
  if ('imageText' in assert) out.push({ type: 'imageText', expect: assert.imageText, lang: assert.imageLang });
  if ('imageNotText' in assert) out.push({ type: 'imageNotText', expect: assert.imageNotText, lang: assert.imageLang });
  return out;
}

function checkOne(a, res, shotPath) {
  const re = a.pattern !== undefined ? new RegExp(a.pattern, a.flags || 'i') : null;
  switch (a.type) {
    case 'exitCode':
      return { ...a, actual: res.code, ok: res.code === a.expect };
    case 'stdoutMatch':
      return { ...a, ok: re.test(res.stdout), actual: re.test(res.stdout) ? 'matched' : 'not matched' };
    case 'stdoutNotMatch':
      return { ...a, ok: !re.test(res.stdout), actual: re.test(res.stdout) ? 'matched (should not)' : 'not matched' };
    case 'stderrMatch':
      return { ...a, ok: re.test(res.stderr), actual: re.test(res.stderr) ? 'matched' : 'not matched' };
    case 'fileExists':
      return { ...a, ok: existsSync(resolve(a.path)), actual: existsSync(resolve(a.path)) ? 'exists' : 'missing' };
    case 'imageText':
    case 'imageNotText': {
      if (!shotPath) return { ...a, ok: false, error: '该步骤没有截图，imageText 断言无法执行' };
      const r = ocrCheck(shotPath, a.expect, a.lang);
      return {
        ...a,
        ok: a.type === 'imageText' ? r.ok : !r.ok && !r.error,
        actual: r.error ? `error: ${r.error}` : r.actual,
      };
    }
    default:
      return { ...a, ok: false, error: `未知断言类型 ${a.type}` };
  }
}

/**
 * @param {object} step   plan 里的一步
 * @param {object} ctx    { dir, evidenceDir, session?, cwd?, defaultTimeout? }
 * @returns {Promise<object>} manifest 步骤记录
 */
export async function runStep(step, ctx) {
  const { dir, evidenceDir, session, cwd = process.cwd(), defaultTimeout = 60000 } = ctx;
  const rec = {
    id: step.id,
    title: step.title || step.id,
    cmd: step.run || null,
    note: step.note || null,
    startedAt: new Date().toISOString(),
    durationMs: 0,
    exitCode: null,
    passed: false,
    skipped: false,
    asserts: [],
    stdoutHead: '',
    stderrHead: '',
    evidence: [],
  };

  // 显式跳过
  if (step.skip) {
    rec.skipped = true;
    rec.passed = true;
    rec.note = step.note || '计划中标记为跳过';
    return rec;
  }

  const capture = step.capture || 'text';
  const wantsText = capture === 'text' || capture === 'both';
  const wantsShot = capture === 'screenshot' || capture === 'both';

  // —— 执行命令 ——
  let res = { code: 0, stdout: '', stderr: '', durationMs: 0 };
  if (step.run) {
    res = execCmd(step.run, {
      cwd: step.cwd ? resolve(cwd, step.cwd) : cwd,
      timeout: step.timeout || defaultTimeout,
      noChcp: step.noChcp || false,
    });
  }
  rec.exitCode = step.run ? res.code : null;
  rec.durationMs = res.durationMs;
  rec.stdoutHead = (res.stdout || '').slice(0, 800);
  rec.stderrHead = (res.stderr || '').slice(0, 400);

  // —— 证据：文本 ——
  if (wantsText) {
    const logPath = join(evidenceDir, `${step.id}.log`);
    const body = [
      `# ${rec.title}`,
      `$ ${step.run || '(无命令)'}`,
      `exitCode: ${rec.exitCode}`,
      '',
      '--- stdout ---',
      res.stdout || '(空)',
      '',
      '--- stderr ---',
      res.stderr || '(空)',
    ].join('\n');
    writeFileSync(logPath, body, 'utf8');
    rec.evidence.push(logPath);
  }

  // —— 证据：截图（必须排在断言之前，imageText 要读这张图）——
  let shotPath = null;
  if (wantsShot) {
    if (!session) {
      rec.evidence.push('(需要截图但未提供浏览器会话)');
    } else {
      const png = join(evidenceDir, `${step.id}.png`);
      try {
        await session.screenshot(png);
        rec.evidence.push(png);
        shotPath = png;
      } catch (e) {
        rec.evidence.push(`(截图失败: ${String(e.message).split('\n')[0]})`);
      }
    }
  }

  // —— 断言（含 imageText：对刚截的图做 OCR）——
  const asserts = normalizeAsserts(step.assert);
  rec.asserts = asserts.map((a) => checkOne(a, res, shotPath));
  const assertsOk = rec.asserts.every((a) => a.ok);

  /* 判定优先级：有断言看断言；没断言但有命令看退出码；纯截图步骤默认算过 */
  if (asserts.length) rec.passed = assertsOk;
  else if (step.run) rec.passed = rec.exitCode === 0;
  else rec.passed = true;

  return rec;
}
