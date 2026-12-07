#!/usr/bin/env node
/* 实验执行 CLI —— 与 run.mjs（答题）并列的另一条主线
 *
 *   node scripts/exp.mjs run    --plan plan.json [--out-dir ./exp-run] [--port 9222]
 *   node scripts/exp.mjs report --manifest ./exp-run/manifest.json --out 报告.docx
 *   node scripts/exp.mjs list   --manifest ./exp-run/manifest.json
 *
 * run  ：按 plan 逐步执行 → 断言 → 采集证据 → 写 manifest
 * report：读 manifest → 调 Python 渲染 docx（图注自动取步骤标题）
 *
 * 退出码：0 全部通过 / 1 有步骤失败 / 2 环境或参数错误
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { CdpError } from '../lib/cdp.mjs';
import { pythonCmd } from '../lib/env.mjs';
import { addStep, createManifest, finish, loadManifest, saveManifest } from '../lib/manifest.mjs';
import { PageSession } from '../lib/session.mjs';
import { runStep } from '../lib/step.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

function parseArgs(argv) {
  const [cmd = 'list', ...rest] = argv;
  const o = {
    cmd, plan: null, outDir: './exp-run', out: null, manifest: null,
    // Python 命令自动探测（py / python3 / python），消除「必须有 py 启动器」的限制
    port: 9222, host: '127.0.0.1', noBrowser: false, py: pythonCmd() || 'py',
  };
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i];
    if (a === '--plan') o.plan = rest[++i];
    else if (a === '--out-dir') o.outDir = rest[++i];
    else if (a === '--manifest') o.manifest = rest[++i];
    else if (a === '--out') o.out = rest[++i];
    else if (a === '--port') o.port = Number(rest[++i]);
    else if (a === '--host') o.host = rest[++i];
    else if (a === '--py') o.py = rest[++i];
    else if (a === '--no-browser') o.noBrowser = true;
    else if (a.startsWith('--')) throw new CdpError(`未知参数 ${a}`);
  }
  return o;
}

async function cmdRun(o) {
  if (!o.plan) throw new CdpError('缺少 --plan plan.json');
  const planPath = resolve(process.cwd(), o.plan);
  const plan = JSON.parse(readFileSync(planPath, 'utf8'));

  const { manifest, dir, evidenceDir } = createManifest({
    experiment: plan.experiment,
    meta: plan.meta || {},
    outDir: resolve(process.cwd(), o.outDir),
  });

  let session = null;
  if (plan.needsBrowser && !o.noBrowser) {
    session = await PageSession.attach({ port: o.port, host: o.host });
    await session.init();
  }

  const ctx = { dir, evidenceDir, session, cwd: dirname(planPath) };
  const steps = plan.steps || [];

  for (let i = 0; i < steps.length; i++) {
    const st = steps[i];
    process.stderr.write(`  [${i + 1}/${steps.length}] ${st.id} ${st.title || ''} … `);
    const r = await runStep(st, ctx);
    addStep(manifest, r);
    saveManifest(manifest, dir);
    if (r.skipped) process.stderr.write('skipped\n');
    else if (r.passed) process.stderr.write('ok\n');
    else {
      const bad = r.asserts.filter((a) => !a.ok).map((a) => a.type).join(',');
      process.stderr.write(`FAIL (${bad || 'exit ' + r.exitCode})\n`);
    }
  }

  finish(manifest);
  saveManifest(manifest, dir);
  if (session) session.close();

  return {
    ok: manifest.summary.failed === 0,
    dir,
    summary: manifest.summary,
    failed: manifest.steps.filter((s) => !s.passed && !s.skipped).map((s) => ({ id: s.id, asserts: s.asserts.filter((a) => !a.ok) })),
  };
}

function cmdReport(o) {
  const target = resolve(process.cwd(), o.manifest || o.outDir);
  const { manifest, dir } = loadManifest(target);
  const out = resolve(process.cwd(), o.out || join(dir, '实验报告.docx'));
  const script = join(HERE, 'render-report.py');

  execFileSync(o.py, [script, '--manifest', join(dir, 'manifest.json'), '--out', out], { stdio: 'inherit' });
  return { ok: true, out, experiment: manifest.experiment, steps: manifest.steps.length };
}

function cmdList(o) {
  const target = resolve(process.cwd(), o.manifest || o.outDir);
  const { manifest, dir } = loadManifest(target);
  return {
    experiment: manifest.experiment,
    dir,
    createdAt: manifest.createdAt,
    summary: manifest.summary,
    steps: manifest.steps.map((s) => ({
      id: s.id, title: s.title, passed: s.passed, skipped: s.skipped,
      exitCode: s.exitCode, evidence: s.evidence.length,
    })),
  };
}

async function main() {
  const o = parseArgs(process.argv.slice(2));
  const fn = { run: cmdRun, report: cmdReport, list: cmdList }[o.cmd];
  if (!fn) {
    process.stderr.write(`未知命令 ${o.cmd}\n可用: run / report / list\n`);
    process.exit(2);
  }
  try {
    const r = o.cmd === 'report' ? fn(o) : await fn(o);
    process.stdout.write(JSON.stringify(r, null, 2) + '\n');
    if (o.cmd === 'run') process.exit(r.ok ? 0 : 1);
  } catch (e) {
    if (e instanceof CdpError) {
      process.stderr.write(`\n[CdpError] ${e.message}\n提示: ${e.hint || '检查浏览器是否启动'}\n`);
    } else {
      process.stderr.write(`\n[Error] ${e.message}\n`);
    }
    process.exit(2);
  }
}

main();
