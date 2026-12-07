#!/usr/bin/env node
/* 启动一个带调试端口的 Chrome，专供本 skill 使用
 *
 * 为什么必须用独立 profile：
 *   Chrome 136 起，默认用户目录上 --remote-debugging-port 会被静默忽略（不报错、端口不监听）。
 *   这是安全策略，不是 bug。必须 --user-data-dir 指向非默认目录。
 *
 * 代价（必须让用户知道）：
 *   不同 profile 用不同的 app-bound 加密密钥，所以日常 Chrome 的 Cookies 无法拷过来，
 *   这个 profile 需要手动登录一次学习通。之后长期复用，不用再登。
 *
 * 用法：
 *   node scripts/launch.mjs                  # 启动并打开学习通首页
 *   node scripts/launch.mjs --url <url>      # 启动并打开指定页
 *   node scripts/launch.mjs --port 9333
 *   node scripts/launch.mjs --check          # 只检查端口是否已就绪，不启动
 */
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { probeVersion, sleep } from '../lib/cdp.mjs';
import { browserHint, findFreePort, resolveBrowser } from '../lib/env.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = resolve(HERE, '..');
const PROFILE_DIR = join(SKILL_ROOT, '.profile');

function parseArgs(argv) {
  const opts = { port: 9222, url: 'https://i.chaoxing.com', check: false, hold: false, chrome: null };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--port') opts.port = Number(argv[++i]);
    else if (argv[i] === '--url') opts.url = argv[++i];
    else if (argv[i] === '--check') opts.check = true;
    else if (argv[i] === '--hold') opts.hold = true;
    else if (argv[i] === '--chrome' || argv[i] === '--browser') opts.chrome = argv[++i];
  }
  return opts;
}

/** 浏览器探测交给 lib/env.mjs：常见路径 → PATH → 注册表三层。
 *  覆盖 Chrome / Edge / Brave / 国产 Chromium；--chrome 显式指定优先。 */
function findChrome(explicit) {
  const b = resolveBrowser(explicit);
  return b ? b.path : null;
}

async function waitPort(port, timeoutMs = 25000) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      return await probeVersion({ port });
    } catch {
      await sleep(400);
    }
  }
  return null;
}

const opts = parseArgs(process.argv.slice(2));

// 端口已就绪：直接复用，不再启动第二个实例
const alive = await waitPort(opts.port, 1200);
if (alive) {
  console.log(JSON.stringify({
    ok: true,
    reused: true,
    port: opts.port,
    browser: alive.Browser,
    message: `端口 ${opts.port} 已有调试实例在跑，直接复用。`,
  }, null, 2));
  process.exit(0);
}

if (opts.check) {
  console.error(`端口 ${opts.port} 没有可达的 CDP 调试实例。可能是三种情况：`);
  console.error('  1) 浏览器还没启动      → 去掉 --check 直接跑，脚本会拉起浏览器');
  console.error('  2) 起了但没开调试端口  → 必须用本脚本启动（Chrome 136+ 会忽略默认 profile 上的调试端口）');
  console.error('  3) 用了别的端口        → 加 --port 指定实际端口');
  process.exit(2);
}

const chrome = findChrome(opts.chrome);
if (!chrome) {
  console.error(browserHint(opts.chrome));
  process.exit(2);
}

// 端口被别的程序占用（不是我们的调试实例）时自动换端口，用户不用手动改参数
const freePort = await findFreePort(opts.port);
if (freePort && freePort !== opts.port) {
  console.error(`端口 ${opts.port} 已被其他程序占用，自动改用 ${freePort}（后续命令加 --port ${freePort}）`);
  opts.port = freePort;
}
if (!freePort) {
  console.error(`端口 ${opts.port} 起连续 20 个端口都不可用，请手动指定：--port <端口>`);
  process.exit(2);
}

mkdirSync(PROFILE_DIR, { recursive: true });

// 让首次登录的用户知道这个 profile 是干净的；同时放进 .gitignore，别把登录态提交上去
const gitignore = join(SKILL_ROOT, '.gitignore');
if (!existsSync(gitignore)) {
  writeFileSync(gitignore, '.profile/\nanswers.json\n*.shot.png\n*.png.tmp\n');
}

const args = [
  `--remote-debugging-port=${opts.port}`,
  `--user-data-dir=${PROFILE_DIR}`,
  '--no-first-run',
  '--no-default-browser-check',
  '--disable-popup-blocking',
  opts.url,
];

const child = spawn(chrome, args, { detached: true, stdio: 'ignore' });
child.unref();

const version = await waitPort(opts.port);
if (!version) {
  console.error('Chrome 已启动但调试端口没起来。常见原因：');
  console.error('  1) 该 user-data-dir 已被另一个 Chrome 实例占用（先全关 Chrome 再试）');
  console.error('  2) 企业策略禁用了远程调试');
  process.exit(2);
}

console.log(JSON.stringify({
  ok: true,
  reused: false,
  port: opts.port,
  browser: version.Browser,
  profile: PROFILE_DIR,
  url: opts.url,
  next: [
    `1. 在这个新窗口里登录学习通（只需一次，之后复用 ${PROFILE_DIR}）`,
    '2. 进入课程，点开要做的作业页，停在那一页',
    `3. 回来跑：node scripts/run.mjs probe --port ${opts.port}`,
  ],
}, null, 2));

// 沙箱 / agent 环境里，父进程退出会连带回收整棵进程树，
// detached 挡不住。--hold 让本进程常驻，浏览器才活得下来。
// 用 setInterval 而不是 await 永不 resolve 的 Promise：
// 后者会触发 "unsettled top-level await" 并让 Node 直接退出。
if (opts.hold) {
  process.stderr.write('\n[hold] 常驻模式：本进程不退出，浏览器进程树得以保留。Ctrl+C 结束。\n');
  setInterval(() => {}, 1 << 30);
}
