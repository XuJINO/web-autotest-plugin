import { useEffect, useState } from 'react';
import { Button, Empty, Image, Spin, Tag } from 'antd';
import { FileImageOutlined, ReloadOutlined } from '@ant-design/icons';
import { api } from '../api/client';
import type { ArtifactList } from '../api/types';

type Props = {
  dir?: string;
};

export function ReportView({ dir = '' }: Props) {
  const [data, setData] = useState<ArtifactList | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<string | null>(null);

  const load = async () => {
    setLoading(true);
    setError('');
    try {
      setData(await api.listArtifacts(dir));
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dir]);

  return (
    <div className="panel" style={{ flex: 1, margin: '14px 14px 14px' }}>
      <div className="panel-head">
        <span className="panel-title">执行报告</span>
        <div className="panel-extra">
          <Button size="small" icon={<ReloadOutlined />} onClick={load}>
            刷新
          </Button>
        </div>
      </div>
      <div className="panel-body">
        {loading ? (
          <div style={{ padding: 40, textAlign: 'center' }}>
            <Spin />
          </div>
        ) : error ? (
          <div style={{ padding: 16, color: 'var(--danger)' }}>{error}</div>
        ) : !data || (data.reports.length === 0 && data.shots.length === 0) ? (
          <div style={{ padding: 16 }}>
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="该目录还没有执行报告或截图" />
          </div>
        ) : (
          <>
            {data.reports.length > 0 ? (
              <div style={{ padding: '12px 16px' }}>
                <div style={{ fontWeight: 600, marginBottom: 8 }}>HTML 报告</div>
                {data.reports.map((report) => (
                  <div
                    key={report.file}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      padding: '8px 10px',
                      border: '1px solid var(--border)',
                      borderRadius: 6,
                      marginBottom: 6,
                    }}
                  >
                    <FileImageOutlined style={{ color: 'var(--brand)' }} />
                    <span className="mono" style={{ flex: 1 }}>
                      {report.name}
                    </span>
                    <Tag bordered={false}>{new Date(report.modifiedAt).toLocaleString('zh-CN', { hour12: false })}</Tag>
                    <Button size="small" type="primary" onClick={() => setPreview(report.file)}>
                      查看
                    </Button>
                  </div>
                ))}
              </div>
            ) : null}

            {data.shots.length > 0 ? (
              <div style={{ padding: '4px 16px 16px' }}>
                <div style={{ fontWeight: 600, margin: 8 }}>步骤截图（{data.shots.length}）</div>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(180px, 1fr))', gap: 10 }}>
                  {data.shots.map((shot) => (
                    <div key={shot} style={{ border: '1px solid var(--border)', borderRadius: 6, overflow: 'hidden' }}>
                      <Image src={api.imageUrl(shot)} width="100%" style={{ display: 'block' }} />
                      <div className="mono" style={{ padding: '4px 6px', fontSize: 11, color: 'var(--text-3)' }}>
                        {shot.split('/').pop()}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </>
        )}
      </div>

      {preview ? (
        <iframe
          src={api.htmlUrl(preview)}
          title="执行报告"
          style={{
            position: 'fixed',
            inset: '40px',
            width: 'calc(100% - 80px)',
            height: 'calc(100% - 80px)',
            border: '1px solid var(--border)',
            borderRadius: 10,
            background: '#fff',
            zIndex: 1000,
            boxShadow: '0 12px 40px rgba(0,0,0,.18)',
          }}
        />
      ) : null}
      {preview ? (
        <div
          onClick={() => setPreview(null)}
          style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,.35)', zIndex: 999 }}
          title="点击关闭"
        />
      ) : null}
    </div>
  );
}
