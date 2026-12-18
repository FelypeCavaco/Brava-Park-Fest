import type { Role } from '../types'
import { PECA_DA_ROTA } from './pecas'
import { PAGE_PERMISSION_BY_PATH } from './permissionRegistry'

// Acesso por rota é decidido pela tabela role_permission_items (editável em
// Usuários e permissões, por perfil), com ajuste individual por cima via
// user_permission_overrides — ambos já resolvidos no `can()` do AuthContext.
// Perfil com acesso total (isAdmin) sempre passa. /usuarios e /configuracoes são
// exceções fixas: só quem tem esse perfil administrador.
export function canAccessRoute(role: Role | null, can: (key: string) => boolean, pathname: string): boolean {
  // Função desligada para a empresa vale até para o administrador dela
  // (o `can` já devolve false nesse caso).
  // Peça que a casa não usa (Montar a casa): a tela some para todos.
  const peca = PECA_DA_ROTA[pathname]
  if (peca && !can(`peca:${peca}`)) return false
  if (role?.isAdmin) {
    const regra = PAGE_PERMISSION_BY_PATH.find((r) => r.test(pathname))
    return regra ? can(regra.key) : true
  }
  if (!role) return true // perfil ainda não criado (fluxo inicial) — não restringe, pra dar pra criar o próprio perfil
  if (pathname === '/usuarios' || pathname === '/configuracoes' || pathname === '/exportar-dados') return false
  const rule = PAGE_PERMISSION_BY_PATH.find((r) => r.test(pathname))
  if (!rule) return true
  return can(rule.key)
}
