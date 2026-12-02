import { NextResponse } from 'next/server'

export async function POST() {
  return NextResponse.json(
    {
      error: {
        code: 'REGISTRATION_DISABLED',
        message: 'Self-service registration is disabled. Access is restricted to authorized Risk Officers only.',
      },
    },
    { status: 403 }
  )
}
