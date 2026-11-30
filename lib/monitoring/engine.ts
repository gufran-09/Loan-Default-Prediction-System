import { queryOne, queryMany } from '@/lib/db/postgres'
import { predictXGBoost } from '@/lib/scoring/xgboostPredict'
import { logUnderwriterAudit } from '@/lib/aws/cloudwatch'

export type MonitoringCadence = 'daily' | 'weekly' | 'biweekly' | 'monthly'
export type MonitoringStatus = 'on_track' | 'due_soon' | 'overdue' | 'escalated'

const BUCKET_RANK: Record<string, number> = {
  low: 0,
  medium: 1,
  high: 2,
  critical: 3,
}

export function computeCadenceForBucket(bucket: string): {
  cadence: MonitoringCadence
  intervalDays: number
} {
  switch ((bucket || '').toLowerCase()) {
    case 'critical':
      return { cadence: 'daily', intervalDays: 1 }
    case 'high':
      return { cadence: 'weekly', intervalDays: 7 }
    case 'medium':
      return { cadence: 'biweekly', intervalDays: 14 }
    default:
      return { cadence: 'monthly', intervalDays: 30 }
  }
}

export function deriveMonitoringStatus(
  nextMonitoringAt: Date,
  escalated: boolean
): MonitoringStatus {
  if (escalated) return 'escalated'
  const now = Date.now()
  const nextMs = nextMonitoringAt.getTime()
  if (now > nextMs) return 'overdue'
  if (nextMs - now <= 24 * 60 * 60 * 1000) return 'due_soon'
  return 'on_track'
}

export interface MonitoringCheckResult {
  borrower_id: string
  external_id: string
  full_name: string
  previous_score: number
  new_score: number
  score_delta: number
  previous_bucket: string
  new_bucket: string
  escalated: boolean
  cadence: MonitoringCadence
  monitoring_status: MonitoringStatus
  last_monitored_at: string
  next_monitoring_at: string
}

/**
 * Executes a real-time or scheduled monitoring check for a single borrower:
 * - Evaluates latest borrower attributes via XGBoost + TreeSHAP
 * - Appends immutable longitudinal snapshot to scoring_history
 * - Updates risk_scores & borrower monitoring SLA timestamps
 * - Creates an early-warning alert & CloudWatch SR 11-7 audit event on escalation
 */
export async function runBorrowerMonitoringCheck(
  borrowerId: string,
  options: {
    triggerMethod?: 'scheduled_sweep' | 'event_trigger'
    signalSource?: string
    officerId?: string
  } = {}
): Promise<MonitoringCheckResult> {
  const triggerMethod = options.triggerMethod || 'scheduled_sweep'
  const signalSource = options.signalSource || 'manual_officer_sweep'
  const officerId = options.officerId || 'monitoring-engine'

  const borrower = await queryOne<any>(
    `SELECT b.*, r.score as prev_score, r.bucket as prev_bucket
     FROM borrowers b
     LEFT JOIN (
       SELECT DISTINCT ON (borrower_id) borrower_id, score, bucket
       FROM risk_scores
       ORDER BY borrower_id, scored_at DESC
     ) r ON b.id = r.borrower_id
     WHERE b.id = $1`,
    [borrowerId]
  )

  if (!borrower) {
    throw new Error(`Borrower not found: ${borrowerId}`)
  }

  const prevScore = borrower.prev_score != null ? Number(borrower.prev_score) : 0.25
  const prevBucket = (borrower.prev_bucket || 'low').toLowerCase()

  // Compute baseline score 30 days ago if available
  const baseline30d = await queryOne<{ score: number; bucket: string }>(
    `SELECT score, bucket
     FROM scoring_history
     WHERE borrower_id = $1 AND scored_at <= NOW() - INTERVAL '20 days'
     ORDER BY scored_at DESC
     LIMIT 1`,
    [borrowerId]
  )

  const prediction = predictXGBoost(borrower)
  const newScore = Number(prediction.score)
  const newBucket = (prediction.bucket || 'low').toLowerCase()
  const now = new Date()
  const scoredAtIso = now.toISOString()

  const { cadence, intervalDays } = computeCadenceForBucket(newBucket)
  const nextMonitoring = new Date(now.getTime() + intervalDays * 24 * 60 * 60 * 1000)

  const ref30dScore = baseline30d ? Number(baseline30d.score) : prevScore
  const scoreDelta30d = Number((newScore - ref30dScore).toFixed(4))
  const immediateDelta = Number((newScore - prevScore).toFixed(4))

  const escalated =
    (BUCKET_RANK[newBucket] ?? 0) > (BUCKET_RANK[prevBucket] ?? 0) ||
    immediateDelta >= 0.08 ||
    scoreDelta30d >= 0.10

  const monitoringStatus = deriveMonitoringStatus(nextMonitoring, escalated)

  const featureSnapshot = {
    credit_utilization: borrower.credit_utilization ?? 0.35,
    delinquency_count_12m: borrower.delinquency_count_12m ?? 0,
    num_inquiries_6m: borrower.num_inquiries_6m ?? 1,
    monthly_income: Number(borrower.monthly_income || 0),
    loan_amount: Number(borrower.loan_amount || 0),
    outstanding_balance: Number(borrower.outstanding_balance || 0),
    signal_source: signalSource,
  }

  // 1. Append longitudinal checkpoint
  await queryOne(
    `INSERT INTO scoring_history (
      borrower_id, score, bucket, model_version, scoring_method,
      feature_snapshot, shap_values, scored_at
    ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      borrowerId,
      newScore,
      newBucket,
      prediction.model_version,
      triggerMethod,
      JSON.stringify(featureSnapshot),
      JSON.stringify(prediction.shap_values),
      scoredAtIso,
    ]
  )

  // 2. Update latest risk_scores
  const updatedScore = await queryOne(
    `UPDATE risk_scores
     SET score = $1, bucket = $2, model_version = $3, scored_at = $4,
         shap_values = $5, lime_explanation = $6
     WHERE borrower_id = $7
     RETURNING id`,
    [
      newScore,
      newBucket,
      prediction.model_version,
      scoredAtIso,
      JSON.stringify(prediction.shap_values),
      JSON.stringify(prediction.lime_explanations),
      borrowerId,
    ]
  )

  if (!updatedScore) {
    await queryOne(
      `INSERT INTO risk_scores (borrower_id, score, bucket, model_version, scored_at, shap_values, lime_explanation)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        borrowerId,
        newScore,
        newBucket,
        prediction.model_version,
        scoredAtIso,
        JSON.stringify(prediction.shap_values),
        JSON.stringify(prediction.lime_explanations),
      ]
    )
  }

  // 3. Update borrower monitoring SLA metadata
  await queryOne(
    `UPDATE borrowers
     SET monitoring_cadence = $1,
         last_monitored_at = $2,
         next_monitoring_at = $3,
         monitoring_status = $4,
         previous_bucket = $5,
         score_delta_30d = $6,
         last_signal_source = $7
     WHERE id = $8`,
    [
      cadence,
      scoredAtIso,
      nextMonitoring.toISOString(),
      monitoringStatus,
      prevBucket,
      scoreDelta30d,
      signalSource,
      borrowerId,
    ]
  )

  // 4. Auto-create early warning alert if risk escalated
  if (escalated) {
    await queryOne(
      `INSERT INTO alerts (borrower_id, title, description, severity, status, created_at)
       VALUES ($1, $2, $3, $4, 'open', $5)`,
      [
        borrowerId,
        `Continuous Monitoring Escalation (${prevBucket.toUpperCase()} → ${newBucket.toUpperCase()})`,
        `Scheduled surveillance check detected risk deterioration for ${borrower.full_name} (${borrower.external_id}). PD shifted by ${scoreDelta30d >= 0 ? '+' : ''}${(scoreDelta30d * 100).toFixed(1)}% over 30 days.`,
        newBucket === 'critical' ? 'critical' : 'high',
        scoredAtIso,
      ]
    )
  }

  // 5. Log SR 11-7 audit event
  await logUnderwriterAudit({
    underwriterId: officerId,
    borrowerId,
    action: 'RESCORED',
    score: newScore,
    bucket: newBucket,
    overrideDelta: immediateDelta,
    justification: `Continuous monitoring sweep (${triggerMethod} via ${signalSource})`,
  }).catch(() => {})

  return {
    borrower_id: borrowerId,
    external_id: borrower.external_id,
    full_name: borrower.full_name,
    previous_score: prevScore,
    new_score: newScore,
    score_delta: scoreDelta30d,
    previous_bucket: prevBucket,
    new_bucket: newBucket,
    escalated,
    cadence,
    monitoring_status: monitoringStatus,
    last_monitored_at: scoredAtIso,
    next_monitoring_at: nextMonitoring.toISOString(),
  }
}

/**
 * Batch sweep all borrowers whose next_monitoring_at is due (or null)
 */
export async function runDueMonitoringSweeps(limit = 50, officerId = 'scheduled-cron'): Promise<{
  sweptCount: number
  escalatedCount: number
  results: MonitoringCheckResult[]
}> {
  const dueRows = await queryMany<{ id: string }>(
    `SELECT id FROM borrowers
     WHERE next_monitoring_at IS NULL OR next_monitoring_at <= NOW()
     ORDER BY next_monitoring_at ASC NULLS FIRST
     LIMIT $1`,
    [limit]
  )

  const results: MonitoringCheckResult[] = []
  let escalatedCount = 0

  for (const row of dueRows) {
    const res = await runBorrowerMonitoringCheck(row.id, {
      triggerMethod: 'scheduled_sweep',
      signalSource: 'scheduled_sla_sweep',
      officerId,
    })
    if (res.escalated) escalatedCount++
    results.push(res)
  }

  return {
    sweptCount: results.length,
    escalatedCount,
    results,
  }
}
