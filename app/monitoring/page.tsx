'use client'

import Link from 'next/link'
import { useEffect, useState } from 'react'
import { Shell } from '@/components/dashboard/shell'
import { Pagination } from '@/components/ui/pagination'
import { exportDataToCsv } from '@/lib/export/csv'
import {
  Activity,
  AlertTriangle,
  ArrowUpRight,
  CheckCircle2,
  Clock,
  Download,
  History,
  Loader2,
  RefreshCw,
  Search,
  ShieldAlert,
  TrendingDown,
  TrendingUp,
  X,
} from 'lucide-react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'

type MonitoringRow = {
  id: string
  external_id: string
  full_name: string
  loan_type: string
  outstanding_balance: number
  monitoring_cadence: 'daily' | 'weekly' | 'biweekly' | 'monthly'
  last_monitored_at: string | null
  next_monitoring_at: string | null
  monitoring_status: 'on_track' | 'due_soon' | 'overdue' | 'escalated'
  previous_bucket: string | null
  score_delta_30d: number
  last_signal_source: string
  current_score: number | null
  current_bucket: string
  check_count: number
}

type TimelinePoint = {
  id: string
  score: number
  bucket: string
  model_version: string
  scoring_method: string
  feature_snapshot: Record<string, any>
  scored_at: string
}

function formatRelativeTime(iso: string | null): string {
  if (!iso) return 'Never'
  const diffMs = Date.now() - new Date(iso).getTime()
  const absMins = Math.round(Math.abs(diffMs) / 60000)
  const suffix = diffMs >= 0 ? 'ago' : 'from now'
  if (absMins < 60) return `${absMins}m ${suffix}`
  const absHours = Math.round(absMins / 60)
  if (absHours < 48) return `${absHours}h ${suffix}`
  const absDays = Math.round(absHours / 24)
  return `${absDays}d ${suffix}`
}

const statusBadge = (status: string) => {
  switch (status) {
    case 'escalated':
      return 'bg-destructive/15 text-destructive border border-destructive/30'
    case 'overdue':
      return 'bg-orange-500/15 text-orange-500 border border-orange-500/30'
    case 'due_soon':
      return 'bg-amber-500/15 text-amber-500 border border-amber-500/30'
    default:
      return 'bg-emerald-500/15 text-emerald-500 border border-emerald-500/30'
  }
}

const statusLabel = (status: string) => {
  switch (status) {
    case 'escalated':
      return 'Risk Escalated'
    case 'overdue':
      return 'Check Overdue'
    case 'due_soon':
      return 'Due Soon'
    default:
      return 'On Track'
  }
}

const bucketBadge = (bucket?: string) =>
  `rounded-full px-2.5 py-0.5 text-[11px] font-medium capitalize ${
    bucket === 'critical'
      ? 'bg-destructive/15 text-destructive'
      : bucket === 'high'
      ? 'bg-orange-500/15 text-orange-500'
      : bucket === 'medium'
      ? 'bg-yellow-500/20 text-yellow-600 dark:text-yellow-400'
      : 'bg-emerald-500/15 text-emerald-600 dark:text-emerald-400'
  }`

export default function MonitoringPage() {
  const [rows, setRows] = useState<MonitoringRow[]>([])
  const [summary, setSummary] = useState({
    totalMonitored: 0,
    onTrackCount: 0,
    dueSoonCount: 0,
    overdueCount: 0,
    escalatedCount: 0,
    checkedLast7d: 0,
    slaCompliancePct: 100,
  })
  const [search, setSearch] = useState('')
  const [debouncedSearch, setDebouncedSearch] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [cadenceFilter, setCadenceFilter] = useState('')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(15)
  const [pagination, setPagination] = useState({ page: 1, pageSize: 15, total: 0, totalPages: 1 })
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [checkingId, setCheckingId] = useState<string | null>(null)
  const [batchSweeping, setBatchSweeping] = useState(false)
  const [sweepBanner, setSweepBanner] = useState<string | null>(null)

  // Timeline modal state
  const [timelineOpen, setTimelineOpen] = useState(false)
  const [timelineLoading, setTimelineLoading] = useState(false)
  const [timelineBorrower, setTimelineBorrower] = useState<any>(null)
  const [timelinePoints, setTimelinePoints] = useState<TimelinePoint[]>([])

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 250)
    return () => clearTimeout(t)
  }, [search])

  const loadMonitoring = async (signal?: AbortSignal) => {
    setLoading(true)
    setError(null)
    try {
      const params = new URLSearchParams({
        page: String(page),
        pageSize: String(pageSize),
        search: debouncedSearch,
        status: statusFilter,
        cadence: cadenceFilter,
      })
      const res = await fetch(`/api/monitoring?${params}`, { signal })
      const contentType = res.headers.get('content-type') || ''
      if (!contentType.includes('application/json')) {
        throw new Error(`Server temporarily returned HTTP ${res.status}`)
      }
      const json = await res.json()
      if (!res.ok || json.error) {
        throw new Error(json.error?.message || 'Failed to load monitoring data')
      }
      setSummary(json.summary)
      setRows(json.data || [])
      setPagination(json.pagination || { page, pageSize, total: 0, totalPages: 1 })
    } catch (err: any) {
      if (err.name !== 'AbortError') {
        setError(err.message || 'Unable to load monitoring feed')
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false)
      }
    }
  }

  useEffect(() => {
    const controller = new AbortController()
    loadMonitoring(controller.signal)
    return () => controller.abort()
  }, [debouncedSearch, statusFilter, cadenceFilter, page, pageSize])

  const handleCheckNow = async (borrowerId: string) => {
    setCheckingId(borrowerId)
    setSweepBanner(null)
    try {
      const res = await fetch('/api/monitoring/sweep', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ borrowerId, signalSource: 'manual_officer_check' }),
      })
      const json = await res.json()
      if (!res.ok || json.error) {
        throw new Error(json.error?.message || 'Failed to run check')
      }
      const d = json.data
      setSweepBanner(
        `Checked ${d.full_name} (${d.external_id}): PD ${d.new_score} (${d.new_bucket.toUpperCase()}) · Cadence: ${d.cadence}`
      )
      await loadMonitoring()
    } catch (err: any) {
      setError(err.message)
    } finally {
      setCheckingId(null)
    }
  }

  const handleRunDueSweeps = async () => {
    setBatchSweeping(true)
    setSweepBanner(null)
    try {
      const res = await fetch('/api/monitoring/sweep', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ limit: 50 }),
      })
      const json = await res.json()
      if (!res.ok || json.error) {
        throw new Error(json.error?.message || 'Batch sweep failed')
      }
      const d = json.data
      setSweepBanner(
        `Scheduled sweep complete: ${d.sweptCount} overdue/due accounts re-scored (${d.escalatedCount} escalations flagged).`
      )
      await loadMonitoring()
    } catch (err: any) {
      setError(err.message)
    } finally {
      setBatchSweeping(false)
    }
  }

  const openTimeline = async (borrowerId: string) => {
    setTimelineOpen(true)
    setTimelineLoading(true)
    setTimelineBorrower(null)
    setTimelinePoints([])
    try {
      const res = await fetch(`/api/monitoring?borrowerId=${borrowerId}`)
      const json = await res.json()
      if (!res.ok || json.error) throw new Error(json.error?.message || 'Failed to load timeline')
      setTimelineBorrower(json.borrower)
      setTimelinePoints(json.timeline || [])
    } catch (err: any) {
      setError(err.message)
    } finally {
      setTimelineLoading(false)
    }
  }

  const handleExportCsv = () => {
    if (!rows.length) return
    const exportRows = rows.map((r) => ({
      'Borrower ID': r.external_id,
      'Full Name': r.full_name,
      'Monitoring Cadence': r.monitoring_cadence,
      'Current Situation': statusLabel(r.monitoring_status),
      'Last Monitored': r.last_monitored_at || 'Never',
      'Next Scheduled Check': r.next_monitoring_at || 'Pending',
      'Current PD Score': r.current_score ?? '—',
      'Current Bucket': r.current_bucket,
      '30d Score Delta': r.score_delta_30d,
      'Total Checks Recorded': r.check_count,
    }))
    exportDataToCsv(`loansentry_continuous_monitoring_${new Date().toISOString().slice(0, 10)}`, exportRows)
  }

  const chartData = timelinePoints.map((pt) => ({
    date: new Date(pt.scored_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric' }),
    fullDate: new Date(pt.scored_at).toLocaleString(),
    pdPct: Number((pt.score * 100).toFixed(1)),
    bucket: pt.bucket,
    method: pt.scoring_method,
    utilization:
      pt.feature_snapshot?.credit_utilization != null
        ? Math.round(Number(pt.feature_snapshot.credit_utilization) * 100)
        : null,
  }))

  const latestPoint = timelinePoints[timelinePoints.length - 1]
  const prevPoint = timelinePoints.length >= 2 ? timelinePoints[timelinePoints.length - 2] : null

  return (
    <Shell>
      <div className="flex flex-col gap-5 sm:gap-8">
        {/* Header */}
        <div className="flex flex-col justify-between gap-4 md:flex-row md:items-end">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.2em] text-muted-foreground">
              Continuous Lifecycle Surveillance
            </p>
            <h1 className="mt-1.5 text-2xl sm:text-3xl font-semibold tracking-tight text-foreground">
              Persistent Account Monitoring
            </h1>
            <p className="mt-1.5 text-xs sm:text-sm text-muted-foreground">
              Track last check timestamps, risk-tiered sweep cadences, and week-over-week PD velocity across every borrower.
            </p>
          </div>

          <div className="grid grid-cols-1 sm:flex sm:flex-wrap items-center gap-2 w-full md:w-auto">
            <button
              onClick={handleExportCsv}
              disabled={rows.length === 0}
              className="inline-flex h-9 sm:h-10 items-center justify-center gap-2 rounded-lg border border-border bg-card px-3.5 text-xs font-semibold text-foreground transition-colors hover:bg-muted disabled:opacity-50"
            >
              <Download className="size-3.5 text-muted-foreground" />
              Export Surveillance (CSV)
            </button>
            <button
              onClick={handleRunDueSweeps}
              disabled={batchSweeping}
              className="inline-flex h-9 sm:h-10 items-center justify-center gap-2 rounded-lg bg-primary px-4 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50 shadow-sm"
            >
              {batchSweeping ? (
                <>
                  <Loader2 className="size-3.5 animate-spin" />
                  Running Sweeps...
                </>
              ) : (
                <>
                  <RefreshCw className="size-3.5" />
                  Run Due Sweeps ({summary.overdueCount})
                </>
              )}
            </button>
          </div>
        </div>

        {sweepBanner && (
          <div className="flex items-center justify-between gap-3 rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-3.5 text-xs text-emerald-400">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="size-4 shrink-0" />
              <span>{sweepBanner}</span>
            </div>
            <button onClick={() => setSweepBanner(null)} className="rounded p-1 hover:bg-emerald-500/20">
              <X className="size-3.5" />
            </button>
          </div>
        )}

        {/* SLA KPI Summary Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5 sm:gap-4">
          <div className="rounded-xl border bg-card p-4 sm:p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">Monitored Accounts</span>
              <Activity className="size-4 text-primary" />
            </div>
            <p className="mt-3 text-2xl font-semibold tracking-tight text-foreground">
              {summary.totalMonitored}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {summary.checkedLast7d} verified in last 7 days
            </p>
          </div>

          <div className="rounded-xl border bg-card p-4 sm:p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">Surveillance SLA Health</span>
              <CheckCircle2 className="size-4 text-emerald-500" />
            </div>
            <p className="mt-3 text-2xl font-semibold tracking-tight text-emerald-500">
              {summary.slaCompliancePct}%
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              {summary.onTrackCount} on track · {summary.dueSoonCount} due within 24h
            </p>
          </div>

          <div className="rounded-xl border bg-card p-4 sm:p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">Overdue / Stale Checks</span>
              <Clock className="size-4 text-orange-500" />
            </div>
            <p className="mt-3 text-2xl font-semibold tracking-tight text-orange-500">
              {summary.overdueCount}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Past scheduled cadence window
            </p>
          </div>

          <div className="rounded-xl border bg-card p-4 sm:p-5">
            <div className="flex items-center justify-between">
              <span className="text-xs font-medium text-muted-foreground">30-Day Risk Escalations</span>
              <ShieldAlert className="size-4 text-destructive" />
            </div>
            <p className="mt-3 text-2xl font-semibold tracking-tight text-destructive">
              {summary.escalatedCount}
            </p>
            <p className="mt-1 text-xs text-muted-foreground">
              Bucket upgrades or rapid PD velocity
            </p>
          </div>
        </div>

        {/* Search & Filters */}
        <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center">
          <div className="flex h-10 sm:h-11 w-full sm:max-w-md flex-1 items-center gap-2.5 rounded-lg border bg-card px-3 shadow-sm">
            <Search className="size-4 shrink-0 text-muted-foreground" />
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value)
                setPage(1)
              }}
              placeholder="Search borrower name or ID (e.g. LN-000012)"
              className="w-full bg-transparent text-xs sm:text-sm outline-none placeholder:text-muted-foreground"
            />
          </div>

          <select
            value={statusFilter}
            onChange={(e) => {
              setStatusFilter(e.target.value)
              setPage(1)
            }}
            className="h-10 sm:h-11 w-full sm:w-auto rounded-lg border bg-card px-3 text-xs sm:text-sm outline-none shadow-sm cursor-pointer"
          >
            <option value="">All situations</option>
            <option value="escalated">Risk Escalated</option>
            <option value="overdue">Check Overdue</option>
            <option value="due_soon">Due Soon (24h)</option>
            <option value="on_track">On Track</option>
          </select>

          <select
            value={cadenceFilter}
            onChange={(e) => {
              setCadenceFilter(e.target.value)
              setPage(1)
            }}
            className="h-10 sm:h-11 w-full sm:w-auto rounded-lg border bg-card px-3 text-xs sm:text-sm outline-none shadow-sm cursor-pointer"
          >
            <option value="">All cadences</option>
            <option value="daily">Daily (Critical)</option>
            <option value="weekly">Weekly (High)</option>
            <option value="biweekly">Bi-Weekly (Medium)</option>
            <option value="monthly">Monthly (Low)</option>
          </select>
        </div>

        {/* Persistent Monitoring Table */}
        <div className="overflow-hidden rounded-xl border bg-card shadow-sm">
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs sm:text-sm whitespace-nowrap min-w-[860px]">
              <thead className="bg-muted/40 text-[11px] uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-4 py-3 font-medium">Borrower</th>
                  <th className="px-4 py-3 font-medium">Cadence</th>
                  <th className="px-4 py-3 font-medium">Last Monitored</th>
                  <th className="px-4 py-3 font-medium">Next Scheduled</th>
                  <th className="px-4 py-3 font-medium">Current Risk</th>
                  <th className="px-4 py-3 font-medium">30d Velocity</th>
                  <th className="px-4 py-3 font-medium">Current Situation</th>
                  <th className="px-4 py-3 font-medium text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y">
                {loading ? (
                  Array.from({ length: 6 }).map((_, i) => (
                    <tr key={i}>
                      <td className="px-4 py-4" colSpan={8}>
                        <div className="h-4 w-full animate-pulse rounded bg-muted" />
                      </td>
                    </tr>
                  ))
                ) : error ? (
                  <tr>
                    <td className="px-4 py-8 text-center text-sm text-destructive" colSpan={8}>
                      {error}
                    </td>
                  </tr>
                ) : rows.length === 0 ? (
                  <tr>
                    <td className="px-4 py-8 text-center text-sm text-muted-foreground" colSpan={8}>
                      No monitored accounts match your current filters.
                    </td>
                  </tr>
                ) : (
                  rows.map((r) => {
                    const isChecking = checkingId === r.id
                    const deltaPct = (r.score_delta_30d * 100).toFixed(1)
                    return (
                      <tr key={r.id} className="hover:bg-muted/30 transition-colors">
                        <td className="px-4 py-3.5">
                          <Link
                            href={`/borrowers/${r.id}`}
                            className="font-medium text-foreground hover:text-primary inline-flex items-center gap-1"
                          >
                            {r.full_name}
                            <ArrowUpRight className="size-3 text-muted-foreground" />
                          </Link>
                          <p className="font-mono text-[11px] text-muted-foreground">
                            {r.external_id} · {r.check_count} checks
                          </p>
                        </td>
                        <td className="px-4 py-3.5">
                          <span className="rounded-md border bg-muted/40 px-2 py-0.5 font-mono text-[11px] capitalize">
                            {r.monitoring_cadence}
                          </span>
                        </td>
                        <td className="px-4 py-3.5">
                          <p className="font-medium text-foreground">
                            {formatRelativeTime(r.last_monitored_at)}
                          </p>
                          <p className="font-mono text-[11px] text-muted-foreground">
                            {r.last_monitored_at
                              ? new Date(r.last_monitored_at).toLocaleString(undefined, {
                                  month: 'short',
                                  day: 'numeric',
                                  hour: '2-digit',
                                  minute: '2-digit',
                                })
                              : '—'}
                          </p>
                        </td>
                        <td className="px-4 py-3.5">
                          <p className="font-mono text-xs text-muted-foreground">
                            {r.next_monitoring_at
                              ? new Date(r.next_monitoring_at).toLocaleDateString(undefined, {
                                  month: 'short',
                                  day: 'numeric',
                                })
                              : 'Pending'}
                          </p>
                          <p className="text-[11px] text-muted-foreground">
                            {formatRelativeTime(r.next_monitoring_at)}
                          </p>
                        </td>
                        <td className="px-4 py-3.5">
                          <span className={bucketBadge(r.current_bucket)}>
                            {r.current_bucket} · {r.current_score != null ? r.current_score.toFixed(2) : '—'}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 font-mono text-xs">
                          {r.score_delta_30d > 0.01 ? (
                            <span className="inline-flex items-center gap-1 text-destructive font-semibold">
                              <TrendingUp className="size-3.5" />+{deltaPct}%
                            </span>
                          ) : r.score_delta_30d < -0.01 ? (
                            <span className="inline-flex items-center gap-1 text-emerald-500 font-semibold">
                              <TrendingDown className="size-3.5" />
                              {deltaPct}%
                            </span>
                          ) : (
                            <span className="text-muted-foreground">0.0% (Stable)</span>
                          )}
                        </td>
                        <td className="px-4 py-3.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${statusBadge(
                              r.monitoring_status
                            )}`}
                          >
                            {r.monitoring_status === 'escalated' && <AlertTriangle className="size-3" />}
                            {statusLabel(r.monitoring_status)}
                          </span>
                        </td>
                        <td className="px-4 py-3.5 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              onClick={() => openTimeline(r.id)}
                              className="inline-flex h-8 items-center gap-1 rounded-md border px-2.5 text-xs font-medium hover:bg-muted"
                            >
                              <History className="size-3.5 text-primary" />
                              Timeline
                            </button>
                            <button
                              onClick={() => handleCheckNow(r.id)}
                              disabled={isChecking}
                              className="inline-flex h-8 items-center gap-1 rounded-md bg-primary/10 border border-primary/20 px-2.5 text-xs font-semibold text-primary hover:bg-primary/20 disabled:opacity-50"
                            >
                              {isChecking ? (
                                <Loader2 className="size-3.5 animate-spin" />
                              ) : (
                                <RefreshCw className="size-3.5" />
                              )}
                              Check Now
                            </button>
                          </div>
                        </td>
                      </tr>
                    )
                  })
                )}
              </tbody>
            </table>
          </div>

          {!loading && !error && pagination.total > 0 && (
            <Pagination
              currentPage={pagination.page}
              totalPages={pagination.totalPages}
              totalItems={pagination.total}
              pageSize={pageSize}
              pageSizeOptions={[10, 15, 25, 50]}
              onPageChange={(newPage) => {
                setPage(newPage)
                window.scrollTo({ top: 0, behavior: 'smooth' })
              }}
              onPageSizeChange={(newSize) => {
                setPageSize(newSize)
                setPage(1)
              }}
              itemName="monitored accounts"
            />
          )}
        </div>

        {/* Longitudinal Timeline Modal */}
        {timelineOpen && (
          <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-2.5 sm:p-4 backdrop-blur-sm">
            <div className="max-h-[92vh] sm:max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl border bg-card p-4 sm:p-6 shadow-2xl">
              <div className="flex items-center justify-between border-b pb-3">
                <div className="flex items-center gap-2">
                  <History className="size-5 text-primary" />
                  <div>
                    <h3 className="font-semibold text-base sm:text-lg text-foreground">
                      {timelineBorrower
                        ? `${timelineBorrower.full_name} (${timelineBorrower.external_id})`
                        : 'Loading Longitudinal Surveillance...'}
                    </h3>
                    <p className="text-xs text-muted-foreground">
                      Persistent PD Risk Trajectory Across Days, Weeks & Months
                    </p>
                  </div>
                </div>
                <button
                  onClick={() => setTimelineOpen(false)}
                  className="rounded-lg p-1 text-muted-foreground hover:bg-muted"
                >
                  <X className="size-4" />
                </button>
              </div>

              {timelineLoading ? (
                <div className="flex flex-col items-center justify-center py-12">
                  <Loader2 className="size-8 animate-spin text-primary" />
                  <p className="mt-3 text-xs text-muted-foreground">Loading historical checkpoints...</p>
                </div>
              ) : timelineBorrower ? (
                <div className="mt-4 space-y-5 text-xs">
                  {/* Status Summary Strip */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                    <div className="rounded-lg border bg-muted/20 p-3">
                      <p className="text-[11px] text-muted-foreground">Last Monitored</p>
                      <p className="mt-1 font-semibold text-foreground">
                        {formatRelativeTime(timelineBorrower.last_monitored_at)}
                      </p>
                    </div>
                    <div className="rounded-lg border bg-muted/20 p-3">
                      <p className="text-[11px] text-muted-foreground">Cadence</p>
                      <p className="mt-1 font-semibold capitalize text-foreground">
                        {timelineBorrower.monitoring_cadence}
                      </p>
                    </div>
                    <div className="rounded-lg border bg-muted/20 p-3">
                      <p className="text-[11px] text-muted-foreground">30-Day ΔPD</p>
                      <p className="mt-1 font-mono font-semibold text-foreground">
                        {timelineBorrower.score_delta_30d >= 0 ? '+' : ''}
                        {(Number(timelineBorrower.score_delta_30d) * 100).toFixed(1)}%
                      </p>
                    </div>
                    <div className="rounded-lg border bg-muted/20 p-3">
                      <p className="text-[11px] text-muted-foreground">Total Checkpoints</p>
                      <p className="mt-1 font-mono font-semibold text-foreground">
                        {timelinePoints.length}
                      </p>
                    </div>
                  </div>

                  {/* Longitudinal PD Chart */}
                  <div className="rounded-xl border bg-muted/10 p-4">
                    <h4 className="font-semibold text-foreground mb-3">
                      Probability of Default (%) Over Time
                    </h4>
                    <div className="h-56 w-full">
                      <ResponsiveContainer width="100%" height="100%">
                        <AreaChart data={chartData} margin={{ top: 10, right: 12, left: -15, bottom: 0 }}>
                          <defs>
                            <linearGradient id="pdGrad" x1="0" y1="0" x2="0" y2="1">
                              <stop offset="5%" stopColor="#3b82f6" stopOpacity={0.35} />
                              <stop offset="95%" stopColor="#3b82f6" stopOpacity={0} />
                            </linearGradient>
                          </defs>
                          <CartesianGrid strokeDasharray="3 3" stroke="rgba(148,163,184,0.15)" />
                          <XAxis dataKey="date" tick={{ fontSize: 10, fill: '#94a3b8' }} />
                          <YAxis
                            domain={[0, 100]}
                            tickFormatter={(v) => `${v}%`}
                            tick={{ fontSize: 10, fill: '#94a3b8' }}
                          />
                          <Tooltip
                            formatter={(val: any) => [`${val}% PD`, 'Default Risk']}
                            labelFormatter={(_, payload) => payload?.[0]?.payload?.fullDate || ''}
                          />
                          <Area
                            type="monotone"
                            dataKey="pdPct"
                            stroke="#3b82f6"
                            strokeWidth={2}
                            fillOpacity={1}
                            fill="url(#pdGrad)"
                          />
                        </AreaChart>
                      </ResponsiveContainer>
                    </div>
                  </div>

                  {/* Latest vs Previous Snapshot Comparison */}
                  {latestPoint && prevPoint && (
                    <div className="rounded-lg border bg-card p-3.5 space-y-2">
                      <h4 className="font-semibold text-foreground">
                        Latest Check Comparison ({new Date(prevPoint.scored_at).toLocaleDateString()} →{' '}
                        {new Date(latestPoint.scored_at).toLocaleDateString()})
                      </h4>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px]">
                        <div className="rounded bg-muted/30 p-2">
                          <span className="text-muted-foreground">PD Score: </span>
                          <span className="font-mono font-semibold">
                            {prevPoint.score.toFixed(2)} → {latestPoint.score.toFixed(2)}
                          </span>
                        </div>
                        <div className="rounded bg-muted/30 p-2">
                          <span className="text-muted-foreground">Risk Bucket: </span>
                          <span className="capitalize font-semibold">
                            {prevPoint.bucket} → {latestPoint.bucket}
                          </span>
                        </div>
                        <div className="rounded bg-muted/30 p-2">
                          <span className="text-muted-foreground">Credit Utilization: </span>
                          <span className="font-mono font-semibold">
                            {prevPoint.feature_snapshot?.credit_utilization != null
                              ? `${Math.round(prevPoint.feature_snapshot.credit_utilization * 100)}%`
                              : '—'}{' '}
                            →{' '}
                            {latestPoint.feature_snapshot?.credit_utilization != null
                              ? `${Math.round(latestPoint.feature_snapshot.credit_utilization * 100)}%`
                              : '—'}
                          </span>
                        </div>
                      </div>
                    </div>
                  )}

                  {/* Checkpoint Log */}
                  <div className="overflow-x-auto rounded-lg border">
                    <table className="w-full min-w-[500px] text-left text-xs whitespace-nowrap">
                      <thead className="bg-muted/40 text-[10px] uppercase text-muted-foreground">
                        <tr>
                          <th className="px-3 py-2">Timestamp</th>
                          <th className="px-3 py-2">PD Score</th>
                          <th className="px-3 py-2">Bucket</th>
                          <th className="px-3 py-2">Trigger</th>
                          <th className="px-3 py-2">Utilization</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y">
                        {[...timelinePoints].reverse().map((pt) => (
                          <tr key={pt.id}>
                            <td className="px-3 py-2 font-mono text-muted-foreground">
                              {new Date(pt.scored_at).toLocaleString()}
                            </td>
                            <td className="px-3 py-2 font-mono font-semibold">{pt.score.toFixed(4)}</td>
                            <td className="px-3 py-2">
                              <span className={bucketBadge(pt.bucket)}>{pt.bucket}</span>
                            </td>
                            <td className="px-3 py-2 font-mono text-[11px] text-muted-foreground">
                              {pt.scoring_method}
                            </td>
                            <td className="px-3 py-2 font-mono">
                              {pt.feature_snapshot?.credit_utilization != null
                                ? `${Math.round(Number(pt.feature_snapshot.credit_utilization) * 100)}%`
                                : '—'}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              ) : null}

              <div className="mt-5 flex flex-col sm:flex-row justify-between gap-2 border-t pt-4">
                {timelineBorrower && (
                  <Link
                    href={`/borrowers/${timelineBorrower.id}`}
                    className="inline-flex items-center justify-center gap-1.5 rounded-lg border px-3.5 py-2 text-xs font-medium hover:bg-muted"
                  >
                    Open Full Underwriting Dossier
                    <ArrowUpRight className="size-3.5" />
                  </Link>
                )}
                <button
                  onClick={() => setTimelineOpen(false)}
                  className="rounded-lg bg-primary px-4 py-2 text-xs font-semibold text-primary-foreground hover:opacity-90"
                >
                  Close Timeline
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </Shell>
  )
}
