import math
import statistics
from datetime import datetime, timezone
from typing import Any, Optional
from app.models.contracts import (
    CollectMetricsRequest,
    CollectMetricsResponse,
    CompareMetricsRequest,
    CompareMetricsResponse,
    ComputeBaselineRequest,
    ComputeBaselineResponse,
    MetricComparisonItem,
    NormalizedMetricSample,
    RegressionItem,
)

# Infer sensible defaults per metric name; explicit MetricDefinition metadata always overrides
KNOWN_METRIC_DEFAULTS: dict[str, tuple[str, str, str]] = {
    # (category, direction, unit)
    "api_latency": ("PERFORMANCE", "LOWER_IS_BETTER", "ms"),
    "p50_latency_ms": ("PERFORMANCE", "LOWER_IS_BETTER", "ms"),
    "p95_latency_ms": ("PERFORMANCE", "LOWER_IS_BETTER", "ms"),
    "p99_latency_ms": ("PERFORMANCE", "LOWER_IS_BETTER", "ms"),
    "db_query_duration_ms": ("PERFORMANCE", "LOWER_IS_BETTER", "ms"),
    "requests_per_second": ("PERFORMANCE", "HIGHER_IS_BETTER", "rps"),
    "cache_hit_ratio": ("PERFORMANCE", "HIGHER_IS_BETTER", "ratio"),
    "error_rate": ("RELIABILITY", "LOWER_IS_BETTER", "%"),
    "http_5xx_rate": ("RELIABILITY", "LOWER_IS_BETTER", "%"),
    "http_4xx_rate": ("RELIABILITY", "LOWER_IS_BETTER", "%"),
    "uptime_percent": ("RELIABILITY", "HIGHER_IS_BETTER", "%"),
    "timeout_count": ("RELIABILITY", "LOWER_IS_BETTER", "count"),
    "conversion_rate": ("PRODUCT_UX", "HIGHER_IS_BETTER", "%"),
    "signup_completion_rate": ("PRODUCT_UX", "HIGHER_IS_BETTER", "%"),
    "checkout_completion_rate": ("PRODUCT_UX", "HIGHER_IS_BETTER", "%"),
    "funnel_abandonment_rate": ("PRODUCT_UX", "LOWER_IS_BETTER", "%"),
    "user_retention": ("PRODUCT_UX", "HIGHER_IS_BETTER", "%"),
    "test_pass_rate": ("ENGINEERING_QUALITY", "HIGHER_IS_BETTER", "%"),
    "security_findings": ("ENGINEERING_QUALITY", "LOWER_IS_BETTER", "count"),
    "code_quality_findings": ("ENGINEERING_QUALITY", "LOWER_IS_BETTER", "count"),
    "cpu_utilization": ("INFRASTRUCTURE", "TARGET_RANGE", "%"),
    "memory_utilization": ("INFRASTRUCTURE", "LOWER_IS_BETTER", "%"),
    "db_connections": ("INFRASTRUCTURE", "TARGET_RANGE", "count"),
    "queue_depth": ("INFRASTRUCTURE", "LOWER_IS_BETTER", "count"),
    "deployment_count": ("ENGINEERING_QUALITY", "INFORMATIONAL", "count"),
}


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


def _safe_float(val: Any) -> Optional[float]:
    if val is None or isinstance(val, bool):
        return None
    try:
        num = float(val)
    except (TypeError, ValueError):
        return None
    if math.isnan(num) or math.isinf(num):
        return None
    return num


def _infer_meta(name: str, item: dict[str, Any]) -> tuple[str, str, str]:
    low = name.lower()
    if name in KNOWN_METRIC_DEFAULTS:
        cat, direc, unit = KNOWN_METRIC_DEFAULTS[name]
    elif any(k in low for k in ("latency", "duration", "response_time", "ttfb", "lcp")):
        cat, direc, unit = "PERFORMANCE", "LOWER_IS_BETTER", "ms"
    elif any(k in low for k in ("rps", "throughput", "cache_hit")):
        cat, direc, unit = "PERFORMANCE", "HIGHER_IS_BETTER", "rps" if "rps" in low else "%"
    elif any(k in low for k in ("error", "5xx", "4xx", "crash", "timeout", "failure")):
        cat, direc, unit = "RELIABILITY", "LOWER_IS_BETTER", "%" if "rate" in low else "count"
    elif any(k in low for k in ("uptime", "availability")):
        cat, direc, unit = "RELIABILITY", "HIGHER_IS_BETTER", "%"
    elif any(k in low for k in ("abandonment", "drop_off", "dropoff")):
        cat, direc, unit = "PRODUCT_UX", "LOWER_IS_BETTER", "%"
    elif any(k in low for k in ("conversion", "retention", "adoption", "engagement", "completion")):
        cat, direc, unit = "PRODUCT_UX", "HIGHER_IS_BETTER", "%"
    elif any(k in low for k in ("cpu", "ram", "memory", "disk", "queue", "connection")):
        cat, direc, unit = "INFRASTRUCTURE", "LOWER_IS_BETTER", "%" if any(x in low for x in ("cpu", "ram", "memory", "disk")) else "count"
    elif any(k in low for k in ("test", "coverage", "security", "vulnerability", "debt")):
        cat = "ENGINEERING_QUALITY"
        direc = "HIGHER_IS_BETTER" if any(x in low for x in ("pass", "coverage")) else "LOWER_IS_BETTER"
        unit = "%" if any(x in low for x in ("pass", "coverage", "rate")) else "count"
    else:
        cat, direc, unit = "PERFORMANCE", "INFORMATIONAL", "count"

    return (
        str(item.get("category") or cat),
        str(item.get("direction") or direc),
        str(item.get("unit") or unit),
    )


class MetricsNormalizationEngine:
    """B. Normalizes heterogeneous metric payloads into canonical samples without fabricating missing fields."""

    def normalize(
        self,
        raw_items: list[dict[str, Any]],
        default_source: str = "INTERNAL",
        default_env: str = "production",
    ) -> tuple[list[NormalizedMetricSample], int]:
        normalized: list[NormalizedMetricSample] = []
        skipped = 0

        for item in raw_items:
            if not isinstance(item, dict):
                skipped += 1
                continue

            source = str(item.get("source") or default_source)
            env = str(item.get("environment") or default_env)
            ts = str(item.get("timestamp") or item.get("windowStart") or _now_iso())
            tags = dict(item.get("tags") or {})
            dims = dict(item.get("dimensions") or {})
            if item.get("endpointOrService"):
                dims.setdefault("endpoint", str(item["endpointOrService"]))

            # Handle structured telemetry records containing p50Ms/p95Ms/errorRate fan-out
            if "name" not in item and any(k in item for k in ("p95Ms", "p50Ms", "errorRate", "p99Ms")):
                base_name = str(item.get("metricName") or "api")
                expanded: list[tuple[str, Any, str]] = [
                    (f"{base_name}_p95" if "p95" not in base_name else base_name, item.get("p95Ms"), "ms"),
                    (f"{base_name}_p50", item.get("p50Ms"), "ms"),
                    (f"{base_name}_p99", item.get("p99Ms"), "ms"),
                    ("error_rate", _safe_float(item.get("errorRate")) * 100.0 if _safe_float(item.get("errorRate")) is not None and _safe_float(item.get("errorRate")) <= 1.0 else item.get("errorRate"), "%"),
                ]
                any_valid = False
                for mname, mval, munit in expanded:
                    num = _safe_float(mval)
                    if num is None:
                        continue
                    any_valid = True
                    cat, direc, _ = _infer_meta(mname, {})
                    normalized.append(
                        NormalizedMetricSample(
                            name=mname,
                            display_name=mname.replace("_", " ").title(),
                            category=cat,  # type: ignore[arg-type]
                            direction=direc,  # type: ignore[arg-type]
                            unit=munit,
                            value=num,
                            timestamp=ts,
                            environment=env,
                            source=source,
                            tags=tags,
                            dimensions=dims,
                            dedupe_key=f"{item.get('eventId') or item.get('id')}:{mname}" if (item.get("eventId") or item.get("id")) else None,
                        )
                    )
                if not any_valid:
                    skipped += 1
                continue

            name = str(item.get("name") or item.get("metric") or item.get("metricName") or "").strip()
            val = _safe_float(item.get("value"))
            if not name or val is None:
                skipped += 1
                continue

            cat, direc, unit = _infer_meta(name, item)
            normalized.append(
                NormalizedMetricSample(
                    name=name,
                    display_name=str(item.get("displayName") or item.get("display_name") or name.replace("_", " ").title()),
                    category=cat,  # type: ignore[arg-type]
                    direction=direc,  # type: ignore[arg-type]
                    unit=unit,
                    value=val,
                    timestamp=ts,
                    environment=env,
                    source=source,
                    tags=tags,
                    dimensions=dims,
                    dedupe_key=str(item["dedupeKey"]) if item.get("dedupeKey") else (str(item["dedupe_key"]) if item.get("dedupe_key") else None),
                    threshold_config=item.get("thresholdConfig") or item.get("threshold_config"),
                )
            )

        return normalized, skipped


class BaseMetricProviderAdapter:
    provider_name = "BASE"
    requires_credentials = False

    def is_configured(self, config: dict[str, Any]) -> bool:
        return True

    def collect(
        self,
        req: CollectMetricsRequest,
        normalizer: MetricsNormalizationEngine,
    ) -> CollectMetricsResponse:
        if self.requires_credentials and not self.is_configured(req.config) and not req.raw_payloads:
            return CollectMetricsResponse(
                provider=req.provider,
                environment=req.environment,
                status="NOT_CONFIGURED",
                records_collected=0,
                skipped_invalid=0,
                normalized_samples=[],
                message=f"{req.provider} credentials or endpoint configuration are missing; reporting NOT_CONFIGURED without fabricating data.",
            )

        samples, skipped = normalizer.normalize(
            req.raw_payloads,
            default_source=req.provider,
            default_env=req.environment,
        )
        return CollectMetricsResponse(
            provider=req.provider,
            environment=req.environment,
            status="COMPLETED",
            records_collected=len(samples),
            skipped_invalid=skipped,
            normalized_samples=samples,
            message=f"Normalized {len(samples)} observation(s) from {req.provider}.",
        )


class SentryMetricAdapter(BaseMetricProviderAdapter):
    provider_name = "SENTRY"
    requires_credentials = True

    def is_configured(self, config: dict[str, Any]) -> bool:
        return bool(config.get("authToken") and config.get("orgSlug") and config.get("projectSlug"))


class PostHogMetricAdapter(BaseMetricProviderAdapter):
    provider_name = "POSTHOG"
    requires_credentials = True

    def is_configured(self, config: dict[str, Any]) -> bool:
        return bool(config.get("apiKey") and config.get("projectId"))


class VercelMetricAdapter(BaseMetricProviderAdapter):
    provider_name = "VERCEL"
    requires_credentials = True

    def is_configured(self, config: dict[str, Any]) -> bool:
        return bool(config.get("token") and config.get("projectId"))


class PrometheusMetricAdapter(BaseMetricProviderAdapter):
    provider_name = "PROMETHEUS"
    requires_credentials = True

    def is_configured(self, config: dict[str, Any]) -> bool:
        return bool(config.get("baseUrl"))


class MetricsCollectionEngine:
    """A. Provider-independent metrics collection router across internal & external adapters."""

    def __init__(self) -> None:
        self.normalizer = MetricsNormalizationEngine()
        self.adapters: dict[str, BaseMetricProviderAdapter] = {
            "INTERNAL": BaseMetricProviderAdapter(),
            "REST_JSON": BaseMetricProviderAdapter(),
            "WEBHOOK": BaseMetricProviderAdapter(),
            "SENTRY": SentryMetricAdapter(),
            "POSTHOG": PostHogMetricAdapter(),
            "VERCEL": VercelMetricAdapter(),
            "PROMETHEUS": PrometheusMetricAdapter(),
        }

    def collect(self, req: CollectMetricsRequest) -> CollectMetricsResponse:
        adapter = self.adapters.get(req.provider, BaseMetricProviderAdapter())
        return adapter.collect(req, self.normalizer)


class BaselineManagementEngine:
    """C. Computes statistically grounded pre-change baselines without fabricating missing data."""

    def compute(self, req: ComputeBaselineRequest) -> ComputeBaselineResponse:
        filtered: list[tuple[str, float]] = []
        for obs in req.observations:
            if obs.get("environment") and obs.get("environment") != req.environment:
                continue
            val = _safe_float(obs.get("value"))
            if val is None:
                continue
            ts = str(obs.get("timestamp") or _now_iso())
            filtered.append((ts, val))

        if not filtered:
            sp = req.source_profile or {}
            cat_avail = sp.get("categoryAvailability") or {}
            infra = (cat_avail.get("infrastructure_metrics") or {}).get("status")
            prod = (cat_avail.get("product_analytics") or {}).get("status")
            errs = (cat_avail.get("application_errors") or {}).get("status")
            explanation = (
                f"Cannot compute numeric baseline for '{req.metric_name}' because no observations exist. "
                f"Infrastructure metrics status: {infra or 'UNSPECIFIED'}; "
                f"Error monitoring: {errs or 'UNSPECIFIED'}; "
                f"Product analytics: {prod or 'UNSPECIFIED'}. Connect telemetry sources or ingest observations first."
            )
            return ComputeBaselineResponse(
                metric_name=req.metric_name,
                endpoint_or_service=req.endpoint_or_service,
                environment=req.environment,
                aggregation_type=req.aggregation_type,
                percentile=req.percentile if req.aggregation_type == "PERCENTILE" else None,
                status="BASELINE_UNAVAILABLE",
                baseline_value=None,
                sample_size=0,
                unit=req.unit,
                missing_evidence_explanation=explanation,
                metadata={"reason": explanation, "analysis_mode": sp.get("analysisMode")},
            )

        filtered.sort(key=lambda pair: pair[0])
        values = [pair[1] for pair in filtered]
        n = len(values)
        min_req = 1 if req.aggregation_type == "SINGLE_POINT" else req.min_samples

        if req.aggregation_type == "SINGLE_POINT":
            agg_val = values[-1]
        elif req.aggregation_type == "ROLLING_AVERAGE":
            window_vals = values[-max(1, min(n, 10)) :]
            agg_val = sum(window_vals) / len(window_vals)
        elif req.aggregation_type == "MEDIAN":
            agg_val = float(statistics.median(values))
        elif req.aggregation_type == "PERCENTILE":
            pct = req.percentile or 95
            sorted_v = sorted(values)
            rank = max(0, min(n - 1, math.ceil((pct / 100.0) * n) - 1))
            agg_val = sorted_v[rank]
        else:
            agg_val = sum(values) / n

        std_dev = round(statistics.stdev(values), 4) if n >= 2 else 0.0
        status = "CAPTURED" if n >= min_req else "INSUFFICIENT_DATA"

        return ComputeBaselineResponse(
            metric_name=req.metric_name,
            endpoint_or_service=req.endpoint_or_service,
            environment=req.environment,
            aggregation_type=req.aggregation_type,
            percentile=req.percentile if req.aggregation_type == "PERCENTILE" else None,
            status=status,  # type: ignore[arg-type]
            baseline_value=round(agg_val, 4),
            sample_size=n,
            unit=req.unit,
            window_start=filtered[0][0],
            window_end=filtered[-1][0],
            metadata={
                "mean": round(sum(values) / n, 4),
                "median": round(float(statistics.median(values)), 4),
                "std_dev": std_dev,
                "min_required_samples": min_req,
            },
        )


class MetricComparisonEngine:
    """D & E. Pure deterministic mathematical comparison between before & after metric observations."""

    @staticmethod
    def _aggregate_series(obs_list: list[dict[str, Any]], agg_type: str = "AVG") -> tuple[Optional[float], list[float]]:
        vals = [v for v in (_safe_float(o.get("value")) for o in obs_list) if v is not None]
        if not vals:
            return None, []
        if agg_type == "MEDIAN":
            return float(statistics.median(vals)), vals
        if agg_type == "PERCENTILE_95":
            sv = sorted(vals)
            idx = max(0, min(len(sv) - 1, math.ceil(0.95 * len(sv)) - 1))
            return sv[idx], vals
        return sum(vals) / len(vals), vals

    def compare(self, req: CompareMetricsRequest) -> CompareMetricsResponse:
        defs_by_name = {
            str(d.get("name")): d
            for d in req.metric_definitions
            if isinstance(d, dict) and d.get("name")
        }
        baselines_by_name = {
            str(b.get("metricName") or b.get("metric_name")): b
            for b in req.baselines
            if isinstance(b, dict) and (b.get("metricName") or b.get("metric_name"))
        }

        before_grouped: dict[str, list[dict[str, Any]]] = {}
        for o in req.before_observations:
            if o.get("environment") and o.get("environment") != req.environment:
                continue
            mname = str(o.get("metricName") or o.get("name") or "")
            if mname:
                before_grouped.setdefault(mname, []).append(o)

        after_grouped: dict[str, list[dict[str, Any]]] = {}
        for o in req.after_observations:
            if o.get("environment") and o.get("environment") != req.environment:
                continue
            mname = str(o.get("metricName") or o.get("name") or "")
            if mname:
                after_grouped.setdefault(mname, []).append(o)

        all_metric_names = list(
            dict.fromkeys(
                list(req.target_metric_names)
                + list(baselines_by_name.keys())
                + list(before_grouped.keys())
                + list(after_grouped.keys())
                + list(defs_by_name.keys())
            )
        )

        target_set = set(req.target_metric_names)
        comparisons: list[MetricComparisonItem] = []

        for mname in all_metric_names:
            mdef = defs_by_name.get(mname, {})
            cat, direction, unit = _infer_meta(mname, mdef)
            threshold_cfg = mdef.get("thresholdConfig") or mdef.get("threshold_config") or {}
            baseline = baselines_by_name.get(mname)

            b_vals: list[float] = []
            if baseline and baseline.get("status") != "BASELINE_UNAVAILABLE" and _safe_float(baseline.get("baselineValue") if "baselineValue" in baseline else baseline.get("baseline_value")) is not None:
                before_val = _safe_float(
                    baseline.get("baselineValue") if "baselineValue" in baseline else baseline.get("baseline_value")
                )
                before_n = int(baseline.get("sampleSize") or baseline.get("sample_size") or 1)
                baseline_id = baseline.get("id")
            else:
                before_val, b_vals = self._aggregate_series(before_grouped.get(mname, []))
                before_n = len(b_vals)
                baseline_id = baseline.get("id") if baseline else None

            after_val, a_vals = self._aggregate_series(after_grouped.get(mname, []))
            after_n = len(a_vals)

            abs_change: Optional[float] = None
            pct_change: Optional[float] = None
            pp_change: Optional[float] = None

            if before_val is not None and after_val is not None:
                abs_change = round(after_val - before_val, 4)
                if before_val != 0:
                    pct_change = round(((after_val - before_val) / abs(before_val)) * 100.0, 2)
                if unit in {"%", "percent"}:
                    pp_change = round(after_val - before_val, 4)
                elif unit == "ratio":
                    pp_change = round((after_val - before_val) * 100.0, 4)

            # Variance, std-dev & statistical support assessment
            after_std = round(statistics.stdev(a_vals), 4) if len(a_vals) >= 2 else None
            before_std = round(statistics.stdev(b_vals), 4) if len(b_vals) >= 2 else None

            if before_val is None:
                status = "BASELINE_UNAVAILABLE"
                conf = 0.0
                stat_tier = "UNVERIFIED"
            elif after_val is None or after_n == 0:
                status = "POST_DEPLOYMENT_DATA_PENDING"
                conf = 0.1
                stat_tier = "PENDING"
            elif before_n < req.min_samples or after_n < req.min_samples:
                status = "INSUFFICIENT_DATA"
                conf = 0.35
                stat_tier = "OBSERVED_CHANGE"
            else:
                status = self._classify_direction(direction, before_val, after_val, pct_change, threshold_cfg)
                if before_n >= 10 and after_n >= 10:
                    conf = 0.88
                    stat_tier = "STATISTICALLY_SUPPORTED"
                elif before_n >= req.min_samples and after_n >= req.min_samples:
                    conf = 0.72
                    stat_tier = "LIKELY_CHANGE"
                else:
                    conf = 0.45
                    stat_tier = "OBSERVED_CHANGE"

            comparisons.append(
                MetricComparisonItem(
                    metric_name=mname,
                    category=cat,
                    direction=direction,  # type: ignore[arg-type]
                    unit=unit,
                    baseline_id=baseline_id,
                    before_value=round(before_val, 4) if before_val is not None else None,
                    after_value=round(after_val, 4) if after_val is not None else None,
                    before_sample_size=before_n,
                    after_sample_size=after_n,
                    absolute_change=abs_change,
                    percentage_change=pct_change,
                    percentage_point_change=pp_change,
                    comparison_status=status,  # type: ignore[arg-type]
                    confidence=conf,
                    statistical_notes={
                        "statistical_tier": stat_tier,
                        "before_std_dev": before_std,
                        "after_std_dev": after_std,
                        "min_required_samples": req.min_samples,
                        "causal_caution": "Observed metric movement does not establish causation without controlled isolation.",
                    },
                    measurement_window=req.measurement_window,
                    environment=req.environment,
                    is_target_metric=(mname in target_set) or (len(target_set) == 0 and mname == all_metric_names[0]),
                    evidence_refs=[
                        {"type": "metric_baseline", "id": baseline_id, "sample_size": before_n} if baseline_id else {"type": "before_series", "sample_size": before_n},
                        {"type": "after_series", "metric_name": mname, "sample_size": after_n},
                    ],
                )
            )

        regressions = regression_detector.detect(comparisons, defs_by_name, req.new_findings)
        summary_status = self._summarize_overall(comparisons, regressions)
        missing_expl = None
        if summary_status in {"BASELINE_UNAVAILABLE", "POST_DEPLOYMENT_DATA_PENDING", "INSUFFICIENT_DATA"}:
            sp = req.source_profile or {}
            missing_expl = (
                f"Metric comparison returned {summary_status}. "
                f"Operating mode: {sp.get('analysisMode', 'UNSPECIFIED')}. "
                "Real runtime measurements from connected providers (Prometheus, Sentry, PostHog) are required before concluding product impact."
            )
        return CompareMetricsResponse(
            comparisons=comparisons,
            regressions=regressions,
            summary_status=summary_status,
            missing_evidence_explanation=missing_expl,
        )

    @staticmethod
    def _classify_direction(
        direction: str,
        before_val: float,
        after_val: float,
        pct_change: Optional[float],
        threshold_cfg: dict[str, Any],
    ) -> str:
        rel_mag = abs(pct_change) if pct_change is not None else (abs(after_val - before_val) * 100.0)
        if direction == "INFORMATIONAL":
            return "UNCHANGED" if rel_mag < 1.0 else "INCONCLUSIVE"

        if direction == "TARGET_RANGE":
            low = _safe_float(threshold_cfg.get("min"))
            high = _safe_float(threshold_cfg.get("max"))
            if low is not None and high is not None:
                before_in = low <= before_val <= high
                after_in = low <= after_val <= high
                if not before_in and after_in:
                    return "IMPROVED"
                if before_in and not after_in:
                    return "REGRESSED"
                if after_in and before_in:
                    return "UNCHANGED"
                return "INCONCLUSIVE"
            # Fall back to informational tolerance if range bounds missing
            return "UNCHANGED" if rel_mag < 2.0 else "INCONCLUSIVE"

        # 1% deadband prevents classifying metric noise as genuine regression/improvement
        if rel_mag < 1.0:
            return "UNCHANGED"

        delta = after_val - before_val
        if direction == "LOWER_IS_BETTER":
            return "IMPROVED" if delta < 0 else "REGRESSED"
        if direction == "HIGHER_IS_BETTER":
            return "IMPROVED" if delta > 0 else "REGRESSED"
        return "INCONCLUSIVE"

    @staticmethod
    def _summarize_overall(comparisons: list[MetricComparisonItem], regressions: list[RegressionItem]) -> str:
        if not comparisons:
            return "INSUFFICIENT_DATA"
        statuses = {c.comparison_status for c in comparisons}
        improved = any(c.comparison_status == "IMPROVED" for c in comparisons)
        regressed = any(c.comparison_status == "REGRESSED" for c in comparisons) or len(regressions) > 0
        if improved and regressed:
            return "MIXED"
        if regressed:
            return "REGRESSED"
        if improved:
            return "IMPROVED"
        if statuses <= {"BASELINE_UNAVAILABLE"}:
            return "BASELINE_UNAVAILABLE"
        if "POST_DEPLOYMENT_DATA_PENDING" in statuses:
            return "POST_DEPLOYMENT_DATA_PENDING"
        if "INSUFFICIENT_DATA" in statuses:
            return "INSUFFICIENT_DATA"
        if "UNCHANGED" in statuses:
            return "UNCHANGED"
        return "INCONCLUSIVE"


class RegressionDetectionEngine:
    """F. Detects secondary metric regressions and threshold breaches without premature causal claims."""

    def detect(
        self,
        comparisons: list[MetricComparisonItem],
        defs_by_name: dict[str, dict[str, Any]],
        new_findings: list[dict[str, Any]] | None = None,
    ) -> list[RegressionItem]:
        regressions: list[RegressionItem] = []

        for c in comparisons:
            mdef = defs_by_name.get(c.metric_name, {})
            tcfg = mdef.get("thresholdConfig") or mdef.get("threshold_config") or {}
            max_thr = _safe_float(tcfg.get("max"))
            min_thr = _safe_float(tcfg.get("min"))
            breached_threshold: Optional[str] = None

            if c.after_value is not None:
                if max_thr is not None and c.after_value > max_thr:
                    breached_threshold = f"<= {max_thr} {c.unit}"
                elif min_thr is not None and c.after_value < min_thr:
                    breached_threshold = f">= {min_thr} {c.unit}"

            is_regression = c.comparison_status == "REGRESSED" or breached_threshold is not None
            if not is_regression:
                continue

            mag = abs(c.percentage_change or 0.0)
            if c.metric_name in {"error_rate", "http_5xx_rate", "security_findings", "conversion_rate"} and mag >= 20.0:
                sev = "CRITICAL"
            elif mag >= 25.0 or breached_threshold is not None:
                sev = "HIGH"
            elif mag >= 10.0:
                sev = "MEDIUM"
            else:
                sev = "LOW"

            change_str = (
                f"{c.absolute_change:+.2f} {c.unit} ({c.percentage_change:+.1f}%)"
                if c.absolute_change is not None and c.percentage_change is not None
                else f"threshold violation ({c.after_value} {c.unit})"
            )

            regressions.append(
                RegressionItem(
                    severity=sev,  # type: ignore[arg-type]
                    metric_name=c.metric_name,
                    title=f"Metric regression observed in {c.metric_name} ({change_str})",
                    description=(
                        f"{c.metric_name} moved adversely from {c.before_value} to {c.after_value} {c.unit} "
                        f"in {c.environment}. Observed after implementation/deployment; potential side effect requiring investigation."
                    ),
                    before_value=c.before_value,
                    after_value=c.after_value,
                    observed_change=change_str,
                    expected_threshold=breached_threshold,
                    evidence_source="metric_comparison",
                    confidence=c.confidence,
                    recommendation=f"Investigate {c.metric_name} telemetry slices and secondary resource impact before promoting further.",
                    evidence_refs=c.evidence_refs,
                )
            )

        for nf in new_findings or []:
            sev_raw = str(nf.get("severity") or "MEDIUM").upper()
            sev = sev_raw if sev_raw in {"CRITICAL", "HIGH", "MEDIUM", "LOW"} else "MEDIUM"
            regressions.append(
                RegressionItem(
                    severity=sev,  # type: ignore[arg-type]
                    metric_name="security_or_quality_findings",
                    title=f"Post-change finding: {nf.get('title', 'New issue detected')}",
                    description=str(nf.get("description") or "New static/security finding surfaced post-change."),
                    before_value=None,
                    after_value=1.0,
                    observed_change="+1 new finding",
                    expected_threshold="0 new critical/high findings",
                    evidence_source=str(nf.get("sourceModule") or nf.get("scanner") or "CODE_SCAN"),
                    confidence=float(nf.get("confidenceScore") or 0.8),
                    recommendation=str(nf.get("recommendedResolution") or "Review newly introduced finding."),
                    evidence_refs=[{"type": "engineering_finding", "id": nf.get("id"), "file": nf.get("affectedFile")}],
                )
            )

        return regressions


normalization_engine = MetricsNormalizationEngine()
collection_engine = MetricsCollectionEngine()
baseline_engine = BaselineManagementEngine()
comparison_engine = MetricComparisonEngine()
regression_detector = RegressionDetectionEngine()
