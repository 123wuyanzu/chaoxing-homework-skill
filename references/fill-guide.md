# 答题类作业填答指南

客观题 / 简答题的读题、填答、回读校验与提交边界。

## 目录

1. 答案先落盘
2. 读题
3. 各题型填答
4. 校验：分三级，只有第三级算数
5. 主观题必须主动保存
6. 提交边界

---

## 1. 答案先落盘

动手前先产出 `answers.json`，字段对应题号：

```json
{
  "1": "D",
  "2": "AC",
  "3": "true",
  "4": "因为 Content Provider 声明了 exported=true 且未设权限……"
}
```

- 单选/判断填字母或 `true`/`false`，多选填 `AC` 拼接，简答填整段文本。
- 拿不准的题标 `"N": "??"`，宁可空着，不填看似正确的错误答案。
- 答案表可复核、可重放；填答脚本只认这个文件，不现场边想边点。

## 2. 读题

**顺序：先脚本读 DOM，再整页复制，最后才截图。** 截图读题最慢，一页题干往往要切好几屏。

1. 脚本读：`document.querySelectorAll('.questionLi, .TiMu')` 取 `textContent`，把题干和选项拼成一行一题。正式作答页一般读得动。
2. 整页读：`node scripts/run.mjs text` 直接拿正文（替代原来的剪贴板方案）。脚本已自动清掉"姓名+学号"水印。
3. 截图：只在上面两种都拿不到内容时用。

**卡死的坑**：整卷预览页（`exam/preview`）上跑整页 `innerText` 会长时间无响应，别在那页读文本。

**乱码时**（`font-cxsecret` 反爬）：文本通道拿到的也是乱码，逐题截图 → 视觉读题。多选题的 `aria-label` 有时是明文，可交叉校验。OCS 里有 `ensureCxFontDecrypted()` 专门解密这类字体，需要时回源码 19838–19900 行取实现。


## 3. 各题型填答（选择器来自 OCS 网课助手）

下面这套细则已经固化进 `scripts/cx-page.js`：正常情况由 `run.mjs` 调用，本节用于脚本失效时手工兜底，以及解释选择器来历。

先定位题目根节点 `.questionLi`（作业）或 `.TiMu`（章节测试），再读每题 `input[id^="answertype"]` 的 value 判断题型（见 `chaoxing-dom.md` 第 4 节）。


### 单选（0）/ 多选（1）/ 判断（3）

选项元素（作业页）：`.answerBg .answer_p, .textDIV, .eidtDiv`。

对每个目标选项：

1. 判断已选：选项 `parentElement` 下若已存在 `[class*="check_answer"]`，说明已选，跳过。
2. 未选则 `option.click()`（原生点击，比坐标点击准）。
3. 点击间隔 **500ms**（防限流，多选尤其要稳，太快选项存不上）。

### 填空 / 简答（2 / 4–10）

两处都要写，否则提交后是空的：

1. textarea：`option.querySelector("textarea").value = 答案`。
2. iframe（UEditor 富文本）：`option.querySelector("iframe").contentDocument.body.innerHTML = 答案`。
3. 保存：点 `[onclick*=saveQuestion]` 触发保存。

保留段落、换行；代码题保留缩进。填完回读 textarea 全串、长度、首尾字。

### 连线（11）

在 `.line_answer_ct .selectBox` 里，逐项点 `li[data=答案] a`，间隔 200ms。

### 附件上传

`input[type=file]` 无法纯 JS 注入，走 GUI 文件选择器（`cu` 操作对话框）选文件。上传后看列表里文件名与大小确认成功。

## 4. 校验：分三级，只有第三级算数

`check_answer` 这个类有两个完全不同的用途，混淆它是上一轮翻车的根源：

| 用途 | 能不能用 | 说明 |
|---|---|---|
| 判断"这一项是否已经被点过"（防重复点击） | ✅ 可以 | OCS 源码里正是这么用的：`$$el('[class*="check_answer"]', option.parentElement).length === 0` 才点。单选再点一次会取消，这一步必须做 |
| 判断"答案是否已经保存进服务器" | ❌ 绝不可以 | 它只是前端加的样式类。预览页里点一下照样有，刷新就没了 |

所以校验按三级做，**只有第 3 级能作为"这题搞定了"的依据**：

**第 1 级 · 前端标记（弱）**：脚本 `fill` 返回的 `chosen`（本题实际带 `check_answer` 的字母）。用来立刻发现"没点中"，比如返回空、或返回了 A 而你要的是 D。

**第 2 级 · 重扫 DOM（中）**：同一页立即再跑一次 `MODE="audit"`（不刷新）。能发现"点了但没生效/被 toggle 取消"，但仍然证明不了落库。

**第 3 级 · 刷新后审计（强，唯一终判）**：
1. `location.reload()`，等页面完全加载（有 loading 遮罩就等它消失）。
2. `MODE="audit"` 注入。
3. 逐题比对：客观题 `chosen` 必须等于答案表里的字母；主观题 `textLen` 必须 > 0 且量级合理（不是几个字符）。
4. 全部相等才算这页完成；有 `failed` 就只重填那几题，再刷一次。

**判读实测口径**（本轮考试拿到的真实数据，可作参照）：8 道客观题里，前端全选对了，落库后 4、7、8 三题是空白、第 1 题被改成 A——只有第 3 级校验能发现这种"看着全对、实际白卷"。

## 5. 主观题必须主动保存

写完不等于存上。脚本 `fill` 写完 `textarea.value` / `iframe.body.innerHTML` 后，会点一次 `[onclick*=saveQuestion]`；返回里 `saved:false` 的题进 `needSave`，要人工处理。

**2026-11-29 更正**：考试的简答题 / 计算题页面**根本没有** `saveQuestion` 按钮（全页扫 `含"保存"字样的节点` 返回空），只有 UEditor 工具栏。这类页面的保存是切题/离开时自动触发的。判据仍然只有一条：`location.reload()` 后 `audit` 的 `textLen` 不为 0。本场第 9 题 `textLen:239`、第 10 题 `363`、第 11 题 `603`，都是刷新后仍在，`saved:false` 不等于失败。

另外 UEditor 的正文不保证落在 `textarea`，也不保证在第一个 `iframe` 里。读的时候要遍历全部 iframe、和 textarea 比长度取最长，只看 `root.querySelector("iframe")` 会读到工具栏那个空 frame，误判成"没写进去"。


## 6. 提交边界

- **默认不提交**。填完、校验完、截完图后，把答案表 + 截图贴给用户，等用户说「交/提交」。
- 提交按钮点击可能不生效，直接调 `btnBlueSubmit()` 并轮询确认弹窗 `a.jb_btn#popok`（出现有 3–5 秒延迟）。
- 提交后回读结果页：「待完成」= 未交；「已完成/第N次作答/本次成绩X分」= 已交；「待批阅」= 有主观题等教师批阅。
- 有监考、人脸识别、摄像头抓拍的考试不要用本流程。
