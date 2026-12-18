# Model Evaluation Report (EVAL) — Tabibu

| Field | Value |
|---|---|
| Report ID | EVAL-0001 |
| Profile | Cancer |
| Date | 2026-12-18 |
| Service commit | The 1.0.01 baseline, before its first commit |
| Related CRQ | [CRQ-0001](../../crq/reports/CRQ-0001-baseline.md) |
| Previous report | Baseline |

## 1. What changed

This is the first measurement of the cancer pre-read in this project, on
the baseline's transport, prompt and model. Each tile goes through the
worker's own request builder and answer checks (`buildClassifyRequestBody`,
`parseClassifyTiles`), one tile per request as in production.

## 2. Setup

| Item | Value |
|---|---|
| Dataset | PatchCamelyon, 96 px H&E tiles, CC0 ([`1aurent/PatchCamelyon`](https://huggingface.co/datasets/1aurent/PatchCamelyon), revision `e4bd149`) |
| Sample | The fixed held-out set, `functions/data/eval_pcam/`: 200 tiles from the dataset's test split at 20 fixed offsets, staged by `stage-pcam.ts --fetch`, git-ignored; never used for tuning, and the demo slides' tiles are excluded |
| Class balance in sample | 100 Tumour / 100 Normal |
| Models and versions | `gemini-3.8-flash` on the Agent Platform, location `global`, thinking `LOW` |
| Prompt version | `preread-classify-v4`, four labelled few-shot examples, one tile per request, no upscale; the request and answer checks the worker uses |
| Decision threshold | The model's label; no threshold is applied to its stated probability |
| Command | `GCLOUD_PROJECT=tabibu-atlassian npx ts-node -P tsconfig.scripts.json scripts/eval-preread.ts --live` (from `functions/`) |
| Cost | Not measured: the script does not record token usage. 200 single-tile calls; covered by the project's spend cap |

## 3. Results

| Metric | Value | 95% CI | Previous |
|---|---|---|---|
| Sensitivity (recall on positives) | 75.0% (75/100) | 65.7–82.5% | — |
| Specificity | 78.0% (78/100) | 68.9–85.0% | — |
| Positive predictive value | 77.3% (75/97) | 68.0–84.5% | — |
| Negative predictive value | 75.7% (78/103) | 66.6–83.0% | — |
| Confusion matrix (TP / FP / FN / TN) | 75 / 22 / 25 / 78 | — | — |
| Low-confidence rate | 100%: every model run is capped at Low ([AI service §3.2](../../architecture/reports/ai_preread_service.md#32-confidence)) | — | — |
| Sensitivity outside the low-confidence band | Not applicable: no tile is outside it | — | — |
| Time to preliminary report (median / p90, seconds) | Not measured. Mean model latency was 5.6 s a tile; a 64-tile run at four calls at a time is about 90 s, inside the worker's 240 s | — | — |

Accuracy was 76.5% (153/200, 70.2–81.8%). All 200 tiles were answered.
Intervals are Wilson score.

## 4. Error analysis

The script records only the summary, not each tile, so I cannot list the 25
false negatives and 22 false positives by id. One result stands out anyway:
all 200 answers carried a high stated probability, and 23.5% of them were
wrong, which is every one of the 47 errors. The stated probability carries no
information about whether a label is right, which is why §3.2 caps every
model run at Low. No false negative is outside the low-confidence band,
because there is nothing outside it.

## 5. Limitations

- **Tiles, not slides.** A 96 px tile is not a slide; a missed tile may sit
  beside detected ones in the same focus. Slide-level sensitivity is not
  measured.
- **A public dataset, not local samples.** PatchCamelyon comes from lymph
  node sections scanned in the Netherlands. Staining, scanners and tissue in
  Kenyan laboratories differ, and nothing here was measured on them.
- **One run of 200 tiles.** The intervals are wide; a difference smaller
  than them is no measurable change.
- **No pathologist review.** The reference labels are the dataset's, and no
  pathologist read these tiles or the drafts built from them.

## 6. Decision

Adopt as the baseline. About one tumour tile in four is missed, so the
pre-read remains a prompt for the pathologist and never a reading: every
case is still read and signed by its pathologist (S-1), the confidence stays
capped at Low, and a Low draft moves up the worklist. The figure goes in the
AI service note §3.3 and is quoted nowhere else without this report.

## 7. Sign-off

| Role | Name | Date | Decision |
|---|---|---|---|
| CTO / Mobile Engineer | Theo | 2026-12-18 | Adopted as the baseline |
| Clinical Reviewer | Covered by CTO until filled | 2026-12-18 | Approved: the pre-read stays a prompt, capped at Low |
