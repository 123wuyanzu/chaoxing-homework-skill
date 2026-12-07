#!/usr/bin/env node
/**
 * 一键环境体检：把「用户需要自己核对的 12 条假设」变成一条命令的输出。
 *
 * 用法：
 *   node scripts/setup.mjs            只检测，不改任何东西（安全）
 *   node scripts/setup.mjs --install  检测 + 自动安装缺失的 Python 依赖（需用户明确同意）
 *   node scripts/setup.mjs --json     机器可读输出，供 agent 解析
 *
 * 退出码：0 全部就绪 / 1 有非阻塞问题 / 2 有阻塞问题
 */
import { execFileSync } from 'node:child_process';
import {
  checkNode,
  checkPythonDeps,
  pipInstallCommand,
  pythonCmd,
  resolveBrowser,
  resolvePython,
  SKILL_ROOT,
} from '../lib/env.mjs';

const argv = process.argv.slice(2);
const opts = { install: argv.includes('--install'), json: argv.includes('--json') };

const C = {
  ok: (s) => `\x1b[32m✓\x1b[0m ${s}`,
  bad: (s) => `\x1b[31m✗\x1b[0m ${s}`,
  warn: (s) => `\x1b[33m!\x1b[0m ${s}`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  head: (s) => `\x1b[1m${s}\x1b[0m`,
};

const report = {
  node: null,
  python: null,
  deps: null,
  browser: null,
  blocking: [],
  warnings: [],
};

/* ---------- 1. Node ---------- */
const node = checkNode(22);
report.node = node;
if (!node.ok) report.blocking.push({ item: 'Node.js', detail: node.hint });

/* ---------- 2. Python ---------- */
const py = resolvePython();
report.python = py;
if (!py) {
  report.blocking.push({
    item: 'Python 3',
    detail: '没找到 py / python3 / python 任一命令。装 Python 3.8+（勾选 Add to PATH），或用 EXP_PY 指定完整路径。',
  });
} else if (py.invalid) {
  report.blocking.push({
    item: 'Python 3',
    detail: `EXP_PY 指定的命令无法执行：${py.cmd}。检查路径，或清掉 EXP_PY 让脚本自动探测。`,
  });
}

/* ---------- 3. Python 依赖 ---------- */
const deps = checkPythonDeps();
report.deps = deps;
if (py && !py.invalid && !deps.ok) {
  const nb = deps.missing.filter((d) => d.mod !== 'winocr'); // winocr 缺失不阻塞，OCR 断言会自动跳过
  if (nb.length) {
    report.blocking.push({
      item: 'Python 依赖',
      detail: `缺 ${nb.map((d) => d.pkg).join(', ')}。安装：${pipInstallCommand(nb)}`,
    });
  }
  if (deps.missing.some((d) => d.mod === 'winocr')) {
    report.warnings.push({
      item: 'winocr',
      detail: 'OCR 断言不可用（仅影响截图文字校验，核心答题不受影响）',
    });
  }
}

/* ---------- 4. 浏览器 ---------- */
const browser = resolveBrowser();
report.browser = browser;
if (!browser) {
  report.blocking.push({
    item: '浏览器',
    detail: '没找到 Chrome / Edge / Brave / 国产 Chromium。Windows 10/11 自带 Edge，通常无需额外安装；装了但没探测到时用 --chrome 指定。',
  });
}

/* ---------- 5. 输出 ---------- */
if (opts.json) {
  console.log(JSON.stringify({
    ok: report.blocking.length === 0,
    blocking: report.blocking,
    warnings: report.warnings,
    node: report.node,
    python: report.python,
    deps: report.deps ? { ok: report.deps.ok, installed: report.deps.installed.map((d) => d.pkg), missing: report.deps.missing.map((d) => d.pkg) } : null,
    browser: report.browser,
    skillRoot: SKILL_ROOT,
  }, null, 2));
  process.exit(report.blocking.length ? 2 : report.warnings.length ? 1 : 0);
}

console.log(C.head('\n=== 自动化学习通作业 · 环境体检 ===\n'));

console.log(C.head('[1/4] Node.js'));
console.log(node.ok ? C.ok(`v${node.version}  ${C.dim('(要求 >=22)')}`) : C.bad(`v${node.version}  需要 >=22`));

console.log(C.head('\n[2/4] Python'));
if (py && py.invalid) {
  console.log(C.bad(`EXP_PY 指定的命令无法执行：${py.cmd}`));
} else {
  console.log(py
    ? C.ok(`${py.cmd} ${py.version}  ${C.dim(`(${py.source})`)}`)
    : C.bad('未找到 py / python3 / python'));
}

console.log(C.head('\n[3/4] Python 依赖'));
if (!py || py.invalid) {
  console.log(C.dim('  跳过（无可用 Python）'));
} else {
  for (const d of deps.installed) console.log(C.ok(`${d.pkg.padEnd(14)} ${C.dim(d.why)}`));
  for (const d of deps.missing) {
    const soft = d.mod === 'winocr';
    console.log(soft
      ? C.warn(`${d.pkg.padEnd(14)} ${C.dim(d.why + ' · 缺失时 OCR 断言自动跳过')}`)
      : C.bad(`${d.pkg.padEnd(14)} ${C.dim(d.why + ' · 必须安装')}`));
  }
}

console.log(C.head('\n[4/4] 浏览器'));
console.log(browser
  ? C.ok(`${browser.name}  ${C.dim(browser.path)}  ${C.dim(`(${browser.source})`)}`)
  : C.bad('未找到 Chromium 内核浏览器'));

console.log(C.head('\n=== 结论 ==='));
const total = 4;
const failCount = report.blocking.length ? report.blocking.length : 0;
if (!failCount && !report.warnings.length) {
  console.log(C.ok('环境就绪，可以直接使用。\n'));
  console.log(C.dim('下一步：node scripts/launch.mjs'));
} else {
  if (report.blocking.length) {
    console.log(C.bad(`${report.blocking.length} 项阻塞：`));
    for (const b of report.blocking) console.log(`  · ${b.item}：${b.detail}`);
  }
  if (report.warnings.length) {
    console.log(C.warn(`${report.warnings.length} 项提示（不阻塞）：`));
    for (const w of report.warnings) console.log(`  · ${w.item}：${w.detail}`);
  }
}

/* ---------- 6. 可选：自动安装 ---------- */
if (opts.install && py && !py.invalid && deps.missing.length) {
  const pkgs = deps.missing.map((d) => d.pkg);
  console.log(C.head(`\n=== 安装依赖：${pkgs.join(' ')} ===`));
  try {
    execFileSync(pythonCmd(), ['-m', 'pip', 'install', ...pkgs], {
      stdio: 'inherit',
      timeout: 300000,
    });
    console.log(C.ok('安装完成。重新跑 node scripts/setup.mjs 确认。'));
  } catch (e) {
    console.error(C.bad(`安装失败：${String(e.message).split('\n')[0]}`));
    console.error(C.dim(`可手动执行：${pipInstallCommand(deps.missing)}`));
    process.exit(2);
  }
} else if (report.blocking.length || report.warnings.length) {
  console.log(C.dim('\n修复后重跑：node scripts/setup.mjs'));
  if (py && !py.invalid && deps.missing.length) {
    console.log(C.dim(`自动安装：node scripts/setup.mjs --install`));
  }
}

console.log('');
process.exit(report.blocking.length ? 2 : report.warnings.length ? 1 : 0);
