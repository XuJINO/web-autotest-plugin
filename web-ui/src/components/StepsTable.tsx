import { Button, Empty, Popconfirm, Tooltip } from 'antd';
import { DeleteOutlined, EditOutlined, PlusOutlined } from '@ant-design/icons';
import type { StepDraft } from '../lib/case-yaml';

type Props = {
  drafts: StepDraft[];
  editable: boolean;
  onEdit: (index: number) => void;
  onDelete: (index: number) => void;
  onAdd: () => void;
};

const CONTROL_KEYWORDS = new Set(['sleep', 'aiWaitFor', 'aiScroll', 'aiQuery']);

function typeClass(draft: StepDraft): 'assert' | 'control' | 'action' {
  if (draft.kind === 'assert') return 'assert';
  return CONTROL_KEYWORDS.has(draft.keyword) ? 'control' : 'action';
}

export function formatValue(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value === undefined) return '';
  return JSON.stringify(value, null, 2);
}

export function StepsTable({ drafts, editable, onEdit, onDelete, onAdd }: Props) {
  if (drafts.length === 0) {
    return <div className="table-empty"><Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前任务暂无步骤" />{editable ? <Button type="primary" icon={<PlusOutlined />} onClick={onAdd}>添加第一步</Button> : null}</div>;
  }
  return (
    <table className="steps-table">
      <thead><tr><th className="col-idx">序号</th><th className="col-type">步骤类型</th><th>操作内容</th><th>参数</th>{editable ? <th className="col-actions">操作</th> : null}</tr></thead>
      <tbody>
        {drafts.map((draft, index) => {
          const type = typeClass(draft);
          const params = Object.entries(draft.params);
          return (
            <tr className={`step-row is-${type}`} key={`${index}-${draft.keyword}`}>
              <td className="col-idx">{index + 1}</td>
              <td className="col-type"><span className={`step-type-tag ${type}`}>{draft.keyword}</span></td>
              <td className="col-desc"><div className="step-value">{draft.value || <span className="muted">未填写步骤内容</span>}</div></td>
              <td className="col-params">
                {params.length ? <dl className="param-list">{params.map(([key, value]) => <div className="param-row" key={key}><dt>{key}</dt><dd>{formatValue(value) || <span className="muted">未设置</span>}</dd></div>)}</dl> : <span className="muted">无</span>}
              </td>
              {editable ? <td className="col-actions">
                <Tooltip title="编辑步骤"><Button aria-label={`编辑第 ${index + 1} 步`} type="text" size="small" icon={<EditOutlined />} onClick={() => onEdit(index)} /></Tooltip>
                <Popconfirm title="删除此步骤？" description="保存后才会写入文件" okText="删除" cancelText="取消" onConfirm={() => onDelete(index)}><Button aria-label={`删除第 ${index + 1} 步`} type="text" size="small" danger icon={<DeleteOutlined />} /></Popconfirm>
              </td> : null}
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
