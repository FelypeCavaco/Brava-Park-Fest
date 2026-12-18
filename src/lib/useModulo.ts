import { useCompany } from './CompanyContext'
import { moduloLigado } from './modules'

// A função faz parte do plano da casa? (Festou: liga/desliga por plano.
// Na Brava nada é desligado, então é sempre true.)
// A casa usa esta peça? (Plataforma → Montar a casa; tudo ligado por padrão.)
export function usePeca(id: string): boolean {
  const { brand } = useCompany()
  return !brand.disabledModules.includes(id)
}

export function useModulo(id: string): boolean {
  const { brand } = useCompany()
  return moduloLigado(id, brand.disabledModules)
}
