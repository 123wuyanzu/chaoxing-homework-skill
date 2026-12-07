/**
 * 环境解析层：把「用户必须自己满足的前提」变成「代码自己探测 + 自动适配」。
 *
 * 设计原则：
 *   1. 每个探测都返回结构化结果，失败时给出**可执行的下一步**，不是让用户去读文档自查。
 *   2. 全部走 Node 内置模块，零 npm 依赖。
 *   3. 探测结果模块级缓存，只做一次。
 *
 * 覆盖的环境假设：
 *   B2 有 py 启动器        → resolvePython() 依次试 py / python3 / python
 *   B1 Node >= 22          → checkNode() 实测版本
 *   C1 浏览器在标准路径     → resolveBrowser() 常见路径 + PATH + 注册表三层
 *   C2 端口冲突            → findFreePort() 从 9222 起找可用端口
 */
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:net';

const HERE = dirname(fileURLToPath(import.meta.url));

/** skill 根目录：用脚本自身位置推导，不依赖目录名（消除 A2） */
export const SKILL_ROOT = resolve(HERE, '..');

/* ============================================================
 * Python
 * ============================================================ */

let _python;
let _pythonProbed = false;

function probePython(cmd) {
  try {
    const out = execFileSync(cmd, ['-V'], {
      encoding: 'utf8',
      timeout: 6000,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    // py 启动器与 python 都输出 "Python 3.x.y"；stderr 也认（部分版本走 stderr）
    const m = /Python\s+(\d+)\.(\d+)\.(\d+)/i.exec(out);
    if (!m) return null;
    return {
      cmd,
      version: `${m[1]}.${m[2]}.${m[3]}`,
      major: Number(m[1]),
      minor: Number(m[2]),
    };
  } catch {
    // Microsoft Store 的 python.exe 桩会失败或超时，走到这里
    return null;
  }
}

/**
 * 探测可用 Python。顺序：EXP_PY 强制指定 → py → python3 → python。
 * @returns {{cmd:string, version:string, major:number, minor:number, source:string}|null}
 */
export function resolvePython() {
  if (_pythonProbed) return _python;
  _pythonProbed = true;

  if (process.env.EXP_PY) {
    const forced = probePython(process.env.EXP_PY);
    // EXP_PY 指定了但跑不起来：明确标 invalid，绝不假装可用
    _python = forced
      ? { ...forced, source: 'EXP_PY' }
      : { cmd: process.env.EXP_PY, version: 'unknown', major: 0, minor: 0, source: 'EXP_PY', invalid: true };
    return _python;
  }

  for (const cmd of ['py', 'python3', 'python']) {
    const r = probePython(cmd);
    if (r && r.major >= 3) {
      _python = { ...r, source: 'auto' };
      return _python;
    }
  }
  _python = null;
  return _python;
}

/** 便捷方法：拿到可执行的 Python 命令名，找不到（或 EXP_PY 无效）返回 null */
export function pythonCmd() {
  const p = resolvePython();
  return p && !p.invalid ? p.cmd : null;
}

/**
 * 生成 Python 调用失败时的可执行提示（而不是让用户去读文档）。
 */
export function pythonHint() {
  return [
    '没找到可用的 Python 3。装了 Python 但仍报错时，按以下顺序排查：',
    '  1) 安装 Python 3.8+（勾选 "Add Python to PATH"）',
    '  2) 如果命令名不是 py/python3/python，用环境变量指定：',
    '     set EXP_PY=C:\\Python\\python.exe',
    '  3) 验证：py -V',
  ].join('\n');
}

/* ============================================================
 * Node
 * ============================================================ */

export function checkNode(minMajor = 22) {
  const version = process.versions.node;
  const major = Number(version.split('.')[0]);
  return {
    ok: major >= minMajor,
    version,
    required: `>=${minMajor}`,
    hint: major >= minMajor
      ? null
      : `当前 Node ${version}，需要 >=${minMajor}（内置 WebSocket 从 21 起提供，22 稳定）。升级后重试。`,
  };
}

/* ============================================================
 * 浏览器
 * ============================================================ */

/** 常见安装位置。envs 是环境变量名，会拼成候选路径。 */
const BROWSERS = [
  {
    name: 'Chrome',
    exe: 'chrome.exe',
    rels: ['Google/Chrome/Application/chrome.exe'],
    envs: ['PROGRAMFILES', 'PROGRAMFILES(X86)', 'LOCALAPPDATA'],
  },
  {
    name: 'Edge',
    exe: 'msedge.exe',
    rels: ['Microsoft/Edge/Application/msedge.exe'],
    envs: ['PROGRAMFILES(X86)', 'PROGRAMFILES', 'LOCALAPPDATA'],
  },
  {
    name: 'Brave',
    exe: 'brave.exe',
    rels: ['BraveSoftware/Brave-Browser/Application/brave.exe'],
    envs: ['PROGRAMFILES', 'LOCALAPPDATA'],
  },
  {
    name: 'Chromium',
    exe: 'chrome.exe',
    rels: ['Chromium/Application/chrome.exe'],
    envs: ['PROGRAMFILES', 'LOCALAPPDATA'],
  },
  {
    // 国产 Chromium 内核，路径随版本漂移，靠 PATH 和注册表兜底更可靠
    name: '360极速',
    exe: '360chrome.exe',
    rels: ['360Chrome/Chrome/Application/360chrome.exe'],
    envs: ['LOCALAPPDATA'],
  },
  {
    name: 'QQ浏览器',
    exe: 'QQBrowser.exe',
    rels: ['Tencent/QQBrowser/Application/QQBrowser.exe'],
    envs: ['LOCALAPPDATA', 'PROGRAMFILES'],
  },
];

/** 从 PATH 里找（用户可能把浏览器加进了环境变量） */
function fromPath(exe) {
  try {
    const out = execFileSync('where', [exe], {
      encoding: 'utf8',
      timeout: 4000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const first = out.split(/\r?\n/).map((s) => s.trim()).find(Boolean);
    return first && existsSync(first) ? first : null;
  } catch {
    return null;
  }
}

/** 从注册表找所有注册过的浏览器（覆盖装在任意盘的场景） */
function fromRegistry() {
  const out = [];
  try {
    const list = execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Clients\\StartMenuInternet'], {
      encoding: 'utf8',
      timeout: 5000,
      stdio: ['ignore', 'pipe', 'ignore'],
      windowsHide: true,
    });
    const names = list
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => /^HKEY_/i.test(l))
      .map((l) => l.split('\\').pop())
      .filter(Boolean);

    for (const n of names) {
      try {
        const cmdOut = execFileSync(
          'reg',
          ['query', `HKLM\\SOFTWARE\\Clients\\StartMenuInternet\\${n}\\shell\\open\\command`, '/ve'],
          { encoding: 'utf8', timeout: 5000, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true }
        );
        const m = /"([^"]+\.exe)"/i.exec(cmdOut) || /([A-Za-z]:\\[^\s"]+\.exe)/i.exec(cmdOut);
        if (m && existsSync(m[1])) out.push({ name: n, path: m[1], source: 'registry' });
      } catch {
        /* 单个键读不到不影响其他 */
      }
    }
  } catch {
    /* 没有注册表权限或非 Windows */
  }
  return out;
}

let _browser;
let _browserProbed = false;

/**
 * 探测可用浏览器。三层：常见路径 → PATH → 注册表。
 * 全部走 CDP，Chrome / Edge / Brave / 国产 Chromium 协议一致。
 * @param {string} [explicit] 用户显式指定的路径，给了就不做探测
 * @returns {{path:string, name:string, source:string}|null}
 */
export function resolveBrowser(explicit) {
  if (explicit) {
    return existsSync(explicit) ? { path: explicit, name: '用户指定', source: 'explicit' } : null;
  }
  if (_browserProbed) return _browser;
  _browserProbed = true;

  // 第 1 层：常见安装路径
  for (const b of BROWSERS) {
    for (const env of b.envs) {
      const base = process.env[env];
      if (!base) continue;
      for (const rel of b.rels) {
        const p = join(base, rel);
        if (existsSync(p)) {
          _browser = { path: p, name: b.name, source: 'common-path' };
          return _browser;
        }
      }
    }
  }

  // 第 2 层：PATH
  for (const b of BROWSERS) {
    const p = fromPath(b.exe);
    if (p) {
      _browser = { path: p, name: b.name, source: 'PATH' };
      return _browser;
    }
  }

  // 第 3 层：注册表（最慢，但能覆盖装在 D 盘 / 便携版）
  const reg = fromRegistry();
  if (reg.length) {
    // 优先 Chrome 系
    const prefer = ['chrome', 'edge', 'brave', 'chromium'];
    reg.sort((a, b) => {
      const ai = prefer.findIndex((k) => a.path.toLowerCase().includes(k));
      const bi = prefer.findIndex((k) => b.path.toLowerCase().includes(k));
      return (ai < 0 ? 99 : ai) - (bi < 0 ? 99 : bi);
    });
    _browser = { ...reg[0], source: 'registry' };
    return _browser;
  }

  _browser = null;
  return _browser;
}

export function browserHint(explicit) {
  if (explicit) {
    return `--chrome 指定的路径不存在：${explicit}\n请确认路径，或去掉 --chrome 让脚本自动探测。`;
  }
  return [
    '没找到可用的 Chromium 内核浏览器。本工具需要 Chrome / Edge / Brave / 国产 Chromium 之一。',
    '已尝试：常见安装路径 → PATH → 注册表。',
    '如果确实装了但没找到，用 --chrome 显式指定：',
    '  node scripts/launch.mjs --chrome "D:/Program Files/Google/Chrome/Application/chrome.exe"',
    'Windows 10/11 自带 Edge，一般无需额外安装。',
  ].join('\n');
}

/* ============================================================
 * 端口
 * ============================================================ */

/** 检测单个端口是否可监听（同步方式：试着连一下） */
function portFree(port) {
  return new Promise((resolveP) => {
    const srv = createServer();
    srv.once('error', () => resolveP(false));
    srv.once('listening', () => srv.close(() => resolveP(true)));
    srv.listen(port, '127.0.0.1');
  });
}

/**
 * 从 start 起找第一个可用端口（最多往后找 20 个）。
 * 用于「9222 被占用时自动换端口」，避免用户手动改参数。
 */
export async function findFreePort(start = 9222, span = 20) {
  for (let p = start; p < start + span; p++) {
    // eslint-disable-next-line no-await-in-loop
    if (await portFree(p)) return p;
  }
  return null;
}

/* ============================================================
 * Python 依赖
 * ============================================================ */

const PY_DEPS = [
  { mod: 'docx', pkg: 'python-docx', why: '生成 Word 报告' },
  { mod: 'winocr', pkg: 'winocr', why: '截图 OCR 断言' },
  { mod: 'PIL', pkg: 'pillow', why: '截图与图片处理' },
];

/**
 * 检查 Python 依赖是否齐全。
 * @returns {{ok:boolean, python:string|null, missing:Array, installed:Array}}
 */
export function checkPythonDeps() {
  const py = pythonCmd();
  if (!py) return { ok: false, python: null, missing: PY_DEPS, installed: [], reason: 'no-python' };

  const installed = [];
  const missing = [];
  for (const d of PY_DEPS) {
    try {
      execFileSync(py, ['-c', `import ${d.mod}`], {
        timeout: 15000,
        stdio: 'ignore',
        windowsHide: true,
      });
      installed.push(d);
    } catch {
      missing.push(d);
    }
  }
  return { ok: missing.length === 0, python: py, missing, installed };
}

/** 生成安装命令（不自动执行，装依赖属外部动作，要用户确认） */
export function pipInstallCommand(missing) {
  const py = pythonCmd() || 'py';
  const pkgs = missing.map((d) => d.pkg).join(' ');
  return `${py} -m pip install ${pkgs}`;
}
