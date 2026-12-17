---
name: web-case
display-name: Web/H5 用例
description: 在 DeepSeek Harness 里创建、校验并执行 Web/H5 UI 自动化用例：生成符合平台 YAML 契约的用例，三层校验通过后交由 CDP 浏览器逐步执行并截图。默认离线，不需要网关和登录。仅支持 Web 与 H5；执行前需配置 WEBUI_CDP_ENDPOINT。
license: MIT
---

# Web/H5 用例

围绕 Web/H5 用例的一条完整链路：**说需求 → 生成 YAML → 校验 → 在浏览器里执行 → 看截图**。默认离线，不需要网关和登录。

## 0. 工具名

本技能调用的都是 MCP 工具。下表左边是本文档的写法，右边是 dsh 工具列表里的真名：

| 文档里的裸名 | dsh 里的真实工具名 |
|---|---|
| `get_web_yaml_contract` | `mcp__web-autotest__get_web_yaml_contract` |
| `validate_web_yaml` | `mcp__web-autotest__validate_web_yaml` |
| `emit_web_yaml` | `mcp__web-autotest__emit_web_yaml` |
| `list_web_step_keywords` | `mcp__web-autotest__list_web_step_keywords` |
| `check_browser_endpoint` | `mcp__web-autotest__check_browser_endpoint` |
| `run_web_case` | `mcp__web-autotest__run_web_case` |

前缀取自 `cordis.patch.yml` 里的 `serverName`，改了 `serverName` 前缀也会变。
**按右列的真实名字调用。** 如果按前缀找不到，就在工具列表里按 `__<裸名>` 后缀搜，不要直接用裸名调用。

## 1. 这个技能能做什么

| 你会说 | 会发生的动作 |
|---|---|
| 「建一条 Web 用例，打开首页后校验搜索结果至少一条」 | 生成候选 YAML → 校验 → 展示给你确认 |
| 「这个用例能不能通过校验」 | 调 `validate_web_yaml`，返回 errors 与 warnings |
| 「这条用例有哪些步骤关键字能用」 | 调 `list_web_step_keywords` |
| 「在浏览器里跑一遍这个用例」 | 调 `run_web_case`，在 CDP 浏览器里执行，逐步截图 |
| 「Web 用例的 YAML 长什么样」 | 调 `get_web_yaml_contract` 拿契约与模板 |

**只处理 Web 和 H5。** Android / iOS / HarmonyOS 不在本插件范围内，调用时会明确拒绝，不会假装支持。

## 2. 标准流程

处理「建一条用例」时按这个顺序走，不要跳步：

1. **确认三件事**：入口 URL、目标平台（Web 还是 H5）、要验证什么结果。缺哪个就问哪个，不要自己编 URL。
2. **取契约**：调 `get_web_yaml_contract`，拿到该端可用的步骤关键字（`stepKeywords`）和可写启动参数（`startupParams`）。**只能从这里面选关键字**，不要凭印象写 `aiType`、`aiUpload` 这类不存在的名字。
3. **生成**：调 `emit_web_yaml`，把步骤按关键字组织好。
4. **校验**：调 `validate_web_yaml`。`errors` 非空就修，修完再校验，**不要带着 errors 交给用户说"已生成"**。
5. **展示与保存**：把 YAML 和校验结果贴给用户，确认后写入 `WEBUI_CASES_ROOT`（默认仓库 `cases/`）下的 `.yaml` 文件；保留用户选择的子目录，不覆盖同名已有文件。工作台以同一个目录为根目录，刷新即可看到，不需要复制到 web-ui/.demo 或 artifacts。

用户要求执行时才进入第 6 步：

6. **执行**：调 `run_web_case`，默认打开可见浏览器窗口并返回每步状态与实际值。未指定 `artifactDir` 时默认写入共享 `WEBUI_CASES_ROOT/artifacts/<用例名>-<标识>/`；指定自定义目录时原样使用，并把真实 `reportPath` 告诉用户。

## 3. 步骤与参数怎么写

平台的关键字参数名是固定的，常用三个：

| 关键字 | 主值 | 可用参数 |
|---|---|---|
| `aiInput` | 要输入的文本 | `xpath` / `locate` / `blur` / `deepLocate` |
| `aiTap` | 动作描述 | `xpath` / `allowFailed` / `deepLocate` |
| `aiAssert` | 断言条件 | `xpath` / `action` / `errorMessage` |

两个容易写错的点：

- **没有 `selector` 参数**，定位用 `xpath` 或 `locate`。`emit_web_yaml` 会把 `selector` 自动翻译成 `xpath`，但调用 `validate_web_yaml` 直接校验手写 YAML 时不会翻译，会报 `STEP_PARAM_UNSUPPORTED`。
- **断言条件写在主值里**，不是单独的 `expected` 字段。例如 `aiAssert: 搜索结果列表至少一条`。

写错参数名会被校验拦下（`STEP_PARAM_UNSUPPORTED`），这是设计如此——不要绕过校验去执行。

## 4. 关于 meta 字段

生成的 YAML `meta` 是**数组**（与平台导出一致），只包含：

```yaml
meta:
  - name: 用例名称
  - platform: Web      # 或 H5
  - aiModelName: qwen3-vl-plus
```

**没有 `owner`。** 离线版没有「当前用户」概念，`owner` 既不生成也不校验。看到旧文档或旧用例里有 `owner`，不必补，忽略即可。

`aiModelName` 保留：它表示执行时用的视觉模型名。在 dsh 里实际由 dsh 的模型完成，字段本身仅用于保持 YAML 结构与平台一致。

## 5. 执行环境

执行用例**默认会打开一个可见的浏览器窗口**（本机 Chrome，找不到就用 Edge），用户能看着每一步在页面上发生；跑完自动关闭，临时 profile 一并清理。不需要事先配端点。

- 配了 `WEBUI_CDP_ENDPOINT`：直接复用那个浏览器（例如 dsh 的浏览器、或你自己开的 9222），不再新开窗口。
- 想无界面执行：调 `run_web_case` 时传 `showBrowser: false`，或给服务进程设 `WEBUI_BROWSER_HEADLESS=1`。
- 找不到浏览器：设 `WEBUI_BROWSER_EXECUTABLE` 指向 `chrome.exe` / `msedge.exe`。

执行前先调 `check_browser_endpoint` 确认走哪条路：

- `mode: auto-launch`：会新开可见窗口，返回找到的可执行文件路径。
- `mode: attached`：复用已配端点；`http://` 端点会探测连通性，`ws://` 端点只表示配了地址、没做探测。
- `ok: false` 且 `code: browser_not_found`：既没配端点也没找到本机浏览器。

执行期的六条限制：

1. **默认保留报告**：未传 `artifactDir` 时自动写共享 `WEBUI_CASES_ROOT/artifacts/`；显式传入自定义目录时写到该目录。报告路径必须原样返回，不能只声称“已输出”。2. **`navigate` 不能跨域**：只能停留在用例入口地址所在的 origin，跳到别的域名一律报「禁止访问白名单外地址」。`allowedOrigins` 只校验入口 origin，不能放行跨域跳转。
3. **首个失败步骤即停止**：后面的步骤不会继续执行，返回结果里只包含已执行的步骤。
4. **`aiScroll` / `aiQuery` 是简化实现**：`aiScroll` 固定向下滚 500px，忽略方向/距离参数；`aiQuery` 只返回 `document.body.innerText` 前 500 字，不做结构化查询。复杂场景请用 `aiExecuteScript`。
5. **`aiExecuteScript` 按表达式求值**：顶层不能写 `return`，多语句要包成 IIFE，例如
   `(() => { const n = document.querySelectorAll('.card').length; return n; })()`。
   脚本里 `throw` 会让该步失败——这是做**否定式断言**（例如「页面没有异常提示」）的推荐写法。
   单步命令超时 90 秒，脚本内部的轮询等待不要超过这个数。
6. **`aiAssert` 只有三种判定**：`min:N`（元素数量下限）、`text:xxx`（正文包含）、不给条件时判元素存在性。
   没有内置的否定式，要断言「不存在」请用第 5 条的 `aiExecuteScript`。

`aiWaitFor` 用来替代固定 `sleep`：默认超时 30s，每 200ms 轮询一次。
给了 `xpath`/`selector` 就等元素出现；主值以 `text:` 或 `min:` 开头就等该条件成立（此时忽略定位器）；
只给主值（普通文字）就等正文包含这段文字。超时会报 `page_wait_timeout`。

执行器当前支持的步骤：`navigate` / `click` / `aiTap` / `aiInput` / `aiAssert` / `aiWaitFor` / `aiExecuteScript` / `aiScroll` / `aiQuery` / `sleep`。遇到其它关键字会明确报「离线执行暂不支持」，而不是静默跳过。

## 6. 结果在哪看

执行完，用户最容易问的是「结果呢」「截图在哪」「刚才跑的那次」。

`run_web_case` 的返回值里有三个关键字段，**必须原样告诉用户**：

| 字段 | 含义 |
|---|---|
| `reportPath` | HTML 报告绝对路径，双击即可打开 |
| `reportUrl` | `file:///` 链接 |
| `caseFilePath` | 本次执行的用例 YAML 副本，想改一条重跑就打开它 |

`artifactDir` 里的产物：

```text
report-<时间戳>.html     执行报告：概览 + 逐步截图（点缩略图看大图）+ 预期/实际 + 用例 YAML
step-01.png ...          每步截图
<用例名>.yaml            本次执行的用例副本
```

报告是单文件自包含的，截图以 base64 内嵌，可以整个发给别人。

后续追问用这两个工具，不要让用户自己去翻目录：

- 「刚才那次结果呢」→ `show_last_report`
- 「这个目录里跑过哪些」→ `list_run_artifacts`

**不要说「结果已输出」就结束** —— 一定要给出 `reportPath`，否则用户关掉对话就找不回来了。

## 7. 边界：什么不做

这个技能**不做**以下事情，被问到要直说不行：

- 不写任何平台数据（不建项目、不存用例、不建任务、不触发巡检）——那些都要内网接口。生成的 YAML 只能保存到本地。
- 不查项目列表、应用包、云设备。
- 不处理 Android / iOS / HarmonyOS 用例。
- 不代替用户填真实账号密码、Cookie。

## 8. 常见报错

| 报错 | 含义与处理 |
|---|---|
| `STEP_PARAM_UNSUPPORTED` | 用了该关键字不支持的参数名，多半是把 `selector` 写成参数。改 `xpath`。 |
| `WEB_ACTION_UNSUPPORTED` | 步骤关键字不在该端可用列表内。先调 `list_web_step_keywords` 看可用值。 |
| `WEB_URL_REQUIRED` | 缺 `webStarter.entry_url` 或不是合法 http(s) 地址。 |
| `WEB_NATIVE_FIELD_FORBIDDEN` | Web/H5 用例里出现了 `package_name` / `meta.packageNames`，删掉。 |
| `cdp_endpoint_missing` | 没配置浏览器端点，见第 5 节。 |
| `禁止访问白名单外地址` | `navigate` 跳到了入口 origin 之外，见第 5 节第 2 条。 |
| `page_wait_timeout` | `aiWaitFor` 在超时内没等到条件成立，调大 `timeout` 或先排查条件本身。 |
| `element_not_found` | 执行期找不到元素，检查 `xpath` 是否与真实页面一致。 |
