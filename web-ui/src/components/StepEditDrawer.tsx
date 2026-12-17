import { useEffect, useState } from 'react';
import { Alert, Button, Drawer, Form, Input, Select, Space } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import type { StepDraft } from '../lib/case-yaml';

const COMMON_KEYWORDS = ['aiTap', 'aiInput', 'aiAssert', 'aiWaitFor', 'aiScroll', 'aiQuery', 'aiExecuteScript', 'navigate', 'click', 'input', 'sleep'];
type Pair = { key: string; value: string; structured: boolean };
type Props = { open: boolean; taskIndex: number; index: number | null; draft: StepDraft | null; onCancel: () => void; onSubmit: (taskIndex: number, index: number | null, draft: StepDraft) => void };

export function StepEditDrawer({ open, taskIndex, index, draft, onCancel, onSubmit }: Props) {
  const [keyword, setKeyword] = useState('aiTap');
  const [value, setValue] = useState('');
  const [pairs, setPairs] = useState<Pair[]>([]);
  const [error, setError] = useState('');
  const isAssert = /assert/i.test(keyword);

  useEffect(() => {
    if (!open) return;
    setError('');
    setKeyword(draft?.keyword ?? 'aiTap');
    setValue(draft?.value ?? '');
    setPairs(draft ? Object.entries(draft.params).map(([key, val]) => ({ key, value: typeof val === 'object' && val !== null ? JSON.stringify(val, null, 2) : String(val ?? ''), structured: typeof val === 'object' && val !== null })) : [{ key: 'xpath', value: '', structured: false }]);
  }, [open, taskIndex, index, draft]);

  const submit = () => {
    const trimmed = keyword.trim();
    if (!trimmed) return setError('步骤类型不能为空');
    if (isAssert && !value.trim()) return setError('断言条件不能为空');
    const params: Record<string, unknown> = {};
    const keys = new Set<string>();
    for (const pair of pairs) {
      const key = pair.key.trim();
      if (!key) continue;
      if (keys.has(key)) return setError(`参数 ${key} 重复，请合并后重试`);
      keys.add(key);
      if (pair.structured) {
        try {
          const parsed = JSON.parse(pair.value) as unknown;
          if (parsed === null || typeof parsed !== 'object') return setError(`参数 ${key} 必须是 JSON 对象或数组`);
          params[key] = parsed;
        } catch {
          return setError(`参数 ${key} 不是有效的 JSON`);
        }
      } else params[key] = pair.value;
    }
    onSubmit(taskIndex, index, { index: draft?.index ?? 0, keyword: trimmed, value, params, kind: isAssert ? 'assert' : 'action', parentIndex: draft?.parentIndex ?? null, raw: draft?.raw, location: draft?.location });
  };

  return (
    <Drawer title={index === null ? '添加步骤' : `编辑第 ${index + 1} 步`} open={open} width={560} onClose={onCancel} destroyOnClose footer={<div className="drawer-footer"><Space><Button onClick={onCancel}>取消</Button><Button type="primary" onClick={submit}>应用修改</Button></Space></div>}>
      {error ? <Alert type="error" showIcon message={error} className="drawer-alert" /> : null}
      <Form layout="vertical">
        <Form.Item label="步骤类型" required extra="仅列出本地执行器支持的关键字；其他历史关键字仍可编辑并保留。">
          <Select showSearch value={keyword} onChange={setKeyword} options={[...new Set([keyword, ...COMMON_KEYWORDS])].map((item) => ({ label: item, value: item }))} filterOption={(input, option) => String(option?.value).toLowerCase().includes(input.toLowerCase())} />
        </Form.Item>
        <Form.Item label={isAssert ? '断言条件' : '动作描述 / 输入值'} required={isAssert} extra={isAssert ? '例如：搜索结果列表至少包含一家酒店。' : 'aiInput 填写文本；sleep 填写毫秒数；脚本步骤填写完整表达式。'}>
          <Input.TextArea aria-label="步骤内容" autoSize={{ minRows: 3, maxRows: 10 }} value={value} onChange={(event) => setValue(event.target.value)} />
        </Form.Item>
        <Form.Item label="步骤参数" extra="普通值直接输入；对象与数组以 JSON 展示和编辑，不会被省略。数字、布尔值若需保持类型，可在完整 YAML 中调整。">
          <Space direction="vertical" className="full-width" size={12}>
            {pairs.map((pair, pairIndex) => (
              <div className="param-editor" key={pairIndex}>
                <div className="param-editor-head"><Input aria-label={`参数 ${pairIndex + 1} 名称`} placeholder="参数名" value={pair.key} onChange={(event) => setPairs(pairs.map((item, i) => i === pairIndex ? { ...item, key: event.target.value } : item))} /><Button aria-label={`移除参数 ${pairIndex + 1}`} icon={<DeleteOutlined />} onClick={() => setPairs(pairs.filter((_, i) => i !== pairIndex))} /></div>
                <Input.TextArea aria-label={`参数 ${pairIndex + 1} 值`} autoSize={{ minRows: pair.structured ? 4 : 1, maxRows: 12 }} className={pair.structured ? 'json-input' : ''} placeholder="参数值" value={pair.value} onChange={(event) => setPairs(pairs.map((item, i) => i === pairIndex ? { ...item, value: event.target.value } : item))} />
                {pair.structured ? <span className="structured-label">JSON 对象 / 数组</span> : null}
              </div>
            ))}
            <Button icon={<PlusOutlined />} block onClick={() => setPairs([...pairs, { key: '', value: '', structured: false }])}>添加参数</Button>
          </Space>
        </Form.Item>
      </Form>
    </Drawer>
  );
}
