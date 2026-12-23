---
name: 学习通作业
description: 完成超星学习通（i.chaoxing.com / mooc1.chaoxing.com）作业。用户登录并把作业页打开后，接手读作业要求、做选择题/填空题/判断题/简答题并把答案填入作答页校验，以及做实验/报告类作业（控制本机浏览器、模拟器、软件跑完流程并截图，生成 Word 报告）。用户说「写学习通作业」「把这份作业做了」「看看这个实验/作业要求」「把选择填空答案填进去」「做实验报告并截图」时使用。不用于刷课、伪造学习进度、考试作弊、绕过验证码。
---

# 学习通作业

帮用户完成学习通的作业：读要求、做客观题/主观题、或跑实验流程截图写报告。**交不交由弹窗让用户点选**：填完先弹窗给「交 / 先别交」两个可点选项，点了「交」才动提交按钮。**一次可能不止一份作业**：每份处理完立刻弹窗问「还有作业 / 结束」，点了「还有作业」再弹窗把控制权交回用户开页，循环到用户点「结束」为止。

全流程只有三个同步点，全部是弹窗，不许用纯文字提问代替：

| 时机 | 弹窗 | 用户点 |
|---|---|---|
| 作业填完/报告写好 | `interaction_ask` 单选 | 「交，立即提交」/「先别交，我再看看」（后者先点「暂时保存」存草稿，再退出） |
| 提交完成或用户明确不交 | `interaction_ask` 单选 | 「还有作业，我去打开下一个」/「没有作业了，结束」 |
| 用户选了「还有作业」 | `interaction_request_action` | 用户自己点开作业页 → 点「操作完成」 |

「先别交」的标准收尾动作：**找右上角「暂时保存」→ 点 → 过确认提示 → 回读「保存成功」→ 退出**，绝不点提交、不擅自进入下一份。

## 能力边界（硬规则）

- 不刷课、不伪造视频/文档学习进度、不伪造上报。
- **作业页由用户打开**：我只在用户已经打开的作业/实验页面里读题、作答、截图，不自己去课程列表里翻作业、不拼 URL 猜参数。
- **不自动交卷**：填完、校验完、截完图后，把答案/报告贴给用户，再弹 `interaction_ask` 让用户点「交」或「先别交」；只有用户点了「交」才执行提交动作，文字里问一句不算确认。用户点「先别交」时，先点右上角「暂时保存」存草稿再退出。
- **决策一律走弹窗**：需要用户拍板的地方（交不交、下一份还是结束、报告要不要改）都用 `interaction_ask` 给可点选项；需要用户亲手操作的地方（登录、打开作业页）用 `interaction_request_action`。不要用纯文字提问代替弹窗。
- 不代登录、不碰验证码：登录页和验证码一律 `interaction_request_action` 交还用户本人操作。
- 不碰有监考、人脸识别、摄像头抓拍的考试。
- 答案不编造：客观题拿不准的标 `??`，宁可少填一题，不给看似正确的错误答案。

## 环境（本机事实）

| 项 | 值 |
|---|---|
| 浏览器 | Chrome，用用户自己的 profile（已登录学习通），通过 `computer_use_tool` 操作 |
| 桌面通道 | `cu`（`plane="cu"`），坐标 0–1000 归一化不是像素；用于启动浏览器、点地址栏、文件对话框等桌面 GUI |
| 页面脚本注入 | 自建 MV3 扩展**「页面脚本注入器」**：`Ctrl+Shift+Y` 唤出（比找工具栏图标可靠）→ 粘贴脚本 → **勾「仅主框架」**（不勾在考试页会永远卡在「执行中」）→ 执行，结果自动进剪贴板，用 `cu.get_clipboard()` 取。源码与安装说明在 `scripts/js-injector/`（README），扩展丢失按 README 重装。DevTools Console 在本机进不去输入（`cu.type` 与粘贴都无效），`bu` 是独立浏览器接不到当前 Chrome，都不可用 |
| 模拟器 adb | `E:\leidian\LDPlayer\adb.exe`（雷电模拟器），设备坐标用真实像素 |
| 报告生成 | 走 `word` skill（`python-docx` 生成 .docx） |

每次 `cu` 调用前先 `cu.screenshot()` 看当前屏幕再定位；打开菜单/对话框/切 tab 后坐标失效，必须重新截图。像素转归一化：`x_1000 = round(x_px * 1000 / 屏宽)`。**客观题一律走扩展注入 `scripts/cx-fill.js`，坐标点击只在脚本完全不可用时兜底**；坐标点击慢且会误触滚动/选区，是上一轮耗掉 25 分钟的直接原因。

## P0 作答协议（答任何客观题之前先读这一节）

### 三条铁律

1. **先探测，后作答。** 把 `scripts/cx-fill.js` 的 `MODE` 设为 `"probe"` 跑一次，`pageType` 必须是 `work` 或 `exam-single` 才允许填。返回 `preview` / `unknown` / `no-question` 一律停手。
   - **整卷预览页（URL 含 `exam/preview` 或 `examRelationId=`）绝对不能填**：那里的选项点击只改前端样式、不发保存请求，看着全蓝、交卷是白卷。上一轮 11 题里第 4、7、8 题空白就是这个原因，不是答错。
2. **蓝色 `check_answer` 标记不是校验结果。** 它只证明"前端点上了"。唯一可信的验证是 **`location.reload()` 之后重跑 `MODE="audit"`**，读到的才是服务器真实状态。
3. **一页一闭环。** `fill` → 刷新 → `audit` → 比对一致才算这页完成；不一致当场重填，绝不留到交卷时才看红叉。

### 每页标准循环（固定四步，不许省）

| 步 | 动作 | 判定 |
|---|---|---|
| 1 | `MODE="probe"` | `canAnswer=true`，且 `questions` 里的题号/选项字母要和页面上印的对得上；对不上先修脚本的 `qnoOf` 正则，别硬填 |
| 2 | `MODE="fill"`（`ANSWERS` 换成当前答案表） | 看 `filled` / `skipped` / `failed` / `needSave` |
| 3 | `location.reload()` 等页面加载完 | — |
| 4 | `MODE="audit"` | 每题 `chosen` / `textLen` 与答案表逐条相等，无 `failed` 才算过 |

- 第 4 步有 `failed` → 回第 2 步只重填失败题，再刷一次审计；连续两轮仍不过，停下弹窗告诉用户具体是哪几题、什么现象，不要凑合交。
- 考试页是**一题一屏**（点「下一题」会整页跳转），按"一题一页"跑这套循环：填当前题 → 刷新 → 审计 → 跳下一题。不要在考试页写跨题的异步循环，跳转会把执行上下文销毁。
- **跳题只认一种可靠手法：改 URL 的 `start` 参数**（`start = 题号 - 1`），`location.href` 赋值后整页加载。实测「下一题」按钮和右侧题号球都是 `javascript:` 伪链接，`cu.click` 只会在地址栏闪一下 `javascript:` 不跳转；`getTheNextQuestion(1)` 能用但只能向前、且失败也会走，容易漏题。
- `ANSWERS` 用题号作键（页面上印的题号），不要用数组下标猜。

### 时间预算（超标就是方法错了，不是题多）

单页四步合计应在 1–2 分钟内完成。若出现"反复截图校准坐标""同一题点三次以上""等待某个元素出现"这类动作，立刻停手回第 1 步重新探测页面类型，不要靠加次数硬啃。

### 必须停下弹窗问用户的三种情况

- `probe` 返回 `preview` / `unknown` / `no-question`，且换不到正式作答页。
- 重填两轮后 `audit` 仍与答案表不一致。
- 页面出现监考、人脸识别、摄像头抓拍提示（直接放弃，不碰）。


## 标准流程

### 1. 打开浏览器，交给用户登录

`cu.list_apps()` 找到 Chrome → `cu.launch_app()` 拉起 → 点地址栏 → `Ctrl+A` 清空 → 输入 `https://i.chaoxing.com` → `press("enter")`。

只要页面出现登录框，就 `interaction_request_action` 交还用户，不碰账号密码/验证码；用户回「登好了」再继续。

### 2. 弹窗请用户打开作业页，等「操作完成」回执再开工

**分工**：作业的定位由用户完成 —— 他自己进课程、点开作业/实验说明页。我不要去课程列表、课表、空间首页里翻找，也不要猜 `courseId/classId/workId` 拼 URL 硬跳（新版页面经常 404 或右侧白屏，纯属浪费轮次）。

流程固定为三步，不许跳步：

1. 浏览器停在学习通首页（已登录）后，主动弹窗交还控制权：
   `interaction_request_action(type="pipControl", title="请打开作业页", display_message="学习通已打开并登录，请你进课程把这次要做的作业/实验页面点开，停在那页，弄好后点下方「操作完成」。")`
2. **没收到「操作完成」回执之前，什么都不做**：不截图读题、不写答案、不填表、不自己另开路径去找作业。弹窗就是同步点，等它返回。
3. 收到回执 → `cu.screenshot()` 确认前台窗口停在该作业页；不在前台就 `cu.launch_app()` 把 Chrome 拉到前台再截。确认是作业页（能看到标题/题干/要求）后才进第 3 步。若截出来是课程列表或首页，说明没点开，再弹一次窗请用户重开。

需要的信息全看页面本身：标题、题型、要求、附件、剩余时间、已用次数。缺什么就问用户，不要自己另开路径去找。

### 3. 读题

优先整页抄全文：点正文空白处 → `Ctrl+A` → `Ctrl+C` → `cu.get_clipboard()`，一次拿到全部要求，比逐屏截图准且快。

**例外**：题干是乱码（`font-cxsecret` 字体反爬）时，剪贴板里是乱码，只能截图后视觉读题。选择题/判断题填答细节见 `references/fill-guide.md`。

需要精确定位题目、填答、复核状态时，用扩展注入 `scripts/cx-fill.js`（选择器说明见 `chaoxing-dom.md`，填答细则见 `fill-guide.md`）；脚本连页面都读不出来才考虑 `cu` 坐标点击。

### 4. 分流

读题后按作业类型分流：

- **报告/实验类**（有"实验步骤""截图""写报告"要求）→ 走「报告类流程」。
- **客观题/简答类**（单选/多选/判断/填空/简答）→ 走「答题类流程」。

### 5a. 报告类流程

1. 梳理作业要求，确定要跑哪些软件、哪些步骤。
2. 控制软件（浏览器/模拟器/Office）逐步执行：优先 PowerShell/adb 走确定性命令，GUI 才用 `cu`。
3. 每完成一个关键步骤存一张图：桌面 `cu.screenshot().save(path)`，模拟器 `adb exec-out screencap -p > path`。
4. 按 `references/report-guide.md` 裁剪截图、命名，再用 `word` skill 生成 .docx，`present_files` 交付。

### 5b. 答题类流程

1. **答案落盘**：写 `answers.json`（`{"1":"D","2":"AC","3":"true","4":"因为……"}`），键是页面题号；拿不准的标 `??`。这份文件是后面所有脚本的唯一输入，先定稿再动手，不许边填边想。
2. **探测**：`scripts/cx-fill.js` 设 `MODE="probe"` 注入，确认 `pageType` 属于可作答页面。不是就停（见 P0 协议）。
3. **填答**：`ANSWERS` 换成 `answers.json` 内容，`MODE="fill"` 注入。客观题脚本按隐藏 `input[type]` 的 value（0 单选 / 1 多选 / 3 判断）加选项 class（`singleoption` / `multioption` / `judgement`）认题型，**不要看 `onclick` 属性——考试页选项根本没有 onclick，事件是委托绑定的**。点击走三级兜底（`click()` → 指针五连发 → 点父级），点完复查 `check_answer`。主观题脚本同时写 `textarea` 和 UEditor 的 `iframe.body`；页面有 `[onclick*=saveQuestion]` 就点，没有就靠"切题/离开时自动保存 + 刷新后内容还在"来确认——本模块的计算题、简答题页面就是没有保存按钮的。
4. **落库审计**：`location.reload()` → `MODE="audit"`。逐条比对 `chosen` / `textLen` 与答案表，全过才算这页完成。这是唯一可信的校验，屏幕变蓝不算。
5. **留证**：审计通过后整页截图。
6. 把"答案表 + 审计结果 + 截图"贴给用户，进第 6 步弹窗问是否提交。

### 6. 提交：必须弹窗让用户点选（不许文字问）

答题填完并回读通过、或报告 .docx 已交付后，**立刻**用 `interaction_ask` 弹一个单选题，不要用正文问「要不要交」：

```json
{"questions":[{"display_message":"《XXX》已填好并回读通过，现在提交吗？","options":[
  {"label":"交，立即提交","description":"点提交，提交后回读分数与作答状态"},
  {"label":"先别交，我再看看","description":"保留当前作答不提交，等你后面再定"}]}]}
```

- 点「交，立即提交」→ 才去点右上角「提交」，处理确认弹窗，然后回读结果页（分数、各题型得分、提交时间），把结果贴给用户，接着进第 7 步。
- 点「先别交，我再看看」→ **不是干等着，要先把作答存成草稿再退出**，按下面三步走：
  1. **找按钮**：`cu.screenshot()` 看页面右上角工具栏，在「提交」左边通常有「暂时保存」；有就点它，没有（报告类页面 / 页面已过期 / 只读）就跳过点击。
  2. **处理确认提示**：点完可能出现「保存成功后不可修改，是否保存？」一类二次确认，按「确定 / 保存」；出现的是别的提示（如"答题时间已结束"）就原样记录，不要强行再点。
  3. **回读确认**：`cu.screenshot()` 确认出现「保存成功」之类文案（或按钮已变灰/页面已跳转），把实际状态告诉用户，然后**退出这轮**：不提交、不进第 7 步、不催用户、不自己打开下一份。
  - 用户后面说「交」，再回到本节开头重新弹窗确认一次。
- 报告类：弹窗问「报告已交付，需要我改吗 / 还是就这份」，按用户选择决定改稿或进入第 7 步。

### 7. 提交后的弹窗：下一份还是结束（每份都问）

提交完成（或用户明确表示这份不交）之后，**立刻**用 `interaction_ask` 弹第二个单选题：

```json
{"questions":[{"display_message":"这份完成了，还有别的作业要做吗？","options":[
  {"label":"还有作业，我去打开下一个","description":"我弹窗等你把下一份作业页打开"},
  {"label":"没有作业了，结束","description":"本次到此结束，我做最终小结"}]}]}
```

- 点「还有作业，我去打开下一个」→ 立刻 `interaction_request_action(type="pipControl", title="请打开下一份作业", display_message="请进课程把下一份作业/实验页面点开，停在那页，弄好后点下方「操作完成」。")`；**等到「操作完成」回执才动**，收到后 `cu.screenshot()` 确认停在新作业页，然后回到第 3 步重新走一遍（读题 → 分流 → 作答 → 第 6 步弹窗）。
- 点「没有作业了，结束」→ 收尾：一句话总结本次一共处理几份、各自的提交/交付状态，结束对话，不再追问。
- 用户既没点也没回话 → 停住等，不要自己替他选，也不要主动开下一份。

## 排错

| 现象 | 原因与处理 |
|---|---|
| `PY_COORDINATE_SPACE_ERROR` | 传了像素。用 `px*1000/屏宽` 归一化 |
| 地址栏 URL 被拼接到旧地址后 | 没清空。先 `Ctrl+A` 再输入 |
| `cu.type("...\n")` 不回车 | 控制台不吃换行，补 `press("enter")` |
| 截图里看不到目标窗口 | 窗口在别的桌面/被 shell 拉起。改 `adb` 截图或 `cu.launch_app` 重新拉起 |
| 题目是乱码 | `font-cxsecret` 反爬，截图后视觉读题，别从 DOM 取文本 |
| DevTools 控制台注入脚本读不到题 | 答题页多层 iframe 套娃，先点进答题 iframe 再注入 |
| 填完点提交没反应 | 普通 `click()` 不触发时，在 DevTools 控制台直接调 `btnBlueSubmit()` 并轮询确认弹窗 |
| 弹「多终端登录」被踢 | 同账号并行多个 tab。单 tab 串行，被踢就点地址栏回到首页（`cu`），不必重新登录 |
| 空间首页/课表右侧白屏，`/mycourse/studentcourse` 被跳回 `i.mooc.chaoxing.com` | 不要在课程列表上纠缠，直接请用户自己点开作业页，我只接手已打开的页面 |
| 模拟器起不来报 PowerUpFailed | Hyper-V/内核隔离占用 VT。关 VBS + `hypervisorlaunchtype off` 后重启，或换支持 Hyper-V 的模拟器 |
| 想用文字问「要不要交」 | 违规。改成 `interaction_ask` 单选弹窗，选项固定「交，立即提交」/「先别交，我再看看」 |
| 用户点了「还有作业」但页面还是旧的 | 必须走 `interaction_request_action` 等「操作完成」回执，收到后再 `cu.screenshot()` 确认标题变了；没变就再弹一次 |
| `cu.screenshot()` 报 `GUI_CODING_IMAGE_UPLOAD_FAILED`（ERR_NAME_NOT_RESOLVED） | 本机 DNS 对 `imagex.bytedanceapi.com` 解析失败（校园网 DNS 返回坏包）。等几秒重试即可恢复；持续失败时改用 PowerShell 截屏（System.Drawing `CopyFromScreen`）存 PNG 留证，并说明截图通道异常 |
| 找不到「暂时保存」按钮 | 先确认在答题页而非结果页/详情页；报告类作业没有此按钮就跳过保存，直接退出。不要拿「提交」代替保存 |
| 点了「暂时保存」没提示 | 再截一张图看按钮是否变灰或页面跳转；仍无变化就如实告诉用户「没看到保存成功提示」，不重复点击、不冒充已保存 |
| 交卷后一片空白、或答案被改成了别的字母 | 在整卷预览页填的。预览页只改前端不发保存请求，且单选是再点即取消。必须先用 `probe` 拦掉 preview 页，答案只能在正式作答页填 |
| 原生 `element.click()` 点不动选项，要派发 pointerdown/mouseup 五连发才变色 | 强信号：当前页面不是正式作答页（预览页或 iframe 套娃）。停手回 `probe` 重新判页面，不要靠补事件硬点 |
| 回读全蓝但提交后是空的 | `check_answer` 只是前端标记。必须 `location.reload()` 后跑 `MODE="audit"` 才算验证过 |
| 扩展点了执行一直显示「执行中」不返回 | 未勾「仅主框架」，某个 frame 永不返回。勾上再执行；页面水印多时也不要让脚本跑整页 `innerText` |
| 主观题写完、交卷是空 | 先看页面有没有 `[onclick*=saveQuestion]`。有就点；本模块的计算/简答题没有这个按钮，靠切题自动保存。判据只有一个：`location.reload()` 后 `audit` 的 `textLen` 仍不为 0 |
| `state:"no-option-match"`，`letters` 里明明有 A/B（判断题） | 判断题的隐藏 `input[type]` 也可能是 `0` 而不是 `3`。答案表写 `"true"/"false"` 时脚本已按判断题处理（`normBool` 非空即判判断），不要再靠 type 猜 |
| `AUTO_NEXT` 打开了，结果 `failed` 非空却还是跳走了，回头发现漏题 | `AUTO_NEXT` 已改成"`failed` 为空才跳"。若显式绕过，务必先看 `failed`，否则一题失败会静默滚过去 |
| `audit` 报 `no-answer`（主观题明明有字） | `ANSWERS` 是空表。`audit` 现在不依赖答案表也能跑，但要给全答案才能做长度比对；另外 UEditor 的正文可能在任一 `iframe` 而不是 `textarea`，脚本已改成遍历全部 iframe 取最长 |

## 第三个流程：期末大作业（实验/报告类，本次＝选题三 Frida 插桩）

这一节是 2026-12-13 用户确认后写进来的**具体大作业档案**，遇到同类「大作业/任务书 + 实跑截图 + 出报告」的活直接照这个走。

### 任务本体（2026.9《移动终端安全》期末大作业，四选一）

| 项 | 内容 |
|---|---|
| 学习通入口 | 课程「移动终端安全」→ 作业《移动终端安全》期末大作业（四选一）-2026.9 |
| 形式 | 1 道论述题，100 分，UEditor 富文本作答；作答窗口 2026-12-07 11:29 至 2026-12-30 11:29 |
| 任务书原件 | `D:\新建文件夹 (4)\2026.9-《移动终端安全》期末大作业任务书（四选一） (1).docx`（学习通题目里也挂了同名附件） |
| 硬性要求 | 四选一、一人一题；关键截图须含**本人姓名（或姓名+学号）水印**；压缩包命名「班级-学号-姓名-选题X」；严禁抄袭/代做/复制网文；只许测课程样本，越界一票否决 |
| 评分 | 工具操作与流程 30 + 分析实现准确性 35 + 报告规范性 20 + 创新拓展 15 + 合规否决 |

四个选题一句话：

1. 选题一：Laser Hockey.apk 抓包去广告 + AndroidKiller 反编译去广告 + SQLite 改关卡金币。
2. 选题二：Demo APK 安全审计（BurpSuite 抓包、Apktool 审 Manifest、Jadx 搜硬编码、MobSF/DeepLens 扫描、OWASP 定级）。
3. **选题三（本次选定）：Frida 动态插桩 Allsafe** —— 部署 frida-server、adb 端口转发、Jadx 定位登录校验/环境检测函数、写 Hook 篡改返回值绕过、对比 Hook 前后并交执行日志、给加固建议。
4. 选题四：keytool/apksigner 分析签名 + 重打包 + Smali 层签名自检加固。

### 本机环境（2026-12-13 实测，直接复用，别重装）

| 项 | 值 |
|---|---|
| 模拟器 | 雷电 `E:\leidian\LDPlayer\dnplayer.exe`（`index=0` 启动），adb 序列号 `127.0.0.1:5555`，Android 7.1.2（SDK 25），**ABI=x86**，自带 root（`adb shell id` 就是 uid=0） |
| adb | `E:\adb\adb.exe`（先 `adb start-server` 再 `adb connect 127.0.0.1:5555`） |
| 样本 | `D:\桌面\模拟器文件\allsafe.apk`，已装包名 `infosecadventures.allsafe` |
| jadx | `E:\Tools\mtsec\jadx`（jadx-gui-1.5.7-with-jre-win 版，**没有 bin/jadx.bat**，命令行走 `java -cp lib\jadx-gui-1.5.7-all.jar jadx.cli.JadxCLI`，自带 JRE 在 `jre\bin`） |
| frida | Python 3.8 只能用 **frida 16.7.19 + frida-tools 12.5.1**（17.x 要 Python≥3.9，装上会报 `'type' object is not subscriptable`） |
| frida-server | 16.7.19 android-x86，推送到 `/data/local/tmp/frida-server`，`chmod 755` 后 `nohup ... &` 后台起，`ps\|grep frida` 能看到进程即成功；再 `adb forward tcp:27042 tcp:27042` |
| AndroidKiller / apktool | `E:\Android\AndroidKiller-master`（内含 apktool_2.4.1.jar、apktool.bat） |
| 下载通道 | GitHub release 直连会被 reset，走 `https://ghfast.top/<原始 github url>` 秒下 |

### 选题三执行顺序（照做，每步留证）

1. 起模拟器 → `adb connect` → `adb shell getprop ro.product.cpu.abi` 确认 x86（决定 frida-server 版本）。
2. `adb install -r` 装 allsafe → `pm list packages | grep allsafe` 核对。
3. push frida-server → chmod → 后台启动 → `ps | grep frida` → `adb forward tcp:27042`。
4. 宿主机 `frida-ps -U` 列出进程 = 连通验证成功（截图留证）。
5. jadx 反编译（`JadxCLI -d <out> --no-res --no-debug-info <apk>`）后按关键词定位：登录校验、密码判断、Root/环境检测；记录**完整类名 + 方法签名**。
6. 写 Hook 脚本（`Java.perform` + `Implementation` 改返回值/参数），`frida -U -f <包名> -l hook.js` 实跑，打印执行日志。
7. Hook 前后各截一张对比图（含姓名水印），日志落盘成文本，再按 `references/report-guide.md` 出 .docx。
8. 学习通作答页把报告正文贴进 UEditor，附件/压缩包按任务书命名；**提交前仍走第 6 步弹窗**，不自动交。

## 参考

- `scripts/cx-fill.js`：**核心作答脚本**。三种模式 `probe` / `fill` / `audit`，粘贴进扩展执行，结果进剪贴板。改 `ANSWERS` 和 `MODE` 即用。
- `scripts/js-injector/`：注入扩展源码 + 安装说明（`Ctrl+Shift+Y` 唤出）。
- `references/chaoxing-dom.md`：已打开页面的 URL 识别、enc 参数、作业列表选择器、题型 qtype 对照。
- `references/fill-guide.md`：读题方法 + 各题型填答与回读校验 + 提交边界。
- `references/report-guide.md`：截图规范 + Word 报告版式（套 word skill）。
- `scripts/adb_cap.ps1`：模拟器截图/点击/输入辅助，adb 路径已内置，可参数覆盖。
