import { createContext, useContext, useEffect, useState, ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { supabase } from './supabaseClient'
import type { Role } from '../types'
import { useCompany } from './CompanyContext'
import { chaveDesligada } from './modules'

interface Profile {
  role: Role | null
  name: string
  active: boolean
  mustChangePassword?: boolean
}

interface AuthContextValue {
  session: Session | null
  loading: boolean
  profile: Profile | null
  profileLoading: boolean
  permissions: Record<string, boolean>
  permissionsLoading: boolean
  can: (key: string) => boolean
}

const AuthContext = createContext<AuthContextValue>({
  session: null,
  loading: true,
  profile: null,
  profileLoading: true,
  permissions: {},
  permissionsLoading: true,
  can: () => true,
})

export function AuthProvider({ children }: { children: ReactNode }) {
  const { brand, isPlatformAdmin } = useCompany()
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  const [profile, setProfile] = useState<Profile | null>(null)
  const [profileLoading, setProfileLoading] = useState(true)
  const [permissions, setPermissions] = useState<Record<string, boolean>>({})
  const [permissionsLoading, setPermissionsLoading] = useState(true)

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => {
      setSession(data.session)
      setLoading(false)
    })

    const { data: listener } = supabase.auth.onAuthStateChange((_event, newSession) => {
      setSession(newSession)
    })

    return () => listener.subscription.unsubscribe()
  }, [])

  // O perfil (cargo) fica em user_profiles, separado da sessão do Supabase Auth —
  // é ele que decide o que cada pessoa pode ver no sistema. Perfis são
  // cadastrados/editados livremente pelo dono, por isso vem via join em `roles`.
  useEffect(() => {
    const userId = session?.user?.id
    if (!userId) {
      setProfile(null)
      setProfileLoading(false)
      return
    }
    setProfileLoading(true)
    const buscar = (campos: string) => supabase.from('user_profiles').select(campos).eq('id', userId).maybeSingle()
    // must_change_password só existe depois da migração 077: sem ela, busca sem.
    buscar('name, active, must_change_password, role:roles(id, name, is_admin)')
      .then((r) => (r.error ? buscar('name, active, role:roles(id, name, is_admin)') : r))
      .then(({ data: linha }) => {
        const data = linha as any
        const roleRow = data?.role as any
        setProfile(
          data
            ? {
                name: data.name,
                active: data.active,
                mustChangePassword: data.must_change_password === true,
                role: roleRow ? { id: roleRow.id, name: roleRow.name, isAdmin: roleRow.is_admin } : null,
              }
            : null,
        )
        setProfileLoading(false)
      })
  }, [session?.user?.id])

  // Permissões efetivas = o básico do perfil (role_permission_items), com
  // qualquer ajuste individual da pessoa por cima (o ajuste sempre vence).
  // Perfil com is_admin não passa por aqui (sempre tem acesso total via `can`).
  useEffect(() => {
    const role = profile?.role
    const userId = session?.user?.id
    if (!role || role.isAdmin || !userId) {
      setPermissions({})
      setPermissionsLoading(false)
      return
    }
    setPermissionsLoading(true)
    Promise.all([
      supabase.from('role_permission_items').select('permission_key, allowed').eq('role_id', role.id),
      supabase.from('user_permission_overrides').select('permission_key, allowed').eq('user_id', userId),
    ]).then(([roleResult, overridesResult]) => {
      const map: Record<string, boolean> = {}
      for (const row of roleResult.data ?? []) map[row.permission_key] = row.allowed
      for (const row of overridesResult.data ?? []) map[row.permission_key] = row.allowed
      setPermissions(map)
      setPermissionsLoading(false)
    })
  }, [profile?.role?.id, session?.user?.id])

  // Administrador geral não tem cadastro em empresa nenhuma: dentro de uma
  // casa de festas ele age como administrador dela.
  const perfilEfetivo: Profile | null = profile ?? (isPlatformAdmin
    ? { name: 'Administrador geral', active: true, role: { id: '', name: 'Administrador geral', isAdmin: true } }
    : null)

  function can(key: string) {
    // Configurações da empresa e das unidades: no banco dos clientes, só o
    // administrador geral.
    if (key === 'setup:empresa') return !brand.platformManaged || isPlatformAdmin
    // Peça da casa (Plataforma → Montar a casa): can('peca:cardapio') etc.
    if (key.startsWith('peca:')) return !brand.disabledModules.includes(key.slice(5))
    // Função desligada para a empresa (painel da plataforma): ninguém dela vê.
    if (chaveDesligada(key, brand.disabledModules)) return false
    if (perfilEfetivo?.role?.isAdmin) return true
    // Sem regra cadastrada para o perfil = bloqueado (igual ao banco). Quando
    // uma página nova entra no sistema, o administrador marca no perfil para liberar.
    if (!(key in permissions)) return false
    return permissions[key]
  }

  return (
    <AuthContext.Provider value={{ session, loading, profile: perfilEfetivo, profileLoading, permissions, permissionsLoading, can }}>
      {children}
    </AuthContext.Provider>
  )
}

export function useAuth() {
  return useContext(AuthContext)
}

// Nome de quem está logado, pra gravar como autor nos históricos (antes
// vários lugares gravavam o texto fixo "Você", que aparecia igual pra todo
// mundo).
export function useCurrentUserName() {
  const { profile, session } = useContext(AuthContext)
  return profile?.name ?? session?.user?.email ?? 'Equipe'
}
