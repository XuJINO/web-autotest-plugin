import { Breadcrumb, Empty, Input, Spin, Tooltip } from 'antd';
import { FileTextOutlined, FolderOutlined, ReloadOutlined, SearchOutlined } from '@ant-design/icons';
import { useMemo, useState } from 'react';
import type { CaseSummary } from '../api/types';

type Props = {
  cases: CaseSummary[];
  dirs: string[];
  dir: string;
  activeFile?: string;
  loading?: boolean;
  onSelect: (item: CaseSummary) => void;
  onRefresh: () => void;
  onOpenDir: (dir: string) => void;
};

function fmtDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return date.toLocaleString('zh-CN', { hour12: false });
}

export function CaseList({ cases, dirs, dir, activeFile, loading, onSelect, onRefresh, onOpenDir }: Props) {
  const [keyword, setKeyword] = useState('');
  const segments = dir ? dir.split('/') : [];
  const filtered = useMemo(() => {
    const text = keyword.trim().toLowerCase();
    if (!text) return cases;
    return cases.filter((item) => `${item.name}\n${item.file}`.toLowerCase().includes(text));
  }, [cases, keyword]);

  return (
    <aside className="case-sidebar">
      <div className="sidebar-head">
        <span>用例目录</span>
        <Tooltip title="刷新用例（含子目录）">
          <button type="button" className="icon-button" aria-label="刷新用例" onClick={onRefresh}><ReloadOutlined /></button>
        </Tooltip>
      </div>
      <div className="sidebar-search">
        <Input allowClear prefix={<SearchOutlined />} placeholder="搜索用例或路径（含子目录）" value={keyword} onChange={(event) => setKeyword(event.target.value)} />
      </div>
      <div className="directory-path" aria-label="当前目录">
        <Breadcrumb items={[
          { title: <button type="button" className="path-button" onClick={() => onOpenDir('')}>根目录</button> },
          ...segments.map((name, index) => ({ title: <button type="button" className="path-button" onClick={() => onOpenDir(segments.slice(0, index + 1).join('/'))}>{name}</button> })),
        ]} />
      </div>
      <div className="sidebar-list">
        {loading ? <div className="list-loading"><Spin size="small" /></div> : (
          <>
            {dirs.map((path) => (
              <button type="button" className="case-item directory-item" key={path} onClick={() => onOpenDir(path)}>
                <FolderOutlined className="item-icon folder-icon" />
                <span className="case-item-name">{path.split('/').pop()}</span>
              </button>
            ))}
            {filtered.map((item) => (
              <button type="button" key={item.file} className={`case-item ${activeFile === item.file ? 'active' : ''}`} onClick={() => onSelect(item)}>
                <div className="case-item-name"><FileTextOutlined className="item-icon" /><span>{item.name}</span></div>
                <div className="case-item-file">{item.file}</div>
                <div className="case-item-meta">
                  {item.platform ? <span className="platform-label">{item.platform}</span> : null}
                  {item.stepCount !== undefined ? <span>{item.stepCount} 步</span> : null}
                  <span>{(item.size / 1024).toFixed(1)} KB</span>
                </div>
                <div className="case-item-date">{fmtDate(item.modifiedAt)}</div>
              </button>
            ))}
            {dirs.length === 0 && filtered.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={keyword ? '没有匹配的用例' : '此目录暂无用例'} /> : null}
          </>
        )}
      </div>
      <div className="sidebar-foot">共 {cases.length} 条用例 · 包含全部子目录</div>
    </aside>
  );
}
