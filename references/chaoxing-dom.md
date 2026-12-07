# 学习通 DOM / URL 参考

作业相关页面的 URL 结构、参数与选择器。页面结构会随平台改版变化，遇解析失败先回来核对本文件。

## 目录

1. URL 结构
2. enc 参数说明
3. 作业列表与详情选择器
4. 题型与选择器
5. 考试模块：三种页面必须分清（本轮实测）
6. 页面结构坑

---

## 1. URL 结构

| 用途 | 地址形态 |
|---|---|
| 个人空间 | `https://i.chaoxing.com`（登录后的个人首页） |
| 课程列表 | `mooc2-ans.chaoxing.com/mooc2-ans/mycourse/stu` |
| 作业列表 | `mooc1.chaoxing.com/mooc-ans/mooc2/work/list?courseId=<C>&classId=<K>&cpi=<P>` |
| 作业作答 | `mooc1.chaoxing.com/mooc-ans/mooc2/work/dowork?courseId=<C>&classId=<K>&cpi=<P>&workId=<W>&answerId=0` |
| 作业详情（含正确答案/我的答案） | `.../mooc-ans/mooc2/work/view?courseId=&classId=&cpi=&workId=&answerId=` |
| 互评列表 | `.../mooc2/work/eval-list?courseId=&workId=&answerId=` |

`courseId / classId / cpi` 三门课固定不变，第一次从用户已打开的作业页地址里提取后记下，用于识别当前页面对不对、以及结果页回读。**不据此主动拼 URL 找作业**：作业定位始终由用户完成（见 SKILL.md 第 2 节），本表只用于「识别已打开的页面」，不用于自己跳转。

## 2. enc 参数说明

超星有多个 enc，别混：

- 地址栏 `enc`：课程页 / 作业列表用。
- `oldenc`：章节跳转（studentstudy）用。
- `workEnc` / `examEnc`：作业 / 考试入口用。

enc 会话绑定、会过期，每次进课程页时重新抓。手拼 `work/list` URL 时若没有正确 enc，容易 404 或「无效的参数」。

## 3. 作业列表与详情选择器

| 对象 | 选择器 / 说明 |
|---|---|
| 作业列表项 | `li[data="...workId=..."]` |
| 列表项标题 | `.overHidden2.fl` |
| 列表项状态 | `.status.fl`（未交 / 待批阅 / 已互评） |
| 剩余时间 | 列表项文本里的截止时间 |
| 详情客观题 | `.questionLi` |
| 详情选项 | `ul.mark_letter > li` |
| 正确答案（结果页） | 正则 `正确答案[：:]?\s*([A-Za-z]+)` |

作业列表要抓四件事：标题、状态、剩余时间、workId。剩余时间决定优先级，workId 决定能否直接跳转。

## 4. 题型与选择器（来自 OCS 网课助手源码验证）

题目根节点：**作业/考试 = `.questionLi`**，**章节测试 = `.TiMu`**。题型由每题隐藏 input 的 value 决定：

| 页面 | 题型 input | 选项元素 |
|---|---|---|
| 作业 | `input[id^="answertype"]` | `.answerBg .answer_p, .textDIV, .eidtDiv` |
| 考试 | `input[name^="type"]` | 同上 |
| 章节测试 | `input[id^="answertype"]` | `ul li .after, ul li textarea, ul textarea, ul li label:not(.before)` |

题型 value 映射（`getQuestionType`）：

| value | 题型 | 填答 |
|---|---|---|
| 0 | 单选 single | 点选项 |
| 1 | 多选 multiple | 逐项点，间隔 ≥500ms |
| 3 | 判断 judgement | 点选项 |
| 2 / 4–10 | 填空·简答 completion | 写 textarea + iframe |
| 11 | 连线 line | `.line_answer_ct .selectBox` 下拉 |
| 14 | 完形填空 fill | `.filling_answer` |
| 15 | 阅读理解 reader | `.reading_answer` |

**已选状态看 `[class*="check_answer"]` 类**：作业页里选项的父元素下出现这个类即表示已选（OCS 正是用它判断，是可靠标记，不是装饰样式）。章节测试页则看 `label input` 的 `checked` 属性或 `aria-checked`。

## 5. 考试模块：三种页面必须分清（本轮实测）

同一场考试会经过三种完全不同的页面，混用就会白卷：

| 页面 | URL 特征 | 能否作答 | 结构 |
|---|---|---|---|
| 正式答题页 | `exam-ans/exam/test/reVersionTestStartNew?courseId=&classId=&id=` | ✅ 唯一可以填的地方 | 一题一屏，只渲染当前题；点「下一题」是整页跳转（URL 追加 `&getTheNextQuestion=1`），执行上下文立刻销毁 |
| 整卷预览页 | `exam-ans/mooc2/exam/preview?examRelationId=` | ❌ 只读，禁止填 | 整卷全渲染，但选项点击只加前端样式、不发保存请求 |
| 考试详情页 | `exam-ans/exam/test/reVersionPaperMarkContentNew?courseId=&classId=&p=&id=` | 只读 | 每题显示「我的答案:X 正确答案:Y」+ 对错号，交卷后复盘用 |

### 预览页为什么不能填（证据）

- 选项的 `onclick` 是 `saveSingleSelect(this,'881919991')`，但**原生 `element.click()` 无效**，必须派发完整 `pointerdown/mousedown/pointerup/mouseup/click` 五连发才会变蓝——这本身就是"不是正式作答容器"的信号。
- 变蓝之后服务器没有记录：本轮 8 道客观题前端全绿，交卷后第 4、7、8 题是空白，第 1 题从 D 被改成 A。
- 单选是 toggle 语义，重复点击会取消已选，预览页上滚动+误点极易把答好的题点掉。

### 正式答题页的作答节奏

一题一屏 → 填当前题 → 刷新 → `audit` → 点「下一题」→ 等新页加载 → 循环。**不要在页面上写跨题的 async 循环**，跳转会销毁上下文，脚本直接返回 `null`。

### 主观题编辑器

考试页主观题用的是 UEditor：编辑区是 `iframe`，写值走 `iframe.contentDocument.body.innerHTML`；每题编辑器下方有一个「保存」按钮，对应 `[onclick*=saveQuestion]`，写完必须点。左侧题号导航（1–11 那排）可直接跳题，比滚动可靠。

## 6. 页面结构坑

1. 答题页是 4 层 iframe 套娃：`studentstudy > knowledge/cards > ananas/work > iframe#frame_content`，往顶层注入脚本读不到题，必须逐帧探测后再注入。
2. 题干/选项套 `font-cxsecret` 字体反爬时，DOM 里取到的是乱码，只能截图后视觉读题（`run.mjs shot`）。
3. 作业列表的作业与章节卡内的测验是两套 DOM、两条入口，不要混。
4. 提交确认弹窗在顶层页面（`a.jb_btn#popok`），不在答题 iframe 里，出现有 3–5 秒延迟，要轮询等待。
5. 同账号并行开多个章节 tab 会触发「多终端登录」，主 tab 被踢到 `detect.chaoxing.com`。单 tab 串行；被踢就回到课程首页，不必重新登录。

---

## 7. 考试页的保存机制（实测，必须理解）

这一节解释「为什么点完选项、刷新又回滚成旧答案」。这是所有自动化最容易踩的坑。

### addChoice(obj) —— 纯前端，零请求

源码行为（572 字符，无任何 ajax）：

1. 取选项内 `.addChoice` 元素的 `qid`
2. 已有 `check_answer` 则移除；否则先清掉同 qid 其他选项的 `check_answer`，再给自己加
3. 遍历 `.choice{qid}.check_answer`，把每个的 `data` 属性拼成字符串
4. 写进 `#answer{qid}` 的 value

**它不发任何请求。** 所以拿"选项变蓝"判断成功是错的——变蓝只说明第 2 步做完了。

### submitForm(tempSave, quietSubmit, callBack) —— 真正落库

- `tempSave=true` → 临时保存（不交卷）
- 请求：POST 到 `$('#saveUrl').val()`，实测 `/exam-ans/exam/test/reVersionSubmitTestNew`
- 数据：`$('#submitTest').serialize()`。答案域 `#answer{qid}` 在 `<form id="submitTest">` 内，会被序列化带上
- 回调参数：`lastUpdateTime|remainTime|enc` 三段
- 注意：`window.submitOnce` 为 true 时，`tempSave` 分支直接 return，不发请求

### getTheNextQuestion(n) —— 跳题时顺带保存

```
checkQuestionAnswer(n)     未答则阻止跳转
submitForm(true, false, cb)
cb: 解析 lastUpdateTime|remainTime|enc → 拼下一题 URL（含 &start=n）→ location.href
```

人工点「下一题」时保存是自动发生的，这就是为什么手工操作从未暴露这个问题。

### 对自动化的三条硬要求

1. 填完必须显式调用 `submitForm(true, false, cb)` 并**等回调返回**，不能发完就走
2. 保存函数定义在页面主世界，`Page.createIsolatedWorld` 里访问不到（JS 作用域隔离，只有 DOM 共享）——必须用主世界的 executionContext 调用
3. 判据：回调返回三段式字符串才算保存成功；`timeout` 一律按未保存处理
