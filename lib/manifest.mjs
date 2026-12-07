/* 实验证据清单（manifest）
 *
 * 为什么需要它：报告里的"程序运行结果"必须能追溯到一次真实执行。
 * 靠记忆写报告，早晚会出现"正文说 4.6、截图是 8.6"这种事。
 * manifest 记录每一步的命令、退出码、输出摘要、证据文件，报告从它生成。
 *
 * 磁盘结构：
 *   <outDir>/manifest.json
 *   <outDir>/evidence/01_xxx.log
 *   <outDir>/evidence/01_xxx.png
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

export function createManifest({ experiment, meta = {}, outDir }) {
  const dir = resolve(outDir);
  const evidenceDir = join(dir, 'evidence');
  mkdirSync(evidenceDir, { recursive: true });

  const m = {
    experiment: experiment || meta.title || '未命名实验',
    createdAt: new Date().toISOString(),
    finishedAt: null,
    meta: { ...meta },
    steps: [],
    summary: null,
  };
  saveManifest(m, dir);
  return { manifest: m, dir, evidenceDir };
}

export function saveManifest(m, dir) {
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(m, null, 2), 'utf8');
}

export function loadManifest(pathOrDir) {
  const p = pathOrDir.endsWith('.json') ? pathOrDir : join(pathOrDir, 'manifest.json');
  if (!existsSync(p)) throw new Error(`找不到 manifest：${p}`);
  return { manifest: JSON.parse(readFileSync(p, 'utf8')), dir: resolve(p, '..') };
}

export function addStep(m, stepResult) {
  m.steps.push(stepResult);
  m.summary = summarize(m);
}

export function finish(m) {
  m.finishedAt = new Date().toISOString();
  m.summary = summarize(m);
  return m;
}

export function summarize(m) {
  const total = m.steps.length;
  const passed = m.steps.filter((s) => s.passed).length;
  const skipped = m.steps.filter((s) => s.skipped).length;
  return {
    total,
    passed,
    failed: total - passed - skipped,
    skipped,
    durationMs: m.steps.reduce((a, s) => a + (s.durationMs || 0), 0),
  };
}

/** 供报告使用：把证据文件转成相对路径 */
export function relEvidence(dir, absPath) {
  return absPath ? absPath.replace(resolve(dir) + '\\', '').replace(resolve(dir) + '/', '').replace(/\\/g, '/') : null;
}
