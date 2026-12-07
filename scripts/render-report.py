# -*- coding: utf-8 -*-
"""从 manifest 渲染实验报告 docx

用法：
    py scripts/render-report.py --manifest ./exp-run/manifest.json --out 报告.docx

设计：
    - 章节骨架固定（目的/平台/内容/步骤与结果/分析/结论），内容来自 manifest 的 meta
    - 「实验步骤与结果」由 steps 自动生成：命令 → 输出摘录 → 截图（图注取步骤标题）
    - 标题用 Heading 样式，目录是 TOC 域 + updateFields，Word 打开自动生成带页码的目录
"""
import argparse
import json
from pathlib import Path

from docx import Document
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

FONT_CN = '宋体'
FONT_HEI = '黑体'
FONT_CODE = 'Consolas'


def set_run_font(run, name, size=None, bold=None, color=None):
    run.font.name = name
    if size:
        run.font.size = Pt(size)
    if bold is not None:
        run.bold = bold
    if color:
        run.font.color.rgb = color
    run._element.rPr.rFonts.set(qn('w:eastAsia'), name)


def para(doc, text='', size=12, bold=False, align=None, font=FONT_CN,
         indent=True, space_before=0, space_after=0, line=1.5):
    p = doc.add_paragraph()
    if align is not None:
        p.alignment = align
    pf = p.paragraph_format
    pf.space_before = Pt(space_before)
    pf.space_after = Pt(space_after)
    pf.line_spacing = line
    if indent:
        pf.first_line_indent = Pt(size * 2)
    if text:
        set_run_font(p.add_run(text), font, size, bold)
    return p


def heading(doc, text, level=1):
    p = doc.add_paragraph(style=f'Heading {level}')
    p.add_run(text)
    return p


def code_block(doc, text, max_lines=40):
    lines = text.split('\n')[:max_lines]
    for line in lines:
        p = doc.add_paragraph()
        pf = p.paragraph_format
        pf.first_line_indent = Pt(0)
        pf.left_indent = Cm(0.4)
        pf.line_spacing = 1.0
        pf.space_before = Pt(0)
        pf.space_after = Pt(0)
        set_run_font(p.add_run(line if line else ' '), FONT_CODE, 9)
        shd = OxmlElement('w:shd')
        shd.set(qn('w:val'), 'clear')
        shd.set(qn('w:fill'), 'F5F5F5')
        p._p.get_or_add_pPr().append(shd)


def caption(doc, text):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(3)
    p.paragraph_format.space_after = Pt(8)
    set_run_font(p.add_run(text), FONT_CN, 10.5)


def add_toc(doc):
    p = doc.add_paragraph()
    r = p.add_run()
    begin = OxmlElement('w:fldChar')
    begin.set(qn('w:fldCharType'), 'begin')
    instr = OxmlElement('w:instrText')
    instr.set(qn('xml:space'), 'preserve')
    instr.text = r'TOC \o "1-2" \h \z \u'
    sep = OxmlElement('w:fldChar')
    sep.set(qn('w:fldCharType'), 'separate')
    t = OxmlElement('w:t')
    t.text = '（目录将在 Word 中自动生成）'
    end = OxmlElement('w:fldChar')
    end.set(qn('w:fldCharType'), 'end')
    for e in (begin, instr, sep, t, end):
        r._r.append(e)


def add_page_number(section):
    fp = section.footer.paragraphs[0]
    fp.alignment = WD_ALIGN_PARAGRAPH.CENTER
    r = fp.add_run()
    b = OxmlElement('w:fldChar')
    b.set(qn('w:fldCharType'), 'begin')
    it = OxmlElement('w:instrText')
    it.set(qn('xml:space'), 'preserve')
    it.text = 'PAGE'
    e = OxmlElement('w:fldChar')
    e.set(qn('w:fldCharType'), 'end')
    for x in (b, it, e):
        r._r.append(x)
    r.font.size = Pt(9)


def build(mf, out_path):
    meta = mf.get('meta') or {}
    steps = mf.get('steps') or []
    base = Path(out_path).parent

    doc = Document()
    sec = doc.sections[0]
    sec.page_width, sec.page_height = Cm(21), Cm(29.7)
    sec.left_margin = sec.right_margin = Cm(3.17)
    sec.top_margin = sec.bottom_margin = Cm(2.54)
    sec.different_first_page_header_footer = True

    normal = doc.styles['Normal']
    normal.font.name = FONT_CN
    normal.font.size = Pt(12)
    normal.element.rPr.rFonts.set(qn('w:eastAsia'), FONT_CN)
    normal.paragraph_format.line_spacing = 1.5
    normal.paragraph_format.space_after = Pt(0)

    for name, size in (('Heading 1', 14), ('Heading 2', 12)):
        st = doc.styles[name]
        st.font.name = FONT_HEI
        st.font.size = Pt(size)
        st.font.bold = True
        st.font.color.rgb = RGBColor(0, 0, 0)
        st.element.get_or_add_rPr().get_or_add_rFonts().set(qn('w:eastAsia'), FONT_HEI)
        st.paragraph_format.space_before = Pt(12 if size == 14 else 8)
        st.paragraph_format.space_after = Pt(6 if size == 14 else 4)
        st.paragraph_format.first_line_indent = Pt(0)

    add_page_number(sec)

    # —— 封面 ——
    for _ in range(3):
        doc.add_paragraph()
    para(doc, meta.get('school', '实验报告'), 18, True, WD_ALIGN_PARAGRAPH.CENTER, FONT_HEI, False, space_after=6)
    para(doc, meta.get('docTitle', '实验报告'), 18, True, WD_ALIGN_PARAGRAPH.CENTER, FONT_HEI, False, space_after=6)
    for _ in range(4):
        doc.add_paragraph()

    cover = [
        ('实 验 课 程', meta.get('course', '')),
        ('指 导 教 师', meta.get('teacher', '')),
        ('学 生 姓 名', meta.get('student', '')),
        ('学 生 学 号', meta.get('studentId', '')),
        ('实 验 时 间', meta.get('date', '')),
        ('实 验 地 点', meta.get('place', '')),
        ('实 验 项 目', meta.get('title', mf.get('experiment', ''))),
    ]
    for k, v in cover:
        p = doc.add_paragraph()
        p.paragraph_format.left_indent = Cm(3.0)
        p.paragraph_format.space_after = Pt(10)
        p.paragraph_format.line_spacing = 1.5
        set_run_font(p.add_run(f'{k}：'), FONT_CN, 14)
        r2 = p.add_run(v if v else ' ' * 12)
        set_run_font(r2, FONT_CN, 14)
        r2.underline = True

    # —— 目录 ——
    doc.add_page_break()
    para(doc, '目　　录', 16, True, WD_ALIGN_PARAGRAPH.CENTER, FONT_HEI, False, space_after=12)
    add_toc(doc)

    settings = doc.settings.element
    uf = OxmlElement('w:updateFields')
    uf.set(qn('w:val'), 'true')
    settings.append(uf)

    doc.add_page_break()

    # —— 正文 ——
    heading(doc, '一、实验目的')
    for line in (meta.get('purpose') or '（待补充）').split('\n'):
        if line.strip():
            para(doc, line.strip())

    heading(doc, '二、实验平台')
    platform = meta.get('platform')
    if platform:
        for line in str(platform).split('\n'):
            if line.strip():
                para(doc, line.strip())
    else:
        para(doc, f'操作系统：{meta.get("os", "Windows")}')
        para(doc, '编程语言：Python 3.x')
        para(doc, '运行方式：按实验计划逐条执行，命令与输出见第四节。')

    heading(doc, '三、实验内容')
    for line in (meta.get('content') or mf.get('experiment') or '').split('\n'):
        if line.strip():
            para(doc, line.strip())

    heading(doc, '四、实验步骤与结果')
    if not steps:
        para(doc, '（本次无执行步骤）')
    for i, s in enumerate(steps, 1):
        heading(doc, f'4.{i} {s.get("title") or s.get("id")}', 2)
        if s.get('note'):
            para(doc, f'说明：{s["note"]}')
        if s.get('cmd'):
            para(doc, '执行命令：', indent=False, space_before=2)
            code_block(doc, s['cmd'])
        if s.get('stdoutHead'):
            para(doc, '输出摘录：', indent=False, space_before=4)
            code_block(doc, s['stdoutHead'], max_lines=18)
        if s.get('asserts'):
            ok = all(a.get('ok') for a in s['asserts'])
            para(doc, f'校验结果：{"通过" if ok else "未通过"}（退出码 {s.get("exitCode")}）')
        for ev in s.get('evidence') or []:
            if str(ev).lower().endswith('.png'):
                img = (base / Path(ev).name) if not Path(ev).is_absolute() else Path(ev)
                if img.exists():
                    p = doc.add_paragraph()
                    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
                    p.paragraph_format.space_before = Pt(6)
                    p.add_run().add_picture(str(img), width=Cm(14.2))
                    caption(doc, f'图 {i}  {s.get("title") or s.get("id")}')

    heading(doc, '五、结果分析')
    for line in (meta.get('analysis') or '（待补充）').split('\n'):
        if line.strip():
            para(doc, line.strip())

    heading(doc, '六、实验结论')
    for line in (meta.get('conclusion') or '（待补充）').split('\n'):
        if line.strip():
            para(doc, line.strip())

    # 汇总一行，便于核对
    sm = mf.get('summary') or {}
    if sm:
        para(doc, f'（本次共执行 {sm.get("total", 0)} 步，通过 {sm.get("passed", 0)} 步，'
                  f'耗时 {round((sm.get("durationMs") or 0) / 1000, 1)} 秒）', 10.5, indent=False, space_before=8)

    doc.save(out_path)
    return out_path


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('--manifest', required=True)
    ap.add_argument('--out', required=True)
    a = ap.parse_args()

    mf = json.loads(Path(a.manifest).read_text(encoding='utf-8'))
    out = build(mf, a.out)
    print(f'已生成: {out}')
    print(f'步骤数: {len(mf.get("steps") or [])}')


if __name__ == '__main__':
    main()
