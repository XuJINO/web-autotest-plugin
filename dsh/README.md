# 在 DeepSeek Harness（dsh）里接入

本目录给出 dsh 侧的接入方式：技能通过 `skill-filesystem` 的 `customSkillDirs` 加载，MCP 通过 stdio 传输接入。

## 1. 前置

- Node.js 22.13+（本插件用到内置 `fetch` 与全局 `WebSocket`）
- dsh 已安装：`npm install -g @deepseek-ai/dsh@latest`

先构建本插件：

```powershell
cd dsh-triptest-plugin
npm install
npm run build
```

构建产物在 `build/index.js`，MCP 入口就是它。

## 2. 接入技能

dsh 通过 `skill-filesystem` 插件的 `customSkillDirs` 加载技能目录。把本仓库的 `skills` 目录加进去即可：

```yaml
# cordis.patch.yml 片段
skill-filesystem:
  customSkillDirs:
    - D:/path/to/dsh-triptest-plugin/skills
  scanDefaultDirs: false
```

加载后会话里应能看到 `triptest-web-case` 这个技能。

> 不要把技能目录软链到工作区的 `.dsh/skills` 或 `.agents/skills`：dsh 取消选择技能后会残留，官方推荐用 `customSkillDirs` 直接指定真实目录。

## 3. 接入 MCP

```yaml
# cordis.patch.yml 片段
mcp-servers:
  dsh-triptest:
    transport: stdio
    command: node
    args:
      - D:/path/to/dsh-triptest-plugin/build/index.js
    env:
      # 可选：不配也能用，默认读随包 fixtures/operator-config.json
      TRIPTEST_GATEWAY_BASE_URL: ''
      TRIPTEST_GATEWAY_TOKEN: ''
      # 执行用例时的浏览器调试端点（不执行用例可以不配）
      TRIPTEST_CDP_ENDPOINT: 'http://127.0.0.1:9222'
```

接入后应能发现 6 个工具：

| 工具 | 用途 |
|---|---|
| `get_web_yaml_contract` | 取 Web/H5 契约：步骤关键字、启动参数、模板 |
| `validate_web_yaml` | 三层校验，返回 errors / warnings |
| `emit_web_yaml` | 由步骤生成用例 YAML |
| `list_web_step_keywords` | 列出该端可用步骤关键字 |
| `check_browser_endpoint` | 检查 dsh 内置浏览器端点是否可用 |
| `run_web_case` | 在 dsh 内置浏览器中执行用例并逐步截图 |

## 4. 环境变量一览

| 变量 | 必填 | 说明 |
|---|---|---|
| `TRIPTEST_CDP_ENDPOINT` | 执行用例时必填 | 浏览器调试端点，`http://host:port` 或 `ws://...` |
| `TRIPTEST_GATEWAY_BASE_URL` | 否 | 内网网关地址；不配则用随包快照 |
| `TRIPTEST_GATEWAY_TOKEN` | 否 | 网关 Bearer token |
| `TRIPTEST_OPERATOR_CONFIG_FILE` | 否 | 直接指定一份 operator/config 返回体 |
| `TRIPTEST_OPERATOR_CONFIG_SOURCE` | 否 | 设为 `live` 时强制走网关而不是随包快照 |
| `TRIP_TEST_START_CONFIG_FILE` | 否 | 与上游同名的 fixture 变量，优先级最高 |

**没有配置网关时不会报错**：默认用随包的 `fixtures/operator-config.json`（44 个启动参数、20 个 Web 步骤关键字），校验与生成功能完整可用。只有执行用例需要 `TRIPTEST_CDP_ENDPOINT`。

## 5. 已验证

- 6 个 MCP 工具均能被客户端发现
- `list_web_step_keywords` 返回 20 个 Web 关键字，`source=fixture`
- `emit_web_yaml` 生成的 YAML 不含 `owner`，含 `aiModelName`
- `validate_web_yaml` 对生成的 YAML 返回 `valid: true`，无 errors / warnings
- H5 契约返回 16 个启动参数、20 个关键字
