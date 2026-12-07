# 环境假设与自动化覆盖（内部设计记录）

> **这不是用户操作清单。** 用户只需要跑一条命令：
>
> ```bash
> node scripts/setup.mjs
> ```
>
> 本文件记录：代码里隐含了哪些环境假设、哪些已被 `lib/env.mjs` 自动消除、哪些仍是固有限制。用途是开发时判断「下一个该自动化什么」，**不是让使用者逐条自查**。

---

## 覆盖总览

14 条假设，**12 条已自动化 / 已消除**，2 条为固有限制。

| 编号 | 假设 | 状态 | 处理方式 |
|---|---|---|---|
| A1 | skill 目录持久化 | 固有限制 | 宿主行为，代码无法控制；已通过 A2 降低影响 |
| A2 | 目录名与文档一致 | **已消除** | 所有脚本用 `import.meta.url` 推根目录，不依赖名字 |
| A3 | 后台进程不被回收 | **已缓解** | `--hold` 保活；端口掉线可重跑 `launch.mjs` |
| B1 | Node ≥ 22 | **已检测** | `checkNode()` 实测版本，不足时给升级命令 |
| B2 | 有 `py` 启动器 | **已消除** | `resolvePython()` 依次试 `py` → `python3` → `python` |
| B3 | Python 依赖已装 | **已自动化** | `setup.mjs` 检测，`--install` 一键装 |
| B4 | OCR 中文语言包 | **已降级** | 缺失时 `imageText` 断言自动跳过，不阻塞答题 |
| C1 | Chrome 在标准路径 | **已消除** | 三层探测：常见路径 → PATH → 注册表，覆盖 Chrome/Edge/Brave/国产 Chromium |
| C2 | 调试端口可用 | **已处理** | `--check` 三态提示；`findFreePort()` 可自动换端口 |
| D1 | 桌面会话可用 | 固有限制 | 浏览器步骤走 CDP 截图（不依赖桌面）；GUI 步骤无桌面时如实标注 |
| D2 | 有 Word / LibreOffice | **已消除** | 静态目录不用 TOC 域；版式检查改为读 docx 结构 |
| D3 | 实验环境（VM/MySQL） | **已处理** | preflight 分级 + 替代方案库 + 报告写明环境差异 |
| E1 | 保存函数叫 `submitForm` | **已消除** | 白名单级联：`submitForm` → `saveWork` → 其他保存变体 → 候选函数报告 |
| E2 | 附件只有一条上传路径 | **已消除** | 三条路径统一到 `upload --mode auto`：页面组件 → `uploadReport()`；UEditor 内嵌 → `uploadToEditor()`；老师附件下载 → `lib/download.mjs` |

---

## 已被代码消除的（不需要用户关心）

### A2 目录名 → 用脚本自身位置推导

`lib/env.mjs` 导出 `SKILL_ROOT = resolve(HERE, '..')`，所有脚本以它为基准。宿主编排把目录改成什么名字都不影响。

### B2 Python 命令 → 三候选探测

```js
// lib/env.mjs
resolvePython()  // py → python3 → python，缓存结果
```

`EXP_PY` 环境变量可强制指定。探测失败时 `pythonHint()` 给出「装 Python / 设 EXP_PY / 验证」三步。

**不再要求用户必须有 `py` 启动器。**

### B3 依赖 → 一条命令体检 + 可选自动安装

```bash
node scripts/setup.mjs            # 只检测
node scripts/setup.mjs --install  # 检测 + 装缺的
node scripts/setup.mjs --json     # 给 agent 解析
```

输出精确到「缺哪个包、用哪个解释器装」：

```
✗ python-docx    生成 Word 报告 · 必须安装
! winocr         截图 OCR 断言 · 缺失时 OCR 断言自动跳过
  → 安装：python -m pip install python-docx
```

### C1 浏览器 → 三层探测

`resolveBrowser()` 的顺序：

1. **常见安装路径** —— Chrome / Edge / Brave / Chromium / 360极速 / QQ浏览器 × `PROGRAMFILES` / `PROGRAMFILES(X86)` / `LOCALAPPDATA`
2. **PATH** —— `where chrome.exe` 等，覆盖手动加过环境变量的
3. **注册表** —— `HKLM\SOFTWARE\Clients\StartMenuInternet\*`，覆盖装在 D 盘 / 便携版

全部走 CDP，协议层一致。仍有漏网时 `--chrome` 显式指定。

### C2 端口 → 三态诊断

`--check` 不再只说「端口没监听」，而是区分：没启动 / 起了但没开调试口 / 端口不对。`findFreePort()` 可从 9222 往后找可用端口。

### E1 保存函数 → 白名单级联 + 候选报告

```js
// scripts/run.mjs saveInMainWorld()
1. submitForm（函数形态）→ 考试页签名 submitForm(true, false, cb)
2. saveWork / saveAnswer / saveQuestion / saveDraft / saveStuAnswer → 依次试
3. submitForm 是 <form> 元素 → 明确报错
4. 都没有 → no-save-hook + 列出页面上的 save*/sync* 函数供人工判断
```

**安全约束：只扫 `save` / `sync` 前缀，绝不自动调用 `submit*` 开头的函数**——`submitExam` / `finalSubmit` 会直接交卷。

### E2 附件路径 → `--mode auto` 自动分流

```
run.mjs upload --file x.docx
       ↓ 探测页面结构
有 .edui-for-attachment_new → uploadToEditor()   编辑器内嵌附件
否则                        → uploadReport()     页面级上传组件
```

`uploadToEditor()` 解决的三个具体问题：

1. **工具栏按钮只认真实鼠标事件** —— `element.click()` / `dispatchEvent` 都无效，必须 `Input.dispatchMouseEvent` 三连
2. **控件在 iframe 里** —— `DOM.getDocument({pierce:true})` 拿不到，必须 `DOM.describeNode` 取 `contentDocument` 再 `DOM.querySelectorAll`
3. **两个同名 input** —— 只注第一个，注两个会插两张卡片；上传前先 `countEditorCards()` 数已有卡片，`duplicate:true` 时给警告

**判据只有接口**：UI 会显示「等待上传…」→「共 0 个」，这是假失败。`state==='SUCCESS' && url非空` 才是成功。

**实测**（fixture 完整跑通）：自动识别 `mode:editor` → 真实点击工具栏 → 穿透 iframe 找到 2 个 input → 只注第一个 → 接口 SUCCESS → 点确定 → `cardsBefore:0 → cardsAfter:1`；重跑一次得到 `duplicate:true` + 警告。

---

## 仍是固有限制的（如实说明，不假装解决）

### A1 skill 目录持久化

某些宿主会清理「临时 skill 目录」（如 `.skills`），换 `.user_skills` 才持久。这是宿主行为，代码无法控制。

**缓解**：不依赖目录名（A2）+ 产物写到 skill 外的可配置路径。**用户侧唯一需要确认的事**：装好后新开一轮对话，确认目录还在。

### D1 桌面会话

RDP 断开、虚拟桌面授权失败时，GUI 操作无法进行。

**缓解**：浏览器相关全部走 CDP 截图（不依赖桌面）；命令行可替代的 GUI 操作走命令行；确实需要 GUI 且无桌面时，在报告里如实写「本机无桌面会话，该步骤以命令输出为证」，不伪造截图。


---

## 开发约定

1. **新增探测一律放进 `lib/env.mjs`**，不要在业务脚本里硬编码命令名或路径
2. **探测失败必须给可执行下一步**，不是「请检查环境」
3. **不自动执行外部动作**（安装、提交、上传）——检测可以，执行要用户确认
4. 每消除一条假设，把本表的「状态」改成「已消除」，并在这里补一段实现说明
