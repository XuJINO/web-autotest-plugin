import { Fragment } from 'react';
import { Button, Empty, Tooltip } from 'antd';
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
  if (CONTROL_KEYWORDS.has(draft.keyword)) return 'control';
  return 'action';
}

function locator(params: Record<string, unknown>): string | undefined {
  const value = params.selector ?? params.locate ?? params.xpath;
  return typeof value === 'string' && value ? value : undefined;
}

export function describeStep(draft: StepDraft): string {
  const where = locator(draft.params);
  const kw = draft.keyword;
  if (kw === 'navigate' || kw === 'aiNavigate') return `访问 ${draft.value}`;
  if (kw === 'aiInput' || kw === 'input') return `在 ${where ?? '输入框'} 输入「${draft.value}」`;
  if (kw === 'aiTap' || kw === 'click') return where ? `点击 ${where}` : `点击「${draft.value}」`;
  if (kw === 'sleep') return `等待 ${draft.value || '1000'}ms`;
  if (kw === 'aiScroll') return `滚动页面${draft.value ? `：${draft.value}` : ''}`;
  if (kw === 'aiQuery') return '读取页面内容';
  if (kw === 'aiExecuteScript') return `执行脚本 ${draft.value}`;
  if (draft.kind === 'assert') return draft.value || '（未填断言条件）';
  return draft.value ? `${kw}：${draft.value}` : kw;
}

/** 断言行的副标题：定位 + 期望值 */
export function assertDetail(params: Record<string, unknown>): string {
  const where = locator(params);
  const expected = params.expected;
  const parts: string[] = [];
  if (where) parts.push(where);
  if (typeof expected === 'string' && expected) parts.push(`期望 ${expected}`);
  return parts.join(' · ');
}

export function StepsTable({ drafts, editable, onEdit, onDelete, onAdd }: Props) {
  if (drafts.length === 0) {
    return (
      <div className="empty-state">
        <div>
          <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="这条用例还没有步骤" />
          {editable ? (
            <Button type="primary" icon={<PlusOutlined />} onClick={onAdd} style={{ marginTop: 8 }}>
              添加第一步
            </Button>
          ) : null}
        </div>
      </div>
    );
  }

  return (
    <table className="steps-table">
      <thead>
        <tr>
          <th className="col-idx">#</th>
          <th className="col-type">类型</th>
          <th className="col-desc">操作 / 断言</th>
          <th className="col-actions" />
        </tr>
      </thead>
      <tbody>
        {drafts.map((draft, index) => {
          const type = typeClass(draft);
          // 断言缩进到所属动作下
          const indented = draft.kind === 'assert' && draft.parentIndex !== null && draft.parentIndex !== undefined;
          return (
            <Fragment key={`step-${index}`}>
              <tr className={`step-row is-${type}`}>
                <td className="col-idx">{draft.kind === 'assert' ? '' : index + 1}</td>
                <td className="col-type">
                  <span className={`step-type-tag ${type}`}>{draft.keyword}</span>
                </td>
                <td className="col-desc">
                  {indented ? (
                    <span className="assert-inner">
                      {describeStep(draft)}
                      {assertDetail(draft.params) ? <span className="muted">· {assertDetail(draft.params)}</span> : null}
                    </span>
                  ) : (
                    <>
                      <div>{describeStep(draft)}</div>
                      {draft.kind === 'assert' && assertDetail(draft.params) ? (
                        <div className="muted" style={{ fontSize: 12, marginTop: 2 }}>
                          {assertDetail(draft.params)}
                        </div>
                      ) : null}
                    </>
                  )}
                </td>
                <td className="col-actions">
                  {editable ? (
                    <>
                      <Tooltip title="编辑">
                        <Button type="text" size="small" icon={<EditOutlined />} onClick={() => onEdit(index)} />
                      </Tooltip>
                      <Tooltip title="删除">
                        <Button type="text" size="small" danger icon={<DeleteOutlined />} onClick={() => onDelete(index)} />
                      </Tooltip>
                    </>
                  ) : null}
                </td>
              </tr>
            </Fragment>
          );
        })}
      </tbody>
    </table>
  );
}
