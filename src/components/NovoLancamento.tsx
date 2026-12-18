import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { format, parseISO, addDays } from 'date-fns'
import { Plus, Check, X } from 'lucide-react'
import { Card } from './ui/Card'
import { Button } from './ui/Button'
import { supabase } from '../lib/supabaseClient'
import { useAuth } from '../lib/AuthContext'
import { UNITS } from '../lib/UnitContext'
import { EXPENSE_CATEGORIES, PAYMENT_METHODS, PAYMENT_METHOD_LABEL, type PaymentMethod } from '../types'
import { parseDecimal, friendlyDbError, todayIso } from '../lib/format'
import { addMonthsToValue, currentMonthValue, monthBounds } from '../lib/monthUtils'
import { PERIODOS, contaPorDias, rotuloRepeticao, type Periodo } from '../lib/repeticao'

// Novo lançamento do Financeiro: uma tela só para conta a pagar, conta já
// paga e entrada de dinheiro (pagamento de festa ou outra entrada). Dá para
// criar categoria nova ali mesmo, sem perder o que já foi preenchido
// (categorias ficam em finance_categories — migração 087).

type Tipo = 'pagar' | 'paga' | 'entrada'
type Origem = 'festa' | 'outra'
const NOVA = '__nova__'

export const TIPOS_ENTRADA_BASE = ['Aluguel do espaço', 'Venda avulsa', 'Reembolso', 'Rendimento da conta', 'Outras entradas']

interface FestaOpcao { id: string; label: string; falta: number; data: string }
interface Parecido { id: string; reservationId: string; cliente: string; data: string; descricao: string; valor: number; tipo?: 'custo' | 'conta' }
// Entrada parecida já lançada (até 5 dias antes ou depois, valor parecido).
interface EntradaParecida { id: string; onde: string; reservationId: string | null; quem: string; data: string; valor: number; forma: string }

const JANELA_DIAS = 5
// Valor parecido: diferença de até R$ 1 ou 1% (o que for maior).
function valorParecido(a: number, b: number) {
  return Math.abs(a - b) <= Math.max(1, Math.abs(b) * 0.01)
}
function maisDias(iso: string, n: number) {
  const [y, m, d] = iso.split('-').map(Number)
  const x = new Date(y, m - 1, d + n)
  return `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`
}

function brl(v: number) {
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })
}
function dataBr(iso: string) {
  return iso ? format(parseISO(iso), 'dd/MM/yyyy') : ''
}
const nomeMes = (m: string) => {
  const t = parseISO(`${m}-01`).toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })
  return t.charAt(0).toUpperCase() + t.slice(1)
}

export function NovoLancamento({ unitDbIds, defaultUnit, categoriasUsadas, onSaved }: {
  unitDbIds: Record<string, { unitId: string }>
  defaultUnit: string
  categoriasUsadas: string[]
  onSaved: () => Promise<void> | void
}) {
  const { can } = useAuth()
  const podeConta = can('action:financeiro.registrar_despesa')
  const podeFixa = can('action:financeiro.despesas_fixas')
  const podeFesta = can('action:festa.pagamentos')
  const tiposPermitidos: Tipo[] = [...(podeConta ? (['pagar', 'paga'] as Tipo[]) : []), ...(podeConta || podeFesta ? (['entrada'] as Tipo[]) : [])]

  const [tipo, setTipo] = useState<Tipo>(tiposPermitidos[0] ?? 'pagar')
  const [unit, setUnit] = useState(defaultUnit)
  const [valor, setValor] = useState('')
  const [categoria, setCategoria] = useState<string>(EXPENSE_CATEGORIES[0])
  const [tipoEntrada, setTipoEntrada] = useState(TIPOS_ENTRADA_BASE[0])
  const [novaCat, setNovaCat] = useState<string | null>(null)
  const [descricao, setDescricao] = useState('')
  const [fornecedor, setFornecedor] = useState('')
  const [vencimento, setVencimento] = useState(todayIso)
  const [pagoEm, setPagoEm] = useState(todayIso)
  const [forma, setForma] = useState<PaymentMethod>('pix')
  const [repete, setRepete] = useState(false)
  const [dia, setDia] = useState('5')
  const [comecar, setComecar] = useState<'este_mes' | 'proximo_mes'>('este_mes')
  // período da despesa fixa (migração 125) e o primeiro vencimento, quando não é todo mês
  const [periodo, setPeriodo] = useState<Periodo>('mensal')
  const [primeiro, setPrimeiro] = useState(todayIso())
  const [cobre, setCobre] = useState(false)
  const [origem, setOrigem] = useState<Origem>(podeFesta ? 'festa' : 'outra')
  const [festaId, setFestaId] = useState('')
  const [festaBusca, setFestaBusca] = useState('')
  const [festas, setFestas] = useState<FestaOpcao[]>([])
  const [customDespesa, setCustomDespesa] = useState<string[]>([])
  const [customEntrada, setCustomEntrada] = useState<string[]>([])
  const [aviso, setAviso] = useState<Parecido[] | null>(null)
  const [avisoEntrada, setAvisoEntrada] = useState<EntradaParecida[] | null>(null)
  const [erro, setErro] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const [salvando, setSalvando] = useState(false)

  useEffect(() => setUnit(defaultUnit), [defaultUnit])

  // Categorias criadas pela casa.
  useEffect(() => {
    supabase.from('finance_categories').select('kind, name').order('name').then(({ data }) => {
      setCustomDespesa((data ?? []).filter((c) => c.kind === 'despesa').map((c) => c.name))
      setCustomEntrada((data ?? []).filter((c) => c.kind === 'entrada').map((c) => c.name))
    })
  }, [])

  // Festas da unidade (últimos 6 meses e próximas), com o que ainda falta pagar.
  useEffect(() => {
    const unitId = unitDbIds[unit]?.unitId
    if (!unitId || tipo !== 'entrada' || origem !== 'festa') return
    const desde = format(addDays(new Date(), -180), 'yyyy-MM-dd')
    supabase
      .from('reservations')
      .select('id, event_date, child_name, final_value, client:clients(name), payments(amount)')
      .eq('unit_id', unitId)
      .neq('status', 'cancelada')
      .gte('event_date', desde)
      .order('event_date')
      .then(({ data }) => {
        const lista = ((data ?? []) as any[]).map((r) => {
          const pago = (r.payments ?? []).reduce((s: number, p: any) => s + Number(p.amount), 0)
          const falta = Math.max(0, Number(r.final_value ?? 0) - pago)
          const quem = r.client?.name ?? 'Cliente'
          return { id: r.id, data: r.event_date, falta, label: `${quem}${r.child_name ? ` (${r.child_name})` : ''} — festa em ${dataBr(r.event_date)}` }
        })
        // Primeiro as que ainda têm saldo a receber.
        lista.sort((a, b) => (a.falta > 0 ? 0 : 1) - (b.falta > 0 ? 0 : 1) || a.data.localeCompare(b.data))
        setFestas(lista)
      })
  }, [unit, tipo, origem, unitDbIds])

  const listaDespesa = useMemo(() => {
    const base = EXPENSE_CATEGORIES.filter((c) => c !== 'Outros') as string[]
    const extra = [...customDespesa, ...categoriasUsadas].filter((c) => c && c !== 'Estorno' && c !== 'Outros')
    const unicos: string[] = []
    for (const c of [...base, ...extra]) if (!unicos.some((u) => u.toLowerCase() === c.toLowerCase())) unicos.push(c)
    return [...unicos.slice(0, base.length), ...unicos.slice(base.length).sort((a, b) => a.localeCompare(b, 'pt-BR')), 'Outros']
  }, [customDespesa, categoriasUsadas])

  const listaEntrada = useMemo(() => {
    const unicos: string[] = []
    for (const c of [...TIPOS_ENTRADA_BASE.slice(0, -1), ...customEntrada.sort((a, b) => a.localeCompare(b, 'pt-BR')), 'Outras entradas'])
      if (!unicos.some((u) => u.toLowerCase() === c.toLowerCase())) unicos.push(c)
    return unicos
  }, [customEntrada])

  const festasFiltradas = useMemo(() => {
    const t = festaBusca.trim().toLowerCase()
    return t ? festas.filter((f) => f.label.toLowerCase().includes(t)) : festas
  }, [festas, festaBusca])

  const ehEntrada = tipo === 'entrada'
  const ehFixa = tipo === 'pagar' && repete
  const valorNum = parseDecimal(valor) ?? 0
  const festaSel = festas.find((f) => f.id === festaId)
  const unidadeNome = UNITS.find((u) => u.id === unit)?.name ?? ''
  const mesInicioFixa = comecar === 'proximo_mes' ? addMonthsToValue(currentMonthValue(), 1) : currentMonthValue()

  // Frase de conferência.
  const resumo = useMemo(() => {
    if (!valorNum) return 'Preencha o valor para ver o resumo.'
    const v = brl(valorNum)
    const u = UNITS.length > 1 ? ` (${unidadeNome})` : ''
    if (tipo === 'entrada') {
      if (origem === 'festa') return festaSel ? `Entrada de ${v} no dia ${dataBr(pagoEm)}, pagamento da festa de ${festaSel.label.split(' — ')[0]}, por ${PAYMENT_METHOD_LABEL[forma]}${u}.` : `Entrada de ${v}: escolha a festa.`
      return `Entrada de ${v} no dia ${dataBr(pagoEm)}, ${tipoEntrada.toLowerCase()}${descricao.trim() ? ` (${descricao.trim()})` : ''}, por ${PAYMENT_METHOD_LABEL[forma]}${u}.`
    }
    const oque = `${descricao.trim() || 'conta'} — ${categoria}`
    const extra = cobre && !ehFixa ? ' Fica só para controle: não entra nos totais (o valor já está nos custos das festas).' : ''
    if (ehFixa && periodo !== 'mensal') return `Conta fixa de ${v}, ${rotuloRepeticao({ periodo, day_of_month: Number(primeiro.slice(8, 10)), start_date: primeiro }).toLowerCase()}, primeira em ${dataBr(primeiro)}: ${oque}${u}.`
    if (ehFixa) return `Conta fixa de ${v} todo dia ${Math.min(28, Math.max(1, Number(dia) || 5))}, a partir de ${nomeMes(mesInicioFixa).toLowerCase()}: ${oque}${u}.`
    if (tipo === 'paga') return `Conta de ${v} já paga em ${dataBr(pagoEm)} por ${PAYMENT_METHOD_LABEL[forma]}: ${oque}${u}.${extra}`
    return `Conta de ${v} a pagar, vence em ${dataBr(vencimento)}: ${oque}${u}.${extra}`
  }, [valorNum, tipo, origem, festaSel, pagoEm, forma, tipoEntrada, descricao, categoria, cobre, ehFixa, dia, mesInicioFixa, vencimento, unidadeNome, periodo, primeiro])

  async function criarCategoria() {
    const nome = (novaCat ?? '').trim().replace(/\s+/g, ' ')
    if (!nome) return
    const kind = ehEntrada ? 'entrada' : 'despesa'
    const lista = ehEntrada ? listaEntrada : listaDespesa
    const existente = lista.find((c) => c.toLowerCase() === nome.toLowerCase())
    if (existente) {
      ehEntrada ? setTipoEntrada(existente) : setCategoria(existente)
      setNovaCat(null)
      return
    }
    const { error } = await supabase.from('finance_categories').insert({ kind, name: nome })
    if (error && !/duplicate|unique/i.test(error.message)) {
      setErro(/finance_categories/.test(error.message) ? 'Falta rodar a migração 087 no banco.' : friendlyDbError(error.message))
      return
    }
    if (ehEntrada) {
      setCustomEntrada((p) => [...p, nome])
      setTipoEntrada(nome)
    } else {
      setCustomDespesa((p) => [...p, nome])
      setCategoria(nome)
    }
    setNovaCat(null)
    setErro(null)
  }

  async function contaParecida(unitId: string): Promise<Parecido[] | null> {
    const ref = tipo === 'paga' ? pagoEm : vencimento
    const { startIso, endIso } = monthBounds(ref.slice(0, 7))
    const { data } = await supabase
      .from('reservations')
      .select('id, event_date, client:clients(name), reservation_costs(id, description, amount)')
      .eq('unit_id', unitId)
      .neq('status', 'cancelada')
      .gte('event_date', startIso)
      .lt('event_date', endIso)
    const t = `${descricao} ${fornecedor}`.trim().toLowerCase()
    const achados: Parecido[] = []
    for (const r of (data ?? []) as any[]) {
      for (const c of r.reservation_costs ?? []) {
        const desc = String(c.description ?? '').toLowerCase()
        const mesmoValor = Math.abs(Number(c.amount) - valorNum) < 0.01
        const parecido = t.length > 2 && desc.length > 2 && (desc.includes(t) || t.includes(desc))
        if (mesmoValor || parecido) achados.push({ id: c.id, reservationId: r.id, cliente: r.client?.name ?? 'Festa', data: r.event_date, descricao: c.description, valor: Number(c.amount) })
      }
    }
    // Contas já lançadas com valor parecido, até 5 dias antes ou depois.
    const { data: contas } = await supabase
      .from('expenses')
      .select('id, description, supplier, amount, due_date, paid_date')
      .eq('unit_id', unitId)
      .gte('due_date', maisDias(ref, -JANELA_DIAS))
      .lte('due_date', maisDias(ref, JANELA_DIAS))
    for (const e of (contas ?? []) as any[]) {
      if (valorParecido(valorNum, Number(e.amount)))
        achados.push({ id: e.id, reservationId: '', cliente: [e.description, e.supplier].filter(Boolean).join(' — ') || 'Conta', data: e.paid_date ?? e.due_date, descricao: e.paid_date ? 'conta paga' : 'conta a pagar', valor: Number(e.amount), tipo: 'conta' })
    }
    return achados.length ? achados : null
  }

  // Entradas: procura pagamento de festa ou entrada à mão com valor parecido,
  // até 5 dias antes ou depois da data informada (mesma unidade).
  async function entradaParecida(unitId: string): Promise<EntradaParecida[] | null> {
    const de = maisDias(pagoEm, -JANELA_DIAS)
    const ate = maisDias(pagoEm, JANELA_DIAS)
    const [{ data: pags }, { data: outras }] = await Promise.all([
      supabase
        .from('payments')
        .select('id, amount, payment_date, payment_method, reservation:reservations!inner(id, unit_id, child_name, client:clients(name))')
        .eq('reservation.unit_id', unitId)
        .gte('payment_date', de)
        .lte('payment_date', ate),
      supabase
        .from('other_incomes')
        .select('id, amount, received_date, payment_method, description, kind')
        .eq('unit_id', unitId)
        .gte('received_date', de)
        .lte('received_date', ate),
    ])
    const t = descricao.trim().toLowerCase()
    const achados: EntradaParecida[] = []
    for (const p of (pags ?? []) as any[]) {
      if (!valorParecido(valorNum, Number(p.amount))) continue
      const r = p.reservation
      achados.push({ id: p.id, onde: 'Pagamento de festa', reservationId: r?.id ?? null, quem: `${r?.client?.name ?? 'Cliente'}${r?.child_name ? ` (festa de ${r.child_name})` : ''}`, data: p.payment_date, valor: Number(p.amount), forma: p.payment_method ?? '' })
    }
    for (const o of (outras ?? []) as any[]) {
      const desc = String(o.description ?? '').toLowerCase()
      const textoParecido = t.length > 2 && desc.length > 2 && (desc.includes(t) || t.includes(desc))
      if (!valorParecido(valorNum, Number(o.amount)) && !textoParecido) continue
      achados.push({ id: o.id, onde: o.kind === 'bar' ? 'Venda no bar (já está no Financeiro)' : 'Entrada lançada à mão', reservationId: null, quem: o.description || 'Entrada', data: o.received_date, valor: Number(o.amount), forma: o.payment_method ?? '' })
    }
    for (const b of await barDoDiaParecido(unitId)) if (!achados.some((a) => a.id === b.id)) achados.push(b)
    achados.sort((a, b) => a.data.localeCompare(b.data))
    return achados.length ? achados : null
  }

  // Vendas no bar (migração 101): a maquininha e o Pix depositam o total do dia
  // de uma vez, às vezes já sem a taxa, e o crédito pode cair até 30 dias depois.
  // Compara o valor com o total do dia de cada forma de pagamento.
  async function barDoDiaParecido(unitId: string): Promise<EntradaParecida[]> {
    const [{ data: vendas, error }, { data: taxas }] = await Promise.all([
      supabase.from('other_incomes').select('amount, received_date, payment_method').eq('unit_id', unitId).eq('kind', 'bar')
        .gte('received_date', maisDias(pagoEm, -32)).lte('received_date', maisDias(pagoEm, JANELA_DIAS)),
      supabase.from('payment_method_fees').select('payment_method, fee_percent'),
    ])
    if (error || !vendas?.length) return []
    const taxa: Record<string, number> = {}
    for (const x of (taxas ?? []) as any[]) taxa[x.payment_method] = Number(x.fee_percent) || 0
    const grupos = new Map<string, { data: string; forma: string; total: number; n: number }>()
    for (const v of vendas as any[]) {
      const k = `${v.received_date}|${v.payment_method ?? ''}`
      const g = grupos.get(k) ?? { data: v.received_date, forma: v.payment_method ?? '', total: 0, n: 0 }
      g.total += Number(v.amount); g.n += 1
      grupos.set(k, g)
    }
    const out: EntradaParecida[] = []
    for (const g of grupos.values()) {
      const dentro = g.forma === 'cartao_credito' ? g.data <= pagoEm : g.data >= maisDias(pagoEm, -JANELA_DIAS)
      if (!dentro) continue
      const liquido = Math.round(g.total * (1 - (taxa[g.forma] ?? 0) / 100) * 100) / 100
      const bate = valorParecido(valorNum, g.total) ? 'total' : taxa[g.forma] && valorParecido(valorNum, liquido) ? 'liquido' : null
      if (!bate) continue
      const nomeForma = PAYMENT_METHOD_LABEL[g.forma as PaymentMethod] ?? g.forma
      out.push({
        id: `bar-${g.data}-${g.forma}`, reservationId: null, data: g.data, forma: g.forma,
        onde: 'Vendas no bar do dia (já estão no Financeiro)',
        quem: `${g.n} ${g.n === 1 ? 'venda' : 'vendas'} no ${nomeForma.toLowerCase()} somando ${brl(g.total)}${bate === 'liquido' ? `, que dá ${brl(liquido)} sem a taxa de ${String(taxa[g.forma]).replace('.', ',')}%` : ''}`,
        valor: bate === 'liquido' ? liquido : g.total,
      })
    }
    return out
  }

  function limpar(tudo: boolean) {
    setValor('')
    setDescricao('')
    setFornecedor('')
    setCobre(false)
    setAviso(null)
    setAvisoEntrada(null)
    setFestaId('')
    setFestaBusca('')
    setNovaCat(null)
    if (tudo) {
      setRepete(false)
      setCategoria(EXPENSE_CATEGORIES[0])
      setTipoEntrada(TIPOS_ENTRADA_BASE[0])
      setVencimento(todayIso())
      setPagoEm(todayIso())
      setForma('pix')
      setDia('5')
      setPeriodo('mensal')
      setPrimeiro(todayIso())
      setComecar('este_mes')
      setOk(null)
      setErro(null)
    }
  }

  async function salvar(opts: { outro?: boolean; pularAviso?: boolean; cobreForcado?: boolean } = {}) {
    setErro(null)
    setOk(null)
    const unitId = unitDbIds[unit]?.unitId
    if (!unitId) return setErro('Não encontrei essa unidade no banco de dados.')
    if (!valorNum || valorNum <= 0) return setErro('Informe o valor.')
    if (novaCat !== null) return setErro('Termine de criar a categoria nova (botão Criar) ou cancele.')
    const cobreFinal = opts.cobreForcado ?? cobre

    setSalvando(true)
    try {
      if (ehEntrada) {
        if (origem === 'festa' && !festaId) return setErro('Escolha a festa que pagou.')
        if (!opts.pularAviso) {
          const achados = await entradaParecida(unitId)
          if (achados) {
            setAvisoEntrada(achados)
            return
          }
        }
        if (origem === 'festa') {
          const { error } = await supabase.from('payments').insert({
            reservation_id: festaId, amount: valorNum, payment_date: pagoEm, payment_method: forma,
            notes: descricao.trim() ? `${descricao.trim()} (lançado no Financeiro)` : 'Lançado no Financeiro',
          })
          if (error) return setErro('Não foi possível registrar o pagamento da festa. ' + friendlyDbError(error.message))
        } else {
          const { error } = await supabase.rpc('register_other_income', {
            p_unit: unitId, p_category: tipoEntrada, p_description: descricao.trim() || null, p_amount: valorNum, p_date: pagoEm, p_method: forma,
          })
          if (error) return setErro(/register_other_income/.test(error.message) ? 'Falta rodar a migração 087 no banco.' : friendlyDbError(error.message))
        }
      } else {
        if (!descricao.trim()) return setErro('Escreva uma descrição (ex: Conta de luz).')
        if (ehFixa) {
          const d = Math.min(28, Math.max(1, Number(dia) || 5))
          if (periodo !== 'mensal' && !/^\d{4}-\d{2}-\d{2}$/.test(primeiro)) return setErro('Escolha a data do primeiro vencimento.')
          const { error } = await supabase.from('recurring_expenses').insert(periodo === 'mensal'
            ? {
                unit_id: unitId, category: categoria, description: descricao.trim(), amount: valorNum, day_of_month: d, active: true,
                first_charge_month: comecar === 'proximo_mes' ? `${mesInicioFixa}-01` : null,
              }
            : {
                unit_id: unitId, category: categoria, description: descricao.trim(), amount: valorNum, active: true, periodo, start_date: primeiro,
                day_of_month: Number(primeiro.slice(8, 10)),
                // os períodos de meses começam no mês do primeiro vencimento
                first_charge_month: contaPorDias(periodo) || primeiro.slice(0, 7) <= currentMonthValue() ? null : `${primeiro.slice(0, 7)}-01`,
              })
          if (error) return setErro(/periodo|start_date/.test(error.message) ? 'Para repetir em outro período, falta rodar a migração 125 no banco.' : 'Não foi possível salvar a conta fixa. ' + friendlyDbError(error.message))
          await supabase.rpc('ensure_recurring_expenses_current_month')
        } else {
          if (!cobreFinal && !opts.pularAviso) {
            const achados = await contaParecida(unitId)
            if (achados) {
              setAviso(achados)
              return
            }
          }
          const paga = tipo === 'paga'
          const { error } = await supabase.from('expenses').insert({
            unit_id: unitId, category: categoria, description: descricao.trim(), supplier: fornecedor.trim() || null, amount: valorNum,
            due_date: paga ? pagoEm : vencimento,
            status: paga ? 'pago' : vencimento < todayIso() ? 'atrasado' : 'a_vencer',
            paid_date: paga ? pagoEm : null,
            payment_method: paga ? forma : null,
            covers_festa_costs: cobreFinal,
          })
          if (error) return setErro('Não foi possível salvar a conta. ' + friendlyDbError(error.message))
        }
      }
      setOk(`Lançado: ${resumo}`)
      setAviso(null)
      setAvisoEntrada(null)
      if (opts.outro) limpar(false)
      else {
        limpar(false)
        setRepete(false)
      }
      await onSaved()
    } finally {
      setSalvando(false)
    }
  }

  if (tiposPermitidos.length === 0) return null

  const campo = 'w-full border border-line rounded-lg px-3 py-2 text-sm bg-surface'
  const rotulo = 'block text-xs text-muted mb-1'
  const listaCat = ehEntrada ? listaEntrada : listaDespesa
  const valorCat = ehEntrada ? tipoEntrada : categoria

  const seletorCategoria = (
    <div>
      <label className={rotulo}>{ehEntrada ? 'Tipo de entrada' : 'Categoria'}</label>
      {novaCat === null ? (
        <select
          value={valorCat}
          onChange={(e) => {
            if (e.target.value === NOVA) setNovaCat('')
            else ehEntrada ? setTipoEntrada(e.target.value) : setCategoria(e.target.value)
          }}
          className={campo}
        >
          {listaCat.map((c) => <option key={c} value={c}>{c}</option>)}
          <option value={NOVA}>+ Nova categoria…</option>
        </select>
      ) : (
        <div className="flex gap-1.5">
          <input
            autoFocus
            value={novaCat}
            onChange={(e) => setNovaCat(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') { e.preventDefault(); criarCategoria() }
              if (e.key === 'Escape') setNovaCat(null)
            }}
            placeholder={ehEntrada ? 'Nome do tipo de entrada' : 'Nome da categoria'}
            maxLength={60}
            className={campo}
          />
          <Button type="button" onClick={criarCategoria} className="px-3" disabled={!novaCat.trim()}><Check className="w-4 h-4" /> Criar</Button>
          <button type="button" onClick={() => setNovaCat(null)} className="text-muted hover:text-ink px-1" aria-label="Cancelar categoria nova"><X className="w-4 h-4" /></button>
        </div>
      )}
      {novaCat !== null && <p className="text-[11px] text-muted mt-1">O resto do lançamento continua preenchido.</p>}
    </div>
  )

  const rotuloTipo: Record<Tipo, [string, string]> = {
    pagar: ['Conta a pagar', 'Ainda vai vencer'],
    paga: ['Conta já paga', 'O dinheiro já saiu'],
    entrada: ['Entrada de dinheiro', 'Dinheiro que entrou'],
  }

  return (
    <Card title="Novo lançamento">
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 mb-4" role="tablist">
        {tiposPermitidos.map((t) => (
          <button
            key={t}
            type="button"
            role="tab"
            aria-selected={tipo === t}
            onClick={() => { setTipo(t); setAviso(null); setAvisoEntrada(null); setNovaCat(null); setErro(null) }}
            className={`text-left rounded-lg border px-3 py-2.5 transition-colors ${tipo === t ? (t === 'entrada' ? 'border-teal bg-teal-light' : 'border-purple bg-purple-light') : 'border-line hover:bg-paper'}`}
          >
            <span className={`block text-sm font-semibold ${tipo === t ? (t === 'entrada' ? 'text-teal' : 'text-purple-dark') : ''}`}>{rotuloTipo[t][0]}</span>
            <span className="block text-xs text-muted">{rotuloTipo[t][1]}</span>
          </button>
        ))}
      </div>

      <form onSubmit={(e) => { e.preventDefault(); salvar() }} className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <div>
          <label className={rotulo}>Unidade</label>
          <select value={unit} onChange={(e) => { setUnit(e.target.value); setFestaId('') }} className={campo}>
            {UNITS.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </div>
        <div>
          <label className={rotulo}>{ehFixa ? (periodo === 'mensal' ? 'Valor por mês' : 'Valor de cada conta') : 'Valor'}</label>
          <input inputMode="decimal" value={valor} onChange={(e) => setValor(e.target.value)} placeholder="0,00" className={campo} />
        </div>

        {ehEntrada && (
          <div className="sm:col-span-2">
            <label className={rotulo}>De onde veio?</label>
            <div className="inline-flex rounded-lg border border-line p-0.5">
              {([['festa', 'Pagamento de uma festa'], ['outra', 'Outra entrada']] as const)
                .filter(([k]) => (k === 'festa' ? podeFesta : podeConta))
                .map(([k, l]) => (
                  <button key={k} type="button" onClick={() => setOrigem(k)} className={`px-3 h-8 rounded-md text-xs font-medium ${origem === k ? 'bg-teal text-white' : 'text-ink/70 hover:bg-paper'}`}>{l}</button>
                ))}
            </div>
          </div>
        )}

        {ehEntrada && origem === 'festa' ? (
          <div className="sm:col-span-2">
            <label className={rotulo}>Festa</label>
            <div className="grid grid-cols-1 sm:grid-cols-[1fr_2fr] gap-2">
              <input value={festaBusca} onChange={(e) => setFestaBusca(e.target.value)} placeholder="Buscar pelo nome…" className={campo} />
              <select value={festaId} onChange={(e) => setFestaId(e.target.value)} className={campo}>
                <option value="">Escolha a festa…</option>
                {festasFiltradas.map((f) => (
                  <option key={f.id} value={f.id}>{f.label}{f.falta > 0 ? ` · falta ${brl(f.falta)}` : ' · quitada'}</option>
                ))}
              </select>
            </div>
            {festaSel && festaSel.falta > 0 && valorNum > festaSel.falta + 0.009 && (
              <p className="text-xs text-amber mt-1">O valor é maior do que falta pagar nesta festa ({brl(festaSel.falta)}).</p>
            )}
          </div>
        ) : (
          seletorCategoria
        )}

        {!(ehEntrada && origem === 'festa') && (
          <div className={ehEntrada ? '' : ''}>
            <label className={rotulo}>{ehEntrada ? 'Descrição (opcional)' : 'Descrição'}</label>
            <input value={descricao} onChange={(e) => setDescricao(e.target.value)} placeholder={ehEntrada ? 'Ex: aluguel do salão para evento da escola' : 'Ex: Conta de luz, material de limpeza…'} className={campo} />
          </div>
        )}
        {ehEntrada && origem === 'festa' && (
          <div className="sm:col-span-2">
            <label className={rotulo}>Observação (opcional)</label>
            <input value={descricao} onChange={(e) => setDescricao(e.target.value)} placeholder="Ex: sinal pago em dinheiro na visita" className={campo} />
          </div>
        )}

        {!ehEntrada && !ehFixa && (
          <div>
            <label className={rotulo}>Fornecedor (opcional)</label>
            <input value={fornecedor} onChange={(e) => setFornecedor(e.target.value)} placeholder="Nome do fornecedor" className={campo} />
          </div>
        )}

        {tipo === 'pagar' && !repete && (
          <div>
            <label className={rotulo}>Vencimento</label>
            <input type="date" value={vencimento} onChange={(e) => setVencimento(e.target.value)} className={campo} />
          </div>
        )}

        {(tipo === 'paga' || ehEntrada) && (
          <>
            <div>
              <label className={rotulo}>{ehEntrada ? 'Recebido em' : 'Pago em'}</label>
              <input type="date" value={pagoEm} onChange={(e) => setPagoEm(e.target.value)} className={campo} />
            </div>
            <div>
              <label className={rotulo}>Forma</label>
              <select value={forma} onChange={(e) => setForma(e.target.value as PaymentMethod)} className={campo}>
                {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABEL[m]}</option>)}
              </select>
            </div>
          </>
        )}

        {tipo === 'pagar' && podeFixa && (
          <div className="sm:col-span-2 rounded-lg border border-line px-3 py-2.5">
            <label className="flex items-start gap-2 text-sm cursor-pointer">
              <input type="checkbox" checked={repete} onChange={(e) => setRepete(e.target.checked)} className="mt-0.5" />
              <span>
                Repete (despesa fixa)
                <span className="block text-xs text-muted">O sistema lança a conta sozinho no período que você escolher (ex: aluguel todo mês, faxina toda semana).</span>
              </span>
            </label>
            {repete && (
              <div className="grid grid-cols-2 gap-3 mt-3">
                <div className="col-span-2">
                  <label className={rotulo} htmlFor="fixa-periodo">Repete</label>
                  <select id="fixa-periodo" value={periodo} onChange={(e) => setPeriodo(e.target.value as Periodo)} className={campo}>
                    {PERIODOS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                  </select>
                </div>
                {periodo !== 'mensal' ? (
                  <div className="col-span-2">
                    <label className={rotulo} htmlFor="fixa-primeiro">Primeiro vencimento</label>
                    <input id="fixa-primeiro" type="date" value={primeiro} onChange={(e) => setPrimeiro(e.target.value)} className={campo} />
                    <p className="text-[11px] text-muted mt-1">{rotuloRepeticao({ periodo, day_of_month: Number(primeiro.slice(8, 10)) || 1, start_date: primeiro || null })}. As contas aparecem no começo de cada mês.</p>
                  </div>
                ) : (<>
                <div>
                  <label className={rotulo}>Vence todo dia</label>
                  <input type="number" min={1} max={28} value={dia} onChange={(e) => setDia(e.target.value)} className={campo} />
                </div>
                <div>
                  <label className={rotulo}>Começa</label>
                  <select value={comecar} onChange={(e) => setComecar(e.target.value as 'este_mes' | 'proximo_mes')} className={campo}>
                    <option value="este_mes">Já neste mês</option>
                    <option value="proximo_mes">Só no mês que vem</option>
                  </select>
                </div>
                </>)}
              </div>
            )}
          </div>
        )}

        {!ehEntrada && !ehFixa && (
          <label className="sm:col-span-2 flex items-start gap-2 text-sm bg-paper rounded-lg px-3 py-2.5 cursor-pointer">
            <input type="checkbox" checked={cobre} onChange={(e) => setCobre(e.target.checked)} className="mt-0.5" />
            <span>
              Só registrar o pagamento — o valor já está nos custos das festas
              <span className="block text-xs text-muted">
                Ex: nota do fornecedor de docinhos que já entra como custo de cada festa. A conta fica na lista para você controlar, mas não entra nos totais, senão o gasto conta duas vezes.
              </span>
            </span>
          </label>
        )}

        {!ehEntrada && (
          <div className="sm:col-span-2 flex flex-wrap items-center justify-between gap-2 bg-purple-light/60 rounded-lg px-3 py-2">
            <p className="text-xs text-purple-dark">Compra de estoque? Use <strong>Estoque → Entrada de compra</strong>: ela soma no estoque e cria a conta sozinha.</p>
            <Link to="/estoque?entrada=1" className="text-xs font-medium text-purple whitespace-nowrap">Abrir Entrada de compra →</Link>
          </div>
        )}

        {aviso && (() => {
          const custos = aviso.filter((c) => c.tipo !== 'conta')
          const contas = aviso.filter((c) => c.tipo === 'conta')
          return (
            <div className="sm:col-span-2 bg-amber-light text-amber text-sm rounded-lg px-3 py-2.5 space-y-2">
              {custos.length > 0 && (
                <>
                  <p className="font-medium">Já existe um custo de festa parecido neste mês</p>
                  <ul className="text-xs space-y-0.5">
                    {custos.map((c) => (
                      <li key={c.id}>• <Link to={`/reservas/${c.reservationId}`} className="underline">{c.cliente}</Link> ({format(parseISO(c.data), 'dd/MM')}): {c.descricao} — {brl(c.valor)}</li>
                    ))}
                  </ul>
                  <p className="text-xs">Se esta conta paga esse mesmo custo, use "Só registrar o pagamento" para não contar duas vezes.</p>
                </>
              )}
              {contas.length > 0 && (
                <>
                  <p className="font-medium">Já existe uma conta de valor parecido lançada até {JANELA_DIAS} dias antes ou depois</p>
                  <ul className="text-xs space-y-0.5">
                    {contas.map((c) => (
                      <li key={c.id}>• {c.cliente} ({format(parseISO(c.data), 'dd/MM')}, {c.descricao}): {brl(c.valor)}</li>
                    ))}
                  </ul>
                  <p className="text-xs">Confira se não é a mesma conta lançada duas vezes.</p>
                </>
              )}
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="secondary" onClick={() => setAviso(null)}>Voltar</Button>
                {custos.length > 0 && <Button type="button" variant="secondary" onClick={() => salvar({ cobreForcado: true, pularAviso: true })}>Só registrar o pagamento e salvar</Button>}
                <Button type="button" onClick={() => salvar({ pularAviso: true })}>Salvar mesmo assim</Button>
              </div>
            </div>
          )
        })()}

        {avisoEntrada && (
          <div className="sm:col-span-2 bg-amber-light text-amber text-sm rounded-lg px-3 py-2.5 space-y-2">
            <p className="font-medium">Já existe uma entrada de valor parecido lançada até {JANELA_DIAS} dias antes ou depois</p>
            <ul className="text-xs space-y-0.5">
              {avisoEntrada.map((c) => (
                <li key={c.id}>
                  • {c.onde}:{' '}
                  {c.reservationId ? <Link to={`/reservas/${c.reservationId}`} className="underline">{c.quem}</Link> : c.quem}{' '}
                  ({format(parseISO(c.data), 'dd/MM')}{c.forma ? `, ${PAYMENT_METHOD_LABEL[c.forma as PaymentMethod] ?? c.forma}` : ''}): {brl(c.valor)}
                </li>
              ))}
            </ul>
            <p className="text-xs">Confira se não é o mesmo dinheiro lançado duas vezes (por exemplo, um pagamento já registrado na festa).</p>
            <div className="flex flex-wrap gap-2">
              <Button type="button" variant="secondary" onClick={() => setAvisoEntrada(null)}>Voltar</Button>
              <Button type="button" onClick={() => salvar({ pularAviso: true })}>Salvar mesmo assim</Button>
            </div>
          </div>
        )}

        <p className="sm:col-span-2 text-sm bg-surface border border-line rounded-lg px-3 py-2.5">{resumo}</p>

        {erro && <p className="sm:col-span-2 text-sm bg-danger-light text-danger rounded-lg px-3 py-2">{erro}</p>}
        {ok && !erro && <p className="sm:col-span-2 text-sm bg-teal-light text-teal rounded-lg px-3 py-2">{ok}</p>}

        <div className="sm:col-span-2 flex flex-wrap gap-2">
          <Button type="submit" disabled={salvando} className="justify-center"><Plus className="w-4 h-4" /> {salvando ? 'Salvando…' : 'Salvar'}</Button>
          <Button type="button" variant="secondary" disabled={salvando} onClick={() => salvar({ outro: true })}>Salvar e lançar outro</Button>
          <Button type="button" variant="ghost" disabled={salvando} onClick={() => limpar(true)}>Limpar</Button>
        </div>
      </form>
      {!ehEntrada && (
        <p className="text-xs text-muted mt-3">
          Custos de uma festa específica (buffet, decoração, DJ, equipe) são lançados na própria festa (Central da festa → Financeiro), não aqui.
        </p>
      )}
    </Card>
  )
}
