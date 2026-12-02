import { NextResponse, type NextRequest } from 'next/server'
import { verifySessionJwt } from '@/lib/auth/jwt'

const AUTHORIZED_EMAIL = (
  process.env.AUTHORIZED_OFFICER_EMAIL || 'riskofficer@loansentry.in'
)
  .trim()
  .toLowerCase()

export async function proxy(request: NextRequest) {
  const { pathname } = request.nextUrl

  // Always allow ALB health probe and auth endpoints
  if (pathname.startsWith('/api/health') || pathname.startsWith('/api/auth')) {
    return NextResponse.next()
  }

  // Disable public signup / legacy login routes
  if (pathname.startsWith('/signup') || pathname.startsWith('/login')) {
    const url = request.nextUrl.clone()
    url.pathname = '/signin'
    return NextResponse.redirect(url)
  }

  // Verify signed HS256 JWT from HttpOnly cookie or Bearer header
  const authHeader = request.headers.get('authorization') || ''
  const bearer = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : ''
  const jwtCookie = request.cookies.get('aegis_jwt')?.value || bearer
  const sessionPayload = jwtCookie ? await verifySessionJwt(jwtCookie) : null
  const isAuthenticated = Boolean(
    sessionPayload && sessionPayload.email.trim().toLowerCase() === AUTHORIZED_EMAIL
  )

  // Redirect already authenticated officer away from /signin
  if (pathname.startsWith('/signin')) {
    if (isAuthenticated) {
      const url = request.nextUrl.clone()
      url.pathname = '/'
      return NextResponse.redirect(url)
    }
    return NextResponse.next()
  }

  // Reject unauthenticated API requests with 401 JSON
  if (pathname.startsWith('/api/')) {
    if (!isAuthenticated) {
      return NextResponse.json(
        { error: { code: 'UNAUTHORIZED', message: 'Valid Risk Officer JWT authentication required' } },
        { status: 401 }
      )
    }
    return NextResponse.next()
  }

  // Redirect unauthenticated page visits to /signin
  if (!isAuthenticated) {
    const url = request.nextUrl.clone()
    url.pathname = '/signin'
    if (pathname !== '/') {
      url.searchParams.set('redirect', pathname)
    }
    return NextResponse.redirect(url)
  }

  return NextResponse.next()
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp)$).*)',
  ],
}
