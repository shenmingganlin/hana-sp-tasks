# 任务台 · Hana × Super Productivity

任务台是一个 [Hana](https://github.com/liliMozi/openhanako) App，把 [Super Productivity](https://super-productivity.com/)（SP）接入 Hana 对话。SP 是唯一的任务记录源，Hana 通过工具读写它：任务、计划日与截止日、计时与补记工时、重复规则、笔记、计数器、归档与恢复。配合 SP 扩展后，还能管理项目和标签、排序、偏好、快捷键、链接与文件附件元数据、工作上下文和面板命令。

当前版本为 **任务台 0.16.3 / SP 扩展 0.8.1**。遇到 Hana 运行环境或权限异常时，设置页提供处理步骤、可预览复制的脱敏求助文本，以及保留原配对的桥接重试入口。沿用 0.16.2 的市场格式修正和此前稳定化修复，见 [本版发布说明](docs/releases/v0.16.3.md) 和 [功能更新说明](docs/releases/v0.16.1.md)。

English: *Task Desk* connects Super Productivity to Hana chats. SP stays the single source of truth; Hana reads and writes it through tools. An optional SP plugin adds project/tag management, ordering, preferences, keyboard shortcuts, attachments and panel commands.

## 安装

1. 安装 SP 桌面版，在 SP 设置中开启本地 REST API（默认 `http://127.0.0.1:3876`）。
2. 在 Hana 的扩展市场安装「任务台」，或从本仓库 [Releases](https://github.com/shenmingganlin/hana-sp-tasks/releases) 下载 `app-sp-tasks-<版本>.zip`，通过 Hana 的扩展安装入口安装。安装时请审阅权限（见下文）。
3. 打开任务台设置页，顶部两行分别显示「本地接口」和「SP 扩展」是否连通。基础功能只需要第一行正常。
4. 需要扩展能力时，在设置页保存 SP 扩展包（也可直接下载 Release 中的 `hana-sp-bridge-<版本>.zip`），在 SP 的插件界面上传并启用，再在任务台设置页点「启用并显示配对码」，把配对码粘贴到 SP 插件的「配对 Hana」窗口。

也可以在 Hana 新对话中说「请使用任务台安装引导」，由助手按步骤检查和引导。

从此前公开版本或本地测试包升级时，使用新的 0.16.3 安装包；技能更新后刷新技能或开启新对话。教程卡片已移除，安装、扩展包保存、配对与运行模式选择统一在设置页完成。连接故障时，可在设置页点「请助手排查」并复制文本到 Hana 新对话；先只读确认原因，必要的系统身份变更仍需用户明确确认。文件附件只登记本机路径元数据，不上传或读取文件内容。

## 权限

| 权限 | 用途 |
|---|---|
| `app/tools.expose-to-model` | 向对话提供任务工具 |
| `app/hooks.agent-pre-step` | 在对话前维护 SP 日界线同步，并清理本模块仍可识别的旧摘要；不自动读取或注入待办 |
| `app/resources.read` | 读取 SP 的 REST 令牌文件和内置扩展包 |
| `app/resources.write` | 用户点击保存时把内置 SP 扩展包写到用户选择的位置 |
| `app/runtime.execute` / `app/runtime.native` / `app/runtime.network` | 运行桥接服务，只监听 `127.0.0.1:3877`，供 SP 扩展连接 |
| `app/runtime.local-machine` | 用户在设置页明确确认后，可将桥接切换为当前 Windows 账户运行；无文件系统隔离 |
| `app/ui.clipboard-write` | 用户点击复制配对码、保存路径、下载地址或脱敏求助文本 |
| `app/ui.open-external` | 用户点击桌面卡片下载按钮时打开固定的 GitHub Release 页面 |

应用的网络出站白名单只允许本机回环地址。桥接运行使用宿主的较宽网络授权，服务代码只监听回环地址，不对外发送请求。桥接默认停用，用户在设置页配对后才启用。默认 native 模式在 Windows 上需要 Hana 的 native sandbox 身份已初始化，首次启动约需一分钟；local-machine 模式需要对应宿主授权，应用不会自动切换或提权。

## 目录

- `sp-tasks/`：Hana App 本体，没有构建步骤。`sdk/` 是随应用分发的 Hana SDK。
- `sp-hana-bridge/`：SP 扩展源码，`npm run build` 生成扩展 ZIP。`upstream-patches/` 是 SP 一处计数器持久化缺陷的独立补丁，未部署。
- `tests/sp-tasks/`：Node 内置测试，隔离测试使用假 SP 和假 Hana SDK；`tools.mjs` 是单独的真实 SP 验收入口，不包含在下方命令中。
- `scripts/package-release.py`：从 manifest 读取版本，生成安装包、市场条目、独立 SP 扩展包和 SHA256 清单。

## 测试

需要 Node.js 24。先构建 SP 扩展（扩展测试会检查生成的 ZIP），再在仓库根目录运行测试：

```bash
node sp-tasks/scripts/bundle-companion.mjs
```

```bash
node --test --test-concurrency=4 --test-timeout=60000 $(find tests/sp-tasks -maxdepth 1 -name '*.mjs' ! -name 'tools.mjs' | sort)
```

PowerShell 使用以下命令选择同一组隔离测试：

```powershell
$testFiles = @(Get-ChildItem -LiteralPath tests/sp-tasks -Filter '*.mjs' -File |
  Where-Object { $_.Name -ne 'tools.mjs' } | ForEach-Object FullName)
node --test --test-concurrency=4 --test-timeout=60000 @testFiles
```

`tools.mjs` 需要真实运行的 SP，默认不包含。构建出的 `sp-hana-bridge/dist/hana-sp-bridge.zip` 与 `sp-tasks/assets/companion/` 中随应用分发的副本逐字节相同。缺少可选的 SP 19.3.1 源码 fixture 时，相关上游补丁重放测试会明确跳过。

打包前先运行上述扩展构建命令，再执行：

```bash
python scripts/package-release.py
```

产物位于 `dist-release/`。ZIP 使用 `/` 分隔符并固定时间戳，可重复生成。不要使用 PowerShell 5.1 的 `Compress-Archive`：其反斜杠条目会被 Hana 的严格安装校验拒绝。

## 许可

MIT，见 [LICENSE](LICENSE)。`sp-tasks/sdk/` 来自 OpenHanako 项目，适用其自身许可。本项目不是 Super Productivity 或 Hana 的官方出品。
