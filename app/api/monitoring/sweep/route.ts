import { NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/auth/session'
import { runBorrowerMonitoringCheck, runDueMonitoringSweeps } from '@/lib/monitoring/engine'

export async function POST(request: Request) {
  const user = await getSessionUser(request)
  if (!user) {
    return NextResponse.json(
      { error: { code: 'UNAUTHORIZED', message: 'Authentication required' } },
      { status: 401 }
    )
  }

  try {
    let body: any = {}
    try {
      body = await request.json()
    } catch {
      // Optional body defaults to due sweep
    }

    const officerId = user.email || user.id || 'risk-officer'

    if (body.borrowerId) {
      const result = await runBorrowerMonitoringCheck(body.borrowerId, {
        triggerMethod: 'event_trigger',
        signalSource: body.signalSource || 'manual_officer_check',
        officerId,
      })
      return NextResponse.json({ data: result })
    }

    const limit = Math.min(100, Math.max(1, Number(body.limit || 50)))
    const summary = await runDueMonitoringSweeps(limit, officerId)
    return NextResponse.json({ data: summary })
  } catch (err: any) {
    console.error('[Monitoring Sweep API Error]:', err)
    return NextResponse.json(
      { error: { code: 'SWEEP_ERROR', message: err.message || 'Monitoring sweep failed' } },
      { status: 500 }
    )
  }
}
