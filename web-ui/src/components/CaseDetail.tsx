import { useEffect, useState } from 'react';
import { Button, Descriptions, Empty, Input, Segmented, Select, Tag } from 'antd';
import { HistoryOutlined, PlayCircleOutlined, PlusOutlined, SaveOutlined } from '@ant-design/icons';
import type { ParsedCase } from '../api/types';
import { countSteps, type BasicDraft, type StepDraft } from '../lib/case-yaml';
import { formatValue, StepsTable } from './StepsTable';
import { StartupConfigEditor } from './StartupConfigEditor';

export type DetailTab = 'steps' | 'meta' | 'startup' | 'yaml';
type Props = {
  caseData: ParsedCase | null;
  file: string;
  drafts: StepDraft[];
  taskIndex: number;
  yaml: string;
  basic: BasicDraft;
  dirty: boolean;
  editable: boolean;
  saving: boolean;
  loading: boolean;
  running: boolean;
  onToggleEditable: () => void;
  onCancelEdit: () => void;
  onSave: () => void;
  onRun: () => void;
  onHistory: () => void;
  onChangeBasic: (patch: Partial<BasicDraft>) => void;
  onEditStep: (index: number) => void;
  onDeleteStep: (index: number) => void;
  onAddStep: () => void;
  onChangeTask: (index: number) => void;
};

export function CaseDetail(props: Props) {
  const { caseData, file, drafts, taskIndex, yaml, basic, dirty, editable, saving, loading, running, onToggleEditable, onCancelEdit, onSave, onRun, onHistory, onChangeBasic, onEditStep, onDeleteStep, onAddStep, onChangeTask } = props;
  const [tab, setTab] = useState<DetailTab>('steps');
  useEffect(() => { setTab('steps'); }, [file]);
  if (!caseData) return <main className="case-main"><div className="empty-state"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="从左侧选择一条用例查看详情" /></div></main>;
  const counts = countSteps(drafts);
  const taskItems = caseData.tasks.map((task, index) => ({ label: task.name || `任务 ${index + 1}`, value: String(index) }));
  const otherMeta = Object.entries(caseData.meta).filter(([key]) => !['name', 'platform', 'aiModelName'].includes(key));
  const otherStarter = Object.entries(caseData.starter).filter(([key]) => key !== caseData.entryKey);

  return (
    <main className="case-main">
      <section className="panel detail-panel">
        <div className="panel-head">
          <span className="panel-title">用例详情</span>
          {dirty ? <Tag color="warning">有未保存修改</Tag> : null}
          {caseData.tasks.length > 1 ? <Tag title="当前执行契约仅支持保存单任务文件；运行时可选择其中一个任务">多任务可浏览编辑，保存需拆分</Tag> : null}
          <div className="panel-extra">
            <Segmented size="small" value={tab} onChange={(value) => setTab(value as DetailTab)} options={[{ label: '执行步骤', value: 'steps' }, { label: '基本信息', value: 'meta' }, { label: '启动配置', value: 'startup' }, { label: '完整 YAML', value: 'yaml' }]} />
            <Button size="small" onClick={editable ? onCancelEdit : onToggleEditable}>{editable ? '取消修改' : '编辑'}</Button>
            <Button size="small" type="primary" icon={<SaveOutlined />} disabled={!dirty || saving || caseData.tasks.length > 1} title={caseData.tasks.length > 1 ? '当前保存契约只支持单任务；请先拆分文件' : undefined} loading={saving} onClick={onSave}>保存</Button>
            <Button size="small" icon={<HistoryOutlined />} onClick={onHistory}>历史报告</Button>
            <Button size="small" type="primary" icon={<PlayCircleOutlined />} loading={running} disabled={saving || (dirty && caseData.tasks.length > 1)} title={dirty && caseData.tasks.length > 1 ? '多任务请先拆分后保存，或先放弃修改再运行' : '执行当前选中的任务；有修改时先保存'} onClick={onRun}>{dirty ? '保存并运行' : '运行当前任务'}</Button>
          </div>
        </div>
        <div className="detail-summary">
          <div className="detail-title-row"><h1>{basic.name || '未命名用例'}</h1><Tag color="blue">{basic.platform}</Tag></div>
          <div className="detail-meta"><span className="meta-item"><span className="meta-label">入口</span><span className="wrap-text mono">{basic.url || '未设置'}</span></span><span className="meta-item"><span className="meta-label">任务</span>{caseData.tasks.length} 个</span><span className="meta-item"><span className="meta-label">当前步骤</span>{counts.actions} 个动作 · {counts.asserts} 条断言</span><span className="meta-item"><span className="meta-label">文件</span><span className="wrap-text mono">{file}</span></span></div>
          {basic.goal ? <div className="case-goal"><span className="meta-label">目标</span><span>{basic.goal}</span></div> : null}
        </div>
        <div className="panel-body">
          {tab === 'steps' ? <div className="steps-view">
            <div className="task-toolbar">
              {caseData.tasks.length > 1 ? <Select className="task-select" value={String(taskIndex)} onChange={(value) => onChangeTask(Number(value))} options={taskItems} popupMatchSelectWidth={false} /> : <span className="task-title">{basic.taskName || basic.name}</span>}
              {editable ? <Button size="small" icon={<PlusOutlined />} onClick={onAddStep}>添加步骤</Button> : null}
            </div>
            <StepsTable drafts={drafts} editable={editable} onEdit={onEditStep} onDelete={onDeleteStep} onAdd={onAddStep} />
          </div> : null}
          {tab === 'meta' ? <div className="meta-view">
            <Descriptions title="基本信息" bordered column={1} size="small" className="info-descriptions">
              <Descriptions.Item label="用例名称">{editable ? <Input value={basic.name} onChange={(event) => onChangeBasic({ name: event.target.value })} /> : basic.name || '未设置'}</Descriptions.Item>
              <Descriptions.Item label="平台">{editable ? <Select className="platform-select" value={basic.platform} onChange={(value) => onChangeBasic({ platform: value })} options={[{ label: 'Web', value: 'Web' }, { label: 'H5', value: 'H5' }]} /> : basic.platform}</Descriptions.Item>
              <Descriptions.Item label="入口地址">{editable ? <Input.TextArea autoSize={{ minRows: 2, maxRows: 6 }} value={basic.url} onChange={(event) => onChangeBasic({ url: event.target.value })} /> : <span className="wrap-text">{basic.url || '未设置'}</span>}</Descriptions.Item>
              <Descriptions.Item label="执行模型">{editable ? <Input value={basic.aiModelName} onChange={(event) => onChangeBasic({ aiModelName: event.target.value })} /> : basic.aiModelName || '未设置'}</Descriptions.Item>
              <Descriptions.Item label="用例目标">{editable ? <Input.TextArea autoSize={{ minRows: 3, maxRows: 10 }} value={basic.goal} onChange={(event) => onChangeBasic({ goal: event.target.value })} /> : <span className="wrap-text">{basic.goal || '未设置'}</span>}</Descriptions.Item>
              <Descriptions.Item label="当前任务名称">{editable && taskIndex === 0 ? <Input value={basic.taskName} onChange={(event) => onChangeBasic({ taskName: event.target.value, taskNameEdited: true })} /> : basic.taskName || '未设置'}</Descriptions.Item>
            </Descriptions>
            {otherMeta.length ? <Descriptions title="其他元数据" bordered column={1} size="small" className="info-descriptions">{otherMeta.map(([key, value]) => <Descriptions.Item label={key} key={key}><pre className="structured-value">{formatValue(value)}</pre></Descriptions.Item>)}</Descriptions> : null}
            {otherStarter.length ? <Descriptions title="启动参数" bordered column={1} size="small" className="info-descriptions">{otherStarter.map(([key, value]) => <Descriptions.Item label={key} key={key}><pre className="structured-value">{formatValue(value)}</pre></Descriptions.Item>)}</Descriptions> : null}
          </div> : null}
          {tab === 'startup' ? <div className="meta-view"><StartupConfigEditor value={basic.startup ?? { cookie: '', headers: [], userAgent: '', viewportWidth: null, viewportHeight: null, location: '' }} editable={editable} onChange={(startup) => onChangeBasic({ startup })} />{otherStarter.filter(([key]) => !['cookie', 'cookies', 'param_37', 'headers', 'starter_headers', 'param_25', 'userAgent', 'viewportWidth', 'viewportHeight', 'location', 'param_38'].includes(key)).length ? <Descriptions title="其他启动参数" bordered column={1} size="small" className="info-descriptions">{otherStarter.filter(([key]) => !['cookie', 'cookies', 'param_37', 'headers', 'starter_headers', 'param_25', 'userAgent', 'viewportWidth', 'viewportHeight', 'location', 'param_38'].includes(key)).map(([key, value]) => <Descriptions.Item label={key} key={key}><pre className="structured-value">{formatValue(value)}</pre></Descriptions.Item>)}</Descriptions> : null}</div> : null}
          {tab === 'yaml' ? <pre className="yaml-view">{yaml}</pre> : null}
        </div>
      </section>
      {loading ? <div className="detail-loading">正在读取用例…</div> : null}
    </main>
  );
}

export { Empty };
