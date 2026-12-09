---
name: triptest-web-case
display-name: Web/H5 用例（离线版）
description: 在 DeepSeek Harness 里创建、校验并执行 Web/H5 UI 自动化测试用例。用自然语言描述测试场景，生成符合平台 YAML 契约的候选用例，三层校验通过后交给 dsh 内置浏览器逐步执行并逐步截图。适用于「建一条 Web 用例」「这个用例能不能存」「在浏览器里跑一遍这个用例」这类请求。不依赖任何内网接口，也不需要登录。
license: MIT
---

# Web/H5 用例（离线版）

围绕 Web/H5 用例的一条完整链路：**说需求 → 生成 YAML → 校验 → 在 dsh 内置浏览器执行 → 看截图**。全程不需要内网、不需要登录、不需要填工号。

## 1. 这个技能能做什么

| 你会说 | 会发生的动作 |
|---|---|
| 「建一条 Web 用例，打开首页后校验搜索结果至少一条」 | 生成候选 YAML → 校验 → 展示给你确认 |
| 「这个用例能不能存进平台」 | 调 `validate_web_yaml`，返回 errors 与 warnings |
| 「这条用例有哪些步骤关键字能用」 | 调 `list_web_step_keywords` |
| 「在浏览器里跑一遍这个用例」 | 调 `run_web_case`，交给 dsh 内置浏览器执行，逐步截图 |
| 「Web 用例的 YAML 长什么样」 | 调 `get_web_yaml_contract` 拿契约与模板 |

**只处理 Web 和 H5。** Android / iOS / HarmonyOS 不在本插件范围内，调用时会明确拒绝，不会假装支持。

## 2. 标准流程

处理「建一条用例」时按这个顺序走，不要跳步：

1. **确认三件事**：入口 URL、要验证的目标平台（Web 还是 H5）、要校验什么结果。缺哪个就问哪个，不要自己编 URL。
2. **取契约**：调 `get_web_yaml_contract`，拿到该端可用的步骤关键字（`stepKeywords`）和可写启动参数（`startupParams`）。**只能从这里面选关键字**，不要凭印象写 `aiType`、`aiUpload` 这类不存在的名字。
3. **生成**：调 `emit_web_yaml`，把步骤按关键字组织好。
4. **校验**：调 `validate_web_yaml`。`errors` 非空就修，修完再校验，**不要带着 errors 交给用户说"已生成"**。
5. **展示**：把 YAML 和校验结果贴给用户，问是否保存 / 是否要执行。

用户要求执行时才进入第 6 步：

6. **执行**：调 `run_web_case`，返回每步状态、实际值与截图路径。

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

`run_web_case` 走标准 CDP，连接 dsh 内置浏览器。执行前先调 `check_browser_endpoint` 确认端点可用：

- 返回 `ok: true`：可以直接执行。
- 返回 `ok: false` 且 `code: cdp_endpoint_missing`：说明没配置端点。让用户设置 `TRIPTEST_CDP_ENDPOINT`（例如 `http://127.0.0.1:9222`），**不要自己去猜端口或启动浏览器**。

执行器当前支持的步骤：`navigate` / `click` / `aiTap` / `aiInput` / `aiAssert` / `aiExecuteScript` / `aiScroll` / `aiQuery` / `sleep`。遇到其它关键字会明确报「离线执行暂不支持」，而不是静默跳过。

## 6. 边界：什么不做

这个技能**不做**以下事情，被问到要直说不行：

- 不写任何平台数据（不建项目、不存用例、不建任务、不触发巡检）——那些都要内网接口。
- 不查项目列表、应用包、云设备。
- 不处理 Android / iOS / HarmonyOS 用例。
- 不代替用户填真实账号密码、Cookie。

## 7. 常见报错

| 报错 | 含义与处理 |
|---|---|
| `STEP_PARAM_UNSUPPORTED` | 用了该关键字不支持的参数名，多半是把 `selector` 写成参数。改 `xpath`。 |
| `WEB_ACTION_UNSUPPORTED` | 步骤关键字不在该端可用列表内。先调 `list_web_step_keywords` 看可用值。 |
| `WEB_URL_REQUIRED` | 缺 `tripStarter.config_jump_url` 或不是合法 http(s) 地址。 |
| `WEB_NATIVE_FIELD_FORBIDDEN` | Web/H5 用例里出现了 `package_name` / `meta.packageNames`，删掉。 |
| `cdp_endpoint_missing` | 没配置浏览器端点，见第 5 节。 |
| `element_not_found` | 执行期找不到元素，检查 `xpath` 是否与真实页面一致。 |
