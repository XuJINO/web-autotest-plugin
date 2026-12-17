import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button, Drawer, Empty, List, Spin, Tag } from 'antd';
import { ArrowLeftOutlined, FileTextOutlined, ReloadOutlined } from '@ant-design/icons';
import { api } from '../api/client';
import type { ArtifactList, ArtifactReport } from '../api/types';

export function statusLabel(status?: string): string {
  return status === 'passed' ? '通过' : status === 'failed' ? '断言失败' : status === 'error' ? '执行异常' : '历史记录';
}

export function ReportView({ refreshKey = 0, previewFile = null, onPreviewChange, onOpenCase }: {
  refreshKey?: number;
  previewFile?: string | null;
  onPreviewChange?: (file: string | null) => void;
  onOpenCase: (file: string) => void;
}) {
  const [data, setData] = useState<ArtifactList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<string | null>(null);
  const openPreview = (file: string | null) => { setPreview(file); onPreviewChange?.(file); };
  useEffect(() => { setPreview(previewFile); }, [previewFile]);
  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try { setData(await api.listArtifacts('artifacts')); }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); }
    finally { setLoading(false); }
  }, []);
  useEffect(() => { void load(); }, [load, refreshKey]);
  const groups = useMemo(() => {
    const map = new Map<string, ArtifactReport[]>();
    for (const report of data?.reports ?? []) {
      const key = report.caseId ?? (report.sourceCase ? `source:${report.sourceCase}` : 'unbound');
      map.set(key, [...(map.get(key) ?? []), report]);
    }
    return [...map.entries()];
  }, [data]);
  const current = data?.reports.find((report) => report.file === preview);

  return <main className="report-main">
    <section className="panel report-panel">
      <div className="panel-head"><span className="panel-title">执行报告</span><span className="muted">按所属用例归档</span><div className="panel-extra"><Button size="small" icon={<ReloadOutlined />} loading={loading} onClick={() => void load()}>刷新</Button></div></div>
      <div className="panel-body">
        {loading && !data ? <div className="list-loading"><Spin /></div> : error ? <div className="error-state">{error}<Button onClick={() => void load()}>重试</Button></div> : null}
        {groups.map(([key, reports]) => {
          const first = reports[0];
          return <section className="report-group" key={key}>
            <div className="report-group-head"><FileTextOutlined /><h2>{first.caseName ?? '历史报告'}</h2><Tag bordered={false}>{reports.length} 次执行</Tag>{first.bound ? null : <Tag>旧记录未绑定 ID</Tag>}{first.sourceCase ? <Button size="small" type="link" onClick={() => onOpenCase(first.sourceCase!)}>查看用例</Button> : null}</div>
            <div className="report-group-path">{first.sourceCase ?? '该记录没有原用例绑定信息，仅可查看报告内容'}</div>
            <List dataSource={reports} renderItem={(report) => <List.Item actions={[<Button key="open" type="link" onClick={() => openPreview(report.file)}>查看报告</Button>]}>
              <List.Item.Meta title={<span>{new Date(report.startedAt ?? report.modifiedAt).toLocaleString('zh-CN', { hour12: false })} <Tag color={report.status === 'passed' ? 'success' : report.status ? 'error' : 'default'}>{statusLabel(report.status)}</Tag></span>} description={`步骤 ${report.passedCount ?? '-'} / ${report.stepCount ?? '-'} 通过 · ${((report.size ?? 0) / 1024).toFixed(1)} KB`} />
            </List.Item>} />
          </section>;
        })}
        {data && !data.reports.length ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="暂无执行报告。请先在用例详情中运行用例。" /> : null}
      </div>
    </section>
    <Drawer title={<span className="wrap-text">{current?.caseName ?? '执行报告'}</span>} open={Boolean(preview)} onClose={() => openPreview(null)} width="92%" className="report-drawer" extra={current ? <Tag color={current.status === 'passed' ? 'success' : current.status ? 'error' : 'default'}>{statusLabel(current.status)}</Tag> : null} footer={<div className="drawer-footer">{current?.sourceCase ? <Button icon={<ArrowLeftOutlined />} onClick={() => { openPreview(null); onOpenCase(current.sourceCase!); }}>返回所属用例</Button> : null}<Button onClick={() => openPreview(null)}>关闭</Button><Button type="primary" href={preview ? api.htmlUrl(preview) : undefined} target="_blank">新窗口打开</Button></div>}>
      {preview ? <iframe src={api.htmlUrl(preview)} title={current?.caseName ?? '执行报告'} className="report-frame" sandbox="allow-same-origin allow-popups" /> : null}
    </Drawer>
  </main>;
}
