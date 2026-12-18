import { useEffect, useMemo, useState } from 'react'
import { Search, X } from 'lucide-react'
import { format, parseISO, subDays } from 'date-fns'
import { supabase } from '../../lib/supabaseClient'
import { brl } from '../../lib/format'

// Escolher a festa do pagamento pesquisando por cliente, aniversariante ou data.
// Mostra quanto falta pagar em cada festa, para achar a certa mais rápido.
// No modo "custo" (saída de dinheiro que é gasto de uma festa) não mostra o
// quanto falta: ali só importa achar a festa certa.

export interface FestaOpcao { id: string; data: string; label: string; falta: number; busca: string }

const norm = (s: string) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase()
const cache = new Map<string, Promise<FestaOpcao[]>>()

function carregar(unitId: string, desde: string): Promise<FestaOpcao[]> {
  const chave = unitId + desde
  if (!cache.has(chave)) {
    cache.set(chave, Promise.resolve(supabase.from('reservations')
      .select('id, event_date, child_name, final_value, client:clients(name), payments(amount), reservation_extra_items(quantity, price_snapshot), reservation_consumption(quantity, unit_price)')
      .eq('unit_id', unitId).neq('status', 'cancelada').gte('event_date', desde).order('event_date').limit(800))
      .then(({ data }) => ((data ?? []) as any[]).map((r) => {
        const total = Number(r.final_value ?? 0)
          + (r.reservation_extra_items ?? []).reduce((s: number, x: any) => s + Number(x.quantity) * Number(x.price_snapshot), 0)
          + (r.reservation_consumption ?? []).reduce((s: number, x: any) => s + Number(x.quantity) * Number(x.unit_price), 0)
        const pago = (r.payments ?? []).reduce((s: number, p: any) => s + Number(p.amount), 0)
        const cliente = r.client?.name ?? '—'
        const data = format(parseISO(r.event_date), 'dd/MM/yyyy')
        return {
          id: r.id, data: r.event_date, falta: Math.max(0, Math.round((total - pago) * 100) / 100),
          label: `${data}${r.child_name ? ' · ' + r.child_name : ''} (${cliente})`,
          busca: norm(`${data} ${format(parseISO(r.event_date), 'dd/MM')} ${r.child_name ?? ''} ${cliente}`),
        }
      })))
  }
  return cache.get(chave)!
}

export function BuscaFesta({ unitId, dataRef, valor, onValor, valorMovimento, modo = 'pagamento' }: {
  unitId: string; dataRef: string; valor: string; onValor: (id: string) => void; valorMovimento?: number; modo?: 'pagamento' | 'custo'
}) {
  const custo = modo === 'custo'
  const [festas, setFestas] = useState<FestaOpcao[] | null>(null)
  const [texto, setTexto] = useState('')
  const desde = format(subDays(parseISO(dataRef), 150), 'yyyy-MM-dd')
  useEffect(() => { carregar(unitId, desde).then(setFestas) }, [unitId, desde])

  const escolhida = festas?.find((f) => f.id === valor)
  const achadas = useMemo(() => {
    if (!festas) return []
    const t = norm(texto.trim())
    const lista = t ? festas.filter((f) => t.split(/\s+/).every((p) => f.busca.includes(p))) : festas
    // sem busca: primeiro as que têm exatamente esse valor em aberto, depois as mais perto da data do movimento
    const ref = parseISO(dataRef).getTime()
    return [...lista].sort((a, b) => {
      if (!t && valorMovimento && !custo) {
        const ba = Math.abs(a.falta - valorMovimento) < 0.01 ? 0 : 1, bb = Math.abs(b.falta - valorMovimento) < 0.01 ? 0 : 1
        if (ba !== bb) return ba - bb
      }
      return Math.abs(parseISO(a.data).getTime() - ref) - Math.abs(parseISO(b.data).getTime() - ref)
    }).slice(0, 8)
  }, [festas, texto, dataRef, valorMovimento, custo])

  if (escolhida) {
    return (
      <div className="flex items-center gap-2 rounded-lg border border-purple bg-purple-light/50 px-3 py-2 text-sm">
        <span className="flex-1 min-w-0"><b>{escolhida.label}</b> {custo ? null : escolhida.falta > 0
          ? <span className="text-xs text-muted">· falta {brl(escolhida.falta)}</span>
          : <span className="text-xs text-amber font-semibold">· já está quitada: confira se não é um pagamento repetido</span>}</span>
        <button type="button" onClick={() => onValor('')} className="text-xs font-medium text-purple inline-flex items-center gap-1"><X className="w-3.5 h-3.5" />Trocar</button>
      </div>
    )
  }

  return (
    <div className="space-y-1.5">
      <div className="relative">
        <Search className="w-4 h-4 text-muted absolute left-3 top-1/2 -translate-y-1/2" />
        <input value={texto} onChange={(e) => setTexto(e.target.value)} placeholder="Procure a festa: cliente, aniversariante ou data (ex.: 15/11)"
          aria-label="Procurar festa" className="h-10 rounded-lg border border-line bg-surface pl-9 pr-3 text-sm w-full" />
      </div>
      {!festas ? <p className="text-xs text-muted">Carregando festas...</p> : achadas.length === 0 ? (
        <p className="text-xs text-muted">Nenhuma festa encontrada. Confira o nome ou a data.</p>
      ) : (
        <ul className="rounded-lg border border-line bg-surface divide-y divide-line max-h-64 overflow-y-auto">
          {achadas.map((f) => (
            <li key={f.id}>
              <button type="button" onClick={() => onValor(f.id)} className="w-full text-left px-3 py-2 text-sm hover:bg-paper flex flex-wrap items-baseline justify-between gap-x-3">
                <span className="min-w-0">{f.label}</span>
                {!custo && <span className={`text-xs ${valorMovimento && Math.abs(f.falta - valorMovimento) < 0.01 ? 'text-teal font-semibold' : 'text-muted'}`}>
                  {f.falta > 0 ? `falta ${brl(f.falta)}` : 'quitada'}{valorMovimento && Math.abs(f.falta - valorMovimento) < 0.01 ? ' · valor bate' : ''}
                </span>}
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
