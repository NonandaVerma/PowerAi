import ast
import hashlib
import json
import re
from pathlib import Path
from typing import Any
from app.analyzers.code_quality import run_static_and_security_scan
from app.analyzers.repo_ingestor import ingest_repository, list_source_files
from app.models.contracts import (
    KnowledgeEntityCandidate,
    KnowledgeIndexRequest,
    KnowledgeIndexResponse,
    KnowledgeRelationshipCandidate,
)

JS_EXTENSIONS = {".js", ".jsx", ".ts", ".tsx", ".mjs", ".cjs"}
PY_EXTENSIONS = {".py"}

IMPORT_RE = re.compile(r"""(?:import\s+[\s\S]*?\s+from\s+|require\(\s*)['"]([^'"]+)['"]""")
JS_FUNC_RE = re.compile(
    r"""(?:export\s+(?:async\s+)?function\s+|(?:async\s+)?function\s+|export\s+const\s+|const\s+)([A-Za-z_][A-Za-z0-9_]*)\s*(?:=\s*(?:async\s+)?\([^)]*\)\s*=>|\()"""
)
EXPRESS_ROUTE_RE = re.compile(
    r"""\b(?:app|router)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]""",
    re.IGNORECASE,
)
FASTAPI_ROUTE_RE = re.compile(
    r"""@(?:app|router)\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]""",
    re.IGNORECASE,
)
FETCH_API_RE = re.compile(r"""fetch\(\s*['"`]([^'"`]*\/api\/[^'"`]*)['"`]""")
PRISMA_ACCESS_RE = re.compile(
    r"""\bprisma\.([A-Za-z0-9_]+)\.(findMany|findFirst|findUnique|count|aggregate|create|update|updateMany|upsert|delete|deleteMany)\b"""
)
MONGOOSE_MODEL_RE = re.compile(r"""mongoose\.model\(\s*['"]([^'"]+)['"]""")
PRISMA_MODEL_RE = re.compile(r"""^model\s+([A-Za-z0-9_]+)\s*\{""", re.MULTILINE)
SQL_READ_RE = re.compile(r"""\bFROM\s+([A-Za-z_][A-Za-z0-9_]*)""", re.IGNORECASE)
SQL_WRITE_RE = re.compile(r"""\b(?:INSERT\s+INTO|UPDATE|DELETE\s+FROM)\s+([A-Za-z_][A-Za-z0-9_]*)""", re.IGNORECASE)


def _sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()[:16]


def _derive_module_name(rel_path: str) -> str:
    parts = [p for p in rel_path.split("/") if p]
    if len(parts) <= 1:
        return Path(rel_path).stem.lower()
    # Prefer domain sub-module after src/app/modules/services/routes/components if present
    for marker in ("modules", "services", "routes", "controllers", "components", "app"):
        if marker in parts:
            idx = parts.index(marker)
            if idx + 1 < len(parts):
                seg = parts[idx + 1]
                return Path(seg).stem.lower() if idx + 1 == len(parts) - 1 else seg.lower()
    if parts[0] in {"src", "apps", "services", "lib"} and len(parts) >= 2:
        seg = parts[1]
        return Path(seg).stem.lower() if len(parts) == 2 else seg.lower()
    return parts[0].lower()


def _detect_layer(rel_path: str) -> str:
    low = rel_path.lower()
    if any(k in low for k in ("apps/web", "components/", "pages/", "frontend", ".jsx", ".tsx")):
        return "FRONTEND"
    if any(k in low for k in ("route", "controller", "api/", "endpoint", "main.py")):
        return "API"
    if any(k in low for k in ("schema.prisma", "model", "migration", ".sql")):
        return "DATA"
    if any(k in low for k in ("docker", "temporal", "infra/", "worker", "config")):
        return "INFRA"
    return "DOMAIN"


def _is_test_file(rel_path: str) -> bool:
    low = rel_path.lower()
    name = Path(rel_path).name.lower()
    return (
        "test" in name
        or ".spec." in name
        or "/tests/" in low
        or "/__tests__/" in low
        or low.startswith("tests/")
    )


def _resolve_relative_import(repo_root: Path, current_file: Path, spec: str, known_rel: set[str]) -> str | None:
    base = (current_file.parent / spec).resolve()
    candidates = [base]
    for ext in (".js", ".jsx", ".ts", ".tsx", ".mjs", ".py"):
        candidates.append(Path(str(base) + ext))
        candidates.append(base / f"index{ext}")
    for cand in candidates:
        try:
            rel = cand.relative_to(repo_root.resolve()).as_posix()
        except ValueError:
            continue
        if rel in known_rel:
            return rel
    return None


def index_repository_knowledge(req: KnowledgeIndexRequest) -> KnowledgeIndexResponse:
    repo_path, commit_sha = ingest_repository(
        project_id=req.project_id,
        clone_url=req.clone_url,
        provider=req.provider,
        branch=req.branch,
        github_token=req.github_token,
    )
    all_files = list_source_files(repo_path)
    prev_hashes = dict(req.previous_file_hashes or {})

    current_hashes: dict[str, str] = {}
    file_by_rel: dict[str, Path] = {}
    for fpath in all_files:
        rel = fpath.relative_to(repo_path).as_posix()
        try:
            raw = fpath.read_bytes()
        except Exception:
            continue
        current_hashes[rel] = _sha256_bytes(raw)
        file_by_rel[rel] = fpath

    known_rel = set(current_hashes.keys())
    deleted_files = sorted(set(prev_hashes.keys()) - known_rel)

    if req.mode == "INCREMENTAL" and prev_hashes:
        added_files = [r for r in sorted(known_rel) if r not in prev_hashes]
        modified_files = [r for r in sorted(known_rel) if r in prev_hashes and prev_hashes[r] != current_hashes[r]]
        changed_rel = set(added_files) | set(modified_files)
    else:
        added_files = sorted(known_rel)
        modified_files = []
        changed_rel = known_rel

    entities_map: dict[str, KnowledgeEntityCandidate] = {}
    rels_map: dict[tuple[str, str, str], KnowledgeRelationshipCandidate] = {}
    limitations: list[str] = []

    def add_entity(ent: KnowledgeEntityCandidate) -> None:
        if ent.entity_key not in entities_map:
            entities_map[ent.entity_key] = ent

    def add_rel(rel: KnowledgeRelationshipCandidate) -> None:
        key = (rel.source_key, rel.target_key, rel.relation_type)
        if key not in rels_map:
            rels_map[key] = rel

    # Always preserve root project node
    proj_key = f"project:{req.project_id}"
    add_entity(
        KnowledgeEntityCandidate(
            entity_key=proj_key,
            entity_type="PROJECT",
            name=req.project_name or "Application Root",
            layer="DOMAIN",
            commit_sha=commit_sha,
            provenance="SOURCE_VERIFIED",
            extraction_method="REPOSITORY_INDEX",
            confidence=1.0,
            summary=f"Indexed repository ({len(all_files)} files) at commit {commit_sha or 'workspace'}.",
        )
    )

    # First pass for manifest/schema-wide DB & dependency keys so incremental files can resolve targets
    model_names: dict[str, str] = {}
    skipped_minified = 0

    for rel in sorted(known_rel):
        fpath = file_by_rel[rel]
        if fpath.name == "schema.prisma":
            text = fpath.read_text(encoding="utf-8", errors="ignore")
            for m in PRISMA_MODEL_RE.finditer(text):
                mname = m.group(1)
                mkey = f"db:{mname.lower()}"
                model_names[mname.lower()] = mkey
                if rel in changed_rel or req.mode == "FULL":
                    add_entity(
                        KnowledgeEntityCandidate(
                            entity_key=mkey,
                            entity_type="DATABASE_ENTITY",
                            name=mname,
                            module_name="database",
                            file_path=rel,
                            layer="DATA",
                            content_hash=current_hashes[rel],
                            commit_sha=commit_sha,
                            provenance="SOURCE_VERIFIED",
                            extraction_method="SCHEMA_PARSER",
                            confidence=0.98,
                            summary=f"Prisma model {mname} defined in {rel}.",
                        )
                    )
                    add_rel(
                        KnowledgeRelationshipCandidate(
                            source_key=proj_key,
                            target_key=mkey,
                            relation_type="CONTAINS",
                            provenance="SOURCE_VERIFIED",
                            extraction_method="SCHEMA_PARSER",
                            confidence=0.98,
                            evidence_file=rel,
                            commit_sha=commit_sha,
                        )
                    )

    # Extract changed/added files in detail
    target_paths_for_scan: list[Path] = []
    for rel in sorted(changed_rel):
        fpath = file_by_rel[rel]
        ext = fpath.suffix.lower()
        chash = current_hashes[rel]
        layer = _detect_layer(rel)
        mod_name = _derive_module_name(rel)
        mod_key = f"module:{mod_name}"

        add_entity(
            KnowledgeEntityCandidate(
                entity_key=mod_key,
                entity_type="MODULE",
                name=mod_name,
                module_name=mod_name,
                layer=layer,
                commit_sha=commit_sha,
                provenance="INFERRED",
                extraction_method="DIRECTORY_MODULE_GROUPING",
                confidence=0.85,
                summary=f"Logical application module '{mod_name}' ({layer} layer).",
            )
        )
        add_rel(
            KnowledgeRelationshipCandidate(
                source_key=proj_key,
                target_key=mod_key,
                relation_type="CONTAINS",
                provenance="INFERRED",
                extraction_method="DIRECTORY_MODULE_GROUPING",
                confidence=0.85,
                commit_sha=commit_sha,
            )
        )

        is_test = _is_test_file(rel)
        file_key = f"test:{rel}" if is_test else f"file:{rel}"
        file_type = "TEST" if is_test else "SOURCE_FILE"

        add_entity(
            KnowledgeEntityCandidate(
                entity_key=file_key,
                entity_type=file_type,
                name=fpath.name,
                module_name=mod_name,
                file_path=rel,
                layer=layer,
                content_hash=chash,
                commit_sha=commit_sha,
                provenance="SOURCE_VERIFIED",
                extraction_method="FILESYSTEM_SHA256",
                confidence=1.0,
                summary=f"{'Test' if is_test else 'Source'} file {rel}.",
            )
        )
        add_rel(
            KnowledgeRelationshipCandidate(
                source_key=file_key,
                target_key=mod_key,
                relation_type="BELONGS_TO",
                provenance="SOURCE_VERIFIED",
                extraction_method="DIRECTORY_MODULE_GROUPING",
                confidence=0.9,
                evidence_file=rel,
                commit_sha=commit_sha,
            )
        )

        # Skip deep parsing on minified assets
        if ".min." in fpath.name.lower():
            skipped_minified += 1
            continue

        content = fpath.read_text(encoding="utf-8", errors="ignore")
        if len(content) > 250_000:
            skipped_minified += 1
            continue

        target_paths_for_scan.append(fpath)

        # Package manifests -> Dependencies
        if fpath.name == "package.json":
            try:
                pkg = json.loads(content)
                deps = {**pkg.get("dependencies", {}), **pkg.get("devDependencies", {})}
                for dep_name, ver in list(deps.items())[:80]:
                    dkey = f"dep:npm:{dep_name}"
                    add_entity(
                        KnowledgeEntityCandidate(
                            entity_key=dkey,
                            entity_type="DEPENDENCY",
                            name=dep_name,
                            module_name="dependencies",
                            file_path=rel,
                            layer="INFRA",
                            commit_sha=commit_sha,
                            provenance="SOURCE_VERIFIED",
                            extraction_method="MANIFEST_PARSER",
                            confidence=1.0,
                            summary=f"npm package {dep_name} ({ver}).",
                            metadata={"ecosystem": "npm", "version": str(ver)},
                        )
                    )
                    add_rel(
                        KnowledgeRelationshipCandidate(
                            source_key=proj_key,
                            target_key=dkey,
                            relation_type="DEPENDS_ON",
                            provenance="SOURCE_VERIFIED",
                            extraction_method="MANIFEST_PARSER",
                            confidence=1.0,
                            evidence_file=rel,
                            commit_sha=commit_sha,
                        )
                    )
            except Exception:
                pass

        if fpath.name == "requirements.txt":
            for line in content.splitlines()[:80]:
                cleaned = line.strip()
                if not cleaned or cleaned.startswith("#"):
                    continue
                pkg_name = re.split(r"[=<>!~]", cleaned)[0].strip()
                if pkg_name:
                    dkey = f"dep:py:{pkg_name}"
                    add_entity(
                        KnowledgeEntityCandidate(
                            entity_key=dkey,
                            entity_type="DEPENDENCY",
                            name=pkg_name,
                            module_name="dependencies",
                            file_path=rel,
                            layer="INFRA",
                            commit_sha=commit_sha,
                            provenance="SOURCE_VERIFIED",
                            extraction_method="MANIFEST_PARSER",
                            confidence=1.0,
                            summary=f"Python package {pkg_name} ({cleaned}).",
                            metadata={"ecosystem": "pypi", "spec": cleaned},
                        )
                    )
                    add_rel(
                        KnowledgeRelationshipCandidate(
                            source_key=proj_key,
                            target_key=dkey,
                            relation_type="DEPENDS_ON",
                            provenance="SOURCE_VERIFIED",
                            extraction_method="MANIFEST_PARSER",
                            confidence=1.0,
                            evidence_file=rel,
                            commit_sha=commit_sha,
                        )
                    )

        # Python AST Extraction
        if ext in PY_EXTENSIONS:
            try:
                tree = ast.parse(content)
                for node in ast.walk(tree):
                    if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                        fkey = f"func:{rel}#{node.name}"
                        add_entity(
                            KnowledgeEntityCandidate(
                                entity_key=fkey,
                                entity_type="FUNCTION",
                                name=f"{node.name}()",
                                module_name=mod_name,
                                file_path=rel,
                                symbol_name=node.name,
                                layer=layer,
                                content_hash=chash,
                                commit_sha=commit_sha,
                                provenance="SOURCE_VERIFIED",
                                extraction_method="AST_PYTHON",
                                confidence=0.98,
                                summary=f"Python function {node.name}() in {rel}:{node.lineno}.",
                            )
                        )
                        add_rel(
                            KnowledgeRelationshipCandidate(
                                source_key=file_key,
                                target_key=fkey,
                                relation_type="CONTAINS",
                                provenance="SOURCE_VERIFIED",
                                extraction_method="AST_PYTHON",
                                confidence=0.98,
                                evidence_file=rel,
                                evidence_line=node.lineno,
                                commit_sha=commit_sha,
                            )
                        )
                    elif isinstance(node, ast.ImportFrom) and node.module:
                        mod_target = node.module.replace(".", "/") + ".py"
                        matched = next((k for k in known_rel if k.endswith(mod_target)), None)
                        if matched:
                            tkey = f"file:{matched}"
                            add_rel(
                                KnowledgeRelationshipCandidate(
                                    source_key=file_key,
                                    target_key=tkey,
                                    relation_type="IMPORTS",
                                    provenance="SOURCE_VERIFIED",
                                    extraction_method="AST_PYTHON",
                                    confidence=0.95,
                                    evidence_file=rel,
                                    evidence_line=node.lineno,
                                    commit_sha=commit_sha,
                                )
                            )
                            if is_test:
                                add_rel(
                                    KnowledgeRelationshipCandidate(
                                        source_key=tkey,
                                        target_key=file_key,
                                        relation_type="TESTED_BY",
                                        provenance="SOURCE_VERIFIED",
                                        extraction_method="AST_PYTHON",
                                        confidence=0.92,
                                        evidence_file=rel,
                                        evidence_line=node.lineno,
                                        commit_sha=commit_sha,
                                    )
                                )
                for match in FASTAPI_ROUTE_RE.finditer(content):
                    method, route_path = match.group(1).upper(), match.group(2)
                    line_no = content[: match.start()].count("\n") + 1
                    rkey = f"api:{method}:{route_path}"
                    add_entity(
                        KnowledgeEntityCandidate(
                            entity_key=rkey,
                            entity_type="API_ENDPOINT",
                            name=f"{method} {route_path}",
                            module_name=mod_name,
                            file_path=rel,
                            layer="API",
                            commit_sha=commit_sha,
                            provenance="SOURCE_VERIFIED",
                            extraction_method="AST_ROUTE_PATTERN",
                            confidence=0.95,
                            summary=f"FastAPI route {method} {route_path} defined in {rel}:{line_no}.",
                        )
                    )
                    add_rel(
                        KnowledgeRelationshipCandidate(
                            source_key=file_key,
                            target_key=rkey,
                            relation_type="EXPOSES",
                            provenance="SOURCE_VERIFIED",
                            extraction_method="AST_ROUTE_PATTERN",
                            confidence=0.95,
                            evidence_file=rel,
                            evidence_line=line_no,
                            commit_sha=commit_sha,
                        )
                    )
            except SyntaxError:
                pass

        # JS / TS Structured Extraction
        if ext in JS_EXTENSIONS:
            for match in IMPORT_RE.finditer(content):
                spec = match.group(1)
                line_no = content[: match.start()].count("\n") + 1
                if spec.startswith("."):
                    resolved_rel = _resolve_relative_import(repo_path, fpath, spec, known_rel)
                    if resolved_rel:
                        tkey = f"test:{resolved_rel}" if _is_test_file(resolved_rel) else f"file:{resolved_rel}"
                        add_rel(
                            KnowledgeRelationshipCandidate(
                                source_key=file_key,
                                target_key=tkey,
                                relation_type="IMPORTS",
                                provenance="SOURCE_VERIFIED",
                                extraction_method="STRUCTURED_JS_PARSER",
                                confidence=0.92,
                                evidence_file=rel,
                                evidence_line=line_no,
                                commit_sha=commit_sha,
                            )
                        )
                        if is_test and not _is_test_file(resolved_rel):
                            add_rel(
                                KnowledgeRelationshipCandidate(
                                    source_key=tkey,
                                    target_key=file_key,
                                    relation_type="TESTED_BY",
                                    provenance="SOURCE_VERIFIED",
                                    extraction_method="STRUCTURED_JS_PARSER",
                                    confidence=0.9,
                                    evidence_file=rel,
                                    evidence_line=line_no,
                                    commit_sha=commit_sha,
                                )
                            )
                elif not spec.startswith("@/") and not spec.startswith("node:"):
                    pkg_root = spec.split("/")[0] if not spec.startswith("@") else "/".join(spec.split("/")[:2])
                    add_rel(
                        KnowledgeRelationshipCandidate(
                            source_key=file_key,
                            target_key=f"dep:npm:{pkg_root}",
                            relation_type="USES",
                            provenance="SOURCE_VERIFIED",
                            extraction_method="STRUCTURED_JS_PARSER",
                            confidence=0.9,
                            evidence_file=rel,
                            evidence_line=line_no,
                            commit_sha=commit_sha,
                        )
                    )

            for match in JS_FUNC_RE.finditer(content):
                fn_name = match.group(1)
                if fn_name in {"if", "for", "while", "switch", "catch"}:
                    continue
                line_no = content[: match.start()].count("\n") + 1
                fkey = f"func:{rel}#{fn_name}"
                add_entity(
                    KnowledgeEntityCandidate(
                        entity_key=fkey,
                        entity_type="FUNCTION",
                        name=f"{fn_name}()",
                        module_name=mod_name,
                        file_path=rel,
                        symbol_name=fn_name,
                        layer=layer,
                        content_hash=chash,
                        commit_sha=commit_sha,
                        provenance="SOURCE_VERIFIED",
                        extraction_method="STRUCTURED_JS_PARSER",
                        confidence=0.88,
                        summary=f"Function/handler {fn_name}() in {rel}:{line_no}.",
                    )
                )
                add_rel(
                    KnowledgeRelationshipCandidate(
                        source_key=file_key,
                        target_key=fkey,
                        relation_type="CONTAINS",
                        provenance="SOURCE_VERIFIED",
                        extraction_method="STRUCTURED_JS_PARSER",
                        confidence=0.88,
                        evidence_file=rel,
                        evidence_line=line_no,
                        commit_sha=commit_sha,
                    )
                )

            for match in EXPRESS_ROUTE_RE.finditer(content):
                method, route_path = match.group(1).upper(), match.group(2)
                line_no = content[: match.start()].count("\n") + 1
                rkey = f"api:{method}:{route_path}"
                add_entity(
                    KnowledgeEntityCandidate(
                        entity_key=rkey,
                        entity_type="API_ENDPOINT",
                        name=f"{method} {route_path}",
                        module_name=mod_name,
                        file_path=rel,
                        layer="API",
                        commit_sha=commit_sha,
                        provenance="SOURCE_VERIFIED",
                        extraction_method="STRUCTURED_JS_PARSER",
                        confidence=0.94,
                        summary=f"HTTP route {method} {route_path} in {rel}:{line_no}.",
                    )
                )
                add_rel(
                    KnowledgeRelationshipCandidate(
                        source_key=file_key,
                        target_key=rkey,
                        relation_type="EXPOSES",
                        provenance="SOURCE_VERIFIED",
                        extraction_method="STRUCTURED_JS_PARSER",
                        confidence=0.94,
                        evidence_file=rel,
                        evidence_line=line_no,
                        commit_sha=commit_sha,
                    )
                )

            for match in FETCH_API_RE.finditer(content):
                called_api = match.group(1)
                line_no = content[: match.start()].count("\n") + 1
                rkey = f"api:ANY:{called_api}"
                add_entity(
                    KnowledgeEntityCandidate(
                        entity_key=rkey,
                        entity_type="API_ENDPOINT",
                        name=called_api,
                        module_name=mod_name,
                        layer="API",
                        commit_sha=commit_sha,
                        provenance="INFERRED",
                        extraction_method="CALL_SITE_EXTRACTOR",
                        confidence=0.78,
                        summary=f"Client API call target '{called_api}' observed in {rel}:{line_no}.",
                    )
                )
                add_rel(
                    KnowledgeRelationshipCandidate(
                        source_key=file_key,
                        target_key=rkey,
                        relation_type="CALLS",
                        provenance="INFERRED",
                        extraction_method="CALL_SITE_EXTRACTOR",
                        confidence=0.78,
                        evidence_file=rel,
                        evidence_line=line_no,
                        commit_sha=commit_sha,
                    )
                )

            for match in MONGOOSE_MODEL_RE.finditer(content):
                mname = match.group(1)
                line_no = content[: match.start()].count("\n") + 1
                mkey = f"db:{mname.lower()}"
                model_names[mname.lower()] = mkey
                add_entity(
                    KnowledgeEntityCandidate(
                        entity_key=mkey,
                        entity_type="DATABASE_ENTITY",
                        name=mname,
                        module_name="database",
                        file_path=rel,
                        layer="DATA",
                        commit_sha=commit_sha,
                        provenance="SOURCE_VERIFIED",
                        extraction_method="STRUCTURED_JS_PARSER",
                        confidence=0.95,
                        summary=f"Mongoose model {mname} in {rel}:{line_no}.",
                    )
                )

            for match in PRISMA_ACCESS_RE.finditer(content):
                model_prop, op = match.group(1), match.group(2)
                line_no = content[: match.start()].count("\n") + 1
                mkey = model_names.get(model_prop.lower(), f"db:{model_prop.lower()}")
                if mkey not in entities_map:
                    add_entity(
                        KnowledgeEntityCandidate(
                            entity_key=mkey,
                            entity_type="DATABASE_ENTITY",
                            name=model_prop,
                            module_name="database",
                            layer="DATA",
                            commit_sha=commit_sha,
                            provenance="INFERRED",
                            extraction_method="PRISMA_CLIENT_USAGE",
                            confidence=0.84,
                            summary=f"Database entity '{model_prop}' referenced via Prisma client in {rel}.",
                        )
                    )
                rel_type = "READS_FROM" if op.startswith(("find", "count", "aggregate")) else "WRITES_TO"
                add_rel(
                    KnowledgeRelationshipCandidate(
                        source_key=file_key,
                        target_key=mkey,
                        relation_type=rel_type,
                        provenance="SOURCE_VERIFIED",
                        extraction_method="PRISMA_CLIENT_USAGE",
                        confidence=0.9,
                        evidence_file=rel,
                        evidence_line=line_no,
                        commit_sha=commit_sha,
                    )
                )

        if ext == ".sql":
            for m in SQL_READ_RE.finditer(content):
                tbl = m.group(1)
                tkey = f"db:{tbl.lower()}"
                add_entity(
                    KnowledgeEntityCandidate(
                        entity_key=tkey,
                        entity_type="DATABASE_ENTITY",
                        name=tbl,
                        module_name="database",
                        layer="DATA",
                        commit_sha=commit_sha,
                        provenance="INFERRED",
                        extraction_method="SQL_SCANNER",
                        confidence=0.8,
                        summary=f"SQL table '{tbl}' queried in {rel}.",
                    )
                )
                add_rel(
                    KnowledgeRelationshipCandidate(
                        source_key=file_key,
                        target_key=tkey,
                        relation_type="READS_FROM",
                        provenance="INFERRED",
                        extraction_method="SQL_SCANNER",
                        confidence=0.8,
                        evidence_file=rel,
                        commit_sha=commit_sha,
                    )
                )
            for m in SQL_WRITE_RE.finditer(content):
                tbl = m.group(1)
                tkey = f"db:{tbl.lower()}"
                add_entity(
                    KnowledgeEntityCandidate(
                        entity_key=tkey,
                        entity_type="DATABASE_ENTITY",
                        name=tbl,
                        module_name="database",
                        layer="DATA",
                        commit_sha=commit_sha,
                        provenance="INFERRED",
                        extraction_method="SQL_SCANNER",
                        confidence=0.8,
                        summary=f"SQL table '{tbl}' mutated in {rel}.",
                    )
                )
                add_rel(
                    KnowledgeRelationshipCandidate(
                        source_key=file_key,
                        target_key=tkey,
                        relation_type="WRITES_TO",
                        provenance="INFERRED",
                        extraction_method="SQL_SCANNER",
                        confidence=0.8,
                        evidence_file=rel,
                        commit_sha=commit_sha,
                    )
                )

    # Scan changed files for static findings linked in graph provenance
    static_findings = run_static_and_security_scan(repo_path, target_paths_for_scan[:150])

    if skipped_minified:
        limitations.append(f"Skipped AST/deep extraction on {skipped_minified} minified/oversized asset file(s).")
    if not any(_is_test_file(r) for r in known_rel):
        limitations.append("No test files discovered via naming conventions (*test*, *spec*, tests/).")
    if not req.previous_file_hashes:
        limitations.append("Initial full index baseline created; subsequent runs will index only modified/added/deleted deltas.")

    # Only emit relationships whose target nodes were indexed in this pass OR already existed via previous pass
    valid_rels = [
        rel
        for rel in rels_map.values()
        if rel.source_key in entities_map and (rel.target_key in entities_map or req.mode == "INCREMENTAL")
    ]

    summary = (
        f"Indexed {len(changed_rel)} changed/new file(s) out of {len(known_rel)} discovered files "
        f"(modified={len(modified_files)}, deleted={len(deleted_files)}); extracted "
        f"{len(entities_map)} knowledge entities and {len(valid_rels)} relationships."
    )

    return KnowledgeIndexResponse(
        commit_sha=commit_sha,
        files_discovered=len(known_rel),
        files_indexed=len(added_files),
        files_modified=len(modified_files),
        files_deleted=len(deleted_files),
        added_files=added_files,
        modified_files=modified_files,
        deleted_files=deleted_files,
        file_hashes=current_hashes,
        entities=list(entities_map.values()),
        relationships=valid_rels,
        static_findings=static_findings,
        summary=summary,
        limitations=limitations,
    )
