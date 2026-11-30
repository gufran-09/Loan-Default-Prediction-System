import { NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth/session'

export async function GET(request: Request) {
  const user = await getSessionUser(request)
  if (!user) {
    return NextResponse.json(
      { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
      { status: 401 }
    )
  }

  if (!process.env.DATABASE_URL) {
    return NextResponse.json(
      { error: { code: 'CONFIG_ERROR', message: 'RDS DATABASE_URL is required for continuous monitoring' } },
      { status: 500 }
    )
  }

  try {
    const { queryMany, queryOne } = await import('@/lib/db/postgres')
    const url = new URL(request.url)

    // Optional single-borrower longitudinal timeline fetch
    const borrowerId = url.searchParams.get('borrowerId')
    if (borrowerId) {
      const borrower = await queryOne<any>(
        `SELECT b.id, b.external_id, b.full_name, b.loan_type, b.loan_amount,
                b.outstanding_balance, b.monthly_income, b.monitoring_cadence,
                b.last_monitored_at, b.next_monitoring_at, b.monitoring_status,
                b.previous_bucket, b.score_delta_30d, b.last_signal_source,
                r.score as current_score, r.bucket as current_bucket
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
        return NextResponse.json({ error: { message: 'Borrower not found' } }, { status: 404 })
      }

      const history = await queryMany<any>(
        `SELECT id, score, bucket, model_version, scoring_method, feature_snapshot, scored_at
         FROM scoring_history
         WHERE borrower_id = $1
         ORDER BY scored_at ASC`,
        [borrowerId]
      )

      return NextResponse.json({
        borrower: {
          ...borrower,
          current_score: borrower.current_score != null ? Number(borrower.current_score) : null,
          score_delta_30d: Number(borrower.score_delta_30d || 0),
          loan_amount: Number(borrower.loan_amount || 0),
          outstanding_balance: Number(borrower.outstanding_balance || 0),
          monthly_income: Number(borrower.monthly_income || 0),
        },
        timeline: history.map((h: any) => ({
          id: h.id,
          score: Number(h.score),
          bucket: h.bucket,
          model_version: h.model_version,
          scoring_method: h.scoring_method,
          feature_snapshot: h.feature_snapshot || {},
          scored_at: h.scored_at,
        })),
      })
    }

    // Portfolio Monitoring List & SLA Summary
    const page = Math.max(1, Number(url.searchParams.get('page') || 1))
    const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') || 15)))
    const search = (url.searchParams.get('search') || '').trim()
    const status = (url.searchParams.get('status') || '').trim().toLowerCase()
    const cadence = (url.searchParams.get('cadence') || '').trim().toLowerCase()
    const offset = (page - 1) * pageSize

    // Summary SLA counts
    const summaryRow = await queryOne<any>(
      `SELECT
         COUNT(*) as total_monitored,
         COUNT(*) FILTER (WHERE monitoring_status = 'on_track') as on_track_count,
         COUNT(*) FILTER (WHERE monitoring_status = 'due_soon') as due_soon_count,
         COUNT(*) FILTER (WHERE monitoring_status = 'overdue' OR next_monitoring_at < NOW()) as overdue_count,
         COUNT(*) FILTER (WHERE monitoring_status = 'escalated') as escalated_count,
         COUNT(*) FILTER (WHERE last_monitored_at >= NOW() - INTERVAL '7 days') as checked_last_7d
       FROM borrowers`
    )

    const totalMonitored = parseInt(summaryRow?.total_monitored || '0', 10)
    const overdueCount = parseInt(summaryRow?.overdue_count || '0', 10)
    const onTrackCount = parseInt(summaryRow?.on_track_count || '0', 10)
    const dueSoonCount = parseInt(summaryRow?.due_soon_count || '0', 10)
    const escalatedCount = parseInt(summaryRow?.escalated_count || '0', 10)
    const slaCompliancePct =
      totalMonitored > 0 ? Math.round(((totalMonitored - overdueCount) / totalMonitored) * 100) : 100

    const whereConditions: string[] = []
    const params: any[] = []
    let paramIdx = 1

    if (search) {
      whereConditions.push(`(b.full_name ILIKE $${paramIdx} OR b.external_id ILIKE $${paramIdx})`)
      params.push(`%${search}%`)
      paramIdx++
    }

    if (status && ['on_track', 'due_soon', 'overdue', 'escalated'].includes(status)) {
      if (status === 'overdue') {
        whereConditions.push(`(b.monitoring_status = 'overdue' OR b.next_monitoring_at < NOW())`)
      } else {
        whereConditions.push(`b.monitoring_status = $${paramIdx}`)
        params.push(status)
        paramIdx++
      }
    }

    if (cadence && ['daily', 'weekly', 'biweekly', 'monthly'].includes(cadence)) {
      whereConditions.push(`b.monitoring_cadence = $${paramIdx}`)
      params.push(cadence)
      paramIdx++
    }

    const whereClause = whereConditions.length > 0 ? `WHERE ${whereConditions.join(' AND ')}` : ''

    const countRes = await queryOne<{ total: string }>(
      `SELECT COUNT(*) as total FROM borrowers b ${whereClause}`,
      params
    )
    const total = parseInt(countRes?.total || '0', 10)

    const rows = await queryMany<any>(
      `SELECT b.id, b.external_id, b.full_name, b.loan_type, b.outstanding_balance,
              b.monitoring_cadence, b.last_monitored_at, b.next_monitoring_at,
              b.monitoring_status, b.previous_bucket, b.score_delta_30d, b.last_signal_source,
              r.score as current_score, r.bucket as current_bucket,
              (SELECT COUNT(*) FROM scoring_history sh WHERE sh.borrower_id = b.id) as check_count
       FROM borrowers b
       LEFT JOIN (
         SELECT DISTINCT ON (borrower_id) borrower_id, score, bucket
         FROM risk_scores
         ORDER BY borrower_id, scored_at DESC
       ) r ON b.id = r.borrower_id
       ${whereClause}
       ORDER BY
         CASE b.monitoring_status
           WHEN 'escalated' THEN 1
           WHEN 'overdue' THEN 2
           WHEN 'due_soon' THEN 3
           ELSE 4
         END,
         b.next_monitoring_at ASC NULLS FIRST,
         b.external_id ASC
       LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`,
      [...params, pageSize, offset]
    )

    return NextResponse.json({
      summary: {
        totalMonitored,
        onTrackCount,
        dueSoonCount,
        overdueCount,
        escalatedCount,
        checkedLast7d: parseInt(summaryRow?.checked_last_7d || '0', 10),
        slaCompliancePct,
      },
      data: rows.map((r: any) => ({
        id: r.id,
        external_id: r.external_id,
        full_name: r.full_name,
        loan_type: r.loan_type,
        outstanding_balance: Number(r.outstanding_balance || 0),
        monitoring_cadence: r.monitoring_cadence || 'monthly',
        last_monitored_at: r.last_monitored_at,
        next_monitoring_at: r.next_monitoring_at,
        monitoring_status:
          r.monitoring_status !== 'escalated' &&
          r.next_monitoring_at &&
          new Date(r.next_monitoring_at).getTime() < Date.now()
            ? 'overdue'
            : r.monitoring_status || 'on_track',
        previous_bucket: r.previous_bucket,
        score_delta_30d: Number(r.score_delta_30d || 0),
        last_signal_source: r.last_signal_source || 'origination',
        current_score: r.current_score != null ? Number(r.current_score) : null,
        current_bucket: r.current_bucket || 'low',
        check_count: parseInt(r.check_count || '0', 10),
      })),
      pagination: {
        page,
        pageSize,
        total,
        totalPages: Math.max(1, Math.ceil(total / pageSize)),
      },
    })
  } catch (err: any) {
    console.error('[Monitoring API Error]:', err)
    return NextResponse.json(
      { error: { code: 'MONITORING_ERROR', message: err.message || 'Failed to load monitoring data' } },
      { status: 500 }
    )
  }
}
