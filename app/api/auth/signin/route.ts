import { NextResponse } from 'next/server'
import { setAuthCookies, AUTHORIZED_OFFICER_EMAIL } from '@/lib/auth/session'

const AUTHORIZED_PASSWORD = process.env.AUTHORIZED_OFFICER_PASSWORD || 'admin@123'

export async function POST(request: Request) {
  try {
    const body = await request.json()
    const { email, password } = body

    if (!email || !password) {
      return NextResponse.json(
        { error: { message: 'Email and password are required.' } },
        { status: 400 }
      )
    }

    const normalizedEmail = String(email).trim().toLowerCase()

    if (normalizedEmail !== AUTHORIZED_OFFICER_EMAIL || password !== AUTHORIZED_PASSWORD) {
      return NextResponse.json(
        {
          error: {
            message: 'Access denied. Only authorized Risk Officer credentials are permitted.',
          },
        },
        { status: 401 }
      )
    }

    const officerUser = {
      id: 'risk-officer',
      email: AUTHORIZED_OFFICER_EMAIL,
      name: 'Risk Officer',
      role: 'WISC Risk Officer',
    }

    const response = NextResponse.json({
      success: true,
      user: officerUser,
      message: 'Signed in successfully as Authorized Risk Officer.',
    })
    return await setAuthCookies(response, officerUser, undefined, request)
  } catch (err: any) {
    console.error('[Auth SignIn Error]:', err)
    return NextResponse.json(
      { error: { message: err.message || 'An unexpected error occurred during signin.' } },
      { status: 500 }
    )
  }
}
