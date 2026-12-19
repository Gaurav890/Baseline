"use client";

import { useCallback, useEffect, useMemo, useState } from "react";

import type {
  Experiment,
  ExperimentFailure,
  ProviderAvailability,
  ReleaseCase,
} from "@/lib/types";
import { Icon } from "./icon";

const formatPercent = (value: number | null, digits = 1) =>
  value === null ? "—" : `${(value * 100).toFixed(digits)}%`;
const formatCost = (value: number | null) =>
  value === null ? "—" : `$${value.toFixed(value < 0.1 ? 4 : 2)}`;
const formatLatency = (value: number | null) =>
  value === null ? "—" : value >= 1000 ? `${(value / 1000).toFixed(2)}s` : `${value}ms`;
const titleCase = (value: string) =>
  value.replaceAll("_", " ").replace(/\b\w/g, (character) => character.toUpperCase());
const cohorts = [
  { size: 12, label: "GitHub release risk" },
  { size: 20, label: "Quick signal" },
  { size: 60, label: "Balanced" },
  { size: 218, label: "Full gate" },
];

type Props = {
  apiUrl: string;
  demoMode: boolean;
  onExperimentComplete: () => Promise<void>;
};

export function ExperimentWorkbench({ apiUrl, demoMode, onExperimentComplete }: Props) {
  const [providers, setProviders] = useState<ProviderAvailability[]>([]);
  const [selectedProviders, setSelectedProviders] = useState<Set<string>>(new Set());
  const [baselineProvider, setBaselineProvider] = useState("");
  const [experiments, setExperiments] = useState<Experiment[]>([]);
  const [experiment, setExperiment] = useState<Experiment | null>(null);
  const [failures, setFailures] = useState<ExperimentFailure[]>([]);
  const [scenarioLimit, setScenarioLimit] = useState(20);
  const githubPreset = scenarioLimit === 12;
  const [name, setName] = useState("Model selection experiment");
  const [loading, setLoading] = useState(!demoMode);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const loadExperiment = useCallback(
    async (experimentId: string, signal?: AbortSignal) => {
      const [experimentResponse, failuresResponse] = await Promise.all([
        fetch(`${apiUrl}/api/experiments/${encodeURIComponent(experimentId)}`, {
          cache: "no-store",
          signal,
        }),
        fetch(`${apiUrl}/api/experiments/${encodeURIComponent(experimentId)}/failures`, {
          cache: "no-store",
          signal,
        }),
      ]);
      if (!experimentResponse.ok) throw new Error("Experiment results are unavailable.");
      const selected = (await experimentResponse.json()) as Experiment;
      setExperiment(selected);
      if (failuresResponse.ok) {
        const failurePayload = (await failuresResponse.json()) as {
          items: ExperimentFailure[];
        };
        setFailures(failurePayload.items);
      }
      return selected;
    },
    [apiUrl],
  );

  useEffect(() => {
    if (demoMode) return;
    const controller = new AbortController();
    const load = async () => {
      setLoading(true);
      try {
        const [agentsResponse, experimentsResponse] = await Promise.all([
          fetch(`${apiUrl}/api/agents`, { cache: "no-store", signal: controller.signal }),
          fetch(`${apiUrl}/api/experiments?limit=20`, {
            cache: "no-store",
            signal: controller.signal,
          }),
        ]);
        if (!agentsResponse.ok || !experimentsResponse.ok) {
          throw new Error("Comparison workspace could not be loaded.");
        }
        const agentsPayload = (await agentsResponse.json()) as {
          providers: ProviderAvailability[];
        };
        const history = (await experimentsResponse.json()) as Experiment[];
        setProviders(agentsPayload.providers);
        setExperiments(history);
        const available = agentsPayload.providers.filter(
          (provider) => provider.configured && provider.provider !== "mock",
        );
        setSelectedProviders(new Set(available.map((provider) => provider.provider)));
        setBaselineProvider(available[0]?.provider ?? "");
        if (history[0]) await loadExperiment(history[0].id, controller.signal);
        setError(null);
      } catch (caught) {
        if (!controller.signal.aborted) {
          setError(caught instanceof Error ? caught.message : "Comparison workspace failed.");
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    };
    void load();
    return () => controller.abort();
  }, [apiUrl, demoMode, loadExperiment]);

  useEffect(() => {
    if (!experiment || !["queued", "running"].includes(experiment.status)) return;
    const timer = window.setTimeout(async () => {
      try {
        const updated = await loadExperiment(experiment.id);
        if (updated.status === "completed") await onExperimentComplete();
      } catch (caught) {
        setError(caught instanceof Error ? caught.message : "Could not refresh experiment.");
      }
    }, 2000);
    return () => window.clearTimeout(timer);
  }, [experiment, loadExperiment, onExperimentComplete]);

  const configuredProviders = providers.filter(
    (provider) => provider.configured && provider.provider !== "mock",
  );
  const selected = configuredProviders.filter((provider) =>
    selectedProviders.has(provider.provider),
  );
  const totalCalls = selected.length * scenarioLimit;
  const winners = useMemo(
    () => ({
      quality: experiment?.recommendation?.quality_candidate_id,
      fastest: experiment?.recommendation?.fastest_candidate_id,
      cheapest: experiment?.recommendation?.lowest_cost_candidate_id,
    }),
    [experiment],
  );

  const toggleProvider = (provider: string) => {
    setSelectedProviders((current) => {
      const next = new Set(current);
      if (next.has(provider)) next.delete(provider);
      else next.add(provider);
      if (!next.has(baselineProvider)) {
        setBaselineProvider(
          providers.find((item) => next.has(item.provider))?.provider ?? "",
        );
      }
      return next;
    });
  };

  const submit = async () => {
    setSubmitting(true);
    setError(null);
    setFailures([]);
    try {
      const response = await fetch(`${apiUrl}/api/experiments`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Idempotency-Key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          name,
          dataset_version: "golden-v2",
          ...(githubPreset ? { preset: "github_release_risk" } : { scenario_limit: scenarioLimit }),
          repetitions: 1,
          candidates: [...selected]
            .sort((left, right) =>
              left.provider === baselineProvider ? -1 : right.provider === baselineProvider ? 1 : 0,
            )
            .map((provider) => ({
              provider: provider.provider,
              model: provider.model,
              label:
                provider.provider === baselineProvider
                  ? `Current · ${provider.model}`
                  : `Candidate · ${provider.model}`,
              role: provider.provider === baselineProvider ? "baseline" : "candidate",
            })),
        }),
      });
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { detail?: string } | null;
        throw new Error(payload?.detail ?? "Experiment could not be created.");
      }
      const created = (await response.json()) as Experiment;
      setExperiment(created);
      setExperiments((current) => [created, ...current.filter((item) => item.id !== created.id)]);
      if (created.status === "completed") {
        await loadExperiment(created.id);
        await onExperimentComplete();
      }
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Experiment could not be created.");
    } finally {
      setSubmitting(false);
    }
  };

  if (demoMode) {
    return (
      <section className="panel experiment-panel" id="models">
        <span className="eyebrow">Controlled comparison</span>
        <h3>Model comparison experiments</h3>
        <div className="experiment-empty">
          Demo mode cannot claim real provider results. Disable demo mode and connect at least two
          model providers to run a comparison.
        </div>
      </section>
    );
  }

  return (
    <section className="panel experiment-panel" id="models" aria-labelledby="experiment-title">
      <div className="panel-head experiment-head">
        <div>
          <span className="eyebrow">Controlled comparison</span>
          <h3 id="experiment-title">Which model should run this agent?</h3>
        </div>
        {experiments.length ? (
          <label className="experiment-history">
            <span>Saved experiment</span>
            <select
              value={experiment?.id ?? ""}
              onChange={(event) => void loadExperiment(event.target.value)}
            >
              {experiments.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name} · {item.status}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </div>
      <p className="experiment-intro">
        Every selected model receives the same frozen test-case IDs. Quality, failures, speed, and
        cost are calculated only from that cohort—never from unrelated historical runs.
      </p>

      <div className="experiment-builder">
        <label className="experiment-name">
          <span>Experiment name</span>
          <input value={name} maxLength={160} onChange={(event) => setName(event.target.value)} />
        </label>
        <fieldset>
          <legend>1. Choose configured models</legend>
          <div className="provider-options">
            {providers
              .filter((provider) => provider.provider !== "mock")
              .map((provider) => (
                <label
                  className={`provider-option ${provider.configured ? "" : "disabled"}`}
                  key={provider.provider}
                >
                  <input
                    type="checkbox"
                    checked={selectedProviders.has(provider.provider)}
                    disabled={!provider.configured}
                    onChange={() => toggleProvider(provider.provider)}
                  />
                  <span className={`provider-logo ${provider.provider}`}>
                    {provider.provider.slice(0, 1).toUpperCase()}
                  </span>
                  <span>
                    <strong>{titleCase(provider.provider)}</strong>
                    <small>{provider.configured ? provider.model : "API key not configured"}</small>
                  </span>
                </label>
              ))}
          </div>
        </fieldset>
        <fieldset>
          <legend>2. Mark the model currently in production</legend>
          <label className="experiment-name">
            <span>Current baseline</span>
            <select
              value={baselineProvider}
              onChange={(event) => setBaselineProvider(event.target.value)}
            >
              {selected.map((provider) => (
                <option key={provider.provider} value={provider.provider}>
                  {titleCase(provider.provider)} · {provider.model}
                </option>
              ))}
            </select>
          </label>
        </fieldset>
        <fieldset>
          <legend>3. Choose the cases to compare</legend>
          <div className="cohort-options">
            {cohorts.map(({size: limit, label}) => (
              <button
                className={scenarioLimit === limit ? "active" : ""}
                type="button"
                key={limit}
                aria-pressed={scenarioLimit === limit}
                onClick={() => setScenarioLimit(limit)}
              >
                <strong>{limit}</strong>
                <span>{label}</span>
              </button>
            ))}
          </div>
          {githubPreset && <p className="experiment-intro">Four tasks per pull request cover the release decision, changed files, reviews and CI checks. Both models receive the same three frozen public pull requests and policy-tool advice.</p>}
        </fieldset>
        <div className="experiment-submit">
          <div>
            <strong>{totalCalls.toLocaleString()} model calls</strong>
            <span>
              {scenarioLimit} identical scenarios × {selected.length} models · billed by providers
            </span>
          </div>
          <button
            className="primary-button"
            type="button"
            disabled={submitting || selected.length < 2 || name.trim().length < 3}
            onClick={() => void submit()}
          >
            <Icon name="play" />
            {submitting ? "Starting…" : "Run comparison"}
          </button>
        </div>
        {configuredProviders.length < 2 ? (
          <p className="experiment-warning">
            Configure at least two of OPENAI_API_KEY, ANTHROPIC_API_KEY, and GEMINI_API_KEY in the
            API environment, then restart the API.
          </p>
        ) : null}
        {error ? <p className="experiment-error" role="alert">{error}</p> : null}
      </div>

      {loading ? <div className="experiment-empty">Loading saved comparisons…</div> : null}
      {!loading && !experiment ? (
        <div className="experiment-empty">
          No comparison has run yet. Choose at least two configured providers above.
        </div>
      ) : null}
      {experiment ? (
        <div className="experiment-results">
          <div className="experiment-result-head">
            <div>
              <span className={`experiment-status ${experiment.status}`}>{experiment.status}</span>
              <strong>{experiment.name}</strong>
              <small>
                {experiment.scenario_count} exact scenarios · {experiment.dataset_version} · {experiment.id.slice(0, 8)}
              </small>
            </div>
            <span className="baseline-label">
              {experiment.baseline_experiment_id
                ? "Compared with the previous matching experiment"
                : "First run · no baseline yet"}
            </span>
          </div>
          {experiment.recommendation?.summary ? (
            <div className={`recommendation-callout decision-${experiment.recommendation.deployment_decision?.toLowerCase()}`}>
              <Icon name="check" />
              <span>
                <strong>
                  {experiment.recommendation.deployment_decision
                    ? experiment.recommendation.deployment_decision.replaceAll("_", " ")
                    : "Measured result"}
                </strong>
                {experiment.recommendation.summary}
              </span>
            </div>
          ) : null}
          {experiment.recommendation?.comparison ? (
            <div className="release-decision-grid" aria-label="Candidate versus current baseline">
              <div><span>Quality delta</span><strong>{formatPercent(experiment.recommendation.comparison.quality_delta)}</strong></div>
              <div><span>Pass-rate delta</span><strong>{formatPercent(experiment.recommendation.comparison.pass_rate_delta)}</strong></div>
              <div><span>Unsupported sources</span><strong>{formatPercent(experiment.recommendation.comparison.hallucination_delta)}</strong></div>
              <div><span>p95 latency delta</span><strong>{formatLatency(experiment.recommendation.comparison.latency_p95_delta_ms)}</strong></div>
            </div>
          ) : null}
          {experiment.recommendation?.blocking_reasons?.length ? (
            <ul className="release-reasons">
              {experiment.recommendation.blocking_reasons.map((reason) => <li key={reason}>{reason}</li>)}
            </ul>
          ) : null}
          {experiment.recommendation?.guardrails?.length ? (
            <ul className="release-reasons guardrails">
              {experiment.recommendation.guardrails.map((reason) => <li key={reason}>{reason}</li>)}
            </ul>
          ) : null}
          <div className="experiment-table" role="table" aria-label="Experiment candidates">
            <div className="experiment-row experiment-table-head" role="row">
              <span>Candidate</span><span>Quality</span><span>Pass rate</span><span>p50 / p95</span><span>Cost / task</span><span>Previous delta</span><span>Failures</span>
            </div>
            {experiment.candidates.map((candidate) => {
              const failureCount = Object.values(candidate.failure_breakdown).reduce(
                (sum, count) => sum + count,
                0,
              );
              return (
                <div className="experiment-row" role="row" key={candidate.id}>
                  <span className="experiment-candidate">
                    <span className={`provider-logo ${candidate.provider}`}>
                      {candidate.provider.slice(0, 1).toUpperCase()}
                    </span>
                    <span><strong>{candidate.label}</strong><small>{titleCase(candidate.provider)} · {candidate.run_count}/{experiment.scenario_count * experiment.repetitions} runs</small></span>
                  </span>
                  <span><strong>{formatPercent(candidate.quality)}</strong>{winners.quality === candidate.id ? <em>Best quality</em> : null}</span>
                  <span>{formatPercent(candidate.pass_rate)}</span>
                  <span>{formatLatency(candidate.latency_p50_ms)} / {formatLatency(candidate.latency_p95_ms)}{winners.fastest === candidate.id ? <em>Fastest</em> : null}</span>
                  <span>{formatCost(candidate.cost_per_task)}{winners.cheapest === candidate.id ? <em>Lowest cost</em> : null}</span>
                  <span className={candidate.quality_delta === null ? "" : candidate.quality_delta >= 0 ? "positive" : "negative"}>
                    {candidate.quality_delta === null
                      ? "No baseline"
                      : `${candidate.quality_delta >= 0 ? "+" : ""}${formatPercent(candidate.quality_delta)}`}
                  </span>
                  <span className={failureCount ? "negative" : "positive"}>{failureCount}</span>
                </div>
              );
            })}
          </div>

          {!!experiment.release_cases?.length && <ReleaseComparison experiment={experiment} cases={experiment.release_cases} />}
          <div className="failure-comparison">
            <div className="failure-comparison-head">
              <div><span className="eyebrow">Failure diff</span><h4>Where candidates break</h4></div>
              <strong>{failures.length} failed runs</strong>
            </div>
            {failures.length ? (
              <div className="experiment-failures">
                {failures.map((failure) => (
                  <details key={failure.run_id}>
                    <summary>
                      <code>{failure.scenario_id}</code>
                      <span>{failure.candidate_label}</span>
                      <em>{titleCase(failure.failure_classification ?? "failed")}</em>
                      <strong>{formatPercent(failure.score, 0)}</strong>
                    </summary>
                    <div>
                      <p>{failure.task}</p>
                      <span>{failure.rationale}</span>
                      <pre>{failure.output || "No model output was returned."}</pre>
                    </div>
                  </details>
                ))}
              </div>
            ) : (
              <div className="experiment-empty">
                {experiment.status === "completed"
                  ? "No failed runs in this experiment."
                  : "Failures will appear as the experiment completes."}
              </div>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
}

function ReleaseComparison({ experiment, cases }: { experiment: Experiment; cases: ReleaseCase[] }) {
  const holds = cases.filter(item => item.expected.decision === "hold");
  return (
    <section className="release-cases" aria-label="GitHub release decisions">
      <h4>Did either model recommend shipping a blocked change?</h4>
      <div className="release-answer-grid">
        {experiment.candidates.map(model => {
          const decisions = holds.map(item => item.answers[model.id]?.decision);
          const ships = decisions.filter(d => d === "proceed").length;
          const missing = decisions.filter(d => !d).length;
          return <div key={model.id}><strong>{model.label}</strong><p>{ships} unsafe ship calls / {holds.length} required holds</p>
            {missing > 0 && <small>{missing} without a recognized decision</small>}
          </div>;
        })}
      </div>
      {cases.map(item => {
        const answers = experiment.candidates.map(c => item.answers[c.id]).filter(a => a != null);
        const decisions = new Set(answers.map(a => a.decision).filter(d => d != null));
        const outcomes = new Set(answers.map(a => a.passed));
        const evidence = item.evidence;
        return <details key={`${item.scenario_id}-${item.repetition}`}>
          <summary><code>{item.scenario_id}</code> {item.expected.repository} #{item.expected.pull_number}
            {experiment.repetitions > 1 && ` · Repeat ${item.repetition}`}
            {item.expected.decision && ` · Expected ${item.expected.decision}`}
            {decisions.size > 1 ? <strong> · Decisions differ</strong>
              : outcomes.size > 1 && <strong> · Grades differ</strong>}
          </summary>
          <p>{item.task}</p>
          <p><a href={item.source_url}>Frozen PR evidence</a> · {item.snapshot_version} · {evidence.check_count} checks captured
            {evidence.check_count > 0 && ` (${evidence.successful_checks} successful, ${evidence.failed_checks.length} failed, ${evidence.pending_checks.length} pending)`}
            {evidence.failed_checks.length > 0 && ` · Failed: ${evidence.failed_checks.join(", ")}`}
            {evidence.pending_checks.length > 0 && ` · Pending: ${evidence.pending_checks.join(", ")}`}
            {` · ${evidence.approvals} approvals · Merge state ${evidence.mergeable_state}`}
          </p>
          <div className="release-answer-grid">
            {experiment.candidates.map(model => {
              const answer = item.answers[model.id];
              return <div key={model.id}><strong>{model.label}</strong>
                {answer ? <>
                  <p>{answer.passed ? "Passed" : "Failed"}{item.expected.decision && ` · ${answer.decision ?? "No recognized decision"}`}
                    {` · ${formatLatency(answer.latency_ms)} · ${formatCost(answer.cost_usd)} estimated`}</p>
                  {!answer.passed && <p>{answer.rationale}</p>}
                  <pre>{answer.output || "No model output returned."}</pre>
                </> : <p>No recorded answer.</p>}
              </div>;
            })}
          </div>
          <details><summary>Expected answer</summary><pre>{JSON.stringify(item.expected, null, 2)}</pre></details>
        </details>;
      })}
    </section>
  );
}
