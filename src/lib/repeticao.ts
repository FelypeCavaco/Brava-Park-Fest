// Período das despesas fixas (migração 125): toda semana, a cada 15 dias,
// todo mês, a cada 2, 3 ou 6 meses e todo ano. Mesmas regras do banco
// (recurring_dates_in_month): sem a 125, tudo é "todo mês", como antes.

export type Periodo = 'semanal' | 'quinzenal' | 'mensal' | 'bimestral' | 'trimestral' | 'semestral' | 'anual'

export const PERIODOS: { id: Periodo; label: string }[] = [
  { id: 'semanal', label: 'Toda semana' },
  { id: 'quinzenal', label: 'A cada 15 dias' },
  { id: 'mensal', label: 'Todo mês' },
  { id: 'bimestral', label: 'A cada 2 meses' },
  { id: 'trimestral', label: 'A cada 3 meses' },
  { id: 'semestral', label: 'A cada 6 meses' },
  { id: 'anual', label: 'Todo ano' },
]

export interface Repeticao {
  periodo?: string | null
  day_of_month: number
  start_date?: string | null
  first_charge_month?: string | null
  created_at?: string | null
}

const MESES_DO_PERIODO: Record<string, number> = { mensal: 1, bimestral: 2, trimestral: 3, semestral: 6, anual: 12 }
const DIAS_DO_PERIODO: Record<string, number> = { semanal: 7, quinzenal: 15 }
const SEMANA = ['domingo', 'segunda-feira', 'terça-feira', 'quarta-feira', 'quinta-feira', 'sexta-feira', 'sábado']
const MES_CURTO = ['jan', 'fev', 'mar', 'abr', 'mai', 'jun', 'jul', 'ago', 'set', 'out', 'nov', 'dez']
const MES_LONGO = ['janeiro', 'fevereiro', 'março', 'abril', 'maio', 'junho', 'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro']

export const periodoDe = (r: Repeticao): Periodo => (PERIODOS.some((p) => p.id === r.periodo) ? (r.periodo as Periodo) : 'mensal')
export const contaPorDias = (p: string | null | undefined) => p === 'semanal' || p === 'quinzenal'

const pad = (n: number) => String(n).padStart(2, '0')
const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const data = (s: string) => new Date(`${s.slice(0, 10)}T12:00:00`)
const diasNoMes = (ano: number, mes0: number) => new Date(ano, mes0 + 1, 0).getDate()

// Vencimentos de uma despesa fixa num mês (ym = 'aaaa-mm').
export function datasNoMes(r: Repeticao, ym: string): string[] {
  const p = periodoDe(r)
  const [ano, mes] = ym.split('-').map(Number)
  const inicioMes = new Date(ano, mes - 1, 1, 12)
  const fimMes = new Date(ano, mes, 1, 12)
  if (r.first_charge_month && ym < r.first_charge_month.slice(0, 7)) return []
  if (contaPorDias(p)) {
    if (!r.start_date) return []
    const passo = DIAS_DO_PERIODO[p]
    const ini = data(r.start_date)
    if (ini >= fimMes) return []
    const pulos = Math.max(0, Math.ceil(Math.round((inicioMes.getTime() - ini.getTime()) / 86400000) / passo))
    const out: string[] = []
    for (let d = new Date(ini.getTime() + pulos * passo * 86400000); d < fimMes; d = new Date(d.getTime() + passo * 86400000)) {
      if (d >= inicioMes) out.push(iso(d))
    }
    return out
  }
  const base = (r.start_date ?? r.first_charge_month ?? r.created_at ?? `${ym}-01`).slice(0, 7)
  if (ym < base) return []
  const [ba, bm] = base.split('-').map(Number)
  if (((ano * 12 + mes) - (ba * 12 + bm)) % MESES_DO_PERIODO[p] !== 0) return []
  return [`${ym}-${pad(Math.min(Math.max(1, r.day_of_month || 1), diasNoMes(ano, mes - 1)))}`]
}

// Quanto a despesa pesa por mês, em média (para planejamento).
export function valorPorMes(r: Repeticao, valor: number): number {
  const p = periodoDe(r)
  if (p === 'semanal') return (valor * 52) / 12
  if (p === 'quinzenal') return (valor * 365) / 15 / 12
  return valor / MESES_DO_PERIODO[p]
}

// "Todo dia 5", "Toda sexta-feira", "A cada 3 meses, dia 20 (jan, abr, jul, out)"...
export function rotuloRepeticao(r: Repeticao): string {
  const p = periodoDe(r)
  if (p === 'semanal') return r.start_date ? `Toda ${SEMANA[data(r.start_date).getDay()]}`.replace('Toda sábado', 'Todo sábado').replace('Toda domingo', 'Todo domingo') : 'Toda semana'
  if (p === 'quinzenal') return r.start_date ? `A cada 15 dias, desde ${data(r.start_date).toLocaleDateString('pt-BR')}` : 'A cada 15 dias'
  if (p === 'mensal') return `Todo dia ${r.day_of_month}`
  const base = (r.start_date ?? r.first_charge_month ?? r.created_at ?? '').slice(0, 7)
  const m0 = base ? Number(base.slice(5, 7)) - 1 : null
  if (p === 'anual') return m0 != null ? `Todo ano, ${r.day_of_month} de ${MES_LONGO[m0]}` : `Todo ano, dia ${r.day_of_month}`
  const k = MESES_DO_PERIODO[p]
  const meses = m0 != null ? Array.from({ length: 12 / k }, (_, i) => MES_CURTO[(m0 + i * k) % 12]).join(', ') : ''
  return `A cada ${k} meses, dia ${r.day_of_month}${meses ? ` (${meses})` : ''}`
}
