import { NextResponse } from 'next/server'
import { verifyCognitoToken } from './cognitoJwt'
import { signSessionJwt, verifySessionJwt } from './jwt'

export interface SessionUser {
  id: string
  email: string
  name?: string
  role?: string
}

export const SESSION_COOKIE_NAME = 'aegis_session'
export const JWT_COOKIE_NAME = 'aegis_jwt'
export const COGNITO_ID_TOKEN_NAME = 'cognito_id_token'
export const COGNITO_ACCESS_TOKEN_NAME = 'cognito_access_token'
export const AUTHORIZED_OFFICER_EMAIL = (
  process.env.AUTHORIZED_OFFICER_EMAIL || 'riskofficer@loansentry.in'
)
  .trim()
  .toLowerCase()

function isAuthorizedEmail(email?: string): boolean {
  return Boolean(email && email.trim().toLowerCase() === AUTHORIZED_OFFICER_EMAIL)
}

/**
 * Verifies the incoming request's JWT (Cognito RS256 token or signed HS256 session JWT)
 * from either the Authorization Bearer header or HttpOnly cookies.
 * Returns null if unauthenticated or token is invalid/expired.
 */
export async function getSessionUser(request: Request): Promise<SessionUser | null> {
  const authHeader = request.headers.get('authorization') || ''
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : ''

  const cookies = parseCookies(request.headers.get('cookie') || '')

  // 1. Check Bearer token (could be Cognito JWT or HS256 Session JWT)
  if (bearerToken) {
    const cognitoUser = await verifyCognitoToken(bearerToken)
    if (cognitoUser && isAuthorizedEmail(cognitoUser.email)) {
      return {
        id: cognitoUser.sub,
        email: AUTHORIZED_OFFICER_EMAIL,
        name: cognitoUser.username || 'Risk Officer',
        role: cognitoUser.groups?.[0] || 'WISC Risk Officer',
      }
    }
    const jwtUser = await verifySessionJwt(bearerToken)
    if (jwtUser && isAuthorizedEmail(jwtUser.email)) {
      return {
        id: jwtUser.sub,
        email: jwtUser.email,
        name: jwtUser.name,
        role: jwtUser.role || 'WISC Risk Officer',
      }
    }
  }

  // 2. Check Cognito HttpOnly JWT cookies
  const cognitoToken = cookies[COGNITO_ID_TOKEN_NAME] || cookies[COGNITO_ACCESS_TOKEN_NAME]
  if (cognitoToken) {
    const cognitoUser = await verifyCognitoToken(cognitoToken)
    if (cognitoUser && isAuthorizedEmail(cognitoUser.email)) {
      return {
        id: cognitoUser.sub,
        email: AUTHORIZED_OFFICER_EMAIL,
        name: cognitoUser.username || 'Risk Officer',
        role: cognitoUser.groups?.[0] || 'WISC Risk Officer',
      }
    }
  }

  // 3. Check signed HS256 Session JWT cookie
  const sessionJwt = cookies[JWT_COOKIE_NAME]
  if (sessionJwt) {
    const jwtUser = await verifySessionJwt(sessionJwt)
    if (jwtUser && isAuthorizedEmail(jwtUser.email)) {
      return {
        id: jwtUser.sub,
        email: jwtUser.email,
        name: jwtUser.name,
        role: jwtUser.role || 'WISC Risk Officer',
      }
    }
  }

  return null
}

/**
 * Mints a signed HS256 session JWT and attaches auth cookies to a NextResponse
 */
export async function setAuthCookies(
  response: NextResponse,
  user: SessionUser,
  tokens?: { idToken?: string; accessToken?: string },
  request?: Request
): Promise<NextResponse> {
  const maxAge = 60 * 60 * 24 * 7 // 7 days
  const forwardedProto = request?.headers.get('x-forwarded-proto')
  const isHttps =
    forwardedProto === 'https' ||
    Boolean(request?.url?.startsWith('https://'))

  const signedJwt = await signSessionJwt(user, maxAge)

  response.cookies.set({
    name: JWT_COOKIE_NAME,
    value: signedJwt,
    httpOnly: true,
    secure: isHttps,
    sameSite: 'lax',
    path: '/',
    maxAge,
  })

  response.cookies.set({
    name: SESSION_COOKIE_NAME,
    value: encodeURIComponent(JSON.stringify(user)),
    httpOnly: true,
    secure: isHttps,
    sameSite: 'lax',
    path: '/',
    maxAge,
  })

  if (tokens?.idToken) {
    response.cookies.set({
      name: COGNITO_ID_TOKEN_NAME,
      value: tokens.idToken,
      httpOnly: true,
      secure: isHttps,
      sameSite: 'lax',
      path: '/',
      maxAge,
    })
  }

  if (tokens?.accessToken) {
    response.cookies.set({
      name: COGNITO_ACCESS_TOKEN_NAME,
      value: tokens.accessToken,
      httpOnly: true,
      secure: isHttps,
      sameSite: 'lax',
      path: '/',
      maxAge,
    })
  }

  return response
}

/**
 * Clears auth session cookies from a NextResponse
 */
export function clearAuthCookies(response: NextResponse): NextResponse {
  response.cookies.delete(JWT_COOKIE_NAME)
  response.cookies.delete(SESSION_COOKIE_NAME)
  response.cookies.delete(COGNITO_ID_TOKEN_NAME)
  response.cookies.delete(COGNITO_ACCESS_TOKEN_NAME)
  return response
}

function parseCookies(header: string): Record<string, string> {
  const result: Record<string, string> = {}
  if (!header) return result
  for (const pair of header.split(';')) {
    const [k, ...v] = pair.trim().split('=')
    if (k) result[k] = v.join('=')
  }
  return result
}
