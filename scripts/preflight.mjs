#!/usr/bin/env node
/* 实验环境预检（preflight）
 *
 * 用法：
 *   node scripts/preflight.mjs --spec references/specs/data-wipe.json
 *   node scripts/preflight.mjs --spec xxx.json --json-only
 *
 * 设计原则：
 *   1) 脚本只检测、只输出 JSON，不弹窗、不问人——弹窗由宿主（agent）负责。
 *   2) 每条依赖都带 level（required / optional / skippable），
 *      只有 required 且缺失才会标 blocking=true，避免"缺 6 项就吓停"。
 *   3) 每条缺失都给出三选一处置建议：install / substitute / skip。
 *
 * 退出码：0 全部就绪 / 1 有非阻塞缺失 / 2 有阻塞缺失（必须人工介入）
 */
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pythonCmd, resolvePython } from '../lib/env.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));

const argv = process.argv.slice(2);
const opt = { spec: null, jsonOnly: false };
for (let i = 0; i < argv.length; i++) {
  if (argv[i] === '--spec') opt.spec = argv[++i];
  else if (argv[i] === '--json-only') opt.jsonOnly = true;
}
if (!opt.spec) {
  console.error('缺少 --spec <依赖清单.json>');
  process.exit(2);
}

function sh(cmd, timeout = 20000) {
  try {
    return execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout }).trim();
  } catch {
    return null;
  }
}

/** 一次性把所有系统级信息查回来，避免多次启动 PowerShell（每次约 500ms） */
function probeSystem() {
  const script = [
    '[Console]::OutputEncoding=[Text.Encoding]::UTF8;',
    '$OutputEncoding=[Text.Encoding]::UTF8;',
    "$ErrorActionPreference='SilentlyContinue';",
    "$keys=@('HKLM:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',",
    "'HKLM:\\SOFTWARE\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*',",
    "'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Uninstall\\*');",
    '$apps=Get-ItemProperty $keys | Where-Object {$_.DisplayName} | Select-Object -ExpandProperty DisplayName -Unique;',
    "$vols=Get-Volume | Where-Object {$_.DriveType -eq 'Removable'} | ForEach-Object { [pscustomobject]@{ letter=[string]$_.DriveLetter; label=[string]$_.FileSystemLabel; sizeGB=[math]::Round($_.Size/1GB,1) } };",
    "$os=(Get-CimInstance Win32_OperatingSystem).Caption;",
    "@{apps=@($apps);volumes=@($vols);os=$os} | ConvertTo-Json -Depth 4 -Compress",
  ].join('');

  const out = sh(`powershell -NoProfile -NonInteractive -Command "${script.replace(/"/g, '\\"')}"`, 40000);
  if (!out) return { apps: [], volumes: [], os: null };
  try {
    const j = JSON.parse(out);
    return {
      apps: Array.isArray(j.apps) ? j.apps : j.apps ? [j.apps] : [],
      volumes: Array.isArray(j.volumes) ? j.volumes : j.volumes ? [j.volumes] : [],
      os: j.os || null,
    };
  } catch {
    return { apps: [], volumes: [], os: null };
  }
}

/** 统一走 lib/env.mjs 的探测（py → python3 → python），不再固定两个名字 */
function pythonVersions() {
  const p = resolvePython();
  return p ? { [p.cmd]: p.version } : {};
}

function hasPyModule(mod) {
  const exe = pythonCmd();
  if (!exe) return null;
  return sh(`${exe} -c "import ${mod}"`, 15000) !== null ? exe : null;
}

function cmpVersion(a, b) {
  const pa = String(a).split('.').map(Number);
  const pb = String(b).split('.').map(Number);
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = pa[i] || 0;
    const y = pb[i] || 0;
    if (x > y) return 1;
    if (x < y) return -1;
  }
  return 0;
}

const spec = JSON.parse(readFileSync(resolve(process.cwd(), opt.spec), 'utf8'));
const sys = probeSystem();
const pyv = pythonVersions();

const items = [];

for (const c of spec.checks || []) {
  const level = c.level || 'optional';
  const rec = {
    id: c.id || c.name,
    name: c.name,
    kind: c.kind,
    level,
    required: level === 'required',
    status: 'missing',
    detail: '',
    decision: null,
  };

  switch (c.kind) {
    case 'removable': {
      const ok = sys.volumes.length > 0;
      rec.status = ok ? 'present' : 'missing';
      rec.detail = ok
        ? sys.volumes.map((v) => `${v.letter}: ${v.label || '(无卷标)'} ${v.sizeGB}GB`).join('; ')
        : '未检测到可移动磁盘';
      break;
    }
    case 'python': {
      const min = c.minVersion || '3.8';
      const found = Object.entries(pyv).filter(([, v]) => cmpVersion(v, min) >= 0);
      rec.status = found.length ? 'present' : 'missing';
      rec.detail = Object.entries(pyv).map(([k, v]) => `${k}=${v}`).join(', ') || '未找到 Python';
      if (!found.length && Object.keys(pyv).length) rec.detail += `（均低于 ${min}）`;
      break;
    }
    case 'py_module': {
      const who = hasPyModule(c.module);
      rec.status = who ? 'present' : 'missing';
      rec.detail = who ? `可用（${who}）` : `import ${c.module} 失败`;
      break;
    }
    case 'app': {
      const hit = sys.apps.find((a) => new RegExp(c.match || c.name, 'i').test(a));
      rec.status = hit ? 'present' : 'missing';
      rec.detail = hit || '注册表未找到';
      break;
    }
    case 'command': {
      const bin = c.bin || c.name;
      rec.status = hasCommand(bin) ? 'present' : 'missing';
      rec.detail = rec.status === 'present' ? sh(`where ${bin}`) || bin : `where ${bin} 失败`;
      break;
    }
    case 'builtin': {
      const p = sh(`where ${c.bin || c.name}`);
      rec.status = p ? 'present' : 'missing';
      rec.detail = p || '系统未提供';
      break;
    }
    default: {
      rec.status = 'unknown';
      rec.detail = `未知 kind: ${c.kind}`;
    }
  }

  // 缺失时的处置建议（三选一）
  if (rec.status !== 'present') {
    rec.decision = {
      install: c.winget ? `winget install ${c.winget}` : (c.download ? `下载：${c.download}` : null),
      substitute: c.alternative || null,
      skip: rec.required ? null : '可跳过，报告中注明',
      note: c.note || null,
    };
  }

  items.push(rec);
}

const blocking = items.filter((i) => i.required && i.status !== 'present');
const optionalMissing = items.filter((i) => !i.required && i.status !== 'present');
const overall = blocking.length ? 'blocked' : optionalMissing.length ? 'partial' : 'ready';

const result = {
  experiment: spec.experiment || null,
  os: sys.os,
  overall,
  summary: {
    total: items.length,
    present: items.filter((i) => i.status === 'present').length,
    missing: items.filter((i) => i.status !== 'present').length,
    blocking: blocking.length,
    optionalMissing: optionalMissing.length,
  },
  blocking: blocking.map((i) => ({ name: i.name, detail: i.detail, decision: i.decision })),
  optionalMissing: optionalMissing.map((i) => ({ name: i.name, decision: i.decision })),
  items,
  // 给宿主的提示：这些缺失必须让用户知道并做选择
  needsUserDecision: blocking.length > 0 || optionalMissing.length > 0,
};

if (opt.jsonOnly) {
  process.stdout.write(JSON.stringify(result) + '\n');
} else {
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
  if (!opt.jsonOnly) {
    const lines = [
      `环境预检：${result.overall}`,
      `共 ${result.summary.total} 项，就绪 ${result.summary.present}，缺失 ${result.summary.missing}（阻塞 ${result.summary.blocking}）`,
    ];
    for (const b of result.blocking) lines.push(`  [阻塞] ${b.name}：${b.detail}`);
    for (const o of result.optionalMissing) lines.push(`  [可选] ${o.name}`);
    process.stderr.write(lines.join('\n') + '\n');
  }
}

process.exit(overall === 'blocked' ? 2 : overall === 'partial' ? 1 : 0);
