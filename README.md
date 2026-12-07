# 自动化学习通作业

在 Windows 上自动作答学习通（超星）作业、测验与实验报告的 Skill。基于 CDP（Chrome DevTools Protocol）直连浏览器，覆盖客观题、主观题、填空题、判断题，以及实验执行、报告生成、附件上传/下载的完整链路。

> ## ⚠️ 免责声明（使用前必读）
>
> 本工具**仅限以下合法、合规场景使用**：
>
> - 个人学习、复习与技能研究
> - 教师或平台明确允许使用自动化工具的练习 / 作业
>
> **严禁用于**：
>
> - 学校正式考试、结业考试、证书考试等任何计分考核的作弊
> - 代替他人完成作业 / 代写代交
> - 使用他人账号，或绕过平台监考、人脸识别、摄像头抓拍
> - 刷课、伪造学习进度，或任何违反机构学术诚信规定、平台服务条款的行为
>
> 使用本工具即表示你确认自己拥有相应授权，并自行承担由此产生的一切后果。
> 作者不对任何滥用行为负责。**学术诚信是你的责任，不是工具的。**

---

## 功能

| 能力 | 说明 |
|---|---|
| 客观题自动作答 | 单选、多选、判断题，探测 → 点击 → 保存 → 刷新回读校验 |
| 主观题写入 | 简答、算法设计等，自动定位 UEditor 实例写入 |
| 一页一闭环 | 每题「填 → 刷新 → 审计 → 比对」一致才算完成，不留到交卷才看红叉 |
| 预览页硬拦截 | 识别只读预览页并停手，避免对着预览页白填 |
| 交卷确认 | 永不自动交卷，填完弹窗让用户点选 |
| 实验执行 | 按计划逐步执行命令 + 断言 + 截图，报告从证据清单生成 |
| 环境预检 | 依赖检测与分级，缺什么、可替代什么一目了然 |
| 截图 OCR 校验 | Windows 自带 OCR，界面步骤也能机器判定 |
| 附件上传 / 下载 | 上传自动分流两条路径（页面级组件 / UEditor 编辑器附件），四条判据；老师附件下载（read 接口 → cldisk） |

## 前置要求

- **Windows 10 / 11**（本工具目前仅支持 Windows）
- **Node.js ≥ 22**（使用内置 `fetch` 与 `WebSocket`，无需 `npm install`）
- **Chrome / Edge / Brave / 国产 Chromium 任一**（自动探测，装在 D 盘也能找到）
- **Python 3.8+**（`py` / `python3` / `python` 任一，自动探测）

> ✅ **不用手工配置。** 装好后先跑一条命令体检：
>
> ```bash
> node scripts/setup.mjs
> ```
>
> 它会检查 Node / Python / 依赖 / 浏览器四项，缺什么直接告诉你装什么。Python 解释器和浏览器路径都由 `lib/env.mjs` 自动探测，`--install` 可一键补依赖。

## 安装（两步）

### 方式 A：双击安装（推荐）

1. 解压 `chaoxing-homework-skill.zip`
2. **双击 `install.bat`**

就这两步。脚本会自动完成：

```
探测你装了哪个 AI 工具   WorkBuddy / Claude Code / Cursor / Windsurf / Cline
        ↓
复制到对应 skill 目录    目录名取 SKILL.md 里的 name
        ↓
跑环境检查              Node / Python / 依赖 / 浏览器，缺什么直接说
```

看到「安装完成」就好了，安装包可以删掉。

> 唯一的前置要求：**Node.js 22+**。没有的话 `install.bat` 会直接提示下载地址，不会一闪而过。
>
> `install.bat` 本身是英文界面——因为 cmd.exe 按系统代码页解析 bat 文件，中文写进去在多数中文 Windows 上会乱码。真正的安装过程和提示都是中文，由 `install.mjs` 输出。

### 方式 B：命令行安装

```bash
node install.mjs                  # 自动探测并安装
node install.mjs --dry-run        # 只看会做什么，不实际复制
node install.mjs --target "D:\my-skills"   # 指定安装位置
node install.mjs --force          # 覆盖已存在的旧版本
```

### 方式 C：手动安装（任何 AI 工具）

1. 解压
2. 把整个 `chaoxing-homework-skill` 文件夹复制到你那个 AI 工具的 skill 目录
3. 跑一次体检：`node scripts/setup.mjs`

手动装时目录名随便起——**AI 按 `SKILL.md` 的 `name` 字段识别，不按目录名**。

## 装完怎么用

打开 AI，新开一轮对话，说：

> 帮我做学习通作业

第一次会让你自己登录学习通（只登一次，之后复用同一个浏览器 profile）。

更细的对话话术（作业 / 考试 / 实验报告 / 上传文件）见 **[QUICKSTART.md](./QUICKSTART.md)**。

## 快速开始

```bash
# 1. 启动浏览器（独立 profile，首次需手动登录一次学习通）
node scripts/launch.mjs

# 2. 在打开的浏览器里，自己登录并打开一个作业页

# 3. 探测页面（只读，不写任何东西）
node scripts/run.mjs probe

# 4. 写答案表 answers.json
#    { "1": "C", "2": "AC", "3": "true", "4": "整段简答文本" }

# 5. 一条命令完成：填答 → 刷新 → 审计 → 比对
node scripts/run.mjs cycle --answers answers.json
```

## 命令参考

### 答题主线 `scripts/run.mjs`

| 命令 | 作用 |
|---|---|
| `info` | 查看浏览器与当前标签 |
| `probe` | 探测题目结构（题号 / 题型 / 选项），不写任何东西 |
| `text` | 读取页面正文 |
| `fill --answers x.json` | 按答案表填答 |
| `audit --answers x.json` | 刷新后逐题比对 |
| `cycle --answers x.json` | **推荐**：探测 → 填答 → 刷新 → 审计 一条龙 |
| `shot --out x.png` | 页面截图 |
| `upload --file x.docx` | 上传文件。默认 `--mode auto` 自动判断走「页面级上传组件」还是「UEditor 编辑器附件」；可 `--mode page/editor` 强制 |

答案表格式：键是**页面印的题号**（不是数组下标）。单选 `"C"`、多选 `"AC"`、判断 `"true"/"false"`、简答直接写正文。拿不准写 `"??"`，会被跳过而不填错。

### 实验主线

```bash
node scripts/preflight.mjs --spec references/specs/xxx.json   # 环境预检
node scripts/exp.mjs run --plan references/plans/xxx.json     # 逐步执行
node scripts/exp.mjs report --manifest ./exp-run/manifest.json # 生成报告
```

### 退出码

`0` 成功 / `1` 业务失败（审计不一致、步骤失败、被拦截）/ `2` 环境或连接错误。

## 目录结构

```
install.bat         一键安装（Windows 双击这个）
install.mjs         一键安装脚本（探测 AI 工具目录 + 复制 + 体检）
QUICKSTART.md       装完怎么用（对话话术模板）
SKILL.md            技能说明（给 AI 读的完整流程与边界）
README.md           本文件
LICENSE             MIT
lib/                核心库（env / cdp / session / selectors / upload / download / step / manifest）
scripts/            可执行脚本（setup / run / exp / launch / preflight / ocr / render-report）
references/         DOM 规律、填答手册、实验指南、依赖清单、环境假设清单
```

## 常见问题

**Q：启动报「连不上 CDP 端口 9222」？**
浏览器没以调试端口启动。先跑 `node scripts/launch.mjs`。Chrome 136 起默认 profile 上的调试端口会被静默忽略，必须用独立 profile——脚本已处理。

**Q：为什么我用自己日常的 Chrome 登录了，脚本却说未登录？**
脚本用独立 profile，其 app-bound 加密密钥不同，无法共享日常 Chrome 的 Cookie。请在脚本拉起的浏览器里手动登录一次，之后长期复用。

**Q：答案填了但刷新又变回原样？**
选项点击只改前端，真正落库要调页面的保存函数。`cycle` 已按级联探测 `submitForm`（考试页）→ `saveWork`（作业页）；若手工操作，务必用 `cycle` 而不是 `fill`。

**Q：`cycle` 返回 `no-save-hook` 或 `stage: "save-failed"`？**
说明这一页既没有 `submitForm`（函数形态）也没有 `saveWork`，**答案没有落库**。此时不要点提交——按 `SKILL.md` 的「保存入口探测」在页面主世界查真实保存函数，补进 `saveInMainWorld` 后重跑。早期版本把这种情况标成"正常"，导致过"填了但全空"的数据丢失问题。

**Q：客观题拿不准怎么办？**
答案表里写 `"??"`，该题会被列入 `skipped` 而跳过，不填看似正确的错误答案。

**Q：能自动交卷吗？**
不能，也不会。交卷是用户手动确认的动作，工具只负责填完并校验。

## 配套：报告生产线

写实验报告 / 技术报告时，搭配 [「报告生产线」](https://github.com/123wuyanzu/report-skill) 使用：本技能负责开页面、读题、跑实验、真实截图留证，报告生产线负责把这些证据组织成有图有表、编号正确的 Word 报告。两者通过「报告文件」交接，各自独立、互不侵入。

## 许可

[MIT](./LICENSE)
