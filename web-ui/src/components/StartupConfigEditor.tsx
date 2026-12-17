import { Alert, Button, Form, Input, InputNumber, Select, Space } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import type { BasicDraft } from '../lib/case-yaml.js';

export type StartupDraft = {
  cookie: string;
  headers: { key: string; value: string }[];
  userAgent: string;
  viewportWidth: number | null;
  viewportHeight: number | null;
  location: string;
};

function unwrap(value: unknown): unknown {
  if (typeof value !== 'string') return value;
  const text = value.trim();
  if (!text.startsWith('{') && !text.startsWith('[')) return value;
  try { return JSON.parse(text) as unknown; } catch { return value; }
}

export function startupOf(caseData: { starter: Record<string, unknown> }): StartupDraft {
  const starter = caseData.starter;
  const rawHeaders = unwrap(starter.headers ?? starter.starter_headers ?? starter.param_25);
  const wrappedHeaders = rawHeaders && typeof rawHeaders === 'object' && !Array.isArray(rawHeaders) ? rawHeaders as Record<string, unknown> : null;
  const headers = wrappedHeaders?.headers && typeof wrappedHeaders.headers === 'object' && !Array.isArray(wrappedHeaders.headers) ? wrappedHeaders.headers : rawHeaders;
  const rawCookie = unwrap(starter.cookie ?? starter.cookies ?? starter.param_37);
  const cookie = rawCookie && typeof rawCookie === 'object' && !Array.isArray(rawCookie) && Object.hasOwn(rawCookie, 'cookie') ? String((rawCookie as Record<string, unknown>).cookie ?? '') : String(rawCookie ?? '');
  return {
    cookie,
    headers: headers && typeof headers === 'object' && !Array.isArray(headers)
      ? Object.entries(headers as Record<string, unknown>).map(([key, value]) => ({ key, value: String(value ?? '') }))
      : typeof headers === 'string' && headers.trim() ? [{ key: 'JSON', value: headers }] : [],
    userAgent: typeof starter.userAgent === 'string' ? starter.userAgent : '',
    viewportWidth: typeof starter.viewportWidth === 'number' ? starter.viewportWidth : starter.viewportWidth ? Number(starter.viewportWidth) : null,
    viewportHeight: typeof starter.viewportHeight === 'number' ? starter.viewportHeight : starter.viewportHeight ? Number(starter.viewportHeight) : null,
    location: String(starter.location ?? starter.param_38 ?? ''),
  };
}

export function StartupConfigEditor({ value, editable, onChange }: { value: StartupDraft; editable: boolean; onChange: (draft: StartupDraft) => void }) {
  const patch = (part: Partial<StartupDraft>) => onChange({ ...value, ...part });
  return <div className="startup-editor">
    <Alert type="info" showIcon message="配置会在首次打开入口页面前应用。Cookie 仅按入口域及显式匹配的 domain 生效；本地 YAML 中的敏感值请按测试数据管理。" />
    <Form layout="vertical" disabled={!editable}>
      <Form.Item label="Cookie" extra="支持 name=value; name2=value2，或 JSON 对象/数组。对象数组可设置 domain、path、secure、httpOnly、sameSite。">
        <Input.TextArea aria-label="Cookie 启动配置" autoSize={{ minRows: 2, maxRows: 8 }} value={value.cookie} onChange={(event) => patch({ cookie: event.target.value })} placeholder="session=local-test; theme=light" />
      </Form.Item>
      <Form.Item label="自定义请求头" extra="键值对会写入 param_25.headers；Cookie、Host、Origin 等受控请求头请使用对应配置，不要在此覆盖。">
        <Space direction="vertical" className="full-width">
          {value.headers.map((header, index) => <Space.Compact className="full-width" key={index}>
            <Input aria-label={`请求头 ${index + 1} 名称`} value={header.key} placeholder="X-Test-Tag" onChange={(event) => patch({ headers: value.headers.map((item, i) => i === index ? { ...item, key: event.target.value } : item) })} />
            <Input aria-label={`请求头 ${index + 1} 值`} value={header.value} placeholder="smoke" onChange={(event) => patch({ headers: value.headers.map((item, i) => i === index ? { ...item, value: event.target.value } : item) })} />
            <Button aria-label={`删除请求头 ${index + 1}`} icon={<DeleteOutlined />} onClick={() => patch({ headers: value.headers.filter((_, i) => i !== index) })} />
          </Space.Compact>)}
          <Button icon={<PlusOutlined />} onClick={() => patch({ headers: [...value.headers, { key: '', value: '' }] })}>添加请求头</Button>
        </Space>
      </Form.Item>
      <Form.Item label="User-Agent" extra="留空则使用浏览器默认值。"><Input value={value.userAgent} onChange={(event) => patch({ userAgent: event.target.value })} placeholder="自定义测试 UA" /></Form.Item>
      <Space size={16} wrap>
        <Form.Item label="视口宽度"><InputNumber min={320} max={3840} precision={0} value={value.viewportWidth} onChange={(next) => patch({ viewportWidth: next })} placeholder="默认" /></Form.Item>
        <Form.Item label="视口高度"><InputNumber min={320} max={2160} precision={0} value={value.viewportHeight} onChange={(next) => patch({ viewportHeight: next })} placeholder="默认" /></Form.Item>
        <Form.Item label="模拟地理位置"><Select allowClear value={value.location || undefined} onChange={(next) => patch({ location: next ?? '' })} options={['SHANGHAI', 'BEIJING', 'GUANGZHOU', 'SHENZHEN', 'CHENGDU'].map((item) => ({ value: item, label: item }))} placeholder="不模拟" /></Form.Item>
      </Space>
    </Form>
  </div>;
}
