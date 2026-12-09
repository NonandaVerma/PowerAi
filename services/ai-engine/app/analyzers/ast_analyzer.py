import ast
import json
import re
from collections import Counter
from pathlib import Path
from typing import Any
from app.models.contracts import ComponentNode, RelationshipEdge

EXTENSION_LANGUAGE_MAP = {
    ".js": "JavaScript",
    ".jsx": "JavaScript (React)",
    ".ts": "TypeScript",
    ".tsx": "TypeScript (React)",
    ".py": "Python",
    ".java": "Java",
    ".go": "Go",
    ".sql": "SQL",
    ".json": "JSON",
    ".yml": "YAML",
    ".yaml": "YAML",
    ".md": "Markdown",
}

EXPRESS_ROUTE_RE = re.compile(
    r"""\b(?:app|router)\.(get|post|put|patch|delete)\(\s*['"`]([^'"`]+)['"`]""",
    re.IGNORECASE,
)
FASTAPI_ROUTE_RE = re.compile(
    r"""@(?:app|router)\.(get|post|put|patch|delete)\(\s*['"]([^'"]+)['"]""",
    re.IGNORECASE,
)
JS_IMPORT_RE = re.compile(
    r"""(?:import\s+.*?\s+from\s+|require\()\s*['"]([^'"]+)['"]"""
)
MONGOOSE_MODEL_RE = re.compile(r"""mongoose\.model\(\s*['"]([^'"]+)['"]""")
PRISMA_MODEL_RE = re.compile(r"""^model\s+([A-Za-z0-9_]+)\s*\{""", re.MULTILINE)
FETCH_API_RE = re.compile(r"""fetch\(\s*['"`]([^'"`]*\/api\/[^'"`]*)['"`]""")


def _safe_read(path: Path) -> str:
    try:
        return path.read_text(encoding="utf-8", errors="ignore")
    except Exception:
        return ""


def analyze_codebase(repo_path: Path, files: list[Path]) -> dict[str, Any]:
    languages: Counter[str] = Counter()
    frameworks: set[str] = set()
    dependencies: dict[str, dict[str, str]] = {"npm": {}, "python": {}}
    frontend_modules: list[dict[str, Any]] = []
    backend_modules: list[dict[str, Any]] = []
    api_routes: list[dict[str, Any]] = []
    database_entities: list[dict[str, Any]] = []
    config_files: list[str] = []
    external_services: set[str] = set()
    components: list[ComponentNode] = []
    relationships: list[RelationshipEdge] = []
    component_keys: set[str] = set()

    def add_component(node: ComponentNode) -> None:
        if node.key not in component_keys:
            component_keys.add(node.key)
            components.append(node)

    # 1. Manifest & Dependency Detection
    for fpath in files:
        rel = fpath.relative_to(repo_path).as_posix()
        ext = fpath.suffix.lower()
        if ext in EXTENSION_LANGUAGE_MAP:
            languages[EXTENSION_LANGUAGE_MAP[ext]] += 1

        name_lower = fpath.name.lower()
        if name_lower in {
            "package.json",
            "tsconfig.json",
            "next.config.js",
            "next.config.mjs",
            "tailwind.config.js",
            "dockerfile",
            "docker-compose.yml",
            ".env.example",
            "requirements.txt",
            "pyproject.toml",
            "schema.prisma",
        }:
            config_files.append(rel)

        if fpath.name == "package.json":
            try:
                pkg = json.loads(_safe_read(fpath))
                deps = {**pkg.get("dependencies", {}), **pkg.get("devDependencies", {})}
                for dep_name, ver in deps.items():
                    dependencies["npm"][dep_name] = str(ver)
                if "next" in deps:
                    frameworks.add("Next.js")
                if "react" in deps:
                    frameworks.add("React")
                if "express" in deps:
                    frameworks.add("Express.js")
                if "@nestjs/core" in deps:
                    frameworks.add("NestJS")
                if "mongoose" in deps or "mongodb" in deps:
                    frameworks.add("MongoDB")
                    external_services.add("MongoDB")
                if "@prisma/client" in deps or "prisma" in deps:
                    frameworks.add("Prisma ORM")
                if "pg" in deps:
                    external_services.add("PostgreSQL")
                if "ioredis" in deps or "redis" in deps:
                    external_services.add("Redis")
                if "stripe" in deps:
                    external_services.add("Stripe")
                if "@sentry/node" in deps or "@sentry/nextjs" in deps:
                    external_services.add("Sentry")
            except Exception:
                pass

        if fpath.name == "requirements.txt":
            for line in _safe_read(fpath).splitlines():
                cleaned = line.strip()
                if not cleaned or cleaned.startswith("#"):
                    continue
                pkg_name = re.split(r"[=<>!~]", cleaned)[0].strip()
                if pkg_name:
                    dependencies["python"][pkg_name] = cleaned
                    low = pkg_name.lower()
                    if low == "fastapi":
                        frameworks.add("FastAPI")
                    elif low == "django":
                        frameworks.add("Django")
                    elif low == "flask":
                        frameworks.add("Flask")
                    elif low == "langgraph":
                        frameworks.add("LangGraph")

    # 2. Structural & AST Discovery
    route_node_by_path: dict[str, str] = {}
    model_node_by_name: dict[str, str] = {}

    for fpath in files:
        rel = fpath.relative_to(repo_path).as_posix()
        ext = fpath.suffix.lower()
        content = _safe_read(fpath)
        if not content:
            continue

        # Prisma Schema Models
        if fpath.name == "schema.prisma":
            for match in PRISMA_MODEL_RE.finditer(content):
                model_name = match.group(1)
                database_entities.append({"name": model_name, "source": rel, "orm": "Prisma"})
                key = f"model:{model_name}"
                model_node_by_name[model_name.lower()] = key
                add_component(
                    ComponentNode(
                        key=key,
                        component_type="MODEL",
                        name=model_name,
                        file_path=rel,
                        layer="DATA",
                    )
                )

        # Next.js App Router API routes or pages
        if "/api/" in rel and fpath.name in {"route.js", "route.ts"}:
            route_path = "/" + rel.split("/app/", 1)[-1].rsplit("/", 1)[0]
            route_key = f"route:{route_path}"
            route_node_by_path[route_path] = route_key
            api_routes.append({"method": "ALL", "path": route_path, "file": rel, "line": 1})
            add_component(
                ComponentNode(
                    key=route_key,
                    component_type="API_ROUTE",
                    name=route_path,
                    file_path=rel,
                    layer="API",
                )
            )

        # Express routes & JS/TS modules
        if ext in {".js", ".jsx", ".ts", ".tsx", ".mjs"}:
            is_frontend = any(seg in rel.lower() for seg in ["components/", "pages/", "app/", "hooks/"]) and ext in {".jsx", ".tsx", ".js", ".ts"}
            if "routes/" in rel.lower() or "controllers/" in rel.lower() or "services/" in rel.lower():
                is_frontend = False

            if is_frontend:
                frontend_modules.append({"name": fpath.stem, "file": rel})
                comp_key = f"ui:{rel}"
                add_component(
                    ComponentNode(
                        key=comp_key,
                        component_type="PAGE" if "page." in fpath.name else "UI_COMPONENT",
                        name=fpath.stem,
                        file_path=rel,
                        layer="FRONTEND",
                    )
                )
                for fetch_match in FETCH_API_RE.finditer(content):
                    called_api = fetch_match.group(1)
                    line_no = content[: fetch_match.start()].count("\n") + 1
                    target_key = f"route:{called_api}"
                    add_component(
                        ComponentNode(
                            key=target_key,
                            component_type="API_ROUTE",
                            name=called_api,
                            layer="API",
                        )
                    )
                    relationships.append(
                        RelationshipEdge(
                            source_key=comp_key,
                            target_key=target_key,
                            relationship_type="CALLS",
                            evidence_file=rel,
                            evidence_line=line_no,
                        )
                    )

            for match in EXPRESS_ROUTE_RE.finditer(content):
                method, route_path = match.group(1).upper(), match.group(2)
                line_no = content[: match.start()].count("\n") + 1
                api_routes.append({"method": method, "path": route_path, "file": rel, "line": line_no})
                route_key = f"route:{method}:{route_path}"
                route_node_by_path[route_path] = route_key
                add_component(
                    ComponentNode(
                        key=route_key,
                        component_type="API_ROUTE",
                        name=f"{method} {route_path}",
                        file_path=rel,
                        layer="API",
                    )
                )

            for match in MONGOOSE_MODEL_RE.finditer(content):
                model_name = match.group(1)
                database_entities.append({"name": model_name, "source": rel, "orm": "Mongoose"})
                mkey = f"model:{model_name}"
                model_node_by_name[model_name.lower()] = mkey
                add_component(
                    ComponentNode(
                        key=mkey,
                        component_type="MODEL",
                        name=model_name,
                        file_path=rel,
                        layer="DATA",
                    )
                )

            if any(k in rel.lower() for k in ["controller", "service", "route", "middleware", "model"]):
                backend_modules.append({"name": fpath.stem, "file": rel})
                comp_type = (
                    "CONTROLLER"
                    if "controller" in rel.lower()
                    else "SERVICE"
                    if "service" in rel.lower()
                    else "MODEL"
                    if "model" in rel.lower()
                    else "API_ROUTE"
                )
                layer = "DATA" if comp_type == "MODEL" else "API" if comp_type == "API_ROUTE" else "DOMAIN"
                mod_key = f"mod:{rel}"
                add_component(
                    ComponentNode(
                        key=mod_key,
                        component_type=comp_type,
                        name=fpath.stem,
                        file_path=rel,
                        layer=layer,
                    )
                )
                for imp in JS_IMPORT_RE.finditer(content):
                    imp_target = imp.group(1)
                    if imp_target.startswith("."):
                        line_no = content[: imp.start()].count("\n") + 1
                        resolved = (fpath.parent / imp_target).resolve()
                        try:
                            rel_target = resolved.relative_to(repo_path.resolve()).as_posix()
                            relationships.append(
                                RelationshipEdge(
                                    source_key=mod_key,
                                    target_key=f"mod:{rel_target}",
                                    relationship_type="IMPORTS",
                                    evidence_file=rel,
                                    evidence_line=line_no,
                                    confidence=0.85,
                                )
                            )
                        except Exception:
                            pass

        # Python AST parsing
        if ext == ".py":
            backend_modules.append({"name": fpath.stem, "file": rel})
            mod_key = f"mod:{rel}"
            add_component(
                ComponentNode(
                    key=mod_key,
                    component_type="SERVICE",
                    name=fpath.stem,
                    file_path=rel,
                    layer="DOMAIN",
                )
            )
            try:
                tree = ast.parse(content)
                for node in ast.walk(tree):
                    if isinstance(node, ast.ClassDef):
                        for base in node.bases:
                            if isinstance(base, ast.Name) and base.id in {"BaseModel", "Model"}:
                                database_entities.append({"name": node.name, "source": rel, "orm": "PythonModel"})
            except SyntaxError:
                pass
            for match in FASTAPI_ROUTE_RE.finditer(content):
                method, route_path = match.group(1).upper(), match.group(2)
                line_no = content[: match.start()].count("\n") + 1
                api_routes.append({"method": method, "path": route_path, "file": rel, "line": line_no})
                route_key = f"route:{method}:{route_path}"
                add_component(
                    ComponentNode(
                        key=route_key,
                        component_type="API_ROUTE",
                        name=f"{method} {route_path}",
                        file_path=rel,
                        layer="API",
                    )
                )
                relationships.append(
                    RelationshipEdge(
                        source_key=route_key,
                        target_key=mod_key,
                        relationship_type="ROUTES_TO",
                        evidence_file=rel,
                        evidence_line=line_no,
                    )
                )

    # Filter relationships to only edges whose source & target nodes exist
    valid_relationships = [
        r for r in relationships if r.source_key in component_keys and r.target_key in component_keys
    ]

    # Add Database root node if models exist
    if database_entities:
        db_key = "db:primary"
        add_component(
            ComponentNode(
                key=db_key,
                component_type="DATABASE",
                name="Primary Database",
                layer="DATA",
            )
        )
        for mkey in model_node_by_name.values():
            valid_relationships.append(
                RelationshipEdge(
                    source_key=mkey,
                    target_key=db_key,
                    relationship_type="READS_WRITES",
                    confidence=0.95,
                )
            )

    arch_type = _classify_architecture(frameworks, frontend_modules, backend_modules)
    identified_risks = _detect_structural_risks(config_files, api_routes, external_services)
    mermaid = _build_mermaid(components[:20], valid_relationships[:25])

    summary = (
        f"Detected {arch_type} codebase using {', '.join(sorted(frameworks)) or 'standard modules'} "
        f"across {len(files)} files ({len(frontend_modules)} frontend modules, "
        f"{len(backend_modules)} backend modules, {len(api_routes)} API routes, "
        f"{len(database_entities)} data models)."
    )

    return {
        "languages": dict(languages),
        "frameworks": sorted(frameworks),
        "dependencies": dependencies,
        "architecture_type": arch_type,
        "architecture_summary": summary,
        "frontend_modules": frontend_modules[:100],
        "backend_modules": backend_modules[:100],
        "api_routes": api_routes[:100],
        "database_entities": database_entities[:100],
        "config_files": config_files[:50],
        "external_services": sorted(external_services),
        "identified_risks": identified_risks,
        "diagram_mermaid": mermaid,
        "components": components,
        "relationships": valid_relationships,
    }


def _classify_architecture(frameworks: set[str], frontend: list, backend: list) -> str:
    if "Next.js" in frameworks and ("Express.js" in frameworks or "FastAPI" in frameworks):
        return "FULLSTACK_MODULAR_MONOREPO"
    if "Next.js" in frameworks:
        return "NEXTJS_FULLSTACK"
    if "React" in frameworks and "Express.js" in frameworks and "MongoDB" in frameworks:
        return "MERN_STACK"
    if "React" in frameworks and backend:
        return "SPA_WITH_API_BACKEND"
    if backend and not frontend:
        return "BACKEND_API_SERVICE"
    return "WEB_APPLICATION"


def _detect_structural_risks(config_files: list[str], api_routes: list, external_services: set[str]) -> list[str]:
    risks: list[str] = []
    if not any("test" in c.lower() for c in config_files):
        risks.append("No dedicated test configuration detected in root config files.")
    if api_routes and not any("env" in c.lower() for c in config_files):
        risks.append("API routes present without a documented .env.example template.")
    if "MongoDB" in external_services and not api_routes:
        risks.append("Database dependency detected without standard route definitions.")
    return risks


def _build_mermaid(components: list[ComponentNode], edges: list[RelationshipEdge]) -> str:
    lines = ["flowchart LR"]
    id_map = {c.key: f"N{idx}" for idx, c in enumerate(components)}
    for c in components:
        nid = id_map[c.key]
        safe_label = c.name.replace('"', "'")
        lines.append(f'  {nid}["{c.component_type}: {safe_label}"]')
    for e in edges:
        if e.source_key in id_map and e.target_key in id_map:
            lines.append(f"  {id_map[e.source_key]} -->|{e.relationship_type}| {id_map[e.target_key]}")
    return "\n".join(lines)
