'use client';

import { useMemo } from 'react';
import { Background, Controls, ReactFlow } from '@xyflow/react';
import '@xyflow/react/dist/style.css';

const ENTITY_TYPE_BORDER = {
  PROJECT: '#60a5fa',
  MODULE: '#818cf8',
  SOURCE_FILE: '#94a3b8',
  FUNCTION: '#34d399',
  API_ENDPOINT: '#f472b6',
  DATABASE_ENTITY: '#a78bfa',
  DEPENDENCY: '#fb923c',
  INFRASTRUCTURE: '#fbbf24',
  TEST: '#22c55e',
  FINDING: '#f87171',
  SUGGESTION: '#fb7185',
  SOLUTION: '#38bdf8',
  EXECUTION: '#2dd4bf',
  DEPLOYMENT: '#22d3ee',
  METRIC: '#c084fc',
};

export function PersistentKnowledgeGraph({ entities = [], relationships = [], onSelectEntity }) {
  const limitedEntities = useMemo(() => entities.slice(0, 60), [entities]);
  const includedIds = useMemo(() => new Set(limitedEntities.map((e) => e.id)), [limitedEntities]);

  const rfNodes = useMemo(() => {
    const columns = 4;
    return limitedEntities.map((e, idx) => {
      const col = idx % columns;
      const row = Math.floor(idx / columns);
      const borderColor = ENTITY_TYPE_BORDER[e.entityType] || '#64748b';
      const stale = e.validityStatus !== 'CURRENT';
      return {
        id: e.id,
        position: { x: 40 + col * 245, y: 40 + row * 105 },
        data: {
          label: `${e.name}\n[${e.entityType}]${stale ? ` (${e.validityStatus})` : ''}`,
        },
        style: {
          background: stale ? '#1e1b2e' : '#0f172a',
          color: '#e2e8f0',
          border: `1px solid ${borderColor}`,
          borderRadius: '8px',
          fontSize: '11px',
          fontFamily: 'monospace',
          padding: '8px 10px',
          width: 210,
          whiteSpace: 'pre-wrap',
          opacity: stale ? 0.65 : 1,
        },
      };
    });
  }, [limitedEntities]);

  const rfEdges = useMemo(
    () =>
      relationships
        .filter((r) => includedIds.has(r.sourceEntityId) && includedIds.has(r.targetEntityId))
        .slice(0, 120)
        .map((r) => ({
          id: r.id,
          source: r.sourceEntityId,
          target: r.targetEntityId,
          label: r.relationType,
          style: { stroke: r.validityStatus === 'CURRENT' ? '#60a5fa' : '#475569' },
          labelStyle: { fill: '#94a3b8', fontSize: 9 },
        })),
    [relationships, includedIds]
  );

  if (limitedEntities.length === 0) {
    return (
      <div className="flex h-80 items-center justify-center rounded border border-dashed border-border text-xs text-slate-500">
        No Knowledge Graph entities indexed yet. Run incremental or full indexing to build the graph.
      </div>
    );
  }

  return (
    <div className="h-[460px] w-full overflow-hidden rounded border border-border bg-canvas">
      <ReactFlow
        nodes={rfNodes}
        edges={rfEdges}
        fitView
        onNodeClick={(_evt, node) => {
          const found = limitedEntities.find((e) => e.id === node.id);
          if (found && onSelectEntity) onSelectEntity(found);
        }}
      >
        <Background color="#1e293b" gap={20} />
        <Controls />
      </ReactFlow>
    </div>
  );
}
