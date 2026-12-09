'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams } from 'next/navigation';
import { Filter, Search } from 'lucide-react';
import { api } from '@/lib/api-client';
import { PersistentKnowledgeGraph } from '@/components/knowledge/PersistentKnowledgeGraph';
import { Card, StatusBadge } from '@/components/ui/Primitives';

const ENTITY_TYPES = [
  '',
  'PROJECT',
  'MODULE',
  'SOURCE_FILE',
  'FUNCTION',
  'API_ENDPOINT',
  'DATABASE_ENTITY',
  'DEPENDENCY',
  'INFRASTRUCTURE',
  'TEST',
  'FINDING',
  'SUGGESTION',
  'SOLUTION',
  'EXECUTION',
];

export default function ProjectKnowledgeGraphPage() {
  const params = useParams();
  const projectId = params?.projectId;
  const [entities, setEntities] = useState([]);
  const [relationships, setRelationships] = useState([]);
  const [entityType, setEntityType] = useState('');
  const [validityStatus, setValidityStatus] = useState('CURRENT');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedEntity, setSelectedEntity] = useState(null);
  const [entityDetail, setEntityDetail] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const loadGraph = useCallback(async () => {
    if (!projectId) return;
    setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ limit: '80' });
      if (entityType) qs.set('entityType', entityType);
      if (validityStatus) qs.set('validityStatus', validityStatus);
      if (searchTerm.trim()) qs.set('q', searchTerm.trim());

      const [entsData, relsData] = await Promise.all([
        api.getKnowledgeEntities(projectId, qs.toString()),
        api.getKnowledgeRelationships(projectId, 'limit=150'),
      ]);
      setEntities(Array.isArray(entsData?.items) ? entsData.items : []);
      setRelationships(Array.isArray(relsData?.items) ? relsData.items : []);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [projectId, entityType, validityStatus, searchTerm]);

  useEffect(() => {
    loadGraph();
  }, [loadGraph]);

  async function handleInspectEntity(ent) {
    setSelectedEntity(ent);
    try {
      const detail = await api.getKnowledgeEntityDetail(projectId, ent.id);
      setEntityDetail(detail);
    } catch {
      setEntityDetail(null);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <div className="flex items-center gap-2 text-xs text-slate-400">
            <Link href={`/projects/${projectId}/knowledge`} className="hover:text-slate-200">
              Knowledge Overview
            </Link>
            <span>/</span>
            <span className="text-slate-200">Graph Explorer</span>
          </div>
          <h1 className="mt-1 text-lg font-semibold text-slate-100">Persistent Knowledge Graph Explorer</h1>
          <p className="text-xs text-slate-400">
            Filterable bounded structural visualization (renders up to 60 matched entities cleanly) with full edge and provenance inspection.
          </p>
        </div>
        <Link
          href={`/projects/${projectId}/knowledge/memory`}
          className="rounded-md border border-border bg-panel px-3 py-2 text-xs font-medium text-slate-200 hover:bg-slate-800"
        >
          Open Memory Timeline
        </Link>
      </div>

      {error && <div className="rounded border border-rose-500/40 bg-rose-500/10 p-3 text-xs text-rose-300">{error}</div>}

      <Card>
        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1.5 text-xs text-slate-400">
            <Filter className="h-3.5 w-3.5" /> Filters:
          </div>
          <select
            value={entityType}
            onChange={(e) => setEntityType(e.target.value)}
            className="rounded border border-border bg-panel px-2.5 py-1.5 text-xs text-slate-200"
          >
            {ENTITY_TYPES.map((t) => (
              <option key={t || 'ALL'} value={t}>
                {t || 'All Entity Types'}
              </option>
            ))}
          </select>
          <select
            value={validityStatus}
            onChange={(e) => setValidityStatus(e.target.value)}
            className="rounded border border-border bg-panel px-2.5 py-1.5 text-xs text-slate-200"
          >
            <option value="CURRENT">Current Only</option>
            <option value="">All Validity States</option>
            <option value="HISTORICAL">Historical</option>
            <option value="INVALIDATED">Invalidated</option>
          </select>
          <div className="flex flex-1 items-center gap-2">
            <input
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Search name, filePath, symbol..."
              className="w-full max-w-xs rounded border border-border bg-panel px-2.5 py-1.5 text-xs text-slate-100"
            />
            <button
              onClick={loadGraph}
              className="inline-flex items-center gap-1 rounded bg-blue-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-blue-500"
            >
              <Search className="h-3.5 w-3.5" /> Apply
            </button>
          </div>
        </div>
      </Card>

      {loading ? (
        <div className="text-xs text-slate-400">Loading Knowledge Graph nodes and relationships...</div>
      ) : (
        <PersistentKnowledgeGraph
          entities={entities}
          relationships={relationships}
          onSelectEntity={handleInspectEntity}
        />
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        <Card title={`Matched Entities (${entities.length})`} className="lg:col-span-2">
          <div className="max-h-96 divide-y divide-border overflow-y-auto text-xs">
            {entities.length === 0 ? (
              <div className="py-4 text-slate-500">No matching entities found.</div>
            ) : (
              entities.map((e) => (
                <button
                  key={e.id}
                  onClick={() => handleInspectEntity(e)}
                  className={`flex w-full items-center justify-between gap-3 py-2 text-left hover:bg-panel/60 ${
                    selectedEntity?.id === e.id ? 'bg-blue-600/10' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <div className="truncate font-mono font-medium text-slate-200">{e.name}</div>
                    <div className="truncate text-[11px] text-slate-500">
                      {e.filePath || e.entityKey} {e.moduleName ? `· ${e.moduleName}` : ''}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-1.5">
                    <StatusBadge status={e.entityType} />
                    <StatusBadge status={e.provenance} />
                  </div>
                </button>
              ))
            )}
          </div>
        </Card>

        <Card title="Node & Edge Inspector">
          {!selectedEntity ? (
            <div className="text-xs text-slate-500">
              Click any graph node or entity row to inspect provenance, file coordinates, and relationships.
            </div>
          ) : (
            <div className="space-y-3 text-xs">
              <div>
                <div className="font-mono font-semibold text-slate-100">{selectedEntity.name}</div>
                <div className="mt-1 flex flex-wrap gap-1.5">
                  <StatusBadge status={selectedEntity.entityType} />
                  <StatusBadge status={selectedEntity.provenance} />
                  <StatusBadge status={selectedEntity.validityStatus} />
                </div>
              </div>
              <div className="space-y-1 rounded border border-border bg-panel p-2.5 font-mono text-[11px] text-slate-300">
                <div>Key: {selectedEntity.entityKey}</div>
                {selectedEntity.filePath && <div>File: {selectedEntity.filePath}</div>}
                {selectedEntity.moduleName && <div>Module: {selectedEntity.moduleName}</div>}
                <div>Confidence: {selectedEntity.confidence}</div>
              </div>
              {entityDetail?.entity && (
                <>
                  <div>
                    <div className="font-semibold text-slate-200">
                      Outgoing ({entityDetail.entity.outgoingRelations?.length || 0})
                    </div>
                    <ul className="mt-1 space-y-1 text-[11px] text-slate-400">
                      {(entityDetail.entity.outgoingRelations || []).map((rel) => (
                        <li key={rel.id}>
                          <span className="text-blue-300">{rel.relationType}</span> → {rel.targetEntity?.name || rel.targetEntityId}
                        </li>
                      ))}
                    </ul>
                  </div>
                  <div>
                    <div className="font-semibold text-slate-200">
                      Incoming ({entityDetail.entity.incomingRelations?.length || 0})
                    </div>
                    <ul className="mt-1 space-y-1 text-[11px] text-slate-400">
                      {(entityDetail.entity.incomingRelations || []).map((rel) => (
                        <li key={rel.id}>
                          {rel.sourceEntity?.name || rel.sourceEntityId} → <span className="text-emerald-300">{rel.relationType}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </>
              )}
            </div>
          )}
        </Card>
      </div>
    </div>
  );
}
