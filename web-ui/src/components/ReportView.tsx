import { useCallback, useEffect, useState } from 'react';
import { Breadcrumb, Button, Drawer, Empty, Image, List, Spin, Tag } from 'antd';
import { FileTextOutlined, FolderOutlined, ReloadOutlined } from '@ant-design/icons';
import { api } from '../api/client';
import type { ArtifactList } from '../api/types';

export function ReportView({ initialDir = 'artifacts', refreshKey = 0, previewFile = null, onPreviewChange }: { initialDir?: string; refreshKey?: number; previewFile?: string | null; onPreviewChange?: (file: string | null) => void }) {
  const [dir, setDir] = useState(initialDir);
  const [data, setData] = useState<ArtifactList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const openPreview = (file: string | null) => { setPreview(file); onPreviewChange?.(file); };
  useEffect(() => { setDir(initialDir); }, [initialDir]);
  useEffect(() => { setPreview(previewFile); }, [previewFile]);
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try { setData(await api.listArtifacts(dir)); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, [dir]);
  useEffect(() => { void load(); }, [load, refreshKey]);
  const segments = dir ? dir.split('/') : [];
  const previewName = preview?.split('/').pop() ?? '执行报告';

  return (
    <main className="report-main"><section className="panel report-panel">
      <div className="panel-head"><span className="panel-title">执行报告</span><div className="panel-extra"><Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>刷新</Button></div></div>
      <div className="report-path"><Breadcrumb items={[{ title: <button type="button" className="path-button" onClick={() => setDir('')}>根目录</button> }, ...segments.map((name, index) => ({ title: <button type="button" className="path-button" onClick={() => setDir(segments.slice(0, index + 1).join('/'))}>{name}</button> }))]} /></div>
      <div className="panel-body">
        {loading && !data ? <div className="list-loading"><Spin /></div> : error ? <div className="error-state">{error}<Button onClick={() => void load()}>重试</Button></div> : (
          <>
            {data?.dirs.map((path) => <button type="button" className="report-folder" key={path} onClick={() => setDir(path)}><FolderOutlined /><span>{path.split('/').pop()}</span></button>)}
            {data?.reports.length ? <List className="report-list" header={<span>报告（{data.reports.length}）</span>} dataSource={data.reports} renderItem={(report) => <List.Item actions={[<Button key="view" type="link" onClick={() => openPreview(report.file)}>查看完整报告</Button>]}><List.Item.Meta avatar={<FileTextOutlined className="report-file-icon" />} title={<button type="button" className="report-name" onClick={() => openPreview(report.file)}>{report.name}</button>} description={<span>{new Date(report.modifiedAt).toLocaleString('zh-CN', { hour12: false })} · {((report.size ?? 0) / 1024).toFixed(1)} KB</span>} /></List.Item>} /> : null}
            {data?.shots.length && data.reports.length === 0 ? <section className="shot-section"><h2>截图（{data.shots.length}）</h2><div className="shot-grid">{data.shots.map((shot) => <figure key={shot.file}><Image src={api.imageUrl(shot.file)} alt={shot.name} /><figcaption>{shot.name}</figcaption></figure>)}</div></section> : null}
            {data && !data.dirs.length && !data.reports.length && !data.shots.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前目录暂无报告。请先在用例详情中运行用例，或进入 artifacts 目录查看历史报告。" /> : null}
          </>
        )}
      </div>
    </section>
    <Drawer title={<span className="wrap-text">{previewName}</span>} open={Boolean(preview)} onClose={() => openPreview(null)} width="92%" className="report-drawer" extra={<Tag>完整报告</Tag>} footer={<div className="drawer-footer"><Button onClick={() => openPreview(null)}>关闭</Button><Button type="primary" href={preview ? api.htmlUrl(preview) : undefined} target="_blank">新窗口打开</Button></div>}>
      {preview ? <iframe src={api.htmlUrl(preview)} title={previewName} className="report-frame" sandbox="allow-same-origin allow-popups" /> : null}
    </Drawer>
    </main>
  );
}
