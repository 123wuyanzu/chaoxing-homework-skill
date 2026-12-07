# 实验环境预检（preflight）

实验类作业的第一道关卡。目的不是"把缺的工具都装上"，而是**在动手前把"缺什么"收敛成"必须解决哪几项"**。

实测数据（数据擦除实验）：11 项依赖，App 层缺 8 项，但真正阻塞的只有 2 项（U 盘、pywin32），其余 6 项全部可用替代方案绕过。

## 1. 用法

```bash
node scripts/preflight.mjs --spec references/specs/data-wipe.json
node scripts/preflight.mjs --spec xxx.json --json-only    # 只输出 JSON
```

退出码：`0` 全部就绪 / `1` 有非阻塞缺失 / `2` 有阻塞缺失（必须人工介入）。

## 2. 依赖分四级

| level | 含义 | 缺失后果 |
|---|---|---|
| `required` | 硬件或核心软件，缺了关键步骤做不了 | **blocking=true**，必须停下让用户解决 |
| `optional` | 有更好，没有可替代 | 不阻塞，给替代建议 |
| `skippable` | 非核心辅助工具 | 不阻塞，可跳过并在报告注明 |

**判级原则**：问一句"缺了它，实验结论还能得出吗？"能 → optional；不能 → required。

例：Navicat 缺了不影响结论（mysql 命令行能完成同样操作）→ optional；U 盘缺了无法验证 U 盘擦除 → required。

## 3. 检测矩阵

spec 里 `kind` 字段决定探针：

| kind | 探针 | 输出示例 |
|---|---|---|
| `removable` | `Get-Volume` 筛 `DriveType=Removable` | `E: KINGSTON 29.7GB` |
| `python` | `python -V` / `py -V`，按 `minVersion` 比较 | `python=3.13.14, py=3.8.10` |
| `py_module` | `python -c "import X"` 与 `py -c` 都试 | `可用（py）` / `import win32com 失败` |
| `app` | 注册表三处 `Uninstall\*` 的 `DisplayName` 正则匹配 | `MySQL Server 8.0` |
| `command` | `where <bin>` | 路径 |
| `builtin` | `where <bin>`（系统目录） | `C:\Windows\System32\cipher.exe` |

**app 匹配要写精确**：`MySQL` 会命中 Workbench（客户端），必须写 `MySQL Server` 才能命中服务端。这类误判是最常见的假阳性。

## 4. 替代对照表（优先替代，而非安装）

| 缺失的商用/GUI 工具 | 替代方案 | 为什么更好 |
|---|---|---|
| Navicat | `mysql` 命令行 | 输出可直接贴进报告，可复现 |
| EasyRecovery / Recuva | `photorec` / `testdisk`（`winget install CGSecurity.TestDisk`） | 开源、命令行、可留证 |
| DiskGenius | `diskpart` + `Format-Volume` | 命令即证据 |
| Xshell | Windows 10+ 自带 `ssh` | 无需安装 |
| Notepad++ | VSCode / 记事本 | 非核心 |
| 模拟器 GUI 操作 | `adb shell` | 可脚本化 |

**不建议**为用户安装商用软件的破解版，也不提供非官方下载链接。缺了就替代或跳过，报告里如实写。

## 5. winget 常用包名

```bash
winget search <关键词>            # 不确定时先搜
winget install Python.Python.3.12
winget install Oracle.MySQL
winget install CGSecurity.TestDisk
winget install Piriform.Recuva
winget install Notepad++.Notepad++
```

安装前必须经用户同意；安装类操作属于"外部动作"。

## 6. 弹窗契约（重要）

`preflight` 返回 `needsUserDecision: true` 时，**宿必须弹窗告知用户，不允许静默继续**。

**第一轮（有阻塞项时）**

```
标题：环境不满足，有 N 项必须解决
内容：列出 blocking 每项的名称 + 现状 + 为什么无法替代
选项：
  - 我去准备（插 U 盘 / 手动安装），弄好告诉你
  - 换一个能做的实验题目
  - 我知道风险，仍要继续（仅当缺失不影响核心结论时可选）
```

**第二轮（有可选缺失时）**

```
标题：M 项工具缺失，可用替代方案
内容：逐项列出「缺失 → 建议替代 → 代价」
选项：
  - 用替代方案，我来执行
  - 我自己装原版工具
  - 跳过这些，直接在报告里注明
```

**第三轮（要执行安装时）**

安装属于外部动作，必须单独确认：

```
标题：即将安装 X（winget install ...）
选项：确认安装 / 取消
```

## 7. 写新 spec 的步骤

1. 从实验文档的「实验环境」章节抄出全部工具与版本
2. 每项判 level（缺了能不能得出结论）
3. 填 kind 与 match/bin/module
4. 给缺失项补 `alternative` 与 `winget`（不确定就留空，运行时用 `winget search` 查）
5. 跑一次，看 blocking 是否收敛到 ≤3 项；若 >3 项，多半是 level 判太严

## 8. 常见坑

| 现象 | 原因 |
|---|---|
| `MySQL` 匹配到 Workbench，误判已装 | match 要写 `MySQL Server` |
| 软件装了但注册表没记录（绿色版） | 补 `command` 探针，或按常见路径探测 |
| pywin32 报缺失但 pip 装过 | 多解释器环境：`py` 和 `python` 不是同一个，两个都要试 |
| OS 名乱码 | PowerShell 输出 GBK；脚本已设 `[Console]::OutputEncoding=UTF8` |
| 可移动磁盘检测为空 | U 盘未插、或被识别为固定磁盘（部分读卡器）；用 `Get-Disk` 交叉确认 |
