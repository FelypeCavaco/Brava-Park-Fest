import { useEffect, useMemo, useState } from 'react'
import { Check, X } from 'lucide-react'
import { format, parseISO, addMonths } from 'date-fns'
import { ptBR } from 'date-fns/locale'
import { supabase } from '../../lib/supabaseClient'
import { useAuth } from '../../lib/AuthContext'
import { brl, friendlyDbError } from '../../lib/format'
import { EXPENSE_CATEGORIES } from '../../types'
import { TIPOS_ENTRADA_BASE } from '../NovoLancamento'
import { Button } from '../ui/Button'
import { BuscaFesta } from './BuscaFesta'

// Os mesmos campos do "Novo lançamento" do Financeiro, para o extrato do banco:
// todas as categorias da casa (as padrão, as criadas e as já usadas), criar
// categoria nova ali mesmo, fornecedor, descrição, "já está nos custos das
// festas", "repete todo mês" (vira despesa fixa) e "é gasto de uma festa"
// (ex.: chopp que não foi lançado): vira custo daquela festa, entra no lucro
// dela e o pagamento fica só para controle, sem contar duas vezes.

export interface DadosDespesa { categoria: string; descricao: string; fornecedor: string; cobre: boolean; fixa: boolean; dia: string; daFesta: boolean; festaId: string }
export interface DadosReceita { tipo: string; descricao: string }
export const despesaVazia = (dataMov?: string): DadosDespesa => ({ categoria: '', descricao: '', fornecedor: '', cobre: false, fixa: false, daFesta: false, festaId: '', dia: dataMov ? String(Math.min(28, Number(dataMov.slice(8, 10)) || 5)) : '5' })
export const receitaVazia = (): DadosReceita => ({ tipo: TIPOS_ENTRADA_BASE[0], descricao: '' })

export function problemaDespesa(d: DadosDespesa): string | null {
  if (!d.categoria) return 'Escolha ou crie a categoria.'
  if (d.daFesta) return d.festaId ? null : 'Escolha de qual festa é esse gasto.'
  if (d.fixa) { const n = Number(d.dia); if (!Number.isInteger(n) || n < 1 || n > 28) return 'Escolha o dia do vencimento (1 a 28).' }
  return null
}
export const payloadDespesa = (d: DadosDespesa) => (d.daFesta && d.festaId
  ? { category: d.categoria, supplier: d.fornecedor.trim(), description: d.descricao.trim(), reservation_id: d.festaId }
  : {
    category: d.categoria, supplier: d.fornecedor.trim(), description: d.descricao.trim(), cobre: !d.fixa && d.cobre,
    ...(d.fixa ? { fixa: { dia: Number(d.dia) } } : {}),
  })
export const payloadReceita = (d: DadosReceita) => ({ category: d.tipo, description: d.descricao.trim() })
export const resumoDespesa = (d: DadosDespesa) => d.daFesta
  ? `Custo de festa · ${d.categoria || '(escolha a categoria)'}${d.fornecedor.trim() ? ' · ' + d.fornecedor.trim() : ''} · entra no lucro da festa`
  : `Despesa · ${d.categoria || '(escolha a categoria)'}${d.fornecedor.trim() ? ' · ' + d.fornecedor.trim() : ''}${d.fixa ? ` · vira conta fixa (todo dia ${d.dia})` : ''}${d.cobre && !d.fixa ? ' · só controle (já está nos custos das festas)' : ''}`
export const resumoReceita = (d: DadosReceita) => `Entrada · ${d.tipo}${d.descricao.trim() ? ' · ' + d.descricao.trim() : ''}`

// ---------- categorias (carrega uma vez por tela) ----------
let cache: { despesa: string[]; entrada: string[]; usadas: string[] } | null = null
const ouvintes = new Set<() => void>()
async function carregar() {
  const [fc, ex, ru] = await Promise.all([
    supabase.from('finance_categories').select('kind, name').order('name'),
    supabase.from('expenses').select('category').order('created_at', { ascending: false }).limit(2000),
    supabase.from('bank_rules').select('category').not('category', 'is', null),
  ])
  cache = {
    despesa: (fc.data ?? []).filter((c: any) => c.kind === 'despesa').map((c: any) => c.name),
    entrada: (fc.data ?? []).filter((c: any) => c.kind === 'entrada').map((c: any) => c.name),
    usadas: [...(ex.data ?? []), ...(ru.data ?? [])].map((r: any) => String(r.category ?? '').trim()).filter(Boolean),
  }
  ouvintes.forEach((f) => f())
}
const unicos = (xs: string[]) => { const out: string[] = []; for (const c of xs) if (c && !out.some((u) => u.toLowerCase() === c.toLowerCase())) out.push(c); return out }

export function useCategoriasFinanceiro() {
  const [, setV] = useState(0)
  useEffect(() => {
    const f = () => setV((n) => n + 1)
    ouvintes.add(f)
    if (!cache) carregar()
    return () => { ouvintes.delete(f) }
  }, [])
  const despesa = useMemo(() => {
    const base = EXPENSE_CATEGORIES.filter((c) => c !== 'Outros') as string[]
    const extra = unicos([...(cache?.despesa ?? []), ...(cache?.usadas ?? [])]).filter((c) => c !== 'Estorno' && c !== 'Outros' && !base.some((b) => b.toLowerCase() === c.toLowerCase()))
    return [...base, ...extra.sort((a, b) => a.localeCompare(b, 'pt-BR')), 'Outros']
  }, [cache]) // eslint-disable-line react-hooks/exhaustive-deps
  const entrada = useMemo(() => unicos([...TIPOS_ENTRADA_BASE.slice(0, -1), ...[...(cache?.entrada ?? [])].sort((a, b) => a.localeCompare(b, 'pt-BR')), 'Outras entradas']), [cache]) // eslint-disable-line react-hooks/exhaustive-deps
  async function criar(kind: 'despesa' | 'entrada', nome: string): Promise<{ nome?: string; erro?: string }> {
    const n = nome.trim().replace(/\s+/g, ' ')
    if (!n) return {}
    const existente = (kind === 'despesa' ? despesa : entrada).find((c) => c.toLowerCase() === n.toLowerCase())
    if (existente) return { nome: existente }
    const { error } = await supabase.from('finance_categories').insert({ kind, name: n })
    if (error && !/duplicate|unique/i.test(error.message)) return { erro: friendlyDbError(error.message) }
    if (cache) { cache = { ...cache, [kind]: [...cache[kind], n] }; ouvintes.forEach((f) => f()) }
    return { nome: n }
  }
  return { despesa, entrada, criar }
}

const campo = 'h-10 rounded-lg border border-line bg-surface px-3 text-sm w-full'
const rotulo = 'block text-xs text-muted mb-1'
const NOVA = '__nova__'

function SeletorCategoria({ kind, valor, onValor }: { kind: 'despesa' | 'entrada'; valor: string; onValor: (v: string) => void }) {
  const cats = useCategoriasFinanceiro()
  const lista = kind === 'despesa' ? cats.despesa : cats.entrada
  const [nova, setNova] = useState<string | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  async function criar() {
    const r = await cats.criar(kind, nova ?? '')
    if (r.erro) return setErro(r.erro)
    if (r.nome) onValor(r.nome)
    setNova(null); setErro(null)
  }
  return (
    <div>
      <label className={rotulo}>{kind === 'despesa' ? 'Categoria' : 'Tipo de entrada'}</label>
      {nova === null ? (
        <select value={valor} onChange={(e) => (e.target.value === NOVA ? setNova('') : onValor(e.target.value))} className={campo} aria-label={kind === 'despesa' ? 'Categoria' : 'Tipo de entrada'}>
          {kind === 'despesa' && <option value="">Escolha a categoria...</option>}
          {lista.map((c) => <option key={c} value={c}>{c}</option>)}
          <option value={NOVA}>+ Nova categoria…</option>
        </select>
      ) : (
        <div className="flex gap-1.5">
          <input autoFocus value={nova} maxLength={60} className={campo} placeholder={kind === 'despesa' ? 'Nome da categoria (ex.: Lanches da equipe)' : 'Nome do tipo de entrada'}
            onChange={(e) => setNova(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); criar() } if (e.key === 'Escape') setNova(null) }} />
          <Button type="button" onClick={criar} className="px-3" disabled={!nova.trim()}><Check className="w-4 h-4" /> Criar</Button>
          <button type="button" onClick={() => setNova(null)} className="text-muted hover:text-ink px-1" aria-label="Cancelar categoria nova"><X className="w-4 h-4" /></button>
        </div>
      )}
      {nova !== null && <p className="text-[11px] text-muted mt-1">A categoria fica salva para os próximos lançamentos.</p>}
      {erro && <p className="text-xs text-danger mt-1">{erro}</p>}
    </div>
  )
}

const nomeMes = (iso: string) => format(parseISO(iso), "MMMM 'de' yyyy", { locale: ptBR })

export function CamposDespesa({ d, onChange, valor, dataMov, descricaoBanco, unitId }: {
  d: DadosDespesa; onChange: (p: Partial<DadosDespesa>) => void; valor: number; dataMov: string; descricaoBanco: string; unitId?: string
}) {
  const { can } = useAuth()
  const podeFixa = can('action:financeiro.despesas_fixas')
  const podeFesta = !!unitId && can('peca:custos_festa')
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
        <SeletorCategoria kind="despesa" valor={d.categoria} onValor={(categoria) => onChange({ categoria })} />
        <div>
          <label className={rotulo}>Fornecedor (opcional)</label>
          <input value={d.fornecedor} onChange={(e) => onChange({ fornecedor: e.target.value })} className={campo} />
        </div>
      </div>
      <div>
        <label className={rotulo}>Descrição (opcional)</label>
        <input value={d.descricao} onChange={(e) => onChange({ descricao: e.target.value })} placeholder={descricaoBanco ? `Se vazio: ${descricaoBanco.slice(0, 60)}` : 'Ex.: Conta de luz'} className={campo} />
      </div>
      {podeFesta && (
        <div className="rounded-lg border border-line bg-surface px-3 py-2.5">
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input type="checkbox" checked={d.daFesta} onChange={(e) => onChange({ daFesta: e.target.checked, ...(e.target.checked ? {} : { festaId: '' }) })} className="mt-0.5" />
            <span>
              É gasto de uma festa
              <span className="block text-xs text-muted">Ex.: um chopp que não foi lançado na festa. Vira custo dela e entra no lucro daquela festa.</span>
            </span>
          </label>
          {d.daFesta && (
            <div className="mt-3 space-y-2">
              <BuscaFesta unitId={unitId!} dataRef={dataMov} valor={d.festaId} onValor={(festaId) => onChange({ festaId })} modo="custo" />
              <p className="text-xs text-purple-dark bg-purple-light/60 rounded-lg px-3 py-2">
                Os <b>{brl(valor)}</b> entram nos custos dessa festa. O pagamento fica registrado no Financeiro só para controle, para o gasto não contar duas vezes.
              </p>
            </div>
          )}
        </div>
      )}
      {podeFixa && !d.daFesta && (
        <div className="rounded-lg border border-line bg-surface px-3 py-2.5">
          <label className="flex items-start gap-2 text-sm cursor-pointer">
            <input type="checkbox" checked={d.fixa} onChange={(e) => onChange({ fixa: e.target.checked })} className="mt-0.5" />
            <span>
              Repete todo mês (virar despesa fixa)
              <span className="block text-xs text-muted">O sistema lança essa conta sozinho todo mês (ex.: aluguel, internet, luz).</span>
            </span>
          </label>
          {d.fixa && (
            <div className="mt-3 space-y-2">
              <div className="flex items-center gap-2">
                <label className="text-xs text-muted" htmlFor="fixa-dia">Vence todo dia</label>
                <input id="fixa-dia" type="number" min={1} max={28} value={d.dia} onChange={(e) => onChange({ dia: e.target.value })} className={`${campo} !w-20`} />
              </div>
              <p className="text-xs text-purple-dark bg-purple-light/60 rounded-lg px-3 py-2">
                Este pagamento fica como o de <b>{nomeMes(dataMov)}</b>. A partir de <b>{nomeMes(format(addMonths(parseISO(dataMov), 1), 'yyyy-MM-dd'))}</b>, o sistema lança a conta de <b>{brl(valor)}</b> sozinho, todo dia {d.dia || '?'}.
                Quando ela aparecer no próximo extrato, ele dá baixa nessa conta e acerta o valor se tiver mudado. Não lança duas vezes.
              </p>
            </div>
          )}
        </div>
      )}
      {!d.fixa && !d.daFesta && (
        <label className="flex items-start gap-2 text-sm bg-paper rounded-lg px-3 py-2.5 cursor-pointer">
          <input type="checkbox" checked={d.cobre} onChange={(e) => onChange({ cobre: e.target.checked })} className="mt-0.5" />
          <span>
            Só registrar o pagamento: o valor já está nos custos das festas
            <span className="block text-xs text-muted">Fica na lista para controle, mas não entra nos totais, senão o gasto conta duas vezes.</span>
          </span>
        </label>
      )}
    </div>
  )
}

export function CamposReceita({ d, onChange, descricaoBanco }: { d: DadosReceita; onChange: (p: Partial<DadosReceita>) => void; descricaoBanco: string }) {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
      <SeletorCategoria kind="entrada" valor={d.tipo} onValor={(tipo) => onChange({ tipo })} />
      <div>
        <label className={rotulo}>Descrição (opcional)</label>
        <input value={d.descricao} onChange={(e) => onChange({ descricao: e.target.value })} placeholder={descricaoBanco ? `Se vazio: ${descricaoBanco.slice(0, 50)}` : ''} className={campo} />
      </div>
    </div>
  )
}
