export const IR_BUDGET = Object.freeze({
  nodes: 10_000,
  instructionsPerNode: 10_000,
  instructions: 1_000_000,
  edges: 50_000,
  textBytes: 16 * 1024,
  conditionDepth: 16,
  castParamsBytes: 4 * 1024,
  choiceOptions: 64,
  setOps: 1024,
});

const isObj = (x) => typeof x === 'object' && x !== null && !Array.isArray(x);
const utf8Bytes = (s) => Buffer.byteLength(s, 'utf8');

function checkStaticBudget(doc) {
  if (!isObj(doc)) return undefined;

  if (isObj(doc.nodes)) {
    const nodes = Object.values(doc.nodes);
    if (nodes.length > IR_BUDGET.nodes) {
      return `节点数超过 ${IR_BUDGET.nodes}`;
    }
    let totalIns = 0;
    for (const node of nodes) {
      if (!isObj(node) || !Array.isArray(node.body)) continue;
      if (node.body.length > IR_BUDGET.instructionsPerNode) {
        return `单节点指令数超过 ${IR_BUDGET.instructionsPerNode}`;
      }
      totalIns += node.body.length;
      if (totalIns > IR_BUDGET.instructions) {
        return `剧本图指令总数超过 ${IR_BUDGET.instructions}`;
      }
      for (const ins of node.body) {
        if (!isObj(ins) || !isObj(ins.args)) continue;
        if (
          ins.op === 'core:choice' &&
          Array.isArray(ins.args.options) &&
          ins.args.options.length > IR_BUDGET.choiceOptions
        ) {
          return `core:choice 选项数超过 ${IR_BUDGET.choiceOptions}`;
        }
        if (
          ins.op === 'core:set' &&
          Array.isArray(ins.args.ops) &&
          ins.args.ops.length > IR_BUDGET.setOps
        ) {
          return `core:set 操作数超过 ${IR_BUDGET.setOps}`;
        }
      }
    }
  }

  if (Array.isArray(doc.edges) && doc.edges.length > IR_BUDGET.edges) {
    return `边数量超过 ${IR_BUDGET.edges}`;
  }

  const MAX_STRUCT_DEPTH = 64;
  let problem;
  const walk = (val, depth, structDepth = 0) => {
    if (problem) return;
    if (structDepth > MAX_STRUCT_DEPTH) {
      problem = `数据结构嵌套深度超过 ${MAX_STRUCT_DEPTH}`;
      return;
    }
    if (typeof val === 'string') {
      if (utf8Bytes(val) > IR_BUDGET.textBytes) {
        problem = `单条文本超过 ${IR_BUDGET.textBytes} 字节`;
      }
      return;
    }
    if (Array.isArray(val)) {
      if (val.length > 0 && val.every((r) => isObj(r) && typeof r.text === 'string')) {
        const sum = val.reduce((acc, r) => acc + utf8Bytes(r.text), 0);
        if (sum > IR_BUDGET.textBytes) {
          problem = `富文本数组总长度超过 ${IR_BUDGET.textBytes} 字节`;
        }
      }
      for (const item of val) walk(item, depth, structDepth + 1);
      return;
    }
    if (isObj(val)) {
      const nested =
        Object.hasOwn(val, 'all') || Object.hasOwn(val, 'any') || Object.hasOwn(val, 'not');
      const nextDepth = nested ? depth + 1 : depth;
      if (nextDepth > IR_BUDGET.conditionDepth) {
        problem = `条件嵌套深度超过 ${IR_BUDGET.conditionDepth}`;
        return;
      }
      for (const child of Object.values(val)) walk(child, nextDepth, structDepth + 1);
    }
  };
  walk(doc, 0, 0);
  return problem;
}

/**
 * 校验内部剧本 IR v1 的预算约束（INV-IR-007）与图拓扑/引用/版本约束（INV-IR-001..006）。
 */
export function evaluateScriptIr(graph) {
  const errors = new Set();

  if (checkStaticBudget(graph)) {
    errors.add('IR_BUDGET_EXCEEDED');
  }

  if (!isObj(graph) || !isObj(graph.nodes)) {
    errors.add('IR_SCHEMA_INVALID');
    return { ok: false, errors: [...errors] };
  }

  const nodes = graph.nodes;
  if (typeof graph.entry !== 'string' || !Object.hasOwn(nodes, graph.entry)) {
    errors.add('IR_ENTRY_NOT_FOUND');
  }

  const edgeIds = new Map();
  for (const edge of Array.isArray(graph.edges) ? graph.edges : []) {
    if (!isObj(edge)) continue;
    if (typeof edge.from !== 'string' || !Object.hasOwn(nodes, edge.from)) {
      errors.add('IR_EDGE_NODE_NOT_FOUND');
    }
    if (
      typeof edge.to === 'string' &&
      !edge.to.includes('#') &&
      !Object.hasOwn(nodes, edge.to)
    ) {
      errors.add('IR_EDGE_NODE_NOT_FOUND');
    }
    if (edge.id !== undefined) {
      if (edge.id === 'continue' || edgeIds.has(edge.id)) {
        errors.add('IR_EDGE_ID_INVALID_OR_DUPLICATE');
      } else {
        edgeIds.set(edge.id, edge);
      }
    }
  }

  const minorVer = typeof graph.ir === 'string' ? Number(graph.ir.split('.')[1] ?? 0) : 0;

  for (const [nodeId, node] of Object.entries(nodes)) {
    if (!isObj(node) || !Array.isArray(node.body)) continue;
    const labels = new Set();
    for (const ins of node.body) {
      if (isObj(ins) && ins.label !== undefined) {
        if (labels.has(ins.label)) {
          errors.add('IR_JUMP_LABEL_NOT_FOUND');
        }
        labels.add(ins.label);
      }
    }
    for (const ins of node.body) {
      if (!isObj(ins)) continue;
      const args = isObj(ins.args) ? ins.args : {};
      if (ins.op === 'core:cast' && args.params !== undefined) {
        if (minorVer < 1 || utf8Bytes(JSON.stringify(args.params)) > IR_BUDGET.castParamsBytes) {
          errors.add('IR_CAST_PARAMS_VERSION_OR_SIZE');
        }
      }
      if (ins.op === 'core:jump' || ins.op === 'core:jump-if') {
        if (typeof args.to !== 'string' || !labels.has(args.to)) {
          errors.add('IR_JUMP_LABEL_NOT_FOUND');
        }
      }
      if (ins.op === 'core:choice' && Array.isArray(args.options)) {
        for (const opt of args.options) {
          if (!isObj(opt) || opt.edge === 'continue') continue;
          const targetEdge = edgeIds.get(opt.edge);
          if (!targetEdge || targetEdge.from !== nodeId) {
            errors.add('IR_CHOICE_EDGE_INVALID');
          }
        }
      }
    }
  }

  return {
    ok: errors.size === 0,
    errors: [...errors],
  };
}
