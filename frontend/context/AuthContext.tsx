"use client"
import * as React from "react"
import { authApi, ApiError, sessionEnded, renewAccessToken } from "@/lib/api"
import { getToken, setToken, removeToken, getStoredUser, setStoredUser, markSession, hasSession, postLoginPath, tokenIsStale } from "@/lib/auth"
import type { StoredUser } from "@/lib/auth"

interface AuthContextValue {
  user: StoredUser | null
  isLoading: boolean
  login: (email: string, password: string) => Promise<void>
  signup: (email: string, password: string, name: string, company_name: string) => Promise<void>
  /** Creates the account an invitation is for and signs in. Resolves to the new user's role. */
  acceptInvite: (token: string, name: string, password: string) => Promise<StoredUser>
  logout: (to?: string) => Promise<void>
  /** Keeps a user the API returned after a change to the account (SYN-091), so the top bar shows it at once. */
  rememberUser: (u: StoredUser) => void
  /** Asks /api/auth/me again, so the user, the gate and the token follow a role that changed. A failure leaves what is shown. */
  reloadUser: () => Promise<void>
}

/**
 * The user as /api/auth/me answers. When its role is not the one the access token carries (an
 * admin changed it; the token lives 15 minutes), the token is renewed first, or every request
 * of the new screens would be refused until it expires. A renewal that fails changes nothing.
 */
async function currentUser(): Promise<StoredUser> {
  const u = await authApi.me()
  if (tokenIsStale(getToken(), u.role)) await renewAccessToken().catch(() => {})
  return u
}

const AuthContext = React.createContext<AuthContextValue | null>(null)

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = React.useState<StoredUser | null>(null)
  const [isLoading, setIsLoading] = React.useState(true)

  // On mount: render cached user immediately, then verify via /api/auth/me
  React.useEffect(() => {
    const cached = getStoredUser()
    if (cached) setUser(cached)

    // With no token on hand, first ask this origin whether a session could be
    // resumed at all. A visitor with none is not sent to the API, whose 401s
    // were errors in the console of every public page (SYN-031).
    const possible = getToken() ? Promise.resolve(true) : authApi.sessionPossible()
    const signedOut = () => { removeToken(); setUser(null) }
    possible
      .then(yes => yes ? currentUser() : null)
      .then(u => {
        // No session to resume.
        if (!u) return signedOut()
        // The session is confirmed: (re)write the route gate from the real role, so
        // it is right even if the cookie expired or was edited (SYN-007).
        setUser(u); setStoredUser(u); markSession(u.role)
      })
      .catch((error: unknown) => {
        // Signed out only when the API refused the session, or the account is gone
        // (404). When the question could not be asked — no connection, a server
        // error — the cached user and the token stay: a bad moment on the network
        // used to sign the user out on the next page load (SYN-048).
        if (sessionEnded(error) || (error instanceof ApiError && error.status === 404)) signedOut()
      })
      .finally(() => setIsLoading(false))
  }, [])

  const login = async (email: string, password: string) => {
    const { user: u, token } = await authApi.login(email, password) as { user: StoredUser; token?: string }
    if (token) setToken(token)
    setStoredUser(u)
    setUser(u)
  }

  const signup = async (email: string, password: string, name: string, company_name: string) => {
    const { user: u, token } = await authApi.signup(email, password, name, company_name) as { user: StoredUser; company: unknown; token?: string }
    if (token) setToken(token)
    setStoredUser(u)
    setUser(u)
  }

  const acceptInvite = async (inviteToken: string, name: string, password: string) => {
    const { user: u, token } = await authApi.acceptInvite(inviteToken, name, password)
    if (token) setToken(token)
    setStoredUser(u)
    setUser(u)
    return u
  }

  const rememberUser = (u: StoredUser) => {
    setStoredUser(u)
    setUser(u)
  }

  const reloadUser = React.useCallback(async () => {
    try {
      const u = await currentUser()
      setUser(u); setStoredUser(u); markSession(u.role)
    } catch {
      // Could not ask: what is shown stays; the API still decides every request.
    }
  }, [])

  /** Ends this browser's session, then opens `to` — a path on this site. */
  const logout = async (to: string = '/login') => {
    try {
      await authApi.logout()
    } catch {
      // Best-effort — proceed with local cleanup even if backend call fails
    }
    removeToken()
    setUser(null)
    if (typeof window !== 'undefined') window.location.href = to
  }

  return (
    <AuthContext.Provider value={{ user, isLoading, login, signup, acceptInvite, logout, rememberUser, reloadUser }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth(): AuthContextValue {
  const ctx = React.useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used inside AuthProvider')
  return ctx
}

/**
 * On /login and /signup: someone who already has a valid session is sent on to
 * where they were going instead of being shown the form (SYN-007). Waits for
 * the session check, and only forwards when the route gate will let them in —
 * otherwise the two would bounce off each other. When the check could not be
 * made (no connection, a server error) the stored user counts as signed in
 * (SYN-048): they are forwarded, and the page they reach says it could not load.
 */
export function useForwardSignedIn(from: string | null): void {
  const { user, isLoading } = useAuth()
  React.useEffect(() => {
    if (isLoading || !user || !hasSession()) return
    window.location.replace(postLoginPath(from))
  }, [user, isLoading, from])
}
