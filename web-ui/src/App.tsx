import { useCallback, useEffect, useRef, useState } from 'react';
import { App as AntApp, Button, Drawer, Empty, List, Modal, Segmented, Tag } from 'antd';
import { BarChartOutlined, FileTextOutlined } from '@ant-design/icons';
import { api } from './api/client';
import type { ArtifactReport, CaseSummary, RunResult } from './api/types';
import { basicOf, parseCase, serializeCase, toDrafts, type BasicDraft, type StepDraft } from './lib/case-yaml';
import { CaseList } from './components/CaseList';
import { CaseDetail } from './components/CaseDetail';
import { ReportView } from './components/ReportView';
import { StepEditDrawer } from './components/StepEditDrawer';
import { startupOf } from './components/StartupConfigEditor';

type View = 'cases' | 'reports';
const EMPTY_BASIC: BasicDraft = { name: '', url: '', goal: '', aiModelName: '', platform: 'Web', taskName: '' };

export default function App() {
  const { message, modal } = AntApp.useApp();
  const [view, setView] = useState<View>('cases');
  const [cases, setCases] = useState<CaseSummary[]>([]);
  const [dirs, setDirs] = useState<string[]>([]);
  const [dir, setDir] = useState('');
  const [loadingList, setLoadingList] = useState(false);
  const [loadingCase, setLoadingCase] = useState(false);
  const [activeFile, setActiveFile] = useState('');
  const [taskIndex, setTaskIndex] = useState(0);
  const [draftsByTask, setDraftsByTask] = useState<StepDraft[][]>([]);
  const [basic, setBasic] = useState<BasicDraft | null>(null);
  const [yaml, setYaml] = useState('');
  const [revision, setRevision] = useState(0);
  const [caseData, setCaseData] = useState<ReturnType<typeof parseCase> | null>(null);
  const originalYaml = useRef('');
  const [editable, setEditable] = useState(false);
  const [saving, setSaving] = useState(false);
  const [running, setRunning] = useState(false);
  const [reportRefresh, setReportRefresh] = useState(0);
  const [reportPreview, setReportPreview] = useState<string | null>(null);
  const [runResult, setRunResult] = useState<RunResult | null>(null);
  const [workspace, setWorkspace] = useState('');
  const [history, setHistory] = useState<ArtifactReport[] | null>(null);
  const [editing, setEditing] = useState<{ open: boolean; index: number | null }>({ open: false, index: null });
  const dirty = revision > 0 && yaml !== originalYaml.current;
  const drafts = draftsByTask[taskIndex] ?? [];

  const loadCases = useCallback(async () => {
    setLoadingList(true);
    try {
      const data = await api.listCases(dir);
      setCases(data.cases);
      setDirs(data.dirs);
      setWorkspace(data.root);
    } catch (error) { message.error(error instanceof Error ? error.message : '加载用例失败'); }
    finally { setLoadingList(false); }
  }, [dir, message]);

  const hydrate = useCallback((file: string, content: string) => {
    const parsed = parseCase(content);
    setCaseData(parsed);
    setTaskIndex(0);
    setDraftsByTask(parsed.tasks.map((_, index) => toDrafts(parsed, index)));
    setBasic({ ...basicOf(parsed), startup: startupOf(parsed) });
    setYaml(content);
    setRevision(0);
    originalYaml.current = content;
    setActiveFile(file);
    setEditable(false);
  }, []);

  const loadCase = useCallback(async (file: string) => {
    setLoadingCase(true);
    try {
      const detail = await api.getCase(file);
      hydrate(detail.file, detail.content);
    } catch (error) { message.error(error instanceof Error ? error.message : '读取用例失败'); }
    finally { setLoadingCase(false); }
  }, [hydrate, message]);

  useEffect(() => { void loadCases(); }, [loadCases]);

  const confirmDiscard = useCallback((action: () => void) => {
    if (!dirty) return action();
    modal.confirm({ title: '放弃未保存修改？', content: '切换用例或目录后，这些修改将丢失。', okText: '放弃修改', cancelText: '继续编辑', onOk: action });
  }, [dirty, modal]);


  const apply = (nextByTask: StepDraft[][], nextBasic: BasicDraft) => {
    if (!caseData) return;
    setDraftsByTask(nextByTask);
    setBasic(nextBasic);
    setYaml(serializeCase(caseData, nextByTask, nextBasic));
    setRevision((value) => value + 1);
    setEditable(true);
  };

  const save = async (): Promise<boolean> => {
    if (!activeFile) return false;
    setSaving(true);
    try {
      const saved = await api.saveCase(activeFile, yaml);
      hydrate(activeFile, saved.content);
      message.success(saved.assignedCaseId ? '已保存并分配用例标识，后续报告将持续关联' : '已保存，YAML 原文结构已保留');
      await loadCases();
      return true;
    } catch (error) {
      const text = error instanceof Error ? error.message : '保存失败';
      modal.error({ title: '保存失败', width: 640, content: <pre className="validation-details">{text}</pre> });
      return false;
    } finally { setSaving(false); }
  };

  const execute = async () => {
    if (!activeFile) return;
    setRunning(true);
    try {
      const result: RunResult = await api.runCase(activeFile, taskIndex);
      setReportRefresh((key) => key + 1);
      setRunResult(result);
    } catch (error) {
      const text = error instanceof Error ? error.message : '执行失败';
      modal.error({ title: '无法执行当前用例', width: 640, content: <pre className="validation-details">{text}</pre> });
    }
    finally { setRunning(false); }
  };

  const run = () => {
    if (!activeFile) return;
    if (!dirty) return void execute();
    modal.confirm({
      title: '保存并运行当前任务？',
      content: '将先把当前修改写入原 YAML，再执行当前选中的任务。校验失败时不会运行。',
      okText: '保存并运行',
      cancelText: '取消',
      onOk: async () => { if (await save()) await execute(); },
    });
  };

  const showHistory = async () => {
    const current = cases.find((item) => item.file === activeFile);
    if (!current) return;
    try {
      const result = await api.listArtifacts('artifacts', current.id);
      setHistory(result.reports);
    } catch (error) { message.error(error instanceof Error ? error.message : '读取历史报告失败'); }
  };

  const changeTask = (index: number) => {
    if (caseData && basic) setBasic({ ...basic, taskName: caseData.tasks[index]?.name ?? basic.taskName });
    setTaskIndex(index);
  };

  return (
    <>
      <div className="app-shell">
        <header className="app-header"><div className="brand"><span className="brand-mark">W</span>Web/H5 用例工作台</div><span className="workspace-path" title={workspace}>目录：{workspace}</span><div className="header-right"><Segmented value={view} onChange={(value) => setView(value as View)} options={[{ label: '用例管理', value: 'cases', icon: <FileTextOutlined /> }, { label: '执行报告', value: 'reports', icon: <BarChartOutlined /> }]} /></div></header>
        <div className="app-body">
          {view === 'cases' ? <>
            <CaseList cases={cases} dirs={dirs} dir={dir} activeFile={activeFile} loading={loadingList} onSelect={(item) => confirmDiscard(() => void loadCase(item.file))} onRefresh={() => void loadCases()} onOpenDir={(next) => confirmDiscard(() => setDir(next))} />
            <CaseDetail caseData={caseData} file={activeFile} drafts={drafts} taskIndex={taskIndex} yaml={yaml} basic={basic ?? EMPTY_BASIC} dirty={dirty} editable={editable} saving={saving} loading={loadingCase} running={running} onToggleEditable={() => setEditable(true)} onCancelEdit={() => { if (originalYaml.current) hydrate(activeFile, originalYaml.current); }} onSave={() => void save()} onRun={run} onHistory={() => void showHistory()} onChangeBasic={(patch) => { if (basic) apply(draftsByTask, { ...basic, ...patch }); }} onEditStep={(index) => setEditing({ open: true, index })} onDeleteStep={(index) => { if (basic) apply(draftsByTask.map((items, i) => i === taskIndex ? items.filter((_, step) => step !== index) : items), basic); }} onAddStep={() => setEditing({ open: true, index: null })} onChangeTask={changeTask} />
          </> : <ReportView refreshKey={reportRefresh} previewFile={reportPreview} onPreviewChange={setReportPreview} onOpenCase={(file) => confirmDiscard(() => { setView('cases'); void loadCase(file); })} />}
        </div>
      </div>
      <Modal
        open={Boolean(runResult)}
        title={runResult?.status === 'passed' ? '执行完成' : '执行未通过'}
        width={620}
        onCancel={() => setRunResult(null)}
        footer={<><Button onClick={() => setRunResult(null)}>留在当前用例</Button><Button type="primary" onClick={() => {
          setReportPreview(runResult?.report?.relativePath ?? null);
          setRunResult(null);
          setView('reports');
        }}>查看报告</Button></>}
      >
        {runResult ? <div className="run-result"><p>{runResult.caseName}</p><p>已执行 {runResult.steps.length} 步，通过 {runResult.steps.filter((step) => step.status === 'passed').length} 步。</p>{runResult.error ? <p className="error-text">{runResult.error}</p> : null}{runResult.steps.filter((step) => step.error).map((step) => <p className="error-text" key={step.index}>第 {step.index + 1} 步：{step.error}</p>)}<p className="wrap-text">报告：{runResult.report?.path ?? '未生成'}</p></div> : null}
      </Modal>
      <Drawer title={`历史报告 · ${basic?.name ?? ''}`} open={history !== null} onClose={() => setHistory(null)} width={620}>
        <div className="history-case"><span className="meta-label">所属用例</span><span>{basic?.name}</span><span className="mono">{cases.find((item) => item.file === activeFile)?.id}</span></div>
        {history?.length ? <List dataSource={history} renderItem={(report) => <List.Item actions={[<Button key="open" type="link" onClick={() => { setReportPreview(report.file); setHistory(null); setView('reports'); }}>查看报告</Button>]}><List.Item.Meta title={<span>{new Date(report.startedAt ?? report.modifiedAt).toLocaleString('zh-CN', { hour12: false })} <Tag color={report.status === 'passed' ? 'success' : 'error'}>{report.status === 'passed' ? '通过' : report.status === 'failed' ? '断言失败' : '执行异常'}</Tag></span>} description={`通过 ${report.passedCount ?? '-'} / ${report.stepCount ?? '-'} 步 · ${report.name}`} /></List.Item>} /> : <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="当前用例还没有执行报告；运行后会自动出现在这里" />}
      </Drawer>
      <StepEditDrawer open={editing.open} taskIndex={taskIndex} index={editing.index} draft={editing.index === null ? null : drafts[editing.index] ?? null} onCancel={() => setEditing({ open: false, index: null })} onSubmit={(task, index, draft) => { if (!basic) return; apply(draftsByTask.map((items, i) => i === task ? (index === null ? [...items, draft] : items.map((item, step) => step === index ? draft : item)) : items), basic); setEditing({ open: false, index: null }); }} />
    </>
  );
}
