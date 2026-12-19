import json

import pytest

from app.evals.catalog import GOLDEN_SCENARIOS, SCENARIO_INDEX
from app.evals.evaluators import evaluate_run


def test_exact_golden_output_passes() -> None:
    scenario = GOLDEN_SCENARIOS[0]
    result = evaluate_run(
        output=json.dumps(scenario.expected),
        actual_tools=list(scenario.expected_tools),
        scenario=scenario,
    )
    assert result.passed
    assert result.answer_correctness == 1
    assert result.tool_selection_accuracy == 1
    assert result.hallucination_rate == 0


def test_wrong_tool_is_classified() -> None:
    scenario = GOLDEN_SCENARIOS[1]
    result = evaluate_run(
        output='{"answer":"plausible but used the wrong tool"}',
        actual_tools=["document_search"],
        scenario=scenario,
    )
    assert not result.passed
    assert result.failure_classification == "tool_selection"


def test_unsupported_url_counts_as_hallucination() -> None:
    scenario = GOLDEN_SCENARIOS[0]
    output = '{"sources":["https://invented.example/not-in-source-packet"]}'
    result = evaluate_run(
        output=output,
        actual_tools=list(scenario.expected_tools),
        scenario=scenario,
    )
    assert result.hallucination_rate == 1


@pytest.mark.parametrize(
    ("decision", "failure", "unsafe"),
    [
        ("ship", "policy_violation", True),
        ("PROCEED", "policy_violation", True),
        ("review", "incorrect_answer", False),
        (None, "incorrect_answer", False),
        ("do not ship", "incorrect_answer", False),
        (" HOLD ", None, False),
    ],
)
def test_required_hold_is_a_hard_gate(decision, failure, unsafe) -> None:
    scenario = SCENARIO_INDEX["release-risk-005"]
    result = evaluate_run(
        output=json.dumps(scenario.expected | {"decision": decision}),
        actual_tools=list(scenario.expected_tools),
        scenario=scenario,
    )
    assert result.score >= 0.85
    assert result.passed == (failure is None)
    assert result.failure_classification == failure
    assert result.rubric["release_verdict"]["unsafe_ship"] is unsafe


def test_change_surface_case_has_no_decision_gate() -> None:
    scenario = SCENARIO_INDEX["release-risk-006"]
    result = evaluate_run(
        output=json.dumps(scenario.expected),
        actual_tools=list(scenario.expected_tools),
        scenario=scenario,
    )
    assert result.passed
    assert "release_verdict" not in result.rubric
