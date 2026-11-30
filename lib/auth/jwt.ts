/**
 * Universal HS256 JWT Signer & Verifier using Web Crypto API (crypto.subtle).
 * Works identically in Next.js Edge/Proxy runtime and Node.js API routes.
 */

export interface JwtPayload {
  sub: string
  email: string
  name?: string
  role?: string
  iat: number
  exp: number
}

const DEFAULT_DEV_SECRET = 'loan-sentry-institutional-jwt-signing-key-2026-sr11-7'

function getJwtSecret(): string {
  return (
    process.env.JWT_SECRET ||
    process.env.SUPABASE_SERVICE_ROLE_KEY ||
    process.env.NEXT_PUBLIC_AWS_COGNITO_USER_POOL_ID ||
    DEFAULT_DEV_SECRET
  )
}

function base64UrlEncodeBytes(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i])
  }
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function base64UrlEncodeString(str: string): string {
  return base64UrlEncodeBytes(new TextEncoder().encode(str))
}

function base64UrlDecodeToBytes(str: string): Uint8Array {
  const padded = str.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((str.length + 3) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i)
  }
  return bytes
}

async function importHmacKey(secret: string): Promise<CryptoKey> {
  const keyData = new TextEncoder().encode(secret)
  return crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign', 'verify']
  )
}

export async function signSessionJwt(
  user: { id: string; email: string; name?: string; role?: string },
  ttlSeconds = 60 * 60 * 24 * 7
): Promise<string> {
  const now = Math.floor(Date.now() / 1000)
  const header = { alg: 'HS256', typ: 'JWT' }
  const payload: JwtPayload = {
    sub: user.id,
    email: user.email,
    name: user.name,
    role: user.role || 'Underwriter',
    iat: now,
    exp: now + ttlSeconds,
  }

  const encodedHeader = base64UrlEncodeString(JSON.stringify(header))
  const encodedPayload = base64UrlEncodeString(JSON.stringify(payload))
  const signingInput = `${encodedHeader}.${encodedPayload}`

  const key = await importHmacKey(getJwtSecret())
  const sigBuffer = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(signingInput)
  )
  const encodedSignature = base64UrlEncodeBytes(new Uint8Array(sigBuffer))

  return `${signingInput}.${encodedSignature}`
}

export async function verifySessionJwt(token: string): Promise<JwtPayload | null> {
  if (!token || typeof token !== 'string') return null
  const parts = token.split('.')
  if (parts.length !== 3) return null

  try {
    const [encodedHeader, encodedPayload, encodedSignature] = parts
    const signingInput = `${encodedHeader}.${encodedPayload}`

    const key = await importHmacKey(getJwtSecret())
    const sigBytes = base64UrlDecodeToBytes(encodedSignature)
    const isValid = await crypto.subtle.verify(
      'HMAC',
      key,
      sigBytes.buffer as ArrayBuffer,
      new TextEncoder().encode(signingInput)
    )

    if (!isValid) return null

    const payloadBytes = base64UrlDecodeToBytes(encodedPayload)
    const payload = JSON.parse(new TextDecoder().decode(payloadBytes)) as JwtPayload

    const now = Math.floor(Date.now() / 1000)
    if (!payload.sub || !payload.email || (payload.exp && payload.exp < now)) {
      return null
    }

    return payload
  } catch {
    return null
  }
}
