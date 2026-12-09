/**
 * 用例详情形态适配：把平铺形态的步骤归一回嵌套形态。
 *
 * 背景：平台用例详情接口存在两版返回形态，两版在业务字段上几乎一致（都带 subCaseList / localVars），
 * 唯一差别是步骤树：
 * - 嵌套形态：断言（stepType=5）挂在前一个动作节点的 `caseAssertList` 里、字段名是 `assertContext`，
 *   每个节点还带 `children`；步骤模板引用（stepType=6）原样返回。
 * - 平铺形态：所有步骤平铺返回（断言是独立的 stepType=5 节点、字段名是 `stepContext`），
 *   并且会把模板引用展开成模板内部的实际步骤。
 *
 * 结构评分（structural_score）与自愈（selfheal）都是按嵌套形态写的：评分靠
 * `caseAssertList[].assertContext` 判断有效断言，自愈靠 `assertContext !== undefined` 定位断言节点。
 * 直接切 v2 会让它们把断言数判成 0 / 找不到断言节点。这里做一次等价还原，让这两条链路零改动、
 * 评分回归矩阵仍然成立；其余只读 id / appId / platform / subCaseList 的调用方不需要它。
 */

type AnyRecord = Record<string, any>;

const isPlainObject = (value: unknown): value is AnyRecord =>
  !!value && typeof value === "object" && !Array.isArray(value);

/** v2 断言节点 → v1 断言项（保留 id，自愈按 id 定位） */
function toNestedAssert(step: AnyRecord): AnyRecord {
  const assertItem: AnyRecord = {
    ...step,
    assertContext: step.stepContext,
    stepType: 5,
  };
  delete assertItem.stepContext;
  return assertItem;
}

/** 把一组平铺步骤折回「动作节点 + caseAssertList」形态；已是嵌套形态时原样返回 */
function nestFlatSteps(caseStep: unknown): unknown {
  if (!Array.isArray(caseStep)) return caseStep;
  // 已经是 v1 形态（任一节点带 caseAssertList / children）就不动，避免二次折叠
  const alreadyNested = caseStep.some(
    (step) => isPlainObject(step) && (Array.isArray(step.caseAssertList) || Array.isArray(step.children)),
  );
  if (alreadyNested) return caseStep;

  const nodes: AnyRecord[] = [];
  let lastActionNode: AnyRecord | null = null;
  for (const step of caseStep) {
    if (!isPlainObject(step)) continue;
    if (Number(step.stepType) === 5) {
      // 前面没有动作节点的孤立断言：保留成独立节点，别丢数据
      if (lastActionNode) {
        lastActionNode.caseAssertList.push(toNestedAssert(step));
        continue;
      }
      nodes.push({ ...toNestedAssert(step), caseAssertList: [], children: [] });
      continue;
    }
    const node: AnyRecord = { ...step, caseAssertList: [], children: [] };
    nodes.push(node);
    lastActionNode = node;
  }
  return nodes;
}

/**
 * 归一化一份 detail 响应（`{ status, data }` 信封原样保留）：
 * 主用例与每个子用例的 caseStep 都折回嵌套形态。
 */
export function nestCaseDetailSteps<T>(detailResponse: T): T {
  if (!isPlainObject(detailResponse)) return detailResponse;
  const data = detailResponse.data;
  if (!isPlainObject(data)) return detailResponse;

  if (Array.isArray(data.caseStep)) {
    data.caseStep = nestFlatSteps(data.caseStep);
  }
  if (Array.isArray(data.subCaseList)) {
    for (const subCase of data.subCaseList) {
      if (isPlainObject(subCase) && Array.isArray(subCase.caseStep)) {
        subCase.caseStep = nestFlatSteps(subCase.caseStep);
      }
    }
  }
  return detailResponse;
}
