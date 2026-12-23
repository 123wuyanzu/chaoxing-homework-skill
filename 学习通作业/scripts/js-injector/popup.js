const codeEl = document.getElementById('code');
const outEl = document.getElementById('out');
const statusEl = document.getElementById('status');

const PRESETS = {
  count: `(() => {
  const n = document.querySelectorAll('.TiMu').length;
  return 'URL: ' + location.href.slice(0, 90) + '\\n.TiMu 数量: ' + n;
})()`,
  types: `(() => {
  const boxes = [...document.querySelectorAll('.TiMu')];
  if (!boxes.length) return '本框内没有 .TiMu';
  return boxes.map((b, i) => {
    const t = b.querySelector('input[id^="answertype"],input[name^="type"]');
    const opts = b.querySelectorAll('.answerBg .answer_p, .textDIV, .eidtDiv').length;
    return (i + 1) + '. type=' + (t ? t.value : '?') + '  选项=' + opts;
  }).join('\\n');
})()`,
  fill: `(() => {
  const tas = [...document.querySelectorAll('textarea')];
  const frs = [...document.querySelectorAll('iframe')];
  const info = frs.slice(0, 6).map(f => {
    let s = (f.id || f.className || 'iframe');
    try { s += f.contentDocument ? ' | 同源可写' : ' | 跨域'; } catch (e) { s += ' | 跨域'; }
    return s;
  });
  return 'textarea: ' + tas.length + ' 个\\niframe: ' + frs.length + ' 个\\n' + info.join('\\n');
})()`
};

// 恢复上次输入的代码（存储不可用时忽略，不影响其它功能）
try {
  chrome.storage.local.get('lastCode').then((r) => {
    if (r && r.lastCode) codeEl.value = r.lastCode;
  }).catch(() => {});
} catch (e) { /* 忽略 */ }

document.querySelectorAll('.presets button').forEach((btn) => {
  btn.addEventListener('click', () => {
    const key = btn.dataset.preset;
    if (PRESETS[key]) codeEl.value = PRESETS[key];
    codeEl.focus();
  });
});

document.getElementById('clear').addEventListener('click', () => {
  codeEl.value = '';
  outEl.textContent = '';
  statusEl.textContent = '已清空';
});

async function run() {
  const code = codeEl.value.trim();
  if (!code) { statusEl.textContent = '没有可执行的代码'; return; }
  statusEl.textContent = '执行中…';
  outEl.textContent = '';
  try { chrome.storage.local.set({ lastCode: codeEl.value }); } catch (e) { /* 忽略 */ }

  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tab || !tab.id) { statusEl.textContent = '拿不到当前标签页'; return; }

  const mainOnly = document.getElementById('mainOnly');
  try {
    const results = await chrome.scripting.executeScript({
      target: mainOnly && mainOnly.checked ? { tabId: tab.id, frameIds: [0] } : { tabId: tab.id, allFrames: true },
      world: 'MAIN',
      args: [code],
      func: async (src) => {
        const fmt = (v) => {
          if (typeof v === 'string') return v;
          try { return JSON.stringify(v); } catch (e) { return String(v); }
        };
        try {
          let v = eval(src);
          if (v && typeof v.then === 'function') v = await v;   // 支持 async 脚本
          return fmt(v);
        } catch (e1) {
          try {
            let v2 = new Function(src)();
            if (v2 && typeof v2.then === 'function') v2 = await v2;
            return fmt(v2);
          } catch (e2) {
            return '错误: ' + (e2 && e2.message ? e2.message : String(e2));
          }
        }
      }
    });

    const lines = (results || []).slice(0, 10).map((r) => {
      const tag = r.frameId === 0 ? '[主框架]' : '[iframe #' + r.frameId + ']';
      const body = r.error ? ('注入失败: ' + r.error.message) : (r.result === undefined ? '(无返回值)' : r.result);
      return tag + ' ' + body;
    });
    const text = lines.join('\n\n');
    outEl.textContent = text || '没有收到返回结果';
    statusEl.textContent = '完成（' + (results || []).length + ' 个执行上下文）';
    // 自动把完整结果复制到剪贴板，方便外部工具读取超长输出
    try {
      await navigator.clipboard.writeText(text);
      statusEl.textContent += ' · 结果已复制';
    } catch (e) { /* 忽略 */ }
  } catch (e) {
    outEl.textContent = '执行失败：' + (e && e.message ? e.message : String(e)) +
      '\n可能原因：当前页面不允许脚本注入（chrome:// 页面、扩展商店页），或需要先点一下页面。';
    statusEl.textContent = '失败';
  }
}

document.getElementById('run').addEventListener('click', run);

codeEl.addEventListener('keydown', (e) => {
  if (e.ctrlKey && e.key === 'Enter') { e.preventDefault(); run(); }
});
