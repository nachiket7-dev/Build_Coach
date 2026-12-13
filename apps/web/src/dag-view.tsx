import '@xyflow/react/dist/style.css';
import type { TaskDTO, TaskKind } from '@coach/shared';
import {
  Background, BaseEdge, Controls, Handle, MiniMap, Position, ReactFlow, getSmoothStepPath,
  type Edge, type EdgeProps, type Node, type NodeProps,
} from '@xyflow/react';
import { m, useReducedMotion } from 'motion/react';
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { OpticalLed, type HardwareTone } from './hardware-ui';
import { playHardwareTick } from './sound';
import { useTheme, type ThemeMode } from './theme';

const FLOW_PALETTE: Record<ThemeMode, {
  edgeCurrent: string;
  edgeDefault: string;
  edgeGroove: string;
  gridDot: string;
  miniMapNode: string;
  miniMapMask: string;
}> = {
  day: {
    edgeCurrent: '#ea5818',
    edgeDefault: '#858077',
    edgeGroove: 'rgba(25,26,31,0.12)',
    gridDot: 'rgba(25,26,31,0.12)',
    miniMapNode: '#b8b3a8',
    miniMapMask: 'rgba(238,236,231,0.75)',
  },
  night: {
    edgeCurrent: '#f16529',
    edgeDefault: '#625e57',
    edgeGroove: 'rgba(0,0,0,0.45)',
    gridDot: 'rgba(235,233,228,0.14)',
    miniMapNode: '#4d4a44',
    miniMapMask: 'rgba(24,25,28,0.75)',
  },
};

type StepNodeData = {
  task: TaskDTO;
};

type CircuitEdgeData = {
  active: boolean;
  pulseColor: string;
  grooveColor: string;
};

const KIND_LABEL: Record<TaskKind, string> = {
  setup: 'SETUP',
  table: 'SCHEMA',
  auth: 'AUTH',
  resource: 'ROUTES',
  screen: 'UI',
};

function CircuitEdge({
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  style = {},
  data,
}: EdgeProps<Edge<CircuitEdgeData>>) {
  const reducedMotion = useReducedMotion();
  const [edgePath] = getSmoothStepPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
    borderRadius: 6,
  });

  const active = Boolean(data?.active);

  return (
    <>
      <BaseEdge
        path={edgePath}
        style={{
          strokeWidth: active ? 4.5 : 3.2,
          stroke: data?.grooveColor ?? 'rgba(0,0,0,0.2)',
        }}
      />
      <BaseEdge path={edgePath} style={style} />
      {active && !reducedMotion && (
        <circle r="3" fill={data?.pulseColor ?? '#ea5818'}>
          <animateMotion dur="1.8s" repeatCount="indefinite" path={edgePath} />
        </circle>
      )}
    </>
  );
}

function StepNode({ data }: NodeProps<Node<StepNodeData>>) {
  const { task } = data;
  const frame =
    task.status === 'complete' || task.status === 'confirmed'
      ? 'border-[var(--signal-mint)] bg-[var(--signal-mint-soft)]'
      : task.status === 'blocked'
        ? 'border-[var(--signal-crimson)] bg-[var(--signal-crimson-soft)]'
        : task.status === 'needs_work'
          ? 'border-[var(--signal-amber)] bg-[var(--signal-amber-soft)]'
          : task.isCurrent
            ? 'border-[var(--signal-orange)] bg-[var(--chassis-raised)]'
            : 'border-[var(--seam-strong)] bg-[var(--chassis-raised)]';

  const tone: HardwareTone =
    task.status === 'complete' || task.status === 'confirmed'
      ? 'mint'
      : task.status === 'blocked'
        ? 'crimson'
        : task.status === 'needs_work'
          ? 'amber'
          : task.isCurrent
            ? 'orange'
            : 'neutral';

  return (
    <m.div
      initial={{ opacity: 0, scale: 0.96 }}
      animate={{ opacity: 1, scale: 1 }}
      transition={{ duration: 0.18, delay: Math.min(0.24, task.order * 0.022), ease: 'easeOut' }}
      style={{ boxShadow: task.isCurrent ? '0 3px 0 var(--signal-orange), var(--panel-shadow)' : '0 2px 0 var(--key-edge), var(--panel-shadow)' }}
      className={`w-60 rounded-[5px] border p-3 text-left transition hover:-translate-y-0.5 hover:brightness-[1.02] ${frame}`}
    >
      <Handle type="target" position={Position.Left} className="!h-2.5 !w-2.5 !rounded-none !border-[var(--ink)] !bg-[var(--chassis)]" />
      <div className="flex items-center justify-between gap-2 text-[10px]">
        <span className="font-mono font-semibold text-[var(--ink-muted)]">S-{String(task.order).padStart(2, '0')}</span>
        <span className="rounded-[2px] border border-[var(--seam)] bg-[var(--chassis)] px-1.5 py-0.5 font-mono font-medium text-[var(--ink-2)]">
          {KIND_LABEL[task.kind]}
        </span>
      </div>
      <div className="mt-1.5 flex items-center gap-2">
        <OpticalLed tone={tone} pulse={Boolean(task.isCurrent)} />
        <div className="truncate text-xs font-semibold text-[var(--ink)]">{task.title}</div>
      </div>
      <div className="mt-1.5 flex items-center justify-between font-mono text-[11px] text-[var(--ink-muted)]">
        <span>{task.criteriaCount === 0 ? 'MANUAL' : `${task.criteriaCount} CHECKS`}</span>
        {task.isCurrent ? (
          <span className="font-semibold text-[var(--signal-orange)]">ACTIVE</span>
        ) : !task.prereqsComplete && task.status === 'todo' ? (
          <span className="font-semibold text-[var(--signal-amber-ink)]">PREREQS</span>
        ) : null}
      </div>
      <Handle type="source" position={Position.Right} className="!h-2.5 !w-2.5 !rounded-none !border-[var(--ink)] !bg-[var(--chassis)]" />
    </m.div>
  );
}

const nodeTypes = { step: StepNode };
const edgeTypes = { circuit: CircuitEdge };

export function DagView({ projectId, tasks }: { projectId: string; tasks: TaskDTO[] }) {
  const navigate = useNavigate();
  const [theme] = useTheme();
  const palette = FLOW_PALETTE[theme];

  const { nodes, edges } = useMemo(() => {
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const depthMemo = new Map<string, number>();

    const depthOf = (id: string, visiting = new Set<string>()): number => {
      if (depthMemo.has(id)) return depthMemo.get(id)!;
      if (visiting.has(id)) return 0;
      visiting.add(id);
      const t = byId.get(id);
      const deps = (t?.dependsOnIds ?? []).filter((d) => byId.has(d));
      const d = deps.length === 0 ? 0 : Math.max(...deps.map((dep) => depthOf(dep, visiting) + 1));
      depthMemo.set(id, d);
      return d;
    };

    const columns = new Map<number, TaskDTO[]>();
    for (const t of tasks) {
      const col = depthOf(t.id);
      const arr = columns.get(col) ?? [];
      arr.push(t);
      columns.set(col, arr);
    }

    const builtNodes: Node<StepNodeData>[] = [];
    const builtEdges: Edge<CircuitEdgeData>[] = [];

    for (const [col, list] of [...columns.entries()].sort((a, b) => a[0] - b[0])) {
      list.forEach((t, rowIdx) => {
        builtNodes.push({
          id: t.id,
          type: 'step',
          position: { x: col * 300 + 20, y: rowIdx * 124 + 20 },
          data: { task: t },
        });
        const isActiveEdge = Boolean(t.isCurrent || t.status === 'needs_work' || t.status === 'blocked');
        for (const depId of t.dependsOnIds ?? []) {
          if (!byId.has(depId)) continue;
          builtEdges.push({
            id: `${depId}->${t.id}`,
            source: depId,
            target: t.id,
            type: 'circuit',
            data: {
              active: isActiveEdge,
              pulseColor: palette.edgeCurrent,
              grooveColor: palette.edgeGroove,
            },
            style: {
              stroke: isActiveEdge ? palette.edgeCurrent : palette.edgeDefault,
              strokeWidth: isActiveEdge ? 2 : 1.4,
            },
          });
        }
      });
    }

    return { nodes: builtNodes, edges: builtEdges };
  }, [tasks, palette.edgeCurrent, palette.edgeDefault, palette.edgeGroove]);

  return (
    <div className="hw-bay hw-crosshair-grid h-[460px] w-full overflow-hidden rounded-[6px] border border-[var(--seam-strong)]">
      <ReactFlow
        nodes={nodes}
        edges={edges}
        nodeTypes={nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={{ padding: 0.2 }}
        proOptions={{ hideAttribution: true }}
        onNodeClick={(_e, node) => {
          playHardwareTick('tick');
          navigate(`/p/${projectId}/tasks/${node.id}`);
        }}
      >
        <Background color={palette.gridDot} gap={20} size={1} />
        <Controls />
        <MiniMap className="hidden sm:block" nodeColor={palette.miniMapNode} maskColor={palette.miniMapMask} />
      </ReactFlow>
    </div>
  );
}
