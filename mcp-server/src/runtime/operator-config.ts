import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  loadOperatorConfig,
  startConfigResult,
  START_CONFIG_FIXTURE_ENV,
  type OperatorConfigLoadResult,
  type StartConfigLoadResult,
} from '../lib/start_config.js';
import { stepOptionsResult, type StepOptionsSchema } from '../lib/step_options.js';

/**
 * 内网网关配置。离线版不写死任何内网地址：
 * 全部由环境变量给出，未配置时返回明确错误，绝不静默失败或假装成功。
 */
export type GatewayConfig = {
  /** 例如 https://your-gateway.example.com/api */
  baseUrl: string;
  /** 网关要求的 Bearer token；不要求鉴权的网关可留空 */
  token: string;
};

export const GATEWAY_BASE_URL_ENV = 'TRIPTEST_GATEWAY_BASE_URL';
export const GATEWAY_TOKEN_ENV = 'TRIPTEST_GATEWAY_TOKEN';
/** 步骤关键字 / 启动参数接口的路径（相对 baseUrl） */
export const OPERATOR_CONFIG_PATH = '/platform/openapi/midscenejs/operator/config';

export function readGatewayConfig(env: NodeJS.ProcessEnv = process.env): GatewayConfig | null {
  const baseUrl = String(env[GATEWAY_BASE_URL_ENV] ?? '').trim();
  if (!baseUrl) return null;
  return { baseUrl: baseUrl.replace(/\/+$/, ''), token: String(env[GATEWAY_TOKEN_ENV] ?? '').trim() };
}

/** 随包分发的接口快照，保证没有网关时也能完整跑校验。 */
export function defaultFixturePath(): string {
  // 编译产物在 build/runtime/，源码在 mcp-server/src/runtime/，
  // 两种位置的上两级都是仓库根，再进 mcp-server/fixtures。
  const here = dirname(fileURLToPath(import.meta.url));
  const candidates = [
    join(here, '..', '..', 'mcp-server', 'fixtures', 'operator-config.json'),
    join(here, '..', '..', 'fixtures', 'operator-config.json'),
  ];
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0];
}

export type OperatorConfigSource = 'fixture' | 'live' | 'none';

export type OperatorConfigBundle = {
  startConfig: StartConfigLoadResult;
  stepOptions: { ok: true; schema: StepOptionsSchema } | { ok: false; reason: string };
  source: OperatorConfigSource;
};

function fetchFromGateway(config: GatewayConfig): () => Promise<unknown> {
  return async () => {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (config.token) headers.Authorization = `Bearer ${config.token}`;
    const response = await fetch(`${config.baseUrl}${OPERATOR_CONFIG_PATH}`, { headers });
    if (!response.ok) throw new Error(`HTTP ${response.status} ${response.statusText}`);
    return response.json();
  };
}

/**
 * 取 operator/config（启动参数 + 步骤关键字）。
 *
 * 优先级：
 *   1. TRIP_TEST_START_CONFIG_FILE 指定文件（调试 / 已有快照）
 *   2. TRIPTEST_OPERATOR_CONFIG_FILE 指定文件
 *   3. 随包 fixtures/operator-config.json（默认，离线可用）
 *   4. TRIPTEST_GATEWAY_BASE_URL 指向的内网网关（显式配置才走）
 *
 * 想让网关覆盖随包快照时，设 TRIPTEST_OPERATOR_CONFIG_SOURCE=live。
 */
export async function loadOperatorConfigForTools(env: NodeJS.ProcessEnv = process.env): Promise<OperatorConfigBundle> {
  const explicitFixture = env[START_CONFIG_FIXTURE_ENV] || env.TRIPTEST_OPERATOR_CONFIG_FILE;
  const preferLive = env.TRIPTEST_OPERATOR_CONFIG_SOURCE === 'live';
  const gateway = readGatewayConfig(env);

  const useFixtureFile = (path: string): OperatorConfigBundle => {
    const body = JSON.parse(readFileSync(resolve(path.replace(/^\/([A-Za-z]:[\\/])/, '$1')), 'utf8'));
    return bundleFrom({ ok: true, body, source: 'fixture' }, 'fixture');
  };

  if (explicitFixture) {
    try {
      return useFixtureFile(explicitFixture);
    } catch (error) {
      const reason = `读取操作符配置失败：${explicitFixture}（${error instanceof Error ? error.message : String(error)}）`;
      return noneBundle(reason);
    }
  }

  if (preferLive) {
    if (!gateway) return noneBundle(missingGatewayReason());
    return bundleFrom(await loadOperatorConfig(fetchFromGateway(gateway)), 'live');
  }

  const bundled = defaultFixturePath();
  if (existsSync(bundled)) return useFixtureFile(bundled);

  if (gateway) return bundleFrom(await loadOperatorConfig(fetchFromGateway(gateway)), 'live');

  return noneBundle(missingGatewayReason());
}

export function missingGatewayReason(): string {
  return `未找到随包接口快照，且未配置内网网关。请设置 ${GATEWAY_BASE_URL_ENV}（可选 ${GATEWAY_TOKEN_ENV}），或用 TRIPTEST_OPERATOR_CONFIG_FILE 指向一份 operator/config 返回体。`;
}

function bundleFrom(loaded: OperatorConfigLoadResult, source: OperatorConfigSource): OperatorConfigBundle {
  return {
    startConfig: startConfigResult(loaded),
    stepOptions: stepOptionsResult(loaded) as OperatorConfigBundle['stepOptions'],
    source,
  };
}

function noneBundle(reason: string): OperatorConfigBundle {
  return {
    startConfig: { ok: false, reason },
    stepOptions: { ok: false, reason },
    source: 'none',
  };
}
