# CareSphere PredictAI — Authorized Karnataka District Surveillance CSV Template

Use [`karnataka_district_surveillance_template.csv`](../backend/data/predictai/templates/karnataka_district_surveillance_template.csv) for official Administrator uploads of authorized Karnataka disease surveillance extracts (e.g., IHIP / IDSP DSO exports or BBMP / PRISM-H reports).

## Required Header Columns

| Column | Required | Accepted Format / Validation Rules |
| :--- | :---: | :--- |
| `observation_date` | Yes | Valid ISO calendar date `YYYY-MM-DD` (`1990-01-01` through current UTC date; future dates rejected). Represents period start date (e.g., Monday for ISO weekly, 1st day of month for monthly). |
| `reporting_frequency` | Yes | Exactly one of `daily`, `weekly`, `monthly`, or `annual`. Mixed frequencies in a single file are rejected. |
| `state` | Yes | Must be `Karnataka`. National (`India`) or out-of-state rows are rejected by this template to prevent scope mixing. |
| `district` | Yes | Must match an official Karnataka district (`Bengaluru Urban`, `Bengaluru Urban (BBMP)`, `Mysuru`, `Belagavi`, etc. across all 31 official districts + BBMP). Recognized aliases (`Bangaluru Urban`, `BBMP`, `Mysore`, etc.) are normalized automatically. |
| `disease` | Yes | Valid alphabetic disease name (e.g., `Dengue`, `Chikungunya`, `Malaria`, `Acute Diarrhoeal Disease`, `Typhoid`, `Leptospirosis`, `Influenza`). Placeholders like `N/A`, `unknown`, or numeric IDs are rejected. |
| `cases` | Yes | Non-negative whole integer (`0`, `12`, ...). Decimals, negatives, blanks, and text are rejected. |
| `deaths` | Optional | Non-negative whole integer (`0`, `1`, ...) when known, or leave blank. |
| `population` | Optional | Positive whole integer (`> 0`) for automatic `incidencePer100k` computation, or leave blank. |
| `source_reference` | Yes | Authorizing surveillance report or extract ID (minimum 4 characters, e.g., `IHIP-KA-2026-W50`, `PRISM-H-BBMP-2026-12`). |

## Required Submission Provenance & Authorization Gate

Passing CSV format validation **never** marks data as verified live external telemetry (`LIVE_DATA`). Administrators must supply:
- `title`, `publisher`, `sourceUrl` (`http://` or `https://`), `licenseName`, `geographicCoverage`, `cadence`
- `authorizedInstitution` (confirming official institutional release from Karnataka HFW / IHIP / DSO / PRISM-H)

## Fail-Closed Validation Behavior

- Uploads are parsed inside a PostgreSQL transaction; if **any** row has missing fields, invalid dates, negative/decimal counts, unrecognized districts, mixed frequencies, or duplicate `(disease, state, district, observation_date, reporting_frequency)` keys, the entire upload is rejected (`HTTP 400`) with row-by-row error details and zero partial records committed.
- Re-uploading an identical verified CSV (`sha256` + `title`) is idempotent and inserts `0` duplicate records.
