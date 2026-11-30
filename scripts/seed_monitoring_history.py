"""
Apply Migration 0009 and seed realistic longitudinal monitoring checkpoints
(60d, 30d, 14d, 7d, current) across all borrowers in Amazon RDS PostgreSQL.
"""

import os
import json
import random
from datetime import datetime, timedelta, timezone
from pathlib import Path
from urllib.parse import urlparse, unquote
import psycopg2
from psycopg2.extras import execute_values

PROJECT_ROOT = Path(__file__).resolve().parents[1]


def load_env():
    env_path = PROJECT_ROOT / ".env"
    if env_path.exists():
        with open(env_path, "r") as f:
            for line in f:
                line = line.strip()
                if line and not line.startswith("#") and "=" in line:
                    k, v = line.split("=", 1)
                    os.environ.setdefault(k.strip(), v.strip().strip('"').strip("'"))


def get_connection():
    db_url = os.environ.get("DATABASE_URL")
    if not db_url:
        raise RuntimeError("DATABASE_URL not found in environment or .env")
    parsed = urlparse(db_url)
    return psycopg2.connect(
        host=parsed.hostname,
        port=parsed.port or 5432,
        user=parsed.username,
        password=unquote(parsed.password or ""),
        dbname=parsed.path.lstrip("/"),
        sslmode="require",
        connect_timeout=15,
    )


def bucket_for_score(score: float) -> str:
    if score < 0.30:
        return "low"
    if score < 0.60:
        return "medium"
    if score < 0.85:
        return "high"
    return "critical"


def cadence_for_bucket(bucket: str) -> tuple[str, int]:
    mapping = {
        "critical": ("daily", 1),
        "high": ("weekly", 7),
        "medium": ("biweekly", 14),
        "low": ("monthly", 30),
    }
    return mapping.get(bucket, ("monthly", 30))


def main():
    load_env()
    random.seed(42)
    conn = get_connection()
    conn.autocommit = False

    try:
        cur = conn.cursor()

        # 1. Run Migration 0009
        mig_path = PROJECT_ROOT / "scripts" / "migrations" / "0009_continuous_monitoring.sql"
        print(f"Applying migration: {mig_path.name}...")
        cur.execute(mig_path.read_text(encoding="utf-8"))
        conn.commit()
        print("Migration 0009 applied successfully.")

        # 2. Fetch all borrowers with their latest risk_scores
        cur.execute("""
            SELECT b.id, b.external_id, b.loan_amount, b.monthly_income,
                   b.existing_credit_card_debt, b.outstanding_balance,
                   COALESCE(r.score, 0.25) as current_score,
                   COALESCE(LOWER(r.bucket), 'low') as current_bucket,
                   COALESCE(r.model_version, 'v2.1-xgboost-production') as model_version
            FROM borrowers b
            LEFT JOIN (
                SELECT DISTINCT ON (borrower_id) borrower_id, score, bucket, model_version, scored_at
                FROM risk_scores
                ORDER BY borrower_id, scored_at DESC
            ) r ON b.id = r.borrower_id
            ORDER BY b.external_id ASC
        """)
        borrowers = cur.fetchall()
        print(f"Found {len(borrowers)} borrowers in RDS.")

        # Check existing scoring_history count to avoid duplicate seeding
        cur.execute("SELECT COUNT(*) FROM scoring_history WHERE scoring_method = 'scheduled_sweep'")
        existing_sweeps = cur.fetchone()[0]
        if existing_sweeps > 0:
            print(f"Clearing {existing_sweeps} previous seeded scheduled_sweep rows for clean idempotent backfill...")
            cur.execute("DELETE FROM scoring_history WHERE scoring_method = 'scheduled_sweep'")

        now = datetime.now(timezone.utc)
        history_rows = []
        signal_sources = [
            "bureau_soft_pull",
            "emi_nach_telemetry",
            "open_banking_aa",
            "utility_cashflow",
        ]

        for idx, row in enumerate(borrowers):
            (
                b_id,
                ext_id,
                loan_amt,
                monthly_inc,
                cc_debt,
                out_bal,
                curr_score,
                curr_bucket,
                model_ver,
            ) = row
            curr_score = float(curr_score)
            inc_val = float(monthly_inc) if monthly_inc else 5000.0
            cc_val = float(cc_debt) if cc_debt else 1200.0
            util_val = max(0.10, min(0.95, cc_val / max(inc_val * 1.5, 1000.0)))
            delinq_val = 2 if curr_bucket == "critical" else (1 if curr_bucket == "high" else 0)
            inq_val = 3 if curr_bucket in ("high", "critical") else 1

            cadence, interval_days = cadence_for_bucket(curr_bucket)

            # Create realistic 60d -> 30d -> 14d -> 7d -> latest trajectory
            # ~15% show worsening trajectory, ~20% improving, ~65% stable
            roll = idx % 20
            if roll in (2, 7, 13):  # Worsening / Escalating
                offsets = [-0.14, -0.09, -0.04, -0.01]
            elif roll in (4, 11, 16, 19):  # Improving
                offsets = [0.09, 0.06, 0.03, 0.01]
            else:  # Stable
                offsets = [-0.02, 0.01, -0.01, 0.005]

            day_checkpoints = [60, 30, 14, 7]
            checkpoint_scores = []
            for cp_idx, days_ago in enumerate(day_checkpoints):
                s = round(max(0.01, min(0.99, curr_score + offsets[cp_idx])), 4)
                bkt = bucket_for_score(s)
                ts = now - timedelta(days=days_ago, hours=random.randint(1, 12))
                snap = {
                    "credit_utilization": round(max(0.05, min(0.99, util_val + offsets[cp_idx] * 0.8)), 2),
                    "delinquency_count_12m": max(0, delinq_val - (1 if offsets[cp_idx] < -0.08 else 0)),
                    "num_inquiries_6m": inq_val,
                    "monthly_income": float(monthly_inc or 5000),
                    "loan_amount": float(loan_amt or 25000),
                }
                history_rows.append((
                    b_id,
                    s,
                    bkt,
                    model_ver,
                    "scheduled_sweep",
                    json.dumps(snap),
                    json.dumps({}),
                    ts,
                ))
                checkpoint_scores.append((days_ago, s, bkt))

            # Latest monitoring check timestamp: mix of on_track, due_soon, and ~8% overdue for realistic SLA view
            if idx % 13 == 0:
                # Overdue: last monitored past interval_days
                hours_ago = (interval_days + random.randint(1, 4)) * 24
                last_monitored = now - timedelta(hours=hours_ago)
                next_monitoring = last_monitored + timedelta(days=interval_days)
            elif idx % 9 == 0:
                # Due soon (within next 12 hours)
                last_monitored = now - timedelta(days=interval_days) + timedelta(hours=random.randint(2, 10))
                next_monitoring = last_monitored + timedelta(days=interval_days)
            else:
                # On track
                days_since = random.uniform(0.1, max(0.5, interval_days * 0.65))
                last_monitored = now - timedelta(days=days_since)
                next_monitoring = last_monitored + timedelta(days=interval_days)

            # Latest snapshot entry at last_monitored
            latest_snap = {
                "credit_utilization": round(util_val, 2),
                "delinquency_count_12m": delinq_val,
                "num_inquiries_6m": inq_val,
                "monthly_income": float(monthly_inc or 5000),
                "loan_amount": float(loan_amt or 25000),
            }
            history_rows.append((
                b_id,
                round(curr_score, 4),
                curr_bucket,
                model_ver,
                "scheduled_sweep",
                json.dumps(latest_snap),
                json.dumps({}),
                last_monitored,
            ))

            score_30d_ago = checkpoint_scores[1][1]
            bucket_30d_ago = checkpoint_scores[1][2]
            delta_30d = round(curr_score - score_30d_ago, 4)

            bucket_rank = {"low": 0, "medium": 1, "high": 2, "critical": 3}
            is_escalated = (
                bucket_rank.get(curr_bucket, 0) > bucket_rank.get(bucket_30d_ago, 0)
                or delta_30d >= 0.08
            )

            if is_escalated:
                mon_status = "escalated"
            elif now > next_monitoring:
                mon_status = "overdue"
            elif (next_monitoring - now) <= timedelta(hours=24):
                mon_status = "due_soon"
            else:
                mon_status = "on_track"

            sig_src = signal_sources[idx % len(signal_sources)]

            cur.execute(
                """
                UPDATE borrowers
                SET monitoring_cadence = %s,
                    last_monitored_at = %s,
                    next_monitoring_at = %s,
                    monitoring_status = %s,
                    previous_bucket = %s,
                    score_delta_30d = %s,
                    last_signal_source = %s
                WHERE id = %s
                """,
                (
                    cadence,
                    last_monitored,
                    next_monitoring,
                    mon_status,
                    bucket_30d_ago,
                    delta_30d,
                    sig_src,
                    b_id,
                ),
            )

        execute_values(
            cur,
            """
            INSERT INTO scoring_history (
                borrower_id, score, bucket, model_version, scoring_method,
                feature_snapshot, shap_values, scored_at
            ) VALUES %s
            """,
            history_rows,
            page_size=500,
        )

        conn.commit()
        print(f"Inserted {len(history_rows)} longitudinal scoring_history rows and updated {len(borrowers)} borrowers.")
    finally:
        conn.close()


if __name__ == "__main__":
    main()
