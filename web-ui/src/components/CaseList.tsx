import { Empty, Input, Spin, Tag } from 'antd';
import { FileTextOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import type { CaseSummary } from '../api/types';
import { useMemo, useState } from 'react';

type Props = {
  cases: CaseSummary[];
  activeFile?: string;
  loading?: boolean;
  onSelect: (item: CaseSummary) => void;
  onRefresh: () => void;
};

function fmtDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('zh-CN', { hour12: false, month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' });
}

export function CaseList({ cases, activeFile, loading, onSelect, onRefresh }: Props) {
  const [keyword, setKeyword] = useState('');

  const filtered = useMemo(() => {
    const text = keyword.trim().toLowerCase();
    if (!text) return cases;
    return cases.filter((item) => item.name.toLowerCase().includes(text) || item.file.toLowerCase().includes(text));
  }, [cases, keyword]);

  return (
    <aside className="case-sidebar">
      <div className="sidebar-head">
        <span>用例（{cases.length}）</span>
        <ReloadOutlined onClick={onRefresh} style={{ cursor: 'pointer', color: 'var(--text-3)' }} title="刷新" />
      </div>
      <div className="sidebar-search">
        <Input
          size="small"
          allowClear
          prefix={<SearchOutlined style={{ color: 'var(--text-4)' }} />}
          placeholder="搜索用例名或文件名"
          value={keyword}
          onChange={(event) => setKeyword(event.target.value)}
        />
      </div>
      <div className="sidebar-list">
        {loading ? (
          <div style={{ padding: 24, textAlign: 'center' }}>
            <Spin size="small" />
          </div>
        ) : filtered.length === 0 ? (
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="没有匹配的用例" style={{ marginTop: 32 }} />
        ) : (
          filtered.map((item) => (
            <div
              key={item.file}
              className={`case-item ${activeFile === item.file ? 'active' : ''}`}
              onClick={() => onSelect(item)}
            >
              <div className="case-item-name" title={item.file}>
                <FileTextOutlined style={{ marginRight: 6, color: 'var(--text-4)' }} />
                {item.name}
              </div>
              <div className="case-item-meta">
                <span>{fmtDate(item.modifiedAt)}</span>
                <Tag bordered={false} color="default" style={{ marginInlineEnd: 0, fontSize: 11, lineHeight: '16px', padding: '0 5px' }}>
                  {(item.size / 1024).toFixed(1)} KB
                </Tag>
              </div>
            </div>
          ))
        )}
      </div>
    </aside>
  );
}
