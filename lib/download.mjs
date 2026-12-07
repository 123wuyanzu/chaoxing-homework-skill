/* 学习通附件下载
 *
 * 链路（实测打通）：
 *   1. 页面里 `iframe[filename]` 的 name 属性 = base64(urlencoded(JSON))，
 *      解码得 { objectid, name, type, size }
 *   2. GET /mooc-ans/ueditorupload/read?objectId=<id>&fileOriName=<name>
 *      → 返回 HTML 预览页，里面 <a class="btnDown" href="https://d0.cldisk.com/download/...">下载</a>
 *   3. 用 btnDown 的 href 带 Referer 下载（cldisk 校验 Referer，不带必 403）
 *
 * 注意：
 *   - 文件名可能是"实验3.docx"（阿拉伯数字），不是"实验三"（中文数字），
 *     搜文本时按数字搜，或直接遍历 iframe[filename] 属性。
 *   - 下载地址有签名时效（at_ 时间戳），取到要立即下载。
 */
import { writeFileSync } from 'node:fs';

const DEFAULT_REFERER = 'https://mooc1.chaoxing.com/';

/** 从附件 iframe 的 name 属性解码出元数据（在主文档调用） */
export function decodeAttachName(nameAttr) {
  try {
    return JSON.parse(decodeURIComponent(Buffer.from(nameAttr, 'base64').toString('utf8')));
  } catch {
    return null;
  }
}

/** 在主文档里查所有附件（iframe[filename]） */
export function listAttachmentsExpr() {
  return `[...document.querySelectorAll('iframe[filename]')].map(f => ({
    filename: f.getAttribute('filename'),
    objectid: f.getAttribute('objectid'),
    filetype: f.getAttribute('filetype'),
    nameRaw: f.getAttribute('name')
  }))`;
}

/** 用 objectid + 文件名换真实下载地址（页面内 fetch，带登录态） */
export function resolveDownloadUrlExpr(objectid, name) {
  return `(async () => {
    const readUrl = '/mooc-ans/ueditorupload/read?objectId=${objectid}&fileOriName=' + encodeURIComponent(${JSON.stringify(name)});
    const res = await fetch(readUrl, { credentials: 'include' });
    const html = await res.text();
    const m = html.match(/href="(https:\\/\\/d0\\.cldisk\\.com\\/download\\/[^"]+)"/);
    return m ? m[1] : null;
  })()`;
}

/** 带 Referer 下载到本地 */
export async function downloadTo(url, outPath, referer = DEFAULT_REFERER) {
  const res = await fetch(url, {
    headers: { Referer: referer, 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' },
    redirect: 'follow',
  });
  if (res.status !== 200) return { ok: false, status: res.status, reason: `HTTP ${res.status}` };
  const buf = Buffer.from(await res.arrayBuffer());
  const isZip = buf.subarray(0, 2).toString() === 'PK';
  writeFileSync(outPath, buf);
  return { ok: true, size: buf.length, isZip, outPath };
}

/** 一步到位：objectid → 下载地址 → 落盘 */
export async function downloadAttachment(session, { objectid, name, outPath, referer = DEFAULT_REFERER }) {
  const url = await session.evaluate(resolveDownloadUrlExpr(objectid, name));
  if (!url) return { ok: false, reason: 'read 接口未返回下载地址（objectid 可能无效）' };
  return downloadTo(url, outPath, referer);
}
