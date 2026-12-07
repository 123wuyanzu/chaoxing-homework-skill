# -*- coding: utf-8 -*-
"""截图 OCR 校验（Windows 自带 OCR 引擎，本地、免装、支持中文）

用法：
    py scripts/ocr.py --image evidence/03_xxx.png --expect "已作答"
    py scripts/ocr.py --image x.png --lang en-US

输出（stdout，UTF-8 JSON）：
    {"ok": true, "matched": true, "chars": 781, "text": "...", "expect": "已作答"}

退出码：0 匹配 / 1 不匹配 / 2 出错

为什么不用 Tesseract：Windows 10/11 自带 OcrEngine，中文识别够用，无需额外安装。
注意两点实测结论：
    1) 中文结果字间带空格（"已 作 答"），匹配前必须去掉所有空白；
    2) 存在错字（"第2章"可能识别成"第2童"），所以 --expect 要用短词（2-6 字），
       不要拿整句去比对。
"""
import argparse
import asyncio
import json
import re
import sys
import unicodedata

if hasattr(sys.stdout, 'reconfigure'):
    sys.stdout.reconfigure(encoding='utf-8')


def normalize(s: str) -> str:
    """去掉所有空白，并把全角字符转半角，降低 OCR 空格/全角带来的误判"""
    if not s:
        return ''
    s = unicodedata.normalize('NFKC', s)
    return re.sub(r'\s+', '', s)


async def run_ocr(path: str, lang: str, scale: str = 'auto') -> str:
    from PIL import Image
    from winocr import recognize_pil

    img = Image.open(path)
    # 界面小字在原始尺寸下容易丢字（实测"上传成功"1x 识别成"上传成取消"）。
    # 实测 2x 最稳，3x 反而变差，所以窄图放大 2 倍、宽图保持原样。
    if scale == 'auto':
        # 实测 1920x912 这种常见截图仍需 2x 才能认出界面小字（"上传成功"1x 会丢"功"）
        factor = 2 if img.width < 3000 else 1
    else:
        factor = float(scale)
    if factor != 1:
        img = img.resize((int(img.width * factor), int(img.height * factor)), Image.LANCZOS)

    # winocr 返回 WinRT 异步对象，必须在该协程内 await
    result = await recognize_pil(img, lang)
    return result.text or ''


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--image', required=True)
    ap.add_argument('--expect', default=None, help='期望出现的文字（短词，2-6 字）')
    ap.add_argument('--lang', default='zh-Hans-CN')
    ap.add_argument('--full', action='store_true', help='输出完整识别文本')
    ap.add_argument('--scale', default='auto', help='auto | 1 | 2 ...（窄图自动放大 2 倍）')
    a = ap.parse_args()

    try:
        text = asyncio.run(run_ocr(a.image, a.lang, a.scale))
    except Exception as e:  # noqa: BLE001
        print(json.dumps({'ok': False, 'error': f'{type(e).__name__}: {e}'[:200]}, ensure_ascii=False))
        sys.exit(2)

    norm = normalize(text)
    out = {'ok': True, 'chars': len(text), 'text': text if a.full else text[:500]}

    if a.expect:
        exp = normalize(a.expect)
        matched = exp in norm if exp else False
        out.update({'expect': a.expect, 'matched': matched, 'ok': matched})
        if not matched:
            # 给出近似提示：expect 的字符在识别结果中的覆盖率
            hit = sum(1 for ch in set(exp) if ch in norm)
            out['charCoverage'] = round(hit / max(1, len(set(exp))), 2)

    print(json.dumps(out, ensure_ascii=False))
    sys.exit(0 if out['ok'] else 1)


if __name__ == '__main__':
    main()
