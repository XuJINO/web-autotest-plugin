import { useCallback, useEffect, useRef, useState } from 'react';
import { App as AntApp, Button, Segmented, message } from 'antd';
import { BarChartOutlined, FileTextOutlined } from '@ant-design/icons';
import { api } from './api/client';
import type { CaseSummary } from './api/types';
import { basicOf, parseCase, serializeCase, toDrafts, type BasicDraft, type StepDraft } from './lib/case-yaml';
import { CaseList } from './components/CaseList';
import { CaseDetail } from './components/CaseDetail';
import { ReportView } from './components/ReportView';
import { StepEditDrawer } from './components/StepEditDrawer';

type View = 'cases' | 'reports';

export default function App() {
  const [view, setView] = useState<View>('cases');
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [loadingList, setLoadingList] = useState(false);
  const [activeFile, setActiveFile] = useState('');
  const [drafts, setDrafts] = useState<StepDraft[]>([]);
  const [basic, setBasic] = useState<BasicDraft | null>(null);
  const [yaml, setYaml] = useState('');
  // 打开文件时的初始 YAML，用于判断是否真的改过
  const originalYaml = useRef('');
  const [editable, setEditable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [editing, setEditing] = useState<{ open: boolean; index: number | null }>({ open: false, index: null });
  const caseRef = useRef<ReturnType<typeof parseCase> | null>(null);

  const dirty = Boolean(yaml) && yaml !== originalYaml.current;

  const loadCases = useCallback(async () => {
    setLoadingList(true);
    try {
      const data = await api.listCases('');
      setCases(data.cases);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '加载用例失败');
    } finally {
      setLoadingList(false);
    }
  }, []);

  const loadCase = useCallback(async (file: string) => {
    try {
      const detail = await api.getCase(file);
      const parsed = parseCase(detail.content);
      caseRef.current = parsed;
      setDrafts(toDrafts(parsed));
      setBasic(basicOf(parsed));
      setYaml(detail.content);
      originalYaml.current = detail.content;
      setActiveFile(file);
      setEditable(false);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '读取用例失败');
    }
  }, []);

  useEffect(() => {
    void loadCases();
  }, [loadCases]);

  /** 任意改动后重算 YAML，保证预览、dirty 判断和保存内容三者一致 */
  const apply = (nextDrafts: StepDraft[], nextBasic: BasicDraft) => {
    const parsed = caseRef.current;
    if (!parsed) return;
    setDrafts(nextDrafts);
    setBasic(nextBasic);
    const nextYaml = serializeCase(
      { ...parsed, name: nextBasic.name, url: nextBasic.url, goal: nextBasic.goal, aiModelName: nextBasic.aiModelName, platform: nextBasic.platform },
      nextDrafts,
      nextBasic,
    );
    setYaml(nextYaml);
  };

  const save = async () => {
    if (!activeFile) return;
    setSaving(true);
    try {
      await api.saveCase(activeFile, yaml);
      message.success('已保存');
      await loadCase(activeFile);
    } catch (error) {
      message.error(error instanceof Error ? error.message : '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const currentDraft = editing.index !== null ? drafts[editing.index] ?? null : null;

  return (
    <AntApp>
      <div className="app-shell">
        <header className="app-header">
          <div className="brand">
            <span className="brand-mark">W</span>
            Web/H5 用例工作台
          </div>
          <span className="header-sub">查看、编辑与执行结果回看</span>
          <div className="header-right">
            <Segmented
              size="small"
              value={view}
              onChange={(value) => setView(value as View)}
              options={[
                { label: '用例', value: 'cases', icon: <FileTextOutlined /> },
                { label: '报告', value: 'reports', icon: <BarChartOutlined /> },
              ]}
            />
            <Button size="small" onClick={loadCases} loading={loadingList}>
              刷新
            </Button>
          </div>
        </header>

        <div className="app-body">
          {view === 'cases' ? (
            <>
              <CaseList
                cases={cases}
                activeFile={activeFile}
                loading={loadingList}
                onSelect={(item) => void loadCase(item.file)}
                onRefresh={loadCases}
              />
              <CaseDetail
                caseData={caseRef.current}
                file={activeFile}
                drafts={drafts}
                yaml={yaml}
                basic={basic ?? { name: '', url: '', goal: '', aiModelName: '', platform: 'Web' }}
                dirty={dirty}
                editable={editable}
                saving={saving}
                onToggleEditable={() => setEditable((prev) => !prev)}
                onSave={save}
                onChangeBasic={(patch) => {
                  if (!basic) return;
                  apply(drafts, { ...basic, ...patch });
                }}
                onEditStep={(index) => setEditing({ open: true, index })}
                onDeleteStep={(index) => {
                  if (!basic) return;
                  apply(drafts.filter((_, i) => i !== index), basic);
                }}
                onAddStep={() => setEditing({ open: true, index: null })}
              />
            </>
          ) : (
            <ReportView dir="" />
          )}
        </div>
      </div>

      <StepEditDrawer
        open={editing.open}
        index={editing.index}
        draft={currentDraft}
        onCancel={() => setEditing({ open: false, index: null })}
        onSubmit={(index, draft) => {
          if (!basic) return;
          if (index === null) apply([...drafts, draft], basic);
          else apply(drafts.map((item, i) => (i === index ? draft : item)), basic);
          setEditing({ open: false, index: null });
        }}
      />
    </AntApp>
  );
}
