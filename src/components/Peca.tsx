import type { ReactNode } from 'react'
import { usePeca } from '../lib/useModulo'

// Mostra o conteúdo só se a casa usa esta peça (Plataforma → Montar a casa).
export function Peca({ id, children }: { id: string; children: ReactNode }) {
  return usePeca(id) ? <>{children}</> : null
}
