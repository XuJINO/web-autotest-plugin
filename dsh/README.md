# 在 DeepSeek Harness（dsh）里接入

本仓库本身就是一个 dsh bundle：`package.json` 的 `dsh.bundle.patch` 指向根目录的
`cordis.patch.yml`。安装后它会注册**一个技能提供者**和**一个 MCP 服务**。

## 1. 前置：先构建

```powershell
npm install
npm run build
npm test
```

MCP 入口是构建产物 `build/index.js`，没有它就装不上（`failOnStartupError: true` 会直接报错）。

需要 Node.js 22.13+（用到内置 `fetch` 和全局 `WebSocket`）。

## 2. 安装

推荐用 `plugin_manager`（模型侧）或 **Plugins** > **Add plugin**（界面）安装本目录：

```text
target: D:\github\web-autotest-plugin
```

也可以让 dsh 里的 agent 执行：

```text
plugin_manager action=install_bundle target=D:\github\web-autotest-plugin
```

安装会把本仓库链接进当前 profile 的 `node_modules`，并把 bundle 加进 profile 的
`package.json`。**不要手写 profile 的 `package.json` 或 `cordis.patch.yml`**，
那两步由 `install_bundle` 完成。安装生效范围是整个 profile，重启后依然存在。

## 3. 安装后得到什么

| 来源 | 名字 | 说明 |
|---|---|---|
| `skill-web-autotest` 行 | 技能 `web-case` | 独立的 `skill-filesystem` 提供者，`providerName: web-autotest`，只扫本仓库的 `skills/` |
| `mcp-web-autotest` 行 | MCP 服务 `web-autotest` | stdio 启动 `build/index.js`，工具名带前缀 |

6 个工具的实际名字是 `mcp__web-autotest__<tool>`：

| 工具名 | 用途 |
|---|---|
| `mcp__web-autotest__get_web_yaml_contract` | 取 Web/H5 契约：步骤关键字、启动参数、模板 |
| `mcp__web-autotest__validate_web_yaml` | 三层校验，返回 errors / warnings |
| `mcp__web-autotest__emit_web_yaml` | 由步骤生成用例 YAML |
| `mcp__web-autotest__list_web_step_keywords` | 列出该端可用步骤关键字 |
| `mcp__web-autotest__check_browser_endpoint` | 检查浏览器调试端点是否可用 |
| `mcp__web-autotest__run_web_case` | 在 CDP 浏览器中执行用例并逐步截图 |

## 4. 环境变量

| 变量 | 必填 | 说明 |
|---|---|---|
| `WEBUI_CASES_ROOT` | 否 | MCP 与工作台共享的用例根目录，默认仓库 `cases/`；修改仓库位置时同步更新 `cordis.patch.yml` |
| `WEBUI_CDP_ENDPOINT` | 否 | 复用已有浏览器（`http://host:port` 或 `ws://...`）；不配则执行用例时自动打开可见窗口 |
| `WEBUI_BROWSER_EXECUTABLE` | 否 | 自动打开时用的 Chrome/Edge 可执行文件 |
| `WEBUI_BROWSER_HEADLESS` | 否 | 设为 `1` 时无界面执行 |
| `WEBUI_GATEWAY_BASE_URL` | 否 | 自建网关地址；不配则用随包快照 |
| `WEBUI_GATEWAY_TOKEN` | 否 | 网关 Bearer token |
| `WEBUI_OPERATOR_CONFIG_FILE` | 否 | 直接指定一份 operator/config 返回体（优先级最高） |
| `WEBUI_OPERATOR_CONFIG_SOURCE` | 否 | 设为 `live` 时强制走网关而不是随包快照 |

两个容易踩的点：

- **`mcp-client` 会清洗子进程环境**：名字匹配 `/KEY|PASSWORD|SECRET|TOKEN/i` 的变量
  （包括 `WEBUI_GATEWAY_TOKEN`）不会从父进程继承。要用 token 必须在
  `cordis.patch.yml` 的 `env:` 里显式写一行。
- 没有网关**不会报错**：默认读随包 `mcp-server/fixtures/operator-config.json`，
  校验与生成功能完整可用。
- **执行用例也不需要预先配端点**：没配 `WEBUI_CDP_ENDPOINT` 时，插件会自己拉起一个
  可见的 Chrome/Edge 窗口，用户在屏幕上能看着用例一步步跑，跑完自动关闭并清理临时 profile。

要改用你自己已有的浏览器，取消 `cordis.patch.yml` 里 `env:` 的注释并填上地址，然后重装
（`install_bundle` 会重新读取 patch）。

## 5. 不用 bundle 的手工接法

如果只想改 profile、不想安装 bundle，可以手工往
`%USERPROFILE%\.dsh\profiles\<profile>\cordis.patch.yml` 追加下面两段。
注意当前 dsh 的 profile patch 是**顶层 YAML 数组**，不是以插件名为键的映射，
也没有 `mcp-servers:` 这种顶层键：

```yaml
- insert:
    - id: skill-web-autotest
      name: '@deepseek-ai/dsh-skill-filesystem'
      config:
        providerName: web-autotest
        includeDefaultRoots: false
        customSkillDirs:
          - D:/github/web-autotest-plugin/skills

    - id: mcp-web-autotest
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: web-autotest
        transport: stdio
        command: node
        args:
          - D:/github/web-autotest-plugin/build/index.js
        failOnStartupError: true
```

技能目录**不要**软链到工作区的 `.dsh/skills` 或 `.agents/skills`：dsh 取消选择技能后会残留。

## 6. 已验证

以下数字来自在本机 dsh 上的一次实测，不是估计：

- `npm test` 11/11 通过：10 个单元测试 + 1 个真实 Chrome 端到端（3 步动作、3 张截图）
- MCP stdio 握手后 `tools/list` 返回 6 个工具，逐个调用 12/12 检查通过
- `list_web_step_keywords`：Web 与 H5 各 20 个关键字，`source=fixture`
- `get_web_yaml_contract`：`web-v1` / `h5-v1`，各 17 个可写启动参数（含入口地址）
- `emit_web_yaml` 生成的 YAML 不含 `owner`，含 `aiModelName`；`validate_web_yaml` 返回
  `valid: true`，无 errors / warnings
- 缺 `entry_url` 的用例被 `WEB_URL_REQUIRED` 拦下；Android 等非 Web 平台被拒绝
- 没有配置端点时，`run_web_case` 明确返回 `cdp_endpoint_missing`，不会假成功
