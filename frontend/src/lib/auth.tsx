import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './supabase'

export type Action = 'view' | 'create' | 'edit' | 'delete' | 'approve' | 'export' | 'view_sensitive'

export interface Profile {
  id: string
  code: string | null
  full_name: string | null
  email: string | null
  role_id: string
  department_id: string | null
  active: boolean
}

interface AuthState {
  session: Session | null
  profile: Profile | null
  loading: boolean
  can: (module: string, action?: Action) => boolean
  signIn: (email: string, password: string) => Promise<void>
  signOut: () => Promise<void>
  refreshPerms: () => Promise<void>
}

const Ctx = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [perms, setPerms] = useState<Set<string>>(new Set())
  const [loading, setLoading] = useState(true)

  const loadUser = useCallback(async (s: Session | null) => {
    // Chế độ xem thử khung giao diện không cần backend (chỉ bật khi VITE_MOCK=1)
    if (import.meta.env.DEV && import.meta.env.VITE_MOCK) {
      setSession({ user: { id: 'mock', user_metadata: {} } } as unknown as Session)
      setProfile({ id: 'mock', code: null, full_name: 'Khảo Yến', email: 'demo@alda.vn', role_id: 'admin', department_id: null, active: true })
      setPerms(new Set()); setLoading(false); return
    }
    setSession(s)
    if (!s) { setProfile(null); setPerms(new Set()); setLoading(false); return }
    const [{ data: prof }, { data: rows }] = await Promise.all([
      supabase.from('profiles').select('*').eq('id', s.user.id).single(),
      supabase.rpc('my_permissions'),
    ])
    setProfile(prof as Profile | null)
    const set = new Set<string>()
    for (const r of (rows ?? []) as { module: string; action: string }[]) set.add(`${r.module}:${r.action}`)
    setPerms(set)
    setLoading(false)
  }, [])

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => loadUser(data.session))
    const { data: sub } = supabase.auth.onAuthStateChange((_e, s) => { loadUser(s) })
    return () => sub.subscription.unsubscribe()
  }, [loadUser])

  const value = useMemo<AuthState>(() => ({
    session, profile, loading,
    can: (module, action = 'view') => !!profile?.active && (profile.role_id === 'admin' || perms.has(`${module}:${action}`)),
    signIn: async (email, password) => {
      const { error } = await supabase.auth.signInWithPassword({ email, password })
      if (error) throw new Error(error.message.includes('Invalid') ? 'Sai email hoặc mật khẩu.' : error.message)
    },
    signOut: async () => { await supabase.auth.signOut() },
    refreshPerms: async () => { await loadUser(session) },
  }), [session, profile, perms, loading, loadUser])

  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useAuth(): AuthState {
  const v = useContext(Ctx)
  if (!v) throw new Error('useAuth must be inside AuthProvider')
  return v
}
