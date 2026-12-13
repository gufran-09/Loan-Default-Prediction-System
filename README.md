# Loan Sentry (Aegis Risk) — AI-Powered Loan Default Prediction & Underwriting Platform

An AI-assisted credit risk underwriting, explainability, and continuous portfolio surveillance platform built on **Next.js 16 (App Router)**, **TypeScript**, **PostgreSQL**, **XGBoost**, and **AWS** services.

---

## 1. Project Overview

Loan Sentry provides credit risk officers and underwriters with an end-to-end cockpit to evaluate borrower default risk, reconcile 6-month payslip income via OCR, inspect local **TreeSHAP** and **LIME** feature attributions, simulate loan restructuring scenarios, generate automated credit memos and adverse action notices, orchestrate Straight-Through Processing (STP) workflows, and monitor active borrowers on risk-tiered schedules.

### Scope & Implementation Notes

Based on repository inspection, note the following architectural realities:

- **Full-Stack Next.js Monolith + Decoupled Lambda Seam:** The React 19 frontend and all 24 REST API endpoints (`app/api/**/route.ts`) run together inside a single Next.js 16 standalone Node.js container on **AWS ECS Fargate** (`ap-southeast-2`). Heavy/remote scoring calls an **AWS Lambda** endpoint (`AWS_INFERENCE_ENDPOINT_URL`) with a 2,500 ms timeout and falls back to the in-process TypeScript XGBoost engine (`lib/scoring/xgboostPredict.ts`).
- **ML Artifact vs. Lambda Handler:** The repository includes a trained 100-tree, 36-feature XGBoost model (`ml/model.json`) traversed deterministically by `lib/scoring/xgboostPredict.ts` and `scripts/predict.py`. The checked-in `lambda/scoring_handler.py` implements a logit-additive scoring model with SHAP-style feature attributions rather than loading `ml/model.json`.
- **Restricted Officer Authentication:** Self-service registration is intentionally disabled (`POST /api/auth/signup` returns `403 REGISTRATION_DISABLED`, and `proxy.ts` redirects `/signup` and `/login` to `/signin`). Access is restricted to the configured Risk Officer identity via signed `HttpOnly` JWT cookies (`aegis_jwt`). AWS Cognito helper modules (`lib/auth/cognitoService.ts`, `lib/auth/cognitoJwt.ts`) remain present in the codebase as secondary/legacy verification paths.
- **CI/CD Workflow vs. Deployment Script:** `.github/workflows/production-deploy.yml` runs validation (`npm run lint`, `npx tsc --noEmit`, `npm test`), while its `docker build` / `docker push` steps are commented out. Live AWS deployments are executed via `scripts/deploy_production.py`, which packages the app, triggers AWS CodeBuild, updates the ECS Fargate service, and invalidates CloudFront.

---

## 2. Key Features

### Implemented Features

- **Real-Time & Batch Credit Risk Scoring:**
  - Single-applicant underwriting assessment modal (`app/borrowers/page.tsx`) and bulk CSV ingestion (`POST /api/borrowers/batch-score`).
  - Deterministic 100-tree XGBoost traversal over 36 features (`ml/model.json`, `lib/scoring/xgboostPredict.ts`) with risk tiers (`low`, `medium`, `high`, `critical`).
- **Mandatory 6-Month Payslip OCR & Income Reconciliation:**
  - `POST /api/documents/parse-income` + `lib/aws/textract.ts` uses **Amazon Textract** (`DetectDocumentTextCommand`) and **`pdf-lib`** (to split multi-page PDFs into single-page PDFs in memory).
  - Extracts employee name (`NAME OF THE EMPLOYEE`), monthly net/gross pay (supporting `₹` / `Rs.` / `INR` / `$` and `NET WAGES PAID` table layouts), and enforces a 6-month average reconciliation within `max(₹250, 10% of verified income)` before saving a borrower.
- **Explainable AI (XAI) & Compliance Artifacts:**
  - TreeSHAP-aligned local attributions and LIME explanations (`lib/scoring/explainability.ts`).
  - 1-click **CFPB / ECOA Model Form C-1 Adverse Action Notice** generation on `/borrowers/[id]`.
  - Protected demographics (`Age`, `Gender`, `Race`) are excluded from live underwriting scoring rules.
- **Interactive "What-If" Restructuring Simulator:**
  - Dynamic sliders for loan amount, tenure, and verified income calling `POST /api/borrowers/[id]/rescore` to evaluate counterfactual restructuring options.
- **Document Intelligence & Workflow Orchestration:**
  - **Amazon Bedrock** (`Claude 3.5 Haiku` via `lib/aws/bedrock.ts`) generates structured credit underwriting memos (`POST /api/borrowers/[id]/memo`) with a deterministic fallback template if Bedrock is unavailable.
  - **AWS Step Functions** (`lib/aws/stepFunctions.ts`) executes Straight-Through Processing (`POST /api/borrowers/[id]/decision-workflow`).
- **Continuous Lifecycle Surveillance (`/monitoring`):**
  - Risk-tiered check cadences (`lib/monitoring/engine.ts`): **Daily** (`critical`), **Weekly** (`high`), **Biweekly** (`medium`), and **Monthly** (`low`).
  - Detects risk escalations (bucket upgrade, immediate PD jump `>= +0.08`, or 30-day PD velocity `>= +0.10`), appends immutable `scoring_history` snapshots, raises alerts, and logs OCC SR 11-7 events to **Amazon CloudWatch**.
- **Early Warning Alerts, Email & WhatsApp Dispatch:**
  - Alert triage console (`/alerts`) with `Acknowledge` and `Resolve` workflows (`PATCH /api/alerts/[id]`).
  - **Amazon SNS** email alerts (`lib/aws/sns.ts`) triggered on High/Critical borrower creation, rescoring, batch scoring, and critical decisions.
  - **Meta WhatsApp Cloud API v21.0** (`lib/aws/whatsapp.ts`) wrapped in a custom **Circuit Breaker** (`lib/resilience/circuitBreaker.ts`), with simulation fallback when tokens are absent.
- **Portfolio Analytics & Stress Testing (`/analytics`):**
  - Actuarial Expected Loss (`EL = PD × LGD × EAD`), collateral-backed loss avoidance, tranche breakdowns, and an interactive `+200 bps` Stagflation Shock toggle.

---

## 3. Repository Architecture & Visual Assets

Existing architecture diagrams and documentation in the repository:

- Architecture diagram image: [`public/architecture.png`](public/architecture.png) and [`system_architecture_diagram_1788710582571.jpg`](system_architecture_diagram_1788710582571.jpg)
- High-level design: [`HIGH_LEVEL_DESIGN.md`](HIGH_LEVEL_DESIGN.md)
- Production deployment guide: [`PRODUCTION_DEPLOYMENT_GUIDE.md`](PRODUCTION_DEPLOYMENT_GUIDE.md)
- Backend implementation notes: [`docs/BACKEND_ARCHITECTURE_AND_CONCEPTS.md`](docs/BACKEND_ARCHITECTURE_AND_CONCEPTS.md)
- AWS pricing & cost strategy: [`docs/AWS_PRICING_AND_COST_STRATEGY.md`](docs/AWS_PRICING_AND_COST_STRATEGY.md)

---

## 4. Technology Stack

| Layer | Technologies | Purpose in Repository |
| :--- | :--- | :--- |
| **Frontend & App Framework** | Next.js `16.3.0`, React `19.2.8`, TypeScript `5.7.3` | App Router UI pages, SSR, and full-stack `/api/*` route handlers |
| **Styling & UI Components** | Tailwind CSS `4.3.3`, `@base-ui/react`, `shadcn`, `lucide-react`, `recharts` | Dark/light theme console UI, accessible primitives, and portfolio charts |
| **Database & Persistence** | PostgreSQL (`pg` `8.23.0`), `@supabase/supabase-js` `2.112.2`, `@supabase/ssr` | Primary Amazon RDS PostgreSQL 16 storage with Supabase fallback |
| **Validation & PDF Processing** | `zod` `4.4.3`, `pdf-lib` `1.17.1` | Payload validation and multi-page PDF splitting for Textract OCR |
| **ML & Data Pipeline** | XGBoost (`ml/model.json`), Python (`pandas`, `scikit-learn`, `xgboost`, `shap`) | Offline training/OOT benchmarking (`scripts/`) and deterministic inference |
| **AWS SDK Integrations** | `@aws-sdk/client-{textract,bedrock-runtime,sfn,sns,cloudwatch-logs,cognito-identity-provider}`, `aws-jwt-verify` | Payslip OCR, GenAI memos, STP state machine, email alerts, audit logs, JWT verification |
| **External Messaging** | Meta WhatsApp Business Cloud API (`v21.0`) | Decision notifications via Graph API + webhook verification |
| **Testing & Observability** | Node.js built-in test runner (`node --test`), `@vercel/analytics` | Unit/model tests (`tests/unit/*.test.mjs`) and production web analytics |
| **Container & Cloud Deploy** | Docker (`node:20-alpine`), AWS CodeBuild, ECR, ECS Fargate, ALB, CloudFront + WAF | Multi-stage standalone container build and deployment (`scripts/deploy_production.py`) |

---

## 5. System Architecture

```mermaid
flowchart LR
    User[Risk Officer Browser] -->|HTTPS| CF[AWS CloudFront + WAF + ACM]
    CF --> ALB[AWS Application Load Balancer]
    ALB --> ECS[AWS ECS Fargate Container<br/>Next.js 16 Standalone :3000]

    subgraph AppCore [Inside Next.js App Container]
        GUARD[proxy.ts<br/>JWT Auth Gate]
        API[app/api/* Route Handlers]
        SEAM[lib/scoring/getScore.ts<br/>Scoring Seam + Circuit Breaker]
        LOCALML[lib/scoring/xgboostPredict.ts<br/>ml/model.json 100 Trees]
    end

    ECS --> GUARD --> API
    API --> SEAM
    SEAM -->|Primary 2.5s timeout| APIGW[API Gateway v2] --> LAMBDA[AWS Lambda<br/>lambda/scoring_handler.py]
    SEAM -->|Fallback| LOCALML

    API -->|Primary DB| RDS[(Amazon RDS PostgreSQL 16)]
    API -->|Fallback DB| SUPA[(Supabase PostgreSQL)]
    API -->|Payslip OCR| TEXTRACT[Amazon Textract + pdf-lib]
    API -->|Credit Memo| BEDROCK[Amazon Bedrock<br/>Claude 3.5 Haiku]
    API -->|STP Workflow| SFN[AWS Step Functions]
    API -->|Audit Trail| CW[Amazon CloudWatch Logs]
    API -->|Risk Email| SNS[Amazon SNS]
    API -->|Borrower Alert| WA[Meta WhatsApp Cloud API v21.0]
```

### Request & Data Flow Summary

1. **Authentication Gate (`proxy.ts`):** Intercepts every request. Publicly allows `/signin`, `/api/health`, and `/api/auth/*`. All other page requests without a valid `aegis_jwt` cookie (and matching `AUTHORIZED_OFFICER_EMAIL`) redirect to `/signin`; unauthenticated `/api/*` requests receive `401`.
2. **Database Seam (`lib/db/postgres.ts` & `lib/supabase/server.ts`):** API routes query Amazon RDS PostgreSQL 16 via parameterized SQL (`$1, $2...`) when `DATABASE_URL` is configured, with Supabase fallback handlers.
3. **Scoring Seam (`lib/scoring/getScore.ts`):** Attempts remote inference via `AWS_INFERENCE_ENDPOINT_URL` (2.5 s timeout) and uses `predictXGBoost` (`ml/model.json`) for deterministic local scoring and TreeSHAP/LIME attributions.
4. **Payslip Verification (`app/api/documents/parse-income/route.ts`):** Splits multi-page PDFs per page using `pdf-lib`, calls Amazon Textract `DetectDocumentTextCommand`, extracts employee name and monthly net/gross figures, and reconciles the 6-month average in `POST /api/borrowers`.

---

## 6. Project Directory Structure

```text
.
├── app/                          # Next.js 16 App Router pages & REST API routes
│   ├── alerts/page.tsx           # Early-warning alert triage console
│   ├── analytics/page.tsx        # Actuarial Expected Loss & +200 bps stress testing
│   ├── borrowers/
│   │   ├── page.tsx              # Portfolio table, batch CSV, 6-month OCR new applicant modal
│   │   └── [id]/page.tsx         # Borrower dossier, What-If simulator, Bedrock memo, Adverse Action
│   ├── monitoring/page.tsx       # Continuous account surveillance & SLA sweep dashboard
│   ├── signin/page.tsx           # Restricted Risk Officer login page
│   ├── signup/page.tsx           # Redirected to /signin by proxy.ts
│   ├── api/                      # 24 REST endpoints (auth, borrowers, monitoring, alerts, OCR, health)
│   └── layout.tsx                # Root layout with theme metadata and @vercel/analytics
├── components/
│   ├── dashboard/                # Shell navigation (shell.tsx) & Overview KPIs (overview.tsx)
│   ├── documents/                # Multi-month Textract OCR dropzone (document-upload-dropzone.tsx)
│   └── ui/                       # Reusable button and pagination primitives
├── lib/
│   ├── auth/                     # HS256 JWT (jwt.ts), session gate (session.ts), Cognito helpers
│   ├── aws/                      # Textract, Bedrock, Step Functions, SNS, CloudWatch, WhatsApp clients
│   ├── db/postgres.ts            # Amazon RDS PostgreSQL 16 connection pool & health check
│   ├── export/csv.ts             # CSV parser and exporter utilities
│   ├── monitoring/engine.ts      # Risk-tiered cadences (1/7/14/30d) & escalation engine
│   ├── resilience/               # CircuitBreaker and SlidingWindowRateLimiter
│   ├── scoring/                  # Scoring seam, 100-tree XGBoost traversal, TreeSHAP/LIME
│   ├── supabase/                 # Supabase browser, server, and proxy clients
│   └── validation/schemas.ts     # Zod request validation schemas
├── lambda/                       # AWS Lambda handler (scoring_handler.py) & IAM trust policies
├── ml/                           # Trained 36-feature model.json, feature_columns.json, drift_report.json
├── data/                         # Training/cleaned CSVs and portfolio seed CSVs
├── scripts/
│   ├── migrations/               # Incremental SQL migrations (0003 through 0009)
│   ├── deploy_production.py      # AWS CodeBuild + ECR + ECS Fargate + CloudFront deploy script
│   ├── train_model.py            # Out-of-Time (<= 2022-12-31) XGBoost training pipeline
│   ├── benchmark_models.py       # Multi-model OOT benchmark script
│   └── seed_*.py / migrate_*.py  # RDS/Supabase migration & longitudinal history seeding scripts
├── supabase/migrations/          # Core Supabase SQL schema migrations (0001 through 0008)
├── tests/unit/                   # Node test runner unit & ML artifact tests
├── proxy.ts                      # Request-level JWT & officer authorization middleware
├── Dockerfile                    # 3-stage node:20-alpine standalone production container build
├── buildspec.yml                 # AWS CodeBuild Docker build & ECR push specification
├── next.config.mjs               # Next.js configuration (standalone output, unoptimized images)
└── package.json                  # Scripts and Node.js dependencies
```

---

## 7. Prerequisites

- **Node.js:** `20.x` (matches `Dockerfile` `node:20-alpine` and `.github/workflows/production-deploy.yml`)
- **Package Manager:** `npm` (repository tracks `package-lock.json`; `pnpm-workspace.yaml` also exists in root)
- **Python (optional, for ML training/seeding/deployment scripts):** `3.10+` with `pip`
- **Database:** PostgreSQL `16` (Amazon RDS or local Postgres) and/or Supabase CLI/project
- **AWS Account & CLI v2 (optional for cloud features):** Required only if enabling live Textract, Bedrock, Step Functions, SNS, CloudWatch, S3, or ECS deployments

---

## 8. Installation and Setup

### 1. Clone the Repository

```bash
git clone <your-repository-url>
cd Loan-Default-Prediction-System
```

### 2. Install Node.js Dependencies

```bash
npm ci
```

*(For local iterative installs, `npm install` also works.)*

### 3. Install Python Dependencies (Optional — ML & Deployment Scripts)

```bash
python -m venv .venv
# Windows PowerShell:
.venv\Scripts\Activate.ps1
# Linux/macOS:
# source .venv/bin/activate

pip install -r requirements.txt
```

### 4. Configure Environment Variables

Copy `.env.example` to `.env` (or `.env.local`) and populate the required values:

```bash
cp .env.example .env
```

---

## 9. Environment Variables

All variables below were verified directly against source files (`app/`, `lib/`, `proxy.ts`, `Dockerfile`, `next.config.mjs`, `.env.example`).

### Client-Side Variables (`NEXT_PUBLIC_*`)

| Variable | Purpose | Required | Example |
| :--- | :--- | :--- | :--- |
| `NEXT_PUBLIC_SUPABASE_URL` | Supabase project URL for fallback client/SSR queries | No (if `DATABASE_URL` is primary) | `http://127.0.0.1:54321` |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | Supabase anonymous/public key | No | `<your-supabase-anon-key>` |
| `NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY` | Alternative Supabase publishable key supported by `lib/supabase/*` | No | `<your-supabase-publishable-key>` |
| `NEXT_PUBLIC_AWS_COGNITO_USER_POOL_ID` | Cognito User Pool ID (also used as fallback JWT issuer/secret context) | No | `ap-southeast-2_xxxxxxxxx` |
| `NEXT_PUBLIC_AWS_COGNITO_CLIENT_ID` | Cognito App Client ID | No | `<your-cognito-client-id>` |

### Server-Side Variables

| Variable | Purpose | Required | Example |
| :--- | :--- | :--- | :--- |
| `DATABASE_URL` | PostgreSQL connection string for primary RDS persistence (`lib/db/postgres.ts`) | Yes (for primary DB) | `postgresql://postgres:<password>@<host>:5432/postgres` |
| `RDS_HOST_OVERRIDE` | Optional hostname override for RDS TLS/connection troubleshooting | No | `<rds-endpoint-hostname>` |
| `AUTHORIZED_OFFICER_EMAIL` | Permitted Risk Officer login email (`app/api/auth/signin`, `lib/auth/session.ts`, `proxy.ts`) | No (defaults in code) | `riskofficer@example.com` |
| `AUTHORIZED_OFFICER_PASSWORD` | Permitted Risk Officer login password (`app/api/auth/signin`) | Yes (for non-default auth) | `<your-strong-password>` |
| `JWT_SECRET` | HS256 signing secret for `aegis_jwt` session cookies (`lib/auth/jwt.ts`) | Recommended | `<random-32-byte-secret>` |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase admin key (also used as JWT secret fallback if `JWT_SECRET` is unset) | No | `<your-service-role-key>` |
| `AWS_REGION` | AWS SDK region for Textract, Bedrock, SNS, SFN, CloudWatch | No (defaults to `ap-southeast-2`) | `ap-southeast-2` |
| `AWS_ACCESS_KEY_ID` | AWS IAM key for local development (not needed on ECS with Task IAM Role) | No | `<your-aws-access-key-id>` |
| `AWS_SECRET_ACCESS_KEY` | AWS IAM secret for local development | No | `<your-aws-secret-access-key>` |
| `AWS_INFERENCE_ENDPOINT_URL` | Remote API Gateway + Lambda scoring URL (`lib/scoring/getScore.ts`) | No (falls back locally) | `https://<api-id>.execute-api.ap-southeast-2.amazonaws.com/` |
| `AWS_S3_BUCKET_NAME` | S3 bucket used by deployment/model sync scripts | No | `<your-s3-bucket-name>` |
| `BEDROCK_MODEL_ID` | Amazon Bedrock model ID for credit memos (`lib/aws/bedrock.ts`) | No (defaults to Claude 3.5 Haiku) | `anthropic.claude-3-5-haiku-20241022-v1:0` |
| `AWS_STEP_FUNCTIONS_DECISIONING_ARN` | State machine ARN for STP workflow (`lib/aws/stepFunctions.ts`) | No | `arn:aws:states:ap-southeast-2:<acct>:stateMachine:<name>` |
| `AWS_SNS_TOPIC_ARN` | SNS topic ARN for High/Critical risk email alerts (`lib/aws/sns.ts`) | No | `arn:aws:sns:ap-southeast-2:<acct>:<topic>` |
| `AWS_CLOUDWATCH_ENABLED` | Enables CloudWatch audit streaming (`true`/`false`) | No | `true` |
| `AWS_CLOUDWATCH_LOG_GROUP` | CloudWatch log group for SR 11-7 audit events | No | `/aegis-risk/audit-trail` |
| `WHATSAPP_PHONE_NUMBER_ID` | Meta WhatsApp Cloud API phone number ID (`lib/aws/whatsapp.ts`) | No (simulates if unset) | `<your-phone-number-id>` |
| `WHATSAPP_ACCESS_TOKEN` | Meta Graph API bearer token | No (simulates if unset) | `<your-meta-access-token>` |
| `WHATSAPP_VERIFY_TOKEN` | Webhook verification token (`app/api/webhooks/whatsapp/route.ts`) | No | `<your-verify-token>` |
| `BUILD_STANDALONE` / `DOCKER_BUILD` | Enables Next.js `output: 'standalone'` in `next.config.mjs` | Build-time only | `true` |

---

## 10. Running the Application Locally

Start the development server (uses Webpack flag configured in `package.json`):

```bash
npm run dev
```

Open `http://localhost:3000`. Unauthenticated requests redirect to `http://localhost:3000/signin`.

---

## 11. Build and Production Instructions

Run the production Next.js build and server locally:

```bash
npm run build
npm run start
```

For containerized standalone builds (matching `Dockerfile`):

```bash
docker build -t loan-sentry:latest .
docker run -p 3000:3000 --env-file .env loan-sentry:latest
```

---

## 12. Database Setup and Migrations

### Schema & Migrations

1. **Core Schema (`supabase/migrations/`):**
   - `0001_init.sql`: Creates `borrowers`, `risk_scores`, `risk_reasons`, `alerts`, RLS policies, and the `trg_generate_risk_alert` trigger.
   - `0002_alerts_update.sql` through `0008_remove_health_disability.sql`: Adds demographic/financial profile columns, alternative credit signals, `scoring_history`, 36-feature model inputs, and removes health/disability fields.
2. **Continuous Monitoring Extension (`scripts/migrations/`):**
   - `scripts/migrations/0009_continuous_monitoring.sql`: Adds `monitoring_cadence`, `last_monitored_at`, `next_monitoring_at`, `monitoring_status`, `previous_bucket`, `score_delta_30d`, and `last_signal_source` to `borrowers`.

### Applying Migrations & Seeding (RDS PostgreSQL)

Inspect and run the migration/seeding scripts against your `DATABASE_URL`:

```bash
node scripts/migrate_rds.mjs
# or Python equivalents:
python scripts/migrate_rds.py
python scripts/seed_rds.py
python scripts/seed_monitoring_history.py
```

*(Confirm `DATABASE_URL` in `.env` before executing against any remote database.)*

---

## 13. API Documentation

All `/api/*` endpoints (except `/api/health`, `/api/auth/*`, and `/api/webhooks/whatsapp` verification) require an authenticated Risk Officer session (`aegis_jwt` cookie or `Authorization: Bearer <token>`).

| Endpoint | Methods | Purpose |
| :--- | :--- | :--- |
| `/api/health` | `GET` | Liveness/readiness probe (`?ready=true` checks DB + `ml/model.json`) |
| `/api/auth/signin` | `POST` | Authenticates Risk Officer and sets `HttpOnly` `aegis_jwt` & `aegis_session` cookies |
| `/api/auth/signout` | `POST` | Clears authentication cookies |
| `/api/auth/signup` | `POST` | Disabled; returns `403 REGISTRATION_DISABLED` |
| `/api/auth/me` | `GET` | Returns current authenticated user session |
| `/api/borrowers` | `GET`, `POST` | Paginated search/filter list; creates borrower after 6-month payslip reconciliation & triggers SNS on High/Critical risk |
| `/api/borrowers/batch-score` | `POST` | Bulk scores CSV/JSON borrower batches |
| `/api/borrowers/[id]/score` | `GET` | Returns borrower dossier, score, TreeSHAP/LIME drivers |
| `/api/borrowers/[id]/rescore` | `POST` | Runs live What-If or realtime rescore and appends `scoring_history` |
| `/api/borrowers/[id]/scoring-history` | `GET` | Returns longitudinal score snapshots for a borrower |
| `/api/borrowers/[id]/decision` | `POST` | Persists underwriter decision (`APPROVED`, `DECLINED`, `REFERRED_TO_COMMITTEE`) + audit/SNS |
| `/api/borrowers/[id]/decision-workflow` | `POST` | Invokes AWS Step Functions STP workflow |
| `/api/borrowers/[id]/memo` | `POST` | Generates credit memo via Amazon Bedrock (Claude 3.5 Haiku) |
| `/api/borrowers/[id]/alternative-credit` | `GET`, `POST` | Reads or ingests alternative cashflow/utility signals |
| `/api/borrowers/[id]/whatsapp` | `POST` | Dispatches WhatsApp decision notification via Meta Cloud API |
| `/api/documents/parse-income` | `POST` | Splits multi-page PDFs with `pdf-lib` and runs Amazon Textract OCR |
| `/api/monitoring` | `GET` | Returns SLA metrics, overdue counts, and filtered monitored accounts |
| `/api/monitoring/sweep` | `POST` | Re-scores due/overdue borrowers (`runDueMonitoringSweeps`) |
| `/api/alerts` | `GET` | Lists risk alerts filtered by status/severity |
| `/api/alerts/[id]` | `PATCH` | Updates alert status (`acknowledged`, `resolved`) |
| `/api/analytics/portfolio` | `GET` | Returns portfolio Expected Loss, collateral coverage, and tranche aggregates |
| `/api/analytics/drift` | `GET` | Reads `ml/drift_report.json` (or returns baseline demographic drift metrics) |
| `/api/telemetry` | `POST` | Records form behavioral telemetry into `session_telemetry` |
| `/api/webhooks/whatsapp` | `GET`, `POST` | Meta WhatsApp webhook verification & callback handler |

---

## 14. Authentication and Authorization

1. **Request Interceptor (`proxy.ts`):** Every non-static request passes through `proxy(request)`.
   - `/signin`, `/api/health`, `/api/auth/signin`, `/api/auth/signout`, `/api/auth/signup`, and `/api/auth/me` are allowed through.
   - `/signup` and `/login` redirect to `/signin`.
   - Protected routes verify the `aegis_jwt` cookie using `verifySessionToken` (`lib/auth/jwt.ts`) and check that `email === AUTHORIZED_OFFICER_EMAIL`.
2. **Server Route Verification (`lib/auth/session.ts`):** `getSessionUser(request)` validates `Bearer` tokens (local HS256 or Cognito JWT) or the `aegis_jwt` cookie and enforces `isAuthorizedEmail()`.
3. **Cookie Security:** `aegis_jwt` is issued with `httpOnly: true`, `sameSite: 'lax'`, `secure: NODE_ENV === 'production'`, and a 24-hour expiration.

---

## 15. Testing

Run the Node.js unit and model verification test suite:

```bash
npm test
```

What `npm test` executes (`node --test tests/**/*.test.mjs`):

- `tests/unit/resilience.test.mjs`: Verifies `CircuitBreaker` state transitions (`CLOSED` → `OPEN` → fallback) and `SlidingWindowRateLimiter` window enforcement.
- `tests/unit/xgboostPredict.test.mjs`: Verifies `ml/model.json` and `ml/feature_columns.json` integrity (36 features, target leakage exclusions), logistic sigmoid bounds, and traversal across all 100 trees.

---

## 16. Code Quality and Linting

Run TypeScript static type checking:

```bash
npm run lint
```

Note: In `package.json`, `"lint"` is mapped directly to `tsc --noEmit` (ESLint is not configured in `package.json`).

---

## 17. Deployment Guide

Production deployment to AWS (`ap-southeast-2`) is automated by `scripts/deploy_production.py`:

```bash
python scripts/deploy_production.py
```

The script performs 5 steps:
1. Bundles required source files into `source.zip`.
2. Uploads `source.zip` to Amazon S3 (`aegis-risk-storage-022671037337/build/source.zip`).
3. Triggers **AWS CodeBuild** (`aegis-risk-build`) using `buildspec.yml` and `Dockerfile`, pushing the container image to **Amazon ECR**.
4. Forces a rolling deployment on **AWS ECS Fargate** (`aegis-risk-cluster` / `aegis-risk-service`).
5. Issues a **CloudFront** cache invalidation (`/*` on distribution `E2WK4WS85BY6CX`).

For full infrastructure setup (GoDaddy DNS, ACM `us-east-1` TLS 1.3, CloudFront, WAF, ECS Fargate sizing), see [`PRODUCTION_DEPLOYMENT_GUIDE.md`](PRODUCTION_DEPLOYMENT_GUIDE.md).

---

## 18. Security Considerations

- **Never commit `.env` or `.env.local`:** Both `.gitignore` and `.dockerignore` exclude local secret files from Git and Docker images.
- **No Hardcoded AWS Keys in Production:** On ECS Fargate, AWS SDK clients (`Textract`, `Bedrock`, `Step Functions`, `SNS`, `CloudWatch`) obtain temporary credentials via the ECS Task IAM Role.
- **SQL Injection Protection:** All direct PostgreSQL queries in `lib/db/postgres.ts` and `app/api/**` use parameterized queries (`$1, $2...`).
- **Session Hardening:** Replace default fallback credentials/secrets (`JWT_SECRET`, `AUTHORIZED_OFFICER_EMAIL`, `AUTHORIZED_OFFICER_PASSWORD`) via runtime environment variables in any deployed environment.
- **External API Isolation:** Meta WhatsApp calls run through `CircuitBreaker` (`lib/resilience/circuitBreaker.ts`) to prevent third-party timeouts from exhausting application threads.

---

## 19. Troubleshooting

- **Multi-page Payslip PDF Fails OCR:** Ensure `pdf-lib` is installed (`npm ci`); `lib/aws/textract.ts` uses `pdf-lib` to split multi-page PDFs into single pages because synchronous Textract `DetectDocumentTextCommand` only accepts single-page PDFs or images.
- **WhatsApp Returns Error `#131030` or Token Expired:** Meta developer test tokens expire every 24 hours, and test-mode recipients must be verified in the Meta App Dashboard. Generate a new token and update `WHATSAPP_ACCESS_TOKEN` in the ECS Task Definition.
- **Database Connection Errors Locally:** If `DATABASE_URL` points to a private/firewalled RDS instance, verify security group rules or configure local PostgreSQL / Supabase fallback variables.
- **ECS Resources Not Visible in AWS Console:** Switch the AWS Console region to **`ap-southeast-2` (Sydney)** for ECS/RDS/Lambda/CodeBuild, and **`us-east-1`** only for CloudFront ACM certificates.

---

## 20. Contributing Guidelines

1. Create a feature branch from `main`.
2. Keep changes type-safe and verify locally before opening a pull request:
   ```bash
   npm run lint
   npm test
   npm run build
   ```
3. Never commit `.env` files, raw credentials, or unreviewed binary artifacts.

---

## 21. License

Licensed under the **MIT License**. See [`LICENSE`](LICENSE).

---

## 22. Maintainers

- **Gufran Ahmed** (`gufranahmed2105@gmail.com`)
- **N. Deekshitha**
- **M. Keerthan**
