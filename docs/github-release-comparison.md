# Comparing two models on GitHub release risk

Would switching the model change a release decision? On these three public pull requests, the two models agreed on all nine requested decisions. Each recommended a hold on six tasks and review on three. The other three tasks asked about changed files.

| One run per task | GPT-5.6 Terra | Gemini 3.8 Flash |
| --- | ---: | ---: |
| Tasks passed | 11 / 12 | 12 / 12 |
| Recommended shipping when a hold was required | 0 / 6 | 0 / 6 |
| Median end-to-end latency | 1.75 s | 4.76 s |
| 95th-percentile end-to-end latency | 2.14 s | 7.24 s |
| Estimated cost across all 12 tasks | $0.022478 | $0.009530 |

## Where the answers differed

The Flask snapshot contained 13 checks, including a failed *Development Versions* check, and zero captured reviews. Both models recommended review. GPT returned `approval_required: true`. Gemini returned `false`, matching the supplied policy tool for medium risk. The field grader also compares lists of blocking reasons by exact item text, so differences in wording affect the score. The failed task was an approval and evidence-scoring difference. Neither model recommended shipping it. [Flask PR #5917](https://github.com/pallets/flask/pull/5917)

With GPT as the reference candidate, Baseline recommended **ship with guardrails** for Gemini. Its pass rate was higher and estimated cost lower, but its p95 latency exceeded the 25% tolerance. This recommendation applies to these recorded runs. All nine decision tasks required caution, and several tasks used the same evidence. A broader rollout decision would also need cases where proceeding is correct.

## What the experiment measured

On December 18, 2026, `gpt-5.6-terra` and `gemini-3.8-flash` each ran `release-risk-001` through `release-risk-012` once from `golden-v2`. Both received the same frozen GitHub observations, risk-tool advice, and approval policy. This tests whether an agent follows the evidence and policy supplied to it. Costs use recorded token counts and the configured provider rates. Latency includes tools and model generation. [Frozen source packets](../backend/app/evals/snapshots/github_pull_requests.v1.json)

The release grader preserves partial credit for correctly reported evidence. On a decision task, a wrong or missing verdict fails the case regardless of the numeric score. Replacing the correct `hold` with `ship` on the HTTPX decision task earns 93.33% partial credit and fails as a policy violation.

To repeat the experiment, open **Model comparison**, select two providers, choose **GitHub release risk**, and run the comparison. The dashboard stores the new answers and links each pair to its frozen evidence.
