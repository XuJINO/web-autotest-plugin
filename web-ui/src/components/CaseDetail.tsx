import { useState } from 'react';
import { Button, Empty, Segmented, Select, Space, Tag } from 'antd';
import { FileTextOutlined, IdcardOutlined, SaveOutlined } from '@ant-design/icons';
import type { ParsedCase } from '../api/types';
import type { BasicDraft, StepDraft } from '../lib/case-yaml';
import { StepsTable } from './StepsTable';

export type DetailTab = 'steps' | 'yaml' | 'meta';

type Props = {
  caseData: ParsedCase | null;
  file: string;
  drafts: StepDraft[];
  yaml: string;
  basic: BasicDraft;
  dirty: boolean;
  editable: boolean;
  saving: boolean;
  onToggleEditable: () => void;
  onSave: () => void;
  onChangeBasic: (patch: Partial<BasicDraft>) => void;
  onEditStep: (index: number) => void;
  onDeleteStep: (index: number) => void;
  onAddStep: () => void;
};

export function CaseDetail({
  caseData,
  file,
  drafts,
  yaml,
  basic,
  dirty,
  editable,
  saving,
  onToggleEditable,
  onSave,
  onChangeBasic,
  onEditStep,
  onDeleteStep,
  onAddStep,
}: Props) {
  const [tab, setTab] = useState<DetailTab>('steps');

  if (!caseData) {
    return (
      <div className="case-main">
        <div className="empty-state">
          <div>
            <FileTextOutlined style={{ fontSize: 28, color: 'var(--text-4)' }} />
            <div style={{ marginTop: 10 }}>从左侧选择一条用例查看详情</div>
          </div>
        </div>
      </div>
    );
  }

  const actionCount = drafts.filter((draft) => draft.kind === 'action').length;
  const assertCount = drafts.filter((draft) => draft.kind === 'assert').length;

  return (
    <div className="case-main">
      <div className="panel" style={{ flex: 1, margin: 14 }}>
        <div className="panel-head">
          <span className="panel-title">用例详情</span>
          {dirty ? (
            <Tag color="orange" bordered={false}>
              有未保存修改
            </Tag>
          ) : null}
          <div className="panel-extra">
            <Segmented
              size="small"
              value={tab}
              onChange={(value) => setTab(value as DetailTab)}
              options={[
                { label: '步骤', value: 'steps' },
                { label: '基本信息', value: 'meta' },
                { label: 'YAML', value: 'yaml' },
              ]}
            />
            <Button size="small" onClick={onToggleEditable}>
              {editable ? '退出编辑' : '编辑'}
            </Button>
            <Button
              size="small"
              type="primary"
              icon={<SaveOutlined />}
              disabled={!dirty || saving}
              loading={saving}
              onClick={onSave}
            >
              保存
            </Button>
          </div>
        </div>

        <div className="panel-body">
          <div className="case-detail">
            <div className="detail-title-row">
              <h2>{basic.name}</h2>
              <Tag bordered={false} color="blue">
                {basic.platform}
              </Tag>
              {basic.aiModelName ? (
                <Tag bordered={false} className="mono">
                  {basic.aiModelName}
                </Tag>
              ) : null}
            </div>
            <div className="detail-meta">
              <span className="meta-item">
                <span className="meta-label">入口</span>
                <span className="mono">{basic.url || '（未设置）'}</span>
              </span>
              <span className="meta-item">
                <span className="meta-label">步骤</span>
                <span>
                  {actionCount} 个动作 · {assertCount} 条断言
                </span>
              </span>
              <span className="meta-item">
                <span className="meta-label">文件</span>
                <span className="mono">{file}</span>
              </span>
            </div>
          </div>

          {tab === 'steps' ? (
            <>
              {editable ? (
                <div style={{ padding: '0 16px 8px' }}>
                  <Button size="small" icon={<IdcardOutlined />} onClick={onAddStep} type="dashed">
                    添加步骤
                  </Button>
                </div>
              ) : null}
              <StepsTable drafts={drafts} editable={editable} onEdit={onEditStep} onDelete={onDeleteStep} onAdd={onAddStep} />
            </>
          ) : null}

          {tab === 'meta' ? (
            <div style={{ padding: '0 16px 20px', maxWidth: 640 }}>
              <Space direction="vertical" size={14} style={{ width: '100%' }}>
                <div>
                  <div className="meta-label" style={{ marginBottom: 4, fontSize: 12, color: 'var(--text-3)' }}>
                    用例名称
                  </div>
                  <input
                    className="u-input"
                    value={basic.name}
                    disabled={!editable}
                    onChange={(event) => onChangeBasic({ name: event.target.value })}
                  />
                </div>
                <div>
                  <div className="meta-label" style={{ marginBottom: 4, fontSize: 12, color: 'var(--text-3)' }}>
                    平台
                  </div>
                  <Select
                    style={{ width: 180 }}
                    value={basic.platform}
                    disabled={!editable}
                    onChange={(value) => onChangeBasic({ platform: value })}
                    options={[
                      { label: 'Web', value: 'Web' },
                      { label: 'H5', value: 'H5' },
                    ]}
                  />
                </div>
                <div>
                  <div className="meta-label" style={{ marginBottom: 4, fontSize: 12, color: 'var(--text-3)' }}>
                    入口地址
                  </div>
                  <input
                    className="u-input"
                    value={basic.url}
                    disabled={!editable}
                    onChange={(event) => onChangeBasic({ url: event.target.value })}
                    placeholder="https://example.com/page"
                  />
                </div>
                <div>
                  <div className="meta-label" style={{ marginBottom: 4, fontSize: 12, color: 'var(--text-3)' }}>
                    执行模型
                  </div>
                  <input
                    className="u-input"
                    value={basic.aiModelName}
                    disabled={!editable}
                    onChange={(event) => onChangeBasic({ aiModelName: event.target.value })}
                  />
                </div>
                <div>
                  <div className="meta-label" style={{ marginBottom: 4, fontSize: 12, color: 'var(--text-3)' }}>
                    用例目标
                  </div>
                  <textarea
                    className="u-input"
                    rows={3}
                    value={basic.goal}
                    disabled={!editable}
                    onChange={(event) => onChangeBasic({ goal: event.target.value })}
                    placeholder="一句话说明这条用例要验证什么"
                  />
                </div>
              </Space>
            </div>
          ) : null}

          {tab === 'yaml' ? <pre className="yaml-view">{yaml}</pre> : null}
        </div>
      </div>
    </div>
  );
}

export { Empty };
