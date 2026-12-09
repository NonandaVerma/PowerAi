'use client';

import '@xyflow/react/dist/style.css';
import { Background, Controls, ReactFlow } from '@xyflow/react';
import { useMemo } from 'react';

const LAYER_X = {
  FRONTEND: 40,
  API: 300,
  DOMAIN: 560,
  DATA: 820,
  INFRA: 820,
};

const LAYER_COLORS = {
  FRONTEND: '#3B82F6',
  API: '#06B6D4',
  DOMAIN: '#8B5CF6',
  DATA: '#10B981',
  INFRA: '#F59E0B',
};

export function KnowledgeGraphView({ nodes = [], edges = [] }) {
  const flowData = useMemo(() => {
    const laneCount = {};
    const flowNodes = nodes.slice(0, 60).map((node) => {
      const layer = node.layer || 'DOMAIN';
      const idx = laneCount[layer] || 0;
      laneCount[layer] = idx + 1;
      const color = LAYER_COLORS[layer] || '#64748B';
      return {
        id: node.id,
        position: { x: LAYER_X[layer] ?? 300, y: 40 + idx * 88 },
        data: {
          label: `${node.componentType}: ${node.name}`,
        },
        style: {
          background: '#0F1623',
          color: '#E2E8F0',
          border: `1px solid ${color}`,
          borderRadius: '8px',
          fontSize: '11px',
          fontFamily: 'JetBrains Mono, monospace',
          padding: '8px 10px',
          width: 210,
        },
      };
    });

    const nodeIds = new Set(flowNodes.map((n) => n.id));
    const flowEdges = edges
      .filter((e) => nodeIds.has(e.sourceComponentId) && nodeIds.has(e.targetComponentId))
      .slice(0, 100)
      .map((edge) => ({
        id: edge.id,
        source: edge.sourceComponentId,
        target: edge.targetComponentId,
        label: edge.relationshipType,
        animated: edge.relationshipType === 'CALLS' || edge.relationshipType === 'ROUTES_TO',
        style: { stroke: '#475569' },
        labelStyle: { fill: '#94A3B8', fontSize: 10 },
      }));

    return { flowNodes, flowEdges };
  }, [nodes, edges]);

  if (!nodes.length) {
    return (
      <div className="flex h-72 items-center justify-center rounded-lg border border-dashed border-border text-xs text-slate-400">
        Analyze a repository to construct the Application Knowledge Graph.
      </div>
    );
  }

  return (
    <div className="h-[460px] w-full overflow-hidden rounded-lg border border-border bg-canvas">
      <ReactFlow nodes={flowData.flowNodes} edges={flowData.flowEdges} fitView>
        <Background color="#1E293B" gap={20} />
        <Controls />
      </ReactFlow>
    </div>
  );
}
