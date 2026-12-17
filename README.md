# dsh-web-case-plugin

面向 Web/H5 UI 自动化用例的 DeepSeek Harness（dsh）插件，包含一个技能和一个 MCP 服务。

**不依赖任何内网接口，不需要登录，不需要填工号。** 开箱即可生成、校验 Web/H5 用例 YAML，并交给 dsh 内置浏览器执行。

## 能做什么

| 能力 | 是否需要外网 | 说明 |
|---|---|---|
| 查询 YAML 契约（步骤关键字、启动参数） | 否 | 读随包结构快照 |
| 生成 Web/H5 用例 YAML | 否 | 纯本地 |
| 三层校验（语法 / 结构 / 步骤参数） | 否 | 纯本地 |
| 在 dsh 内置浏览器执行用例 | 否 | 标准 CDP |
| 写平台数据（建项目 / 存用例 / 建任务） | **不支持** | 需外部平台接口，本插件不做 |

只处理 **Web 和 H5**。Android / iOS / HarmonyOS 不在范围内，会被明确拒绝，不假装支持。

## 快速开始

```powershell
npm install
npm run build
npm test
```

本仓库本身就是 dsh bundle（`package.json` 的 `dsh.bundle.patch` 指向 `cordis.patch.yml`），
构建完直接安装这个目录即可：

```text
plugin_manager action=install_bundle target=D:\github\web-autotest-plugin
```

## 本地用例工作台

除 MCP 外还带一个本地前端：按目录浏览用例、查看与编辑完整步骤、保存 YAML、运行当前任务并回看执行报告与截图。

```powershell
npm run ui:install    # 首次
npm run ui:start      # 构建并启动，打开 http://127.0.0.1:5320
```

指向自己的用例目录：

```powershell
npm run ui:build
node build/server/case-server.js --root="D:\my-cases"
```

默认工作台与 MCP 共用仓库 `cases/` 根目录，递归发现任意子目录的用例；修改 `WEBUI_CASES_ROOT` 可切换共享目录。详见 [web-ui/README.md](web-ui/README.md)。界面只保留用例相关部分（列表 / 详情 / 步骤编辑 / 报告），
不含设备面板、Agent 对话、项目管理等内容。

或在 dsh 界面里 **Plugins** > **Add plugin** 选本目录。安装后得到技能 `web-case`
和 6 个 `mcp__web-autotest__*` 工具。细节、手工接法和环境变量见 [dsh/README.md](dsh/README.md)。

## MCP 工具

下表是工具的裸名。接进 dsh 后实际名字带服务前缀，例如
`mcp__web-autotest__validate_web_yaml`。

| 工具 | 用途 |
|---|---|
| `get_web_yaml_contract` | 取 Web/H5 契约：可用步骤关键字、可写启动参数、模板 |
| `validate_web_yaml` | 三层校验，返回 errors / warnings |
| `emit_web_yaml` | 由步骤生成用例 YAML |
| `list_web_step_keywords` | 列出该端可用步骤关键字 |
| `check_browser_endpoint` | 检查浏览器调试端点 |
| `run_web_case` | 执行用例、逐步截图，并生成可双击打开的 HTML 报告 |
| `list_run_artifacts` | 列出某目录下历次生成的报告、用例与截图 |
| `show_last_report` | 找回最近一次报告并给出打开链接 |

## 执行报告

`run_web_case` 传入 `artifactDir` 时会往该目录写执行产物；不传则默认写入 `WEBUI_CASES_ROOT/artifacts/<用例名>-<标识>/<运行 ID>/`，默认根目录为仓库 `cases/`。工作台以 `npm run ui:start` 启动时读取同一目录，可递归发现子目录用例并回看报告。

用例首次生成或保存时获得稳定 `meta.caseId`。报告旁的 `run.json` 记录用例 ID、原文件路径、执行状态和步骤统计，使报告页与用例详情可以相互跳转，改名或编辑步骤也不会丢失历史关联。

```
<artifactDir>/
  report-2026-12-10T08-47-55-900Z.html   执行报告（单文件，截图已内嵌）
  step-01.png  step-02.png  ...           每步截图
  用例名.yaml                              本次执行的用例副本
  run.json                                 用例绑定与本次执行结果清单
```

报告是**自包含单文件**（不引用任何 CDN / 外链，截图以 base64 内嵌），直接双击或用浏览器打开即可：

- 顶部：用例名、平台、入口地址、起止时间、浏览器模式
- 概览：步骤数、通过、失败、总耗时
- 逐步：状态徽标、动作描述、关键字与耗时、预期值与实际值，失败步骤额外显示错误摘要
- 每步截图缩略图，点击看原始大图
- 底部可展开「本次执行的用例 YAML」，回看这次到底跑了什么；Cookie 与认证请求头会脱敏，原始执行副本仅供本地复现

为什么要落盘：MCP 调用结束后进程就退出了，聊天里只剩文本。报告是之后回看截图和断言的唯一入口。

> 说明：Midscene 官方的 HTML 报告同样是**逐步截图列表**，不含视频。本插件的报告对齐了它的信息结构（概览 + 逐步截图 + 可点开大图），但没有视频能力。若你需要「执行过程录像」，需要在 CDP 侧逐帧抓图再合成，这不在当前实现范围内——需要的话告诉我。

## 设计取舍

| 项目 | 做法 | 原因 |
|---|---|---|
| `meta.owner` | **不生成、不校验** | 本地执行没有「当前用户」概念 |
| `meta.aiModelName` | 保留为建议字段 | 有实际语义，且保持 YAML 结构完整 |
| MCP 框架 | 官方 `@modelcontextprotocol/sdk` | 只依赖公共包，无私有依赖 |
| 接口数据 | 随包结构快照 + 可选自建网关 | 无网关也能完整校验 |
| 网关地址 | 全部读环境变量 | 不绑定任何固定地址 |
| 平台范围 | 仅 Web/H5 | 按需求收窄 |
| 浏览器 | 标准 CDP | 对接 dsh 内置浏览器 |
| 接入方式 | 仓库即 bundle（`dsh.bundle.patch`） | 一条 `install_bundle` 装完技能 + MCP |

## 目录

```text
cordis.patch.yml  bundle patch：插入技能提供者 + MCP 服务两行
locale/           插件列表用的标题与描述（en / zh）
icon.svg          插件图标
mcp-server/
  src/lib/        纯本地逻辑（YAML 契约、校验、步骤、启动参数、结构评分）
  src/runtime/    运行时（配置加载、CDP 客户端、浏览器启动器、执行器、HTML 报告）
  src/tools/      MCP 工具注册
  fixtures/       operator/config 结构快照
skills/
  web-case/  技能说明
dsh/              接入配置与说明
tests/            单元测试 + 真实浏览器端到端测试 + 报告渲染测试
```

## 环境变量

全部可选，不配也能用（默认读随包快照）：

| 变量 | 说明 |
|---|---|
| `WEBUI_CASES_ROOT` | 可选：MCP 与工作台共享的用例根目录；默认仓库 `cases/`，接入配置搬家后需同步更新 |
| 用例启动配置 | `webStarter` 支持 Cookie（`param_37` / `cookie`）、请求头（`param_25` / `headers`）、`userAgent`、`viewportWidth`、`viewportHeight`、`location`；工作台提供对应编辑器 |
| `WEBUI_CDP_ENDPOINT` | 可选：复用已有浏览器（如 `http://127.0.0.1:9222`）；不配则执行用例时自动打开可见窗口 |
| `WEBUI_BROWSER_EXECUTABLE` | 可选：指定 Chrome/Edge 可执行文件，自动打开时用它 |
| `WEBUI_BROWSER_HEADLESS` | 可选：设为 `1` 时无界面执行（不弹窗口） |
| `WEBUI_GATEWAY_BASE_URL` | 自建网关地址（可选） |
| `WEBUI_GATEWAY_TOKEN` | 网关 Bearer token（可选） |
| `WEBUI_OPERATOR_CONFIG_FILE` | 指定一份 operator/config 返回体 |
| `WEBUI_OPERATOR_CONFIG_SOURCE` | 设为 `live` 强制走网关 |

注意：通过 dsh 的 `mcp-client` 接入时，子进程环境里名字匹配 `/KEY|PASSWORD|SECRET|TOKEN/i`
的变量会被清洗掉，`WEBUI_GATEWAY_TOKEN` 也在其中，必须写进 `cordis.patch.yml` 的 `env:`。

## 已知限制

- 执行用例**默认打开一个可见浏览器窗口**给用户看过程，跑完自动关闭并清理临时 profile；想无界面跑就传 `showBrowser: false` 或设 `WEBUI_BROWSER_HEADLESS=1`。
- 执行器支持 `navigate` / `click` / `aiTap` / `aiInput` / `aiAssert` / `aiWaitFor` / `aiExecuteScript` / `aiScroll` / `aiQuery` / `sleep`；其它关键字会明确报「离线执行暂不支持」，不会静默跳过。
- `aiAssert` 只有 `min:N`、`text:xxx` 和默认的元素存在性三种判定；否定式断言（如「没有异常提示」）要用 `aiExecuteScript` 里 `throw`。
- `aiExecuteScript` 按表达式求值，顶层 `return` 会报 `page_script_error`，多语句要包成 IIFE。
- `aiInput` / `aiTap` 依赖选择器或文本定位，不走视觉模型。纯视觉驱动的语义动作需自行接入模型，本插件未实现。
- 随包快照只保留结构与字段规则，业务取值已清空；需要真实取值时用 `WEBUI_OPERATOR_CONFIG_FILE` 指向自己的快照。
