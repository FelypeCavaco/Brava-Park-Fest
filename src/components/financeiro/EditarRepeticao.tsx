import { FormEvent, useState } from 'react'
import { X } from 'lucide-react'
import { Button } from '../ui/Button'
import { supabase } from '../../lib/supabaseClient'
import { friendlyDbError, parseDecimal, todayIso } from '../../lib/format'
import { PERIODOS, contaPorDias, periodoDe, rotuloRepeticao, type Periodo } from '../../lib/repeticao'
import { currentMonthValue } from '../../lib/monthUtils'
import type { RecurringExpense } from '../../types'

// Mudar o período, o vencimento ou o valor de uma despesa fixa (migração 125).
// As contas já lançadas não mudam; as próximas seguem o novo jeito.
export function EditarRepeticao({ rec, onClose, onSaved }: { rec: RecurringExpense; onClose: () => void; onSaved: () => void }) {
  const [periodo, setPeriodo] = useState<Periodo>(periodoDe(rec))
  const [dia, setDia] = useState(String(rec.day_of_month))
  const [primeiro, setPrimeiro] = useState(rec.start_date ?? todayIso())
  const [valor, setValor] = useState(rec.amount.toFixed(2).replace('.', ','))
  const [busy, setBusy] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const campo = 'w-full border border-line rounded-lg px-3 py-2 text-sm'
  const rotulo = 'block text-xs text-muted mb-1'

  const previa = periodo === 'mensal'
    ? rotuloRepeticao({ periodo, day_of_month: Math.min(28, Math.max(1, Number(dia) || 1)) })
    : rotuloRepeticao({ periodo, day_of_month: Number(primeiro.slice(8, 10)) || 1, start_date: primeiro || null })

  async function salvar(e: FormEvent) {
    e.preventDefault()
    setErro(null)
    const v = parseDecimal(valor) ?? 0
    if (!(v > 0)) return setErro('Informe o valor de cada conta.')
    if (periodo !== 'mensal' && !/^\d{4}-\d{2}-\d{2}$/.test(primeiro)) return setErro('Escolha a data do primeiro vencimento.')
    setBusy(true)
    const dados = periodo === 'mensal'
      ? { periodo, start_date: null, day_of_month: Math.min(28, Math.max(1, Number(dia) || 1)), amount: v }
      : {
          periodo, start_date: primeiro, day_of_month: Number(primeiro.slice(8, 10)), amount: v,
          first_charge_month: contaPorDias(periodo) || primeiro.slice(0, 7) <= currentMonthValue() ? null : `${primeiro.slice(0, 7)}-01`,
        }
    const { error } = await supabase.from('recurring_expenses').update(dados).eq('id', rec.id)
    if (error) {
      setBusy(false)
      return setErro(/periodo|start_date/.test(error.message) ? 'Falta rodar a migração 125 no banco.' : friendlyDbError(error.message))
    }
    await supabase.rpc('ensure_recurring_expenses_current_month')
    setBusy(false)
    onSaved()
    onClose()
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-ink/40" onClick={onClose} />
      <form onSubmit={salvar} className="relative w-full max-w-md bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto overscroll-contain space-y-3">
        <button type="button" onClick={onClose} className="absolute right-3 top-3 text-muted hover:text-ink" aria-label="Fechar"><X className="w-5 h-5" /></button>
        <div>
          <h2 className="text-lg font-display font-semibold">Editar despesa fixa</h2>
          <p className="text-sm text-muted">{rec.description}</p>
        </div>
        <div>
          <label className={rotulo} htmlFor="rep-periodo">Repete</label>
          <select id="rep-periodo" value={periodo} onChange={(e) => setPeriodo(e.target.value as Periodo)} className={campo}>
            {PERIODOS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
          </select>
        </div>
        {periodo === 'mensal' ? (
          <div>
            <label className={rotulo} htmlFor="rep-dia">Vence todo dia</label>
            <input id="rep-dia" type="number" min={1} max={28} value={dia} onChange={(e) => setDia(e.target.value)} className={campo} />
          </div>
        ) : (
          <div>
            <label className={rotulo} htmlFor="rep-primeiro">Primeiro vencimento</label>
            <input id="rep-primeiro" type="date" value={primeiro} onChange={(e) => setPrimeiro(e.target.value)} className={campo} />
          </div>
        )}
        <div>
          <label className={rotulo} htmlFor="rep-valor">Valor de cada conta (R$)</label>
          <input id="rep-valor" inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} className={campo} />
        </div>
        <p className="text-sm bg-paper rounded-lg px-3 py-2"><b>{previa}.</b> As contas já lançadas não mudam; as próximas seguem este período.</p>
        {erro && <p className="text-sm text-danger">{erro}</p>}
        <div className="flex gap-2">
          <Button type="button" variant="secondary" className="flex-1 justify-center" onClick={onClose}>Cancelar</Button>
          <Button type="submit" className="flex-1 justify-center" disabled={busy}>{busy ? 'Salvando...' : 'Salvar'}</Button>
        </div>
      </form>
    </div>
  )
}
