# 实验执行与报告生成

答题主线是 `run.mjs`（probe → fill → audit），实验主线是 `exp.mjs`（run → manifest → report）。
两条线共用同一套思路：**先留证据，再出结论**。

## 1. 三条命令

```bash
node scripts/exp.mjs run    --plan references/plans/demo-wipe.json --out-dir ./exp-run
node scripts/exp.mjs list   --manifest ./exp-run/manifest.json
node scripts/exp.mjs report --manifest ./exp-run/manifest.json --out 实验报告.docx
```

`run` 逐步执行并写 `manifest.json` + `evidence/`；`report` 从 manifest 渲染 docx（图注自动取步骤标题）。

退出码：`0` 全过 / `1` 有失败步骤 / `2` 参数或环境错误。

## 2. plan 格式

```json
{
  "experiment": "实验名",
  "needsBrowser": false,
  "meta": { "course": "...", "teacher": "...", "purpose": "...", "analysis": "..." },
  "steps": [
    {
      "id": "01_xxx",
      "title": "这一步在做什么（会变成报告小节标题和图注）",
      "run": "要执行的命令",
      "assert": { "exitCode": 0, "stdoutMatch": "关键字" },
      "capture": "text",
      "note": "写进报告的说明文字"
    }
  ]
}
```

`meta` 决定报告内容：`purpose` / `platform` / `content` / `analysis` / `conclusion` 分别对应报告的六个章节；`course/teacher/student/studentId/date/place/title` 填封面。没填的章节会写「（待补充）」。

## 3. 断言

| 简写 | 含义 |
|---|---|
| `"exitCode": 0` | 退出码等于 0 |
| `"stdoutMatch": "正则"` | 标准输出匹配（默认忽略大小写） |
| `"stdoutNotMatch": "正则"` | 标准输出不匹配 |
| `"stderrMatch": "正则"` | 标准错误匹配 |
| `"fileExists": "路径"` | 文件存在 |
| `"imageText": "短词"` | 截图中出现该文字（OCR，需 `capture` 含 screenshot） |
| `"imageNotText": "短词"` | 截图中不出现该文字 |

也可写数组形式 `[{"type":"exitCode","expect":0}]`。

**判定优先级**：有断言 → 看断言全过；无断言但有命令 → 看退出码；纯截图步骤 → 默认通过。

## 4. 证据

| `capture` | 产物 | 用途 |
|---|---|---|
| `text`（默认） | `evidence/<id>.log` | 命令、退出码、stdout、stderr 全量 |
| `screenshot` | `evidence/<id>.png` | 界面证据，需 `needsBrowser: true` |
| `both` | 两者都有 | |
| `none` | 无 | 仅做检查不留证 |

截图需要浏览器会话：plan 里设 `needsBrowser: true`，`run` 会自动 attach 到 9222 端口。

## 5. 必须知道的坑

| 现象 | 原因 |
|---|---|
| 帮助类命令（`xxx /?`）断言 exitCode=0 失败 | Windows 帮助命令常返回退出码 1。**别用 exitCode 判帮助输出**，用 `stdoutMatch` |
| 中文输出变乱码 | 控制台代码页不是 UTF-8。`step.mjs` 已自动加 `chcp 65001`，但个别程序仍按自身编码输出 |
| 断言里的正则被当普通字符 | `stdoutMatch` 是正则，`[0-9a-f]{64}` 这类要按正则写，不要写成 glob |
| 报告里图注和图不符 | 图注取 `step.title`，所以 title 要写清楚"这一步证明了什么"，不要写"截图" |
| `report` 报找不到 python 模块 docx | `python-docx` 装在了另一个解释器上，用 `--py py` 指定装它的那个（默认就是 `py`） |

## 6. 截图断言（OCR）

纯界面操作没有退出码，以前只能"截个图留着"。现在可以断言：

```json
{
  "id": "03_login_ok",
  "title": "登录后进入首页",
  "capture": "screenshot",
  "assert": { "imageText": "已作答", "imageNotText": "登录失败" }
}
```

实现走 **Windows 自带 OCR 引擎**（`Windows.Media.Ocr`），本地运行、无需装 Tesseract，实测 0.2 秒/张，支持简体中文（`zh-Hans-CN`）。

**三条使用规则：**

1. **断言词必须来自页面真实文本**。实测时我拿"单选题"去断言，页面写的其实是"单选：下列哪个是偶数"——OCR 识别没问题，是断言词凭想象写的。覆盖率 1 但不匹配，正是这个原因。
2. **用短词，别用整句**。中文 OCR 有错字（"第2章"可能识别成"第2童"），2-6 个字的短词最稳。
3. **必须配 `capture: "screenshot"`**，否则没有图可读，断言会报"该步骤没有截图"。

脚本做了两件适配：

- **归一化**（`NFKC` + 去所有空白）：OCR 的中文结果字间带空格（"已 作 答"）
- **自动放大 2 倍**：界面小字在原始尺寸下会丢字。实测一张 1920×912 的上传弹窗，"上传成功"在 1x 下被识别成"上传成取消"（"功"字丢了），2x 才认全；3x 反而变差。阈值是宽 < 3000 一律 2x。

单独调试：

```bash
py scripts/ocr.py --image evidence/03_login_ok.png --expect "已作答"
py scripts/ocr.py --image x.png --full        # 输出完整识别文本
```

## 7. 和报告的关系

报告不是"步骤流水账"，而是「六章骨架 + 步骤自动填充第四章」：

```
一、实验目的      ← meta.purpose
二、实验平台      ← meta.platform
三、实验内容      ← meta.content
四、实验步骤与结果 ← steps 自动生成（命令 + 输出摘录 + 截图）
五、结果分析      ← meta.analysis
六、实验结论      ← meta.conclusion
```

所以写 plan 时，`meta` 里的分析/结论要真正基于步骤结果写，不要先写结论再凑步骤——那和手写报告一样会出"正文与截图不符"的问题。

## 8. 目录与页码

报告用 TOC 域 + `updateFields=true`，Word 打开时自动生成带页码的目录。

如果用命令行工具预览，目录会显示占位文字，这是域未展开的正常现象，不是生成失败。
