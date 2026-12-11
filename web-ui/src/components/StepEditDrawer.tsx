import { useEffect, useState } from 'react';
import { Alert, Button, Drawer, Form, Input, Select, Space } from 'antd';
import { DeleteOutlined, PlusOutlined } from '@ant-design/icons';
import type { StepDraft } from '../lib/case-yaml';

const COMMON_KEYWORDS = [
  'aiTap',
  'aiInput',
  'aiAssert',
  'aiWaitFor',
  'aiScroll',
  'aiQuery',
  'aiExecuteScript',
  'navigate',
  'click',
  'input',
  'sleep',
];

const ASSERT_KEYWORDS = ['aiAssert', 'aiDataAssert', 'aiUrlAssert', 'aiNetworkAssert'];

type Props = {
  open: boolean;
  index: number | null;
  draft: StepDraft | null;
  onCancel: () => void;
  onSubmit: (index: number | null, draft: StepDraft) => void;
};

export function StepEditDrawer({ open, index, draft, onCancel, onSubmit }: Props) {
  const [keyword, setKeyword] = useState('aiTap');
  const [value, setValue] = useState('');
  const [pairs, setPairs] = useState<{ key: string; value: string }[]>([]);
  const [error, setError] = useState('');

  const isAssert = ASSERT_KEYWORDS.includes(keyword) || /assert/i.test(keyword);

  useEffect(() => {
    if (!open) return;
    setError('');
    if (draft) {
      setKeyword(draft.keyword);
      setValue(draft.value);
      setPairs(
        Object.entries(draft.params ?? {})
          .filter(([, val]) => typeof val !== 'object')
          .map(([key, val]) => ({ key, value: String(val ?? '') })),
      );
    } else {
      setKeyword('aiTap');
      setValue('');
      setPairs([{ key: 'selector', value: '' }]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, index]);

  const submit = () => {
    const trimmed = keyword.trim();
    if (!trimmed) {
      setError('步骤类型不能为空');
      return;
    }
    if (isAssert && !value.trim()) {
      setError('断言条件不能为空');
      return;
    }
    const params: Record<string, unknown> = {};
    for (const pair of pairs) {
      const key = pair.key.trim();
      if (!key) continue;
      params[key] = pair.value;
    }
    onSubmit(index, {
      keyword: trimmed,
      value,
      params,
      kind: isAssert ? 'assert' : 'action',
      parentIndex: draft?.parentIndex ?? null,
    });
  };

  return (
    <Drawer
      title={index === null ? '添加步骤' : `编辑第 ${index + 1} 步`}
      open={open}
      width={520}
      onClose={onCancel}
      destroyOnClose
      footer={
        <div style={{ textAlign: 'right' }}>
          <Space>
            <Button onClick={onCancel}>取消</Button>
            <Button type="primary" onClick={submit}>
              确定
            </Button>
          </Space>
        </div>
      }
    >
      {error ? <Alert type="error" showIcon message={error} style={{ marginBottom: 14 }} /> : null}

      <Form layout="vertical">
        <Form.Item label="步骤类型" required extra="从下拉选择，或直接输入关键字">
          <Select
            showSearch
            value={keyword}
            onChange={setKeyword}
            options={COMMON_KEYWORDS.map((item) => ({ label: item, value: item }))}
            onSearch={(input) => {
              if (input) setKeyword(input);
            }}
            filterOption={(input, option) => String(option?.value ?? '').toLowerCase().includes(input.toLowerCase())}
          />
        </Form.Item>

        <Form.Item
          label={isAssert ? '断言条件' : '动作描述 / 输入值'}
          required={isAssert}
          extra={
            isAssert
              ? '写成一句可判断真假的话，例如「搜索结果列表至少包含一家酒店」'
              : 'aiTap 写动作描述；aiInput 写要输入的文本；sleep 写毫秒数'
          }
        >
          <Input.TextArea
            rows={isAssert ? 3 : 2}
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={isAssert ? '搜索结果列表至少包含一家酒店' : '点击搜索按钮'}
          />
        </Form.Item>

        <Form.Item label="参数" extra="定位用 selector / xpath / locate；断言可加 expected（例如 min:1）">
          <Space direction="vertical" style={{ width: '100%' }} size={8}>
            {pairs.map((pair, pairIndex) => (
              <Space.Compact key={pairIndex} style={{ width: '100%' }}>
                <Input
                  style={{ width: '38%' }}
                  placeholder="参数名"
                  value={pair.key}
                  onChange={(event) => {
                    const next = [...pairs];
                    next[pairIndex] = { ...next[pairIndex], key: event.target.value };
                    setPairs(next);
                  }}
                />
                <Input
                  placeholder="值"
                  value={pair.value}
                  onChange={(event) => {
                    const next = [...pairs];
                    next[pairIndex] = { ...next[pairIndex], value: event.target.value };
                    setPairs(next);
                  }}
                />
                <Button icon={<DeleteOutlined />} onClick={() => setPairs(pairs.filter((_, i) => i !== pairIndex))} />
              </Space.Compact>
            ))}
            <Button icon={<PlusOutlined />} size="small" block onClick={() => setPairs([...pairs, { key: '', value: '' }])}>
              添加参数
            </Button>
          </Space>
        </Form.Item>
      </Form>
    </Drawer>
  );
}
