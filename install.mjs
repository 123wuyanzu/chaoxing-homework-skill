#!/usr/bin/env node
/**
 * 一键安装：把当前目录装成各 AI 工具能识别的 skill。
 *
 * 设计目标：陌生人解压后，双击 install.bat（或跑一条 node install.mjs）
 * 就能装好，不需要知道 skill 目录在哪、不需要手动复制、不需要配环境变量。
 *
 * 用法：
 *   node install.mjs              自动探测已安装的 AI 工具，装到所有匹配位置
 *   node install.mjs --target D:\x  指定安装目录（跳过探测）
 *   node install.mjs --dry-run    只报告要做什么，不实际复制
 *   node install.mjs --force      覆盖已存在的安装
 */
import { execFileSync } from 'node:child_process';
import {
  copyFileSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const HOME = homedir();

/* ---------- 参数 ---------- */
const argv = process.argv.slice(2);
const opts = {
  target: null,
  dryRun: argv.includes('--dry-run'),
  force: argv.includes('--force'),
  yes: argv.includes('--yes') || argv.includes('-y'),
};
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--target') opts.target = argv[++i];
}

const C = {
  ok: (s) => `\x1b[32m✓\x1b[0m ${s}`,
  bad: (s) => `\x1b[31m✗\x1b[0m ${s}`,
  warn: (s) => `\x1b[33m!\x1b[0m ${s}`,
  dim: (s) => `\x1b[2m${s}\x1b[0m`,
  head: (s) => `\x1b[1m${s}\x1b[0m`,
};

/* ---------- 1. 校验当前目录确实是 skill ---------- */
const skillMd = join(HERE, 'SKILL.md');
if (!existsSync(skillMd)) {
  console.error(C.bad('当前目录没有 SKILL.md，这不是 skill 根目录。'));
  console.error(C.dim('请在解压出来的 chaoxing-homework-skill 文件夹里运行本脚本。'));
  process.exit(2);
}

// 从 SKILL.md 的 frontmatter 读 name，作为安装后的目录名
function readSkillName() {
  try {
    const text = readFileSync(skillMd, 'utf8');
    const m = /^---[\s\S]*?^name:\s*(.+)$/m.exec(text);
    return m ? m[1].trim().replace(/^["']|["']$/g, '') : basename(HERE);
  } catch {
    return basename(HERE);
  }
}
const SKILL_NAME = readSkillName();

/* ---------- 2. 检查 Node ---------- */
const nodeMajor = Number(process.versions.node.split('.')[0]);
if (nodeMajor < 22) {
  console.error(C.bad(`Node ${process.versions.node} 版本过低，需要 22 或更高。`));
  console.error(C.dim('下载：https://nodejs.org/  （选 LTS 版本，安装时勾选 Add to PATH）'));
  process.exit(2);
}

/* ---------- 3. 探测 AI 工具的 skill 目录 ---------- */
/** 只认「父目录已存在」的，避免往没装的工具里塞东西 */
function detectTargets() {
  const candidates = [
    { tool: 'WorkBuddy', root: join(HOME, '.workbuddy'), skills: join(HOME, '.workbuddy', 'skills') },
    { tool: 'Claude Code', root: join(HOME, '.claude'), skills: join(HOME, '.claude', 'skills') },
    { tool: 'Cursor', root: join(HOME, '.cursor'), skills: join(HOME, '.cursor', 'skills') },
    { tool: 'Windsurf', root: join(HOME, '.windsurf'), skills: join(HOME, '.windsurf', 'skills') },
    { tool: 'Cline', root: join(HOME, '.cline'), skills: join(HOME, '.cline', 'skills') },
  ];
  return candidates.filter((c) => existsSync(c.root));
}

let targets = [];
if (opts.target) {
  targets = [{ tool: '指定目录', skills: resolve(opts.target) }];
} else {
  targets = detectTargets();
}

if (!targets.length) {
  console.error(C.bad('没探测到已安装的 AI 工具（WorkBuddy / Claude Code / Cursor 等）。'));
  console.error(C.dim('可以手动指定安装目录：'));
  console.error(C.dim(`  node install.mjs --target "C:\\Users\\你的用户名\\.workbuddy\\skills"`));
  process.exit(2);
}

/* ---------- 4. 复制（排除运行时产物） ---------- */
const EXCLUDE = [
  /^\.profile$/,        // 浏览器登录态，绝不能带
  /^answers\.json$/,    // 用户的答案表
  /^node_modules$/,
  /^\.git$/,
  /^exp-run$/,          // 实验产物
  /\.zip$/,
  /\.log$/,
];

function copyDir(src, dst) {
  mkdirSync(dst, { recursive: true });
  for (const entry of readdirSync(src, { withFileTypes: true })) {
    if (EXCLUDE.some((re) => re.test(entry.name))) continue;
    const s = join(src, entry.name);
    const d = join(dst, entry.name);
    if (entry.isDirectory()) copyDir(s, d);
    else if (entry.isFile()) copyFileSync(s, d);
  }
}

function countFiles(dir) {
  let n = 0;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.isDirectory()) n += countFiles(join(dir, e.name));
    else n++;
  }
  return n;
}

/* ---------- 5. 执行安装 ---------- */
console.log(C.head('\n=== 自动化学习通作业 · 安装 ===\n'));
console.log(`源目录：${HERE}`);
console.log(`skill 名：${SKILL_NAME}`);
console.log(`目标工具：${targets.map((t) => t.tool).join('、')}`);
if (opts.dryRun) console.log(C.warn('（--dry-run 模式，只报告不复制）'));
console.log('');

const installed = [];
const skipped = [];

for (const t of targets) {
  const dst = join(t.skills, SKILL_NAME);
  // 已经在目标位置就不重复复制
  if (resolve(dst) === resolve(HERE)) {
    skipped.push({ tool: t.tool, path: dst, reason: '已在目标位置' });
    continue;
  }
  if (existsSync(dst) && !opts.force) {
    skipped.push({ tool: t.tool, path: dst, reason: '已存在，加 --force 覆盖' });
    continue;
  }
  if (opts.dryRun) {
    installed.push({ tool: t.tool, path: dst, files: countFiles(HERE) });
    continue;
  }
  try {
    if (existsSync(dst) && opts.force) rmSync(dst, { recursive: true, force: true });
    copyDir(HERE, dst);
    installed.push({ tool: t.tool, path: dst, files: countFiles(dst) });
  } catch (e) {
    skipped.push({ tool: t.tool, path: dst, reason: `复制失败：${String(e.message).split('\n')[0]}` });
  }
}

for (const i of installed) {
  console.log(C.ok(`${i.tool}：${i.path}  ${C.dim(`(${i.files} 个文件)`)}`));
}
for (const s of skipped) {
  console.log(C.warn(`${s.tool}：${s.reason}  ${C.dim(s.path)}`));
}

/* ---------- 6. 环境检查（不阻塞安装，只提示） ---------- */
console.log(C.head('\n=== 环境检查 ==='));
let envOk = true;
try {
  const out = execFileSync(process.execPath, [join(HERE, 'scripts', 'setup.mjs'), '--json'], {
    encoding: 'utf8',
    timeout: 60000,
  });
  const j = JSON.parse(out);
  if (j.ok) {
    console.log(C.ok('环境就绪（Node / Python / 依赖 / 浏览器全部正常）'));
  } else {
    envOk = false;
    for (const b of j.blocking || []) console.log(C.bad(`${b.item}：${b.detail}`));
    for (const w of j.warnings || []) console.log(C.warn(`${w.item}：${w.detail}`));
  }
} catch (e) {
  envOk = false;
  console.log(C.warn(`环境检查没跑完：${String(e.message).split('\n')[0]}`));
  console.log(C.dim(`可以单独跑：node "${join(HERE, 'scripts', 'setup.mjs')}"`));
}

/* ---------- 7. 下一步 ---------- */
console.log(C.head('\n=== 下一步 ===\n'));
const alreadyThere = skipped.some((s) => s.reason === '已在目标位置');

if (installed.length) {
  console.log('1. 打开 AI 工具，新开一轮对话');
  console.log(`2. 说一句：${C.head('「帮我做学习通作业」')}`);
  console.log('3. 第一次会让你自己登录学习通（只登一次，之后复用）\n');
  if (!envOk) {
    console.log(C.warn('环境检查有未通过项，先按上面的提示修，否则第 3 步可能失败。\n'));
  }
  console.log(C.dim('安装包可以删掉了，skill 已经复制到上面的位置。'));
} else if (alreadyThere) {
  console.log(C.ok('已经装好了，无需重复安装。'));
  console.log(`直接打开 AI 说：${C.head('「帮我做学习通作业」')}`);
} else {
  console.log(C.warn('没有安装到任何位置。检查上面的原因，或加 --force 覆盖。'));
}
console.log('');
process.exit(installed.length ? 0 : 2);
