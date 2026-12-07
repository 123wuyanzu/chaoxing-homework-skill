---
name: 自动化学习通作业
description: 完成超星学习通（i.chaoxing.com / mooc1.chaoxing.com）作业。用户登录并打开作业页后，接手读题、做客观题/主观题、回读校验，以及跑实验流程截图生成 Word 报告。用户说「写学习通作业」「把这份作业做了」「把答案填进去」「做实验报告并截图」时使用。通过 CDP 直连用户已登录的 Chrome，不装浏览器扩展。不用于刷课、伪造学习进度、考试作弊、绕过验证码。
---

# 自动化学习通作业

通过 Chrome DevTools Protocol 直连用户已登录的浏览器，在作业页里读题、作答、回读校验；实验 / 报告类则由确定性命令跑流程、截图留证、生成 .docx。

**技术底座**：`scripts/run.mjs` + `lib/` 负责通道，`scripts/cx-page.js` 负责页面逻辑，两者严格分离。换页面结构只改后者，换浏览器不改前者。

## 目录

1. 能力边界（硬规则）
2. 环境与启动
3. P0 作答协议
4. 标准流程
5. 宿主适配（移植必读）
6. 排错
7. 参考文件

---

## 1. 能力边界（硬规则）

- 不刷课、不伪造视频 / 文档学习进度、不伪造上报。
- **作业页由用户打开**：只在用户已打开的页面里读题、作答、截图。不自己去课程列表翻作业，不拼 URL 猜参数。
- **不自动交卷**：填完、校验完、截完图后，把结果给用户，再用弹窗让用户点「交」或「先别交」。只有点了「交」才碰提交按钮，文字里问一句不算确认。
- **不代登录、不碰验证码**：登录页和验证码一律交还用户本人。
- 不碰有监考、人脸识别、摄像头抓拍的考试。
- 答案不编造：客观题拿不准的写 `"??"`，宁可少填一题，不给看似正确的错误答案。
- **`blocked: "preview"` 是硬停信号**，不得绕过、不得手工补点。

## 2. 环境与启动

| 项 | 值 |
|---|---|
| 运行时 | Node >= 22（用内置 `fetch` 与全局 `WebSocket`，**无需 npm install**） |
| 浏览器 | Chrome，独立 profile + 调试端口，保留用户自己的登录态 |
| profile | `<skill>/.profile`（已进 .gitignore，勿提交） |
| 端口 | 默认 9222 |
| 报告生成 | 走 `word` skill（python-docx 产出 .docx） |
| 模拟器 adb | 需自行配置 adb 路径（仅实验类涉及安卓模拟器时） |

启动：

```bash
node scripts/launch.mjs                 # 起浏览器并打开学习通首页
node scripts/launch.mjs --port 9333     # 换端口
node scripts/launch.mjs --check         # 只查端口是否就绪
```

**必须用独立 profile**：Chrome 136 起，默认用户目录上的 `--remote-debugging-port` 会被静默忽略（不报错、端口不监听）。这是安全策略，不是 bug。

**代价**：不同 profile 的 app-bound 加密密钥不同，日常 Chrome 的 Cookies **无法拷过来**，此 profile 需手动登录一次学习通，之后长期复用。

## 3. P0 作答协议

### 三条铁律

1. **先探测，后作答。** 探测必须显示可作答页才允许填。`preview` / `unknown` / `no-question` 一律停手。
2. **蓝色 `check_answer` 不是校验结果。** 它只证明"前端点上了"。唯一可信的验证是刷新后重新读取实际状态。
3. **一页一闭环。** 填 → 刷新 → 审计 → 逐题比对一致才算这页完成，绝不留到交卷才看红叉。

### 一条命令走完（推荐）

`cycle` 内部已按铁律串好：探测 → 准入闸门 → 填答 → 刷新 → 审计 → 比对。规则写在代码里，不依赖执行者记不记得文档。

```bash
node scripts/run.mjs cycle --answers answers.json
```

答案表格式（键是**页面印的题号**，不是数组下标）：

```json
{ "1": "C", "2": "AC", "3": "true", "4": "整段简答文本" }
```

- 单选 `"C"`；多选 `"AC"`；判断 `"true"` / `"false"`；简答直接写正文。
- 拿不准写 `"??"`，会被跳过并列入 `skipped`，不填错误答案。

### 判定标准

| 输出 | 含义 | 动作 |
|---|---|---|
| `ok: true` + `stage: "done"` | 回读与答案表逐条一致 | 可进入提交确认 |
| `blocked: "preview"` | 整卷预览页，不发保存请求 | **停手**，请用户回正式作答页 |
| `blocked: "unknown"` / `"no-question"` | 页面不是作答页 | 停手，确认页面 |
| `ok: false` + `stage: "mismatch"` | 有题未落库 | 看 `auditFailed`，重填这些题再跑一次 |

### 预览页为什么绝对不能填

同一份作业的**正式作答页与整卷预览页，DOM 结构完全一样**——都有 `.questionLi`、`.answerBg`、隐藏 `input[name^=type]`。区别只在顶层 URL：

- 正式：`exam-ans/exam/test/reVersionTestStartNew?...`
- 预览：`exam-ans/mooc2/exam/preview?examRelationId=...`

预览页上点选项只改前端样式、不发保存请求。看着全蓝，交卷是白卷；且单选是 toggle 语义，重复点击会把已答的题点掉。

**因此预览判定必须以顶层 URL 为准。** 题目在 iframe 里，frame 内的 `location.href` 只是 iframe 自己的地址，看不出是预览页——`run.mjs` 通过 CDP 直接在顶层求值做判定，`cx-page.js` 里的同名检查只作第二道防线。

### 考试页必须显式保存（否则一定回滚）

考试页的选项点击（`addChoice`）**只做两件事**：切 `check_answer` 类、把答案写进隐藏域 `#answer{qid}`——源码里零网络请求。真正落库要调 `submitForm(true, false, cb)`，也就是 `getTheNextQuestion` 在跳题前偷偷调用的那个。

`run.mjs` 已在 fill 后自动回主世界调用，看 `summary.saveResult`：

| `saveResult` | 含义 | 能否进提交 |
|---|---|---|
| `submitForm: 时间戳\|剩余时间\|enc` | 考试页保存成功（有回调） | 可以 |
| `saveWork-called` | 作业页已触发 `saveWork`，AJAX 已发出 | 需 audit 回读通过 |
| `no-save-hook` | **找不到任何保存入口 —— 失败**。本页既无 `submitForm`（函数）也无 `saveWork`，答案没落库 | **禁止** |
| `timeout` / `submitForm-error` / `saveWork-error` | **保存未完成 —— 失败** | **禁止** |

> **`no-save-hook` 绝不是「正常」。** 早期版本把它标成"作业页靠切题自动保存，正常"，结果 `fill` 显示成功、刷新全空、一条没落库——一个"正常"结论把真实失败盖住了。现在的规则是：**没有拿到明确保存入口，一律当失败**，`summary.saveHardFail` 会是 `true`，`stage` 会是 `save-failed`。

### 保存入口探测（作业页必做）

学习通不同页面的落库函数不同，填之前先在主世界确认本页有哪一个：

```js
// 在页面主世界执行，看返回哪个
typeof window.submitForm   // 'function' = 考试页；'object'/'undefined' = 不是函数
typeof window.saveWork     // 'function' = 作业页
```

- **两个都是函数** → 优先 `submitForm`（有回调，能确认结果）
- **只有 `saveWork`** → 调 `saveWork()` 后必须 `reload` 回读，不能只信调用没报错
- **`submitForm` 是 `<form>` 元素** → 同名不同型，不能当函数调，按表单提交处理或问用户
- **两个都没有** → 停手，`no-save-hook`，不要假装保存成功

人工操作发现不了这个问题：人点完选项会隔几十秒才刷新，或切题时被顺带保存一次，永远撞不到这个窗口。自动化把窗口压到 0.4 秒，必然暴露。

### 时间预算

`cycle` 单页应在 5 秒内完成（实测 4 题 2.6 秒）。若超过 30 秒，说明方法错了，不是题多：立刻停下看输出的 `frame` 字段，确认是不是在错误的 frame 里空转。

### 分页作答

`cycle` 只处理当前页。多页作业逐页跑，每页都从 `probe` 开始。考试页是**一题一屏**（点「下一题」整页跳转），按"一题一页"跑，不要在页面里写跨题循环——跳转会销毁执行上下文。

跳题只认一种可靠手法：改 URL 的 `start` 参数（`start = 题号 - 1`）。「下一题」按钮和右侧题号球是 `javascript:` 伪链接，坐标点击只会在地址栏闪一下。

## 4. 标准流程

### 4.0 环境体检（一条命令，不用读文档）

```bash
node scripts/setup.mjs
```

输出四项：**Node 版本 / Python 解释器 / Python 依赖 / 浏览器路径**。全绿直接进 4.1；有 ✗ 按提示修，缺依赖可 `node scripts/setup.mjs --install` 一键装。

**用户不需要做任何手工配置**：

| 原本要配的 | 现在由代码自动处理 |
|---|---|
| Python 用 `py` 还是 `python` | `lib/env.mjs` 依次试 `py → python3 → python`，`EXP_PY` 可强制指定 |
| 浏览器装在哪 | 三层探测：常见路径 → PATH → 注册表，覆盖 Chrome/Edge/Brave/国产 Chromium |
| 缺哪个 Python 包 | `setup.mjs` 直接报包名 + 该用哪个解释器装 |
| 端口被占用 | `findFreePort()` 从 9222 往后找可用端口 |

> 设计原则：**能探测的不要问用户，能自动适配的不要写进文档让人自查。**
> 唯一需要用户自己确认的是宿主是否保留了 skill 目录（见 `references/env-assumptions.md` 的 A1，属宿主行为）。

### 4.1 启动并交给用户登录

```bash
node scripts/launch.mjs
# 浏览器不在标准路径时（装 D 盘 / 只有 Edge）：
node scripts/launch.mjs --chrome "D:/Program Files/Google/Chrome/Application/chrome.exe"
```

页面出现登录框就交还用户，不碰账号密码 / 验证码。用户回「登好了」再继续。

### 4.2 请用户打开作业页

**分工**：作业定位由用户完成——他自己进课程、点开作业 / 实验说明页。不要去课程列表翻找，也不要猜 `courseId/classId/workId` 拼 URL 硬跳（新版页面经常 404 或右侧白屏）。

发一个"请打开作业页"的弹窗/请求，说明："学习通已打开，请进课程把这次要做的作业/实验页面点开，停在那页，弄好后告诉我。"

**没收到确认之前什么都不做**：不截图读题、不写答案、不填表、不自己另开路径。确认后用 `frames` 验证前台停在该页：

```bash
node scripts/run.mjs frames      # 看各 frame 的题目数，确认题目真的在这一页
```

### 4.3 读题

```bash
node scripts/run.mjs probe
```

`probe` 返回题号、题型、选项字母，用来核对答案表能否套上。题干是乱码（`font-cxsecret` 字体反爬）时 DOM 不可信，只能截图后视觉读题：

```bash
node scripts/run.mjs shot --out 01_题目.png
```

### 4.4 分流

- **报告 / 实验类**（有"实验步骤""截图""写报告"要求）→ 4.5
- **客观题 / 简答类**（单选 / 多选 / 判断 / 填空 / 简答）→ 4.6

### 4.5 报告 / 实验类流程

> **第一条铁律：页面上有任何模板 / 附件，必须先下载并解析它的章节结构，再动笔。**
> 页面正文给的大纲通常比模板简略（实测某实验页面只列了 9 项，模板里另有"数学建模""数据结构：逻辑/存储/描述/初始化"等必填小节）。只按页面正文写，必漏项。
> 找不到模板不等于没有模板——先按下面的方法把附件区找干净，确认真的没有才能按页面大纲写。
>
> **结构优先级：模板 > 题干大纲 > `references/report-guide.md` 的通用结构。** 三者冲突时以模板为准；report-guide 的通用结构只在「确认无模板」时兜底，不能拿来覆盖模板。

**步骤 0：环境预检（动手前必做）**

实验文档的「实验环境」章节列出的工具，先别急着装，先判断**缺了哪几项会真正卡住**。

```bash
node scripts/preflight.mjs --spec references/specs/<实验名>.json
```

没有对应 spec 时，按 `references/env-check.md` 第 7 节现写一份：抄出工具清单 → 每项判 `required / optional / skippable` → 填检测方式。

判级只问一句：**缺了它，实验结论还能得出吗？** 能就是 optional。

**只要 `needsUserDecision: true`，必须弹窗告知用户，不许静默继续：**

- 有 `blocking` 项 → 先弹一轮，说清"哪几项、为什么无法替代、要你做什么"（插 U 盘、装软件），选项给「我去准备」「换题目」「知情继续」
- 只有 `optional` 缺失 → 再弹一轮，逐项给「缺失 → 替代方案 → 代价」，选项给「用替代方案」「我自己装原版」「跳过并注明」
- 需要执行安装时 → **单独再确认一次**（安装属外部动作）

弹窗文案与选项模板见 `references/env-check.md` 第 6 节。

**只有 blocking 清零才能进入步骤 1。** optional 缺失不阻塞，但必须在报告里如实写明用了什么替代。

**步骤 1：找附件并下载**

> **找附件不要按文本搜。** 附件是 `div.attach` 包在 `insertCloud.html` 的 iframe 里，**文件名在 iframe 的 `filename` 属性上，不在 innerText 里**。按文本搜 `实验三.docx` 会一无所获——而且文件名可能是 `实验3.docx`（阿拉伯数字），中文数字搜不到。
>
> 正确查法：
> ```js
> [...document.querySelectorAll('iframe[filename]')].map(f => ({
>   name: f.getAttribute('filename'),
>   objectid: f.getAttribute('objectid'),
>   type: f.getAttribute('filetype')
> }))
> ```

附件区特征（AI实践页）：`.attchlistBox` / `.attch-con` / `.attch-tit`，是 Vue 组件，**没有 href、没有 onclick**，直接取 `href` 会一无所获。

**下载链路（`lib/download.mjs` 已封装，实测打通）**：

```
iframe[filename] 的 name 属性 → base64 解码得 objectid
  → GET /mooc-ans/ueditorupload/read?objectId=...&fileOriName=...
  → HTML 里 <a class="btnDown" href="https://d0.cldisk.com/download/...">
  → 带 Referer 下载（cldisk 校验 Referer，不带必 403）
```

```js
import { downloadAttachment } from '../lib/download.mjs';
const r = await downloadAttachment(session, {
  objectid: 'c67ca1ae...', name: '实验3.docx', outPath: 'C:/x/实验3.docx'
});
```

要点：下载地址有签名时效（`at_` 时间戳），取到立即下载；文件名可能是阿拉伯数字（`实验3.docx`）不是中文数字。

正确做法是走它背后的接口：

1. 点击 `.downLoadIcon`，用 `Network.enable` 监听，捕获 `pan-preview-url` 接口；
2. 该接口返回 `{"data":{"downloadUrl":"http://d0.cldisk.com/download/..."}}`；
3. **下载时必须带 Referer**：`Referer: https://mooc2-ans.chaoxing.com/mooc2-ans/ai-evaluate/v2/answer`。不带会返回 403（签名 URL 有时效，取到后要立即用）；
4. 也可直接在页面内 `fetch` 该接口拿新鲜 URL，再在 Node 侧带 Referer 下载。

**步骤 2：解析模板结构**

```bash
py -c "from docx import Document; ..."   # 注意 python-docx 要装在你实际使用的解释器上（py / python），用哪个装就用哪个跑
```

读出段落、字号、对齐、页面尺寸与边距，按它的章节顺序组织内容，而不是自己另起一套结构。模板里的空位（指导教师、实验地点等）留空或留下划线，不要自行编造。

**步骤 3：写代码并真实运行**

- 先把程序跑通，确认输出正确（手工验算至少一组）；
- 代码要能被参数控制分组运行（`main.py 1|2|3`），便于逐组截图。

**步骤 4：真实截图（不是渲染）**

- 用独立控制台窗口运行，再截该窗口客户区，保证是真实运行画面；
- 坐标必须按窗口 DPI 缩放（如 120 DPI 时逻辑像素 ×1.25 才是物理像素），否则截出来的图会偏移、内容被切；
- Windows 上 `Add-Type` 会被安全策略拦截，改用 Python 的 `PIL.ImageGrab`；
- `cmd /k` 会把带引号的路径原样传给 python（报 `[Errno 22] Invalid argument`），路径无空格时**不要加引号**。

**步骤 5：按模板生成 .docx**

用 `python-docx` 直接控制字号、行距、缩进，代码块用等宽字体 + 浅灰底纹，图片居中并加图注（图号与测试数据编号对应）。

**步骤 6：上传**

```bash
node scripts/run.mjs upload --file "C:/path/实验报告.docx"
# 默认 --mode auto，自动判断走哪条路径；也可强制：
#   --mode page    页面级上传组件（"上传作品"区）
#   --mode editor  UEditor 编辑器内嵌附件
```

**三条附件路径，auto 模式自动分流：**

| 路径 | 特征 | 走哪个函数 |
|---|---|---|
| A 页面级 | 页面上有可见的 `input[type=file]`，或"选择本地文件"按钮 | `uploadReport()` |
| B 编辑器内嵌 | 有 `.edui-toolbar` + `.edui-for-attachment_new` 按钮，附件在弹窗 iframe 里 | `uploadToEditor()` |
| C 作业附件区 | 题干下方的附件卡（`insertCloud.html`），用于**下载**老师给的模板 | 见「步骤 1」的 `lib/download.mjs` |

> 路径 B 的三个坑（都已处理，但改版时要知道）：
> 1. **工具栏按钮必须真实鼠标事件**，`element.click()` 完全无效
> 2. **上传控件在独立 iframe（`attachment.html`）里**，主文档 `querySelector` 找不到；必须用 `DOM.describeNode` 拿 `contentDocument` 再查
> 3. **弹窗里有两个同名 `input[name=file]`**，只注第一个——注两个会插两张卡片

路径 B 的判据只有接口：`state==='SUCCESS' && url非空`。**UI 会显示「等待上传…」→「共 0 个」，看着像失败，实际已成功**——不要因为界面显示 0 个就重试。

`duplicate: true` 表示编辑器里已有卡片，本次会再插一张。**这时候要先问用户**是不是真的要传第二份，不要默认继续。

路径 A 的内部实现见 `lib/upload.mjs`，四层判据缺一不可：

| 层 | 做什么 | 为什么 |
|---|---|---|
| 1 | 开头强制 `Page.setInterceptFileChooserDialog({enabled:false})` | 拦截开着会让 Vue 拿到空选择结果，表现为"弹窗关了、文件却没了" |
| 2 | 直接 `querySelector('input[type=file]')` 注入，**不点"选择本地文件"** | input 一般一直存在；点按钮是多余动作，也是引入拦截的诱因 |
| 3 | 校验 `uploadNew` 返回的 `state==='SUCCESS' && url非空` | `url` 是落库用的 objectId，空了一切白搭。**别信"上传成功"文案** |
| 3.5 | 上传完成检测：**DOM 快判 + OCR 兜底** | DOM 几十毫秒命中；组件改版导致文案节点变形时，OCR 从画面认"上传成功"（2x 放大，约 1.4s）。结果记在 `evidence.uploadDetectedVia`（dom / ocr） |
| 4 | 点确定后先查 DOM，再 `reload` 复核 | 前端残留 ≠ 服务端已存。今天就是只看 DOM 才误判成成功 |

返回 `stage`：`inject` / `upload-api` / `confirm` / `persist` / `persist-failed`，`ok` 只在 `persist` 时为 true。

`persist-failed` 且 `domSaved=true` 是最隐蔽的一种：前端显示已保存、刷新就没了。此时**不要重复点确定**，先 reload 把页面拉回真实状态再重来。

**步骤 7：提交**

点"提交任务"前必须弹窗让用户确认，提交后回读 AI 评估结果或成绩。

截图命名与正文对应，例如 `01_环境准备.png`、`02_命令执行.png`、`03_结果校验.png`，报告里按序引用。

### 4.6 实验执行：命令可复现时用 exp.mjs，别手工拼

只要实验步骤能落成命令，就走这条线，报告从证据生成，不靠记忆复述。

```bash
node scripts/exp.mjs run    --plan references/plans/<实验>.json --out-dir ./exp-run
node scripts/exp.mjs report --manifest ./exp-run/manifest.json --out 实验报告.docx
```

一条链：`plan → 逐步执行 → 断言 → 证据落盘 → manifest → docx`。

**三条硬规则：**

1. **每步必须有断言**。只有退出码不够，要看输出里出现了什么（`stdoutMatch`）。没有断言的步骤不是证据，只是"跑过"。
2. **帮助类命令不看退出码**。`xxx /?` 在 Windows 上常返回 1，用 `stdoutMatch` 判。
3. **`meta.analysis` / `meta.conclusion` 要基于步骤结果写**，不能先写结论再凑步骤——否则又回到"正文与截图不符"的老问题。

**纯界面步骤也能断言**：`capture: "screenshot"` + `assert: {"imageText": "短词"}`，走 Windows 自带 OCR（本地、0.2s/张、支持中文）。断言词必须来自页面真实文本，且用 2-6 字短词——中文 OCR 有错字，整句比对不可靠。

plan 格式、断言类型、证据类型、常见坑见 `references/exp-guide.md`。

### 4.7 答题类流程

1. **答案落盘**：写 `answers.json`，先定稿再动手，不许边填边想。
2. **一条命令闭环**：

   ```bash
   node scripts/run.mjs cycle --answers answers.json
   ```

3. **看 `ok`**：`true` 才进下一步；`false` 按 `auditFailed` 重填，连续两轮不一致就停下弹窗告诉用户具体哪几题、什么现象，不要凑合交。
4. **留证**：`node scripts/run.mjs shot --out 02_作答.png`。
5. 把"答案表 + 审计结果 + 截图"给用户，进提交确认。

### 4.8 提交：必须弹窗让用户点选

填完并回读通过、或报告已交付后，**立刻**弹一个单选题，不要用正文问「要不要交」：

- 选项一「交，立即提交」→ 才去点右上角「提交」，处理确认弹窗，回读结果页（分数、各题型得分、提交时间）。
- 选项二「先别交，我再看看」→ **先把作答存成草稿**：找右上角「暂时保存」→ 点 → 处理确认提示 → 回读「保存成功」→ 退出。不提交、不进入下一份、不催用户。

找不到「暂时保存」（报告类页面 / 已过期 / 只读）就跳过点击，如实说明，不要拿「提交」代替保存。

### 4.9 每份完成后问下一份

提交完成或用户明确不交之后，弹第二个单选题：「还有作业，我去打开下一个」/「没有作业了，结束」。

- 前者 → 再走一次 4.2（等用户打开新页并确认）。
- 后者 → 一句话总结本次处理几份、各自状态，结束。
- 用户没点也没回话 → 停住等，不要替他选。

## 5. 宿主适配（移植必读）

**`scripts/` 下的所有脚本都是纯 CLI，只输出 JSON，不调用任何宿主专有工具。** 需要人拍板或人操作的地方由宿主实现，脚本不感知。

要在某个环境里用起来，需要提供三项能力：

| 能力 | 用在哪 | WorkBuddy | 豆包 |
|---|---|---|---|
| 单选弹窗 | 交不交、下一份还是结束 | `AskUserQuestion` | `interaction_ask` |
| 交还人工 + 等待 | 登录、打开作业页 | 正文说明后等用户回复 | `interaction_request_action` |
| 桌面操作（兜底） | 提交按钮、文件对话框 | `computer-use` skill | `cu.*` |

数据契约（脚本 ↔ 宿主）：

- 输入：`answers.json`，`{题号: 答案字符串}`。
- 输出：JSON 到 stdout，退出码 `0` 通过 / `1` 业务失败 / `2` 环境或连接错误。宿主只需读 `ok`、`stage`、`blocked`、`auditFailed` 四个字段决定下一步。

## 6. 排错

| 现象 | 原因与处理 |
|---|---|
| `连不上 CDP 端口 9222` | 浏览器没带调试端口启动。跑 `node scripts/launch.mjs` |
| 端口没监听、日志一片干净 | 用了默认 profile。`--remote-debugging-port` 必须配 `--user-data-dir=<非默认目录>` |
| 启动后要重新登录 | 换 profile 导致登录态丢失，属预期。登录一次即长期复用；Cookies 无法从日常 Chrome 拷来 |
| 所有 frame 都没找到目标节点 | 页面不是作答页（列表 / 结果 / 首页）。跑 `frames` 看各层 URL 与题目数 |
| `blocked: "preview"` | 整卷预览页，停手。`evidence.topUrl` 就是证据，请用户回正式作答页 |
| `auditFailed` 非空 | 这些题没写进服务端。重填后重跑 `cycle`；连续两轮不过就弹窗报告，不要凑合交 |
| `fill` 显示 `clicked` 但 `audit` 回滚成旧答案 | 保存没触发。看 `summary.saveResult`：`timeout` / `save-error` 说明 `submitForm` 没返回 |
| `saveResult: "no-save-hook"` | **失败，不是正常**。本页既无 `submitForm`（函数）也无 `saveWork`，答案没落库。按「保存入口探测」查真实入口后重跑，不要进提交环节 |
| `stage: "save-failed"` | 保存硬失败（`no-save-hook` / `timeout` / `*-error`）。即使 `audit` 碰巧通过也不代表落库，先修保存入口 |
| `save-error: 找不到该 frame 的主世界执行上下文` | frame 刚导航完，context 还在重建。重跑一次 `cycle` |
| 多选题只落了第一项 | 逐项间隔太短被限流。`cx-page.js` 里多选间隔已是 500ms，不要调小 |
| `no-option-match`，但 `letters` 里明明有 A/B | 判断题的隐藏 `input[type]` 也可能是 `0` 而不是 `3`。答案表写 `"true"/"false"`，脚本按 `normBool` 处理，不要靠 type 猜 |
| 简答题 `needSave` 非空 | 该页没有 `[onclick*=saveQuestion]`，靠切题自动保存。判据只有一个：刷新后 `audit` 的 `textLen` 不为 0 |
| 题干 / 选项是乱码 | `font-cxsecret` 字体反爬，DOM 不可信。`shot` 截图后视觉读题 |
| 弹「多终端登录」被踢 | 同账号并行多个 tab。单 tab 串行，被踢就点地址栏回首页，不必重新登录 |
| 提交按钮点不动 | 普通 click 不触发时，尝试在页面调 `btnBlueSubmit()` 并轮询确认弹窗；仍不行就交还用户手动提交 |
| 模拟器起不来报 PowerUpFailed | Hyper-V / 内核隔离占用 VT。关 VBS + `hypervisorlaunchtype off` 后重启，或换支持 Hyper-V 的模拟器 |
| 附件区取不到 `href`，点了没反应 | `.attchlistBox` 是 Vue 组件，无 href/onclick。监听 `pan-preview-url` 接口取 `downloadUrl` |
| 模板下载返回 403 | 缺 Referer。必须带 `Referer: https://mooc2-ans.chaoxing.com/mooc2-ans/ai-evaluate/v2/answer`；签名 URL 有时效，取到立即用 |
| 附件按文本搜不到（`实验三.docx`） | 附件在 `iframe[filename]` 属性里，不在 innerText；且文件名可能是阿拉伯数字 `实验3.docx`。遍历 `iframe[filename]` 属性查 |
| 附件下载接口 404 | 没有直接下载接口。走 `lib/download.mjs`：read 接口 → HTML 抠 `a.btnDown` 的 cldisk href → 带 Referer 下载 |
| 注入文件后 `input[type=file]` 消失、页面没反应 | 跑 `run.mjs upload` 而不是手工注入。手工注入前若开过 `setInterceptFileChooserDialog`，必须关掉 |
| `upload` 返回 `stage: "persist-failed"` 且 `domSaved: true` | 前端假保存。reload 后重来，别在原地反复点确定 |
| `upload` 返回 `stage: "upload-api"` 且 `evidence.uploadResponse.fileType` 为空 | `fileType` 为空本身不是失败原因（实测空也能成功）。真正判据是 `url` 非空 |
| 截图内容被切一半 / 窗口外露出桌面 | DPI 缩放。`GetClientRect`+`ClientToScreen` 给的是逻辑像素，`ImageGrab` 用物理像素，要乘 `dpi/96`（如 120 DPI → ×1.25） |
| `py "路径"` 报 `[Errno 22] Invalid argument` | `cmd /k` 把引号原样传给了 python。路径无空格时去掉引号 |
| PowerShell 报 `Add-Type` 被安全策略拦截 | 改用 Python 的 `PIL.ImageGrab.grab(bbox=...)` 截屏 |
| `ModuleNotFoundError: No module named 'docx'` | `python-docx` 装在了另一个解释器上，用那个解释器跑脚本（如 `py script.py` 而不是 `python script.py`） |
| 预检说软件没装，但用户说装了 | `match` 写太宽或太窄。`MySQL` 会命中 Workbench，要写 `MySQL Server`；绿色版无注册表记录，改用 `command` 探针 |
| 预检说 pywin32 缺失但 pip 装过 | 多解释器：`python` 与 `py` 是两套环境，两个都要试（脚本已内置） |
| 预检 blocking > 3 项 | 多半是 level 判太严。回归"缺了它实验结论还能得出吗"重判，不要靠装一堆软件解决 |

## 7. 参考文件

- `scripts/run.mjs`：**主入口**。`info` / `frames` / `text` / `probe` / `fill` / `audit` / `cycle` / `shot` / `upload`。
- `lib/selectors.mjs`：**选择器与文案的集中配置**。页面改版先改这里，再跑 `probe` 看 `signals` 哪个变 false。
- `lib/upload.mjs`：上传四层判据（关拦截 → 直接注入 → 校验 objectId → reload 复核）。
- `lib/download.mjs`：附件下载（iframe name 解码 → read 接口 → cldisk 带 Referer 下载）。
- `scripts/cx-page.js`：页面逻辑（注入用源码，也可粘贴进控制台调试）。题型识别看隐藏 `input[type]`，不看 `onclick`。
- `scripts/launch.mjs`：起带调试端口的浏览器。
- `lib/cdp.mjs`：零依赖 CDP 客户端。
- `lib/session.mjs`：frame 自动发现与定向求值，解决多层 iframe 套娃。
- `references/chaoxing-dom.md`：URL 结构、enc 参数、题型 value 对照、三种考试页区分。
- `references/fill-guide.md`：读题方法、各题型填答细则、提交边界。
- `scripts/preflight.mjs`：**实验环境预检**。检测依赖、分级、输出阻塞项与替代建议。
- `scripts/exp.mjs`：**实验执行 CLI**。`run`（按 plan 执行）/ `report`（manifest→docx）/ `list`。
- `lib/step.mjs`：单步执行器（命令 → 断言 → 证据 → manifest 记录）。
- `lib/manifest.mjs`：证据清单读写与汇总。
- `scripts/render-report.py`：从 manifest 渲染实验报告 docx。
- `references/exp-guide.md`：plan 格式、断言类型、证据类型、实验类常见坑。
- `references/plans/*.json`：可执行的实验计划示例。
- `references/env-assumptions.md`：**环境假设的自动化覆盖度记录**（内部设计用。用户跑 `setup.mjs` 即可，不需要读本文）。
- `references/env-check.md`：检测矩阵、依赖分级、替代对照表、弹窗契约。
- `references/specs/*.json`：各实验的依赖清单（缺了就按 env-check 第 7 节现写）。
- `references/report-guide.md`：截图规范 + Word 报告版式。
- `scripts/js-injector/`：**已废弃**，仅作历史参考。CDP 通道下不再需要浏览器扩展。
