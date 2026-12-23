# 页面脚本注入器（学习通作业配套扩展）

MV3 扩展，用途：在**当前标签页的主世界**执行一段 JS，用来给学习通作业/考试页批量作答、探测页面结构、回读状态。
与 `scripts/cx-fill.js` 配套使用。

## 安装（一次性，换机器要重做）

1. Chrome 地址栏输入 `chrome://extensions`，回车。
2. 右上角打开**开发者模式**。
3. 点「加载未打包的扩展程序」。
4. 弹出的文件夹对话框底部有「文件夹:」输入框，**直接粘贴本目录的绝对路径**，再点「选择文件夹」。
5. 列表里出现「页面脚本注入器 1.0.1」即成功。

> 本机有组织管理策略（页面显示"您的浏览器由所属组织管理"），但不影响加载未打包扩展。

## 用

- **快捷键 `Ctrl+Shift+Y`** 打开弹窗（manifest 里绑的 `_execute_action`，比找工具栏图标可靠）。
- 粘贴脚本 → 点「执行」→ 结果自动写入剪贴板，用 `cu.get_clipboard()` 取。
- **必须勾「仅主框架」**：考试页水印节点极多且存在永不返回的 frame，不勾会永远卡在「执行中」。

## 已知坑

| 现象 | 处理 |
|---|---|
| 点按钮没反应、扩展页报 `Cannot read properties of undefined (reading 'local')` | manifest 缺 `storage` 权限，`chrome.storage` 为 undefined 导致 popup.js 首行崩溃 |
| 一直「执行中」 | 未勾「仅主框架」 |
| 弹窗一失焦就消失 | Chrome popup 的固有行为，重新按 `Ctrl+Shift+Y` |
| 想在不相关的页面执行 | `activeTab` 权限只在**用户手势**（点图标/按快捷键）当下生效，直接开 `chrome-extension://…/popup.html` 当普通标签页打开会失败 |

## 权限

`scripting`（注入）、`activeTab`（当前标签授权）、`storage`（记住上次脚本）、`clipboardWrite`（结果进剪贴板）。
