import { FormEvent, useEffect, useMemo, useState } from 'react'
import { FinanceBreakdown } from '../components/FinanceBreakdown'
import { InstallmentsForecast } from '../components/InstallmentsForecast'
import { NovoLancamento, TIPOS_ENTRADA_BASE } from '../components/NovoLancamento'
import { RelatorioFinanceiroModal } from '../components/RelatorioFinanceiroModal'
import { VisaoGeral, type AbaFinanceiro } from '../components/financeiro/VisaoGeral'
import { PontoEquilibrio, ProjecaoCaixa } from '../components/financeiro/Planejamento'
import { ComparaUnidades, ComparaMesAno, ComparaAnos } from '../components/financeiro/Comparativos'
import { ListaDeEntradas } from '../components/financeiro/EntradasLista'
import { ListaDeSaidas } from '../components/financeiro/SaidasLista'
import { ContasFuturas } from '../components/financeiro/ContasFuturas'
import { Profitability } from './Profitability'
import { MonthlyResult } from './MonthlyResult'
import { Reports } from './Reports'
import { useAuth } from '../lib/AuthContext'
import { useCompany } from '../lib/CompanyContext'
import { moduloLigado } from '../lib/modules'
import { Link } from 'react-router-dom'
import { format, parseISO } from 'date-fns'
import { FileText, Plus, Trash2, Pause, Play, Repeat, TrendingUp, Pencil, X, ChevronDown, Lock } from 'lucide-react'
import { Card } from '../components/ui/Card'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Can } from '../components/Can'
import { useUnit, UNITS } from '../lib/UnitContext'
import { supabase } from '../lib/supabaseClient'
import {
  EXPENSE_CATEGORIES,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABEL,
  type Expense,
  type ExpenseCategory,
  type RecurringExpense,
  type PayableStatus,
  type PaymentMethod,
} from '../types'
import { currentMonthValue, monthBounds } from '../lib/monthUtils'
import { rotuloRepeticao } from '../lib/repeticao'
import { EditarRepeticao } from '../components/financeiro/EditarRepeticao'
import { faixasDoPeriodo, descreverPeriodo, type Faixa } from '../lib/periodo'
import { PeriodoGrafico, GraficoSerie, usePeriodo, FiltroCategorias, useFiltroCategorias } from '../components/PeriodoGrafico'
import { loadMonthByUnit, loadExpectedRemainingByUnit, loadSerieByUnit, CAT_PAGAMENTOS_FESTAS, CAT_CUSTOS_FESTAS, categoriaDaEntrada, type SerieResult } from '../lib/financeAggregates'
import { useUndo } from '../lib/UndoContext'
import { friendlyDbError } from '../lib/format'
import { ConferenciaPrevia, ExplainBox, EXEMPLO_FESTA, PonteView, ResultadoFestasView } from './FinanceViews'

interface ItemDetalhe { id: string; categoria: string; descricao: string; detalhe: string; data: string; valor: number }

const SUB_PADRAO: Partial<Record<AbaFinanceiro, string>> = { lancamentos: 'pagar', resultado: 'festas', comparativos: 'tempo' }

function currency(v: number) {
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

const statusLabel: Record<PayableStatus, string> = {
  a_vencer: 'A vencer',
  pago: 'Pago',
  atrasado: 'Atrasado',
  cancelado: 'Cancelado',
}

const statusTone: Record<PayableStatus, 'amber' | 'teal' | 'danger' | 'neutral'> = {
  a_vencer: 'amber',
  pago: 'teal',
  atrasado: 'danger',
  cancelado: 'neutral',
}

interface UnitSummary {
  entradas: number
  acertosRecebidos: number
  aPagar: number
  atrasado: number
  totalDespesas: number
  custosFestas: number
  custosFestasRestantes: number
  saldo: number
  recebimentosPrevistos: number
  saldoProjetado: number
}

function todayIso() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
}

// Saída de estorno de cancelamento (só muda pela festa).
function isEstorno(e: Expense) {
  return (e.category as string) === 'Estorno' && !!e.reservation_id
}

// Conta não paga: vencimento antes de hoje = Atrasado, senão A vencer (o
// banco faz a mesma regra ao salvar e quando o Financeiro/Painel abrem).
function effectiveStatus(status: PayableStatus, dueDate: string): PayableStatus {
  if (status !== 'a_vencer' && status !== 'atrasado') return status
  return dueDate < todayIso() ? 'atrasado' : 'a_vencer'
}

export function Finance() {
  const { selectedUnit, unitDbIds, unitDbIdsLoading } = useUnit()
  // Cinco abas, cada uma com um assunto: Visão geral, Lançamentos, Resultado,
  // Planejamento e Comparativos (algumas com subabas). Fica no endereço
  // (?aba=...&sub=...) para o link levar direto ao lugar; os endereços antigos
  // (?visao=resultado / ?visao=ponte) continuam funcionando.
  const { can } = useAuth()
  // Funções do plano da casa (Festou): Planejamento/Comparativos e o relatório.
  const { brand } = useCompany()
  const finAvancado = moduloLigado('fin_avancado', brand.disabledModules)
  const relatorioLigado = moduloLigado('relatorio', brand.disabledModules)
  const [aba, setAba] = useState<AbaFinanceiro>(() => {
    const q = new URLSearchParams(window.location.search)
    const a = q.get('aba')
    if (a === 'geral' || a === 'lancamentos' || a === 'resultado' || a === 'planejamento' || a === 'comparativos') return a
    const v = q.get('visao')
    if (v === 'resultado' || v === 'ponte') return 'resultado'
    return 'geral'
  })
  const [sub, setSub] = useState<string>(() => {
    const q = new URLSearchParams(window.location.search)
    if (q.get('sub')) return q.get('sub') as string
    if (q.get('visao') === 'ponte') return 'ponte'
    if (q.get('visao') === 'resultado') return 'festas'
    return SUB_PADRAO[(q.get('aba') as AbaFinanceiro) ?? 'geral'] ?? ''
  })
  // Aba fora do plano (link antigo ou atalho): volta para a Visão geral.
  useEffect(() => {
    if (!finAvancado && (aba === 'planejamento' || aba === 'comparativos')) setAba('geral')
  }, [finAvancado, aba])

  function irPara(a: AbaFinanceiro, s?: string) {
    const novoSub = s ?? SUB_PADRAO[a] ?? ''
    setAba(a)
    setSub(novoSub)
    try {
      const q = new URLSearchParams()
      q.set('aba', a)
      if (novoSub) q.set('sub', novoSub)
      window.history.replaceState(null, '', `${window.location.pathname}?${q.toString()}`)
    } catch {
      /* sem histórico: só não guarda no endereço */
    }
  }
  const [novoAberto, setNovoAberto] = useState(false)
  const [mesVisao, setMesVisao] = useState(currentMonthValue)
  const [relatorioAberto, setRelatorioAberto] = useState(false)
  const { scheduleDelete } = useUndo()
  const [expenses, setExpenses] = useState<Expense[]>([])
  const [recurring, setRecurring] = useState<RecurringExpense[]>([])
  // Entradas de dinheiro lançadas à mão (Novo lançamento → Entrada → Outra entrada).
  const [entradasManuais, setEntradasManuais] = useState<{ id: string; unit_id: string; category: string | null; description: string; amount: number; received_date: string; payment_method: string | null }[]>([])
  const [expenseItemsByExpense, setExpenseItemsByExpense] = useState<Record<string, { id: string; itemName: string; quantity: number; inventoryItemId: string | null; lineValue?: number | null }[]>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [receitaByUnit, setReceitaByUnit] = useState<Record<string, number>>({})
  // Recebido de outra unidade por estoque transferido: entra no caixa, mas não é faturamento.
  const [acertosRecebidosByUnit, setAcertosRecebidosByUnit] = useState<Record<string, number>>({})
  const [recebimentosPrevistosByUnit, setRecebimentosPrevistosByUnit] = useState<Record<string, number>>({})
  // Gráficos com período escolhido: fluxo de caixa (barras) e comparativo (linhas).
  const fluxoP = usePeriodo('financeiro-fluxo', 6, 'barras')
  const compP = usePeriodo('financeiro-comparativo', 6, 'linhas')
  const [recarga, setRecarga] = useState(0)
  const [fluxoSerie, setFluxoSerie] = useState<{ faixas: Faixa[]; dados: Record<string, SerieResult>[] } | null>(null)
  const [compSerie, setCompSerie] = useState<{ faixas: Faixa[]; dados: Record<string, SerieResult>[] } | null>(null)
  const fluxoF = useFiltroCategorias('financeiro-fluxo')
  const compF = useFiltroCategorias('financeiro-comparativo')

  const [editCoversFestaCosts, setEditCoversFestaCosts] = useState(false)
  // Custos lançados nas festas do mês atual, por unidade: das festas que já
  // aconteceram (saem do saldo do mês) e das que ainda vão acontecer (saem
  // do saldo projetado).
  // Só para a conferência da prévia: a tela terminou de carregar os totais?
  const [agregadosProntos, setAgregadosProntos] = useState(false)
  const [festaCostsByUnit, setFestaCostsByUnit] = useState<Record<string, { realizados: number; restantes: number }>>({})

  const [fluxoDetalhe, setFluxoDetalhe] = useState<{ tipo: 'entradas' | 'saidas'; mesLabel: string; loading: boolean; filtrado: boolean; itens: ItemDetalhe[] } | null>(null)

  const [editingExpense, setEditingExpense] = useState<Expense | null>(null)
  const [editDescription, setEditDescription] = useState('')
  const [editSupplier, setEditSupplier] = useState('')
  const [editCategory, setEditCategory] = useState<string>(EXPENSE_CATEGORIES[0])
  const [editNovaCat, setEditNovaCat] = useState<string | null>(null)
  const [categoriasCriadas, setCategoriasCriadas] = useState<string[]>([])
  const [tiposEntradaCriados, setTiposEntradaCriados] = useState<string[]>([])
  // Edição de uma entrada lançada à mão (migração 090).
  const [editandoEntrada, setEditandoEntrada] = useState<{ id: string; unit: string; tipo: string; descricao: string; valor: string; data: string; forma: string } | null>(null)
  const [novoTipoEntrada, setNovoTipoEntrada] = useState<string | null>(null)
  const [salvandoEntrada, setSalvandoEntrada] = useState(false)
  const [erroEntrada, setErroEntrada] = useState<string | null>(null)
  const [editAmount, setEditAmount] = useState('')
  const [editDueDate, setEditDueDate] = useState('')
  const [editStatus, setEditStatus] = useState<PayableStatus>('a_vencer')
  const [editPaymentMethod, setEditPaymentMethod] = useState<PaymentMethod>('pix')
  const [editPaidDate, setEditPaidDate] = useState('')
  const [savingEditExpense, setSavingEditExpense] = useState(false)

  // Excluir compra de estoque cujo estoque já foi consumido pede justificativa.
  const [purchaseDeletion, setPurchaseDeletion] = useState<{ expense: Expense; justification: string; error: string | null } | null>(null)
  const [expandedPurchase, setExpandedPurchase] = useState<string | null>(null)

  useEffect(() => {
    if (!unitDbIdsLoading) loadAll()
  }, [unitDbIdsLoading, unitDbIds])

  function dbIdToSlugMap() {
    const map: Record<string, string> = {}
    for (const slug of Object.keys(unitDbIds)) map[unitDbIds[slug].unitId] = slug
    return map
  }

  async function loadAll() {
    setLoading(true)
    // Gera (se ainda não existir) o lançamento deste mês de cada despesa
    // fixa ativa, antes de carregar — assim ela já aparece pendente/vencida
    // igual uma conta a pagar normal.
    await supabase.rpc('ensure_recurring_expenses_current_month')

    const dbIdToSlug = dbIdToSlugMap()
    const [{ data: exp, error: expErr }, { data: rec }, { data: expItems }, { data: incs }] = await Promise.all([
      supabase.from('expenses').select('*').order('due_date', { ascending: false }),
      supabase.from('recurring_expenses').select('*').order('day_of_month'),
      supabase.from('expense_items').select('id, expense_id, item_name, quantity, inventory_item_id, line_value'),
      supabase.from('other_incomes').select('id, unit_id, category, description, amount, received_date, payment_method').eq('kind', 'manual').order('received_date', { ascending: false }).limit(300),
    ])

    if (expErr) setError('Não foi possível carregar as despesas.')

    setExpenses(
      (exp ?? []).map((e) => ({
        id: e.id,
        unit_id: dbIdToSlug[e.unit_id] ?? '',
        category: e.category,
        description: e.description,
        supplier: e.supplier,
        amount: Number(e.amount),
        due_date: e.due_date,
        paid_date: e.paid_date,
        status: effectiveStatus(e.status, e.due_date),
        payment_method: e.payment_method,
        recurring_expense_id: e.recurring_expense_id,
        covers_festa_costs: !!e.covers_festa_costs,
        is_stock_purchase: !!e.is_stock_purchase,
        settlement_batch_id: e.settlement_batch_id ?? null,
        settlement_id: e.settlement_id ?? null,
        commission_payout_id: e.commission_payout_id ?? null,
        reservation_id: e.reservation_id ?? null,
        other_items_value: Number(e.other_items_value ?? 0),
      })),
    )
    setRecurring(
      (rec ?? []).map((r) => ({
        id: r.id,
        unit_id: dbIdToSlug[r.unit_id] ?? '',
        category: r.category,
        description: r.description,
        amount: Number(r.amount),
        day_of_month: r.day_of_month,
        active: r.active,
        first_charge_month: r.first_charge_month,
        periodo: r.periodo ?? 'mensal',
        start_date: r.start_date ?? null,
        created_at: r.created_at ?? null,
      })),
    )

    const grouped: Record<string, { id: string; itemName: string; quantity: number; inventoryItemId: string | null; lineValue?: number | null }[]> = {}
    for (const it of expItems ?? []) {
      const list = grouped[it.expense_id] ?? []
      list.push({ id: it.id, itemName: it.item_name, quantity: Number(it.quantity), inventoryItemId: it.inventory_item_id, lineValue: it.line_value != null ? Number(it.line_value) : null })
      grouped[it.expense_id] = list
    }
    setExpenseItemsByExpense(grouped)
    const { data: cats } = await supabase.from('finance_categories').select('kind, name').order('name')
    setCategoriasCriadas((cats ?? []).filter((c) => c.kind === 'despesa').map((c) => c.name))
    setTiposEntradaCriados((cats ?? []).filter((c) => c.kind === 'entrada').map((c) => c.name))
    setEntradasManuais((incs ?? []).map((i: any) => ({ id: i.id, unit_id: dbIdToSlug[i.unit_id] ?? '', category: i.category ?? null, description: i.description, amount: Number(i.amount), received_date: i.received_date, payment_method: i.payment_method })))
    setLoading(false)

    await loadAggregates()
  }

  // Receita/recebimentos previstos/fluxo de caixa dos últimos 6 meses, pras
  // DUAS unidades sempre (a tela não mistura os valores, só mostra os dois
  // lado a lado quando "Ambas as unidades" está selecionado). Chamado tanto
  // na carga inicial quanto depois de qualquer lançamento/edição/exclusão de
  // despesa — senão o gráfico fica com número desatualizado até recarregar a
  // página inteira.
  async function loadAggregates() {
    setAgregadosProntos(false)
    const unitIdBySlug: Record<string, string> = {}
    for (const u of UNITS) if (unitDbIds[u.id]) unitIdBySlug[u.id] = unitDbIds[u.id].unitId

    const currentMonth = currentMonthValue()
    const monthData = await loadMonthByUnit(currentMonth, unitIdBySlug)
    const receita: Record<string, number> = {}
    const acertos: Record<string, number> = {}
    for (const slug of Object.keys(unitIdBySlug)) {
      receita[slug] = monthData[slug]?.receita ?? 0
      acertos[slug] = monthData[slug]?.recuperacao ?? 0
    }
    setReceitaByUnit(receita)
    setAcertosRecebidosByUnit(acertos)

    const previsto: Record<string, number> = {}
    for (const slug of Object.keys(unitIdBySlug)) {
      previsto[slug] = await loadExpectedRemainingByUnit(currentMonth, { [slug]: unitIdBySlug[slug] })
    }
    setRecebimentosPrevistosByUnit(previsto)

    const { startIso, endIso } = monthBounds(currentMonth)
    const hoje = todayIso()
    const slugByUnitId: Record<string, string> = {}
    for (const slug of Object.keys(unitIdBySlug)) slugByUnitId[unitIdBySlug[slug]] = slug
    const { data: festasMes } = await supabase
      .from('reservations')
      .select('unit_id, event_date, reservation_costs(amount)')
      .neq('status', 'cancelada')
      .gte('event_date', startIso)
      .lt('event_date', endIso)
    const custos: Record<string, { realizados: number; restantes: number }> = {}
    for (const slug of Object.keys(unitIdBySlug)) custos[slug] = { realizados: 0, restantes: 0 }
    for (const r of (festasMes ?? []) as { unit_id: string; event_date: string; reservation_costs: { amount: number | string }[] }[]) {
      const slug = slugByUnitId[r.unit_id]
      if (!slug) continue
      const total = (r.reservation_costs ?? []).reduce((s, c) => s + Number(c.amount), 0)
      if (r.event_date <= hoje) custos[slug].realizados += total
      else custos[slug].restantes += total
    }
    setFestaCostsByUnit(custos)

    setRecarga((n) => n + 1)
    setAgregadosProntos(true)
  }

  // Detalhe de um ponto do gráfico (um dia ou um mês) — aberto ao clicar em
  // "Entradas" ou "Saídas". Segue o filtro de categorias do gráfico: lista
  // cada lançamento com descrição, data e categoria.
  async function openFluxoDetalhe(unitSlug: string | 'todas', faixa: { ini: string; fim: string }, mesLabel: string, tipo: 'entradas' | 'saidas', filtro: string[] | null = null) {
    const unitIds = unitSlug === 'todas' ? Object.values(unitDbIds).map((d) => d.unitId) : [unitDbIds[unitSlug]?.unitId].filter(Boolean)
    if (unitIds.length === 0) return
    setFluxoDetalhe({ tipo, mesLabel, loading: true, filtrado: filtro !== null, itens: [] })
    const startIso = faixa.ini
    const endIso = faixa.fim
    const br = (d: string) => format(parseISO(d), 'dd/MM/yyyy')
    const metodo = (m: string | null) => (m ? PAYMENT_METHOD_LABEL[m as PaymentMethod] ?? m : null)
    const itens: ItemDetalhe[] = []

    if (tipo === 'entradas') {
      const [{ data: pags }, { data: incomes }] = await Promise.all([
        supabase
          .from('payments')
          .select('id, amount, payment_date, payment_method, notes, reservation:reservations!inner(unit_id, event_date, child_name, client:clients(name))')
          .in('reservation.unit_id', unitIds)
          .gte('payment_date', startIso)
          .lt('payment_date', endIso)
          .order('payment_date'),
        supabase
          .from('other_incomes')
          .select('id, amount, received_date, payment_method, description, kind, category')
          .in('unit_id', unitIds)
          .gte('received_date', startIso)
          .lt('received_date', endIso)
          .order('received_date'),
      ])
      for (const p of (pags ?? []) as any[]) {
        const r = p.reservation
        itens.push({
          id: `p-${p.id}`,
          categoria: CAT_PAGAMENTOS_FESTAS,
          descricao: `Pagamento — ${r?.client?.name ?? 'cliente'}${r?.child_name ? ` (festa de ${r.child_name}, ${br(r.event_date)})` : r?.event_date ? ` (festa em ${br(r.event_date)})` : ''}`,
          detalhe: [br(p.payment_date), metodo(p.payment_method), p.notes].filter(Boolean).join(' · '),
          data: p.payment_date,
          valor: Number(p.amount),
        })
      }
      for (const o of (incomes ?? []) as any[]) {
        itens.push({
          id: `o-${o.id}`,
          categoria: categoriaDaEntrada(o),
          descricao: o.description || categoriaDaEntrada(o),
          detalhe: [br(o.received_date), metodo(o.payment_method)].filter(Boolean).join(' · '),
          data: o.received_date,
          valor: Number(o.amount),
        })
      }
    } else {
      // Despesa fixa já é um lançamento de verdade em `expenses` (com
      // recurring_expense_id preenchido), então já vem junto na busca abaixo.
      const [{ data: expensesData }, { data: reservationsData }] = await Promise.all([
        supabase
          .from('expenses')
          .select('id, category, description, supplier, amount, paid_date, payment_method, recurring_expense_id')
          .in('unit_id', unitIds)
          .eq('status', 'pago')
          .eq('covers_festa_costs', false)
          .gte('paid_date', startIso)
          .lt('paid_date', endIso)
          .order('paid_date'),
        supabase
          .from('reservations')
          .select('id, event_date, child_name, client:clients(name), reservation_costs(id, description, amount)')
          .in('unit_id', unitIds)
          .neq('status', 'cancelada')
          .gte('event_date', startIso)
          .lt('event_date', endIso)
          .order('event_date'),
      ])
      for (const e of (expensesData ?? []) as any[]) {
        itens.push({
          id: `e-${e.id}`,
          categoria: e.category || 'Outros',
          descricao: [e.description, e.supplier].filter(Boolean).join(' — ') || 'Despesa',
          detalhe: [`pago em ${br(e.paid_date)}`, metodo(e.payment_method), e.recurring_expense_id ? 'despesa fixa' : null].filter(Boolean).join(' · '),
          data: e.paid_date,
          valor: Number(e.amount),
        })
      }
      for (const r of (reservationsData ?? []) as any[]) {
        for (const c of r.reservation_costs ?? []) {
          itens.push({
            id: `c-${c.id}`,
            categoria: CAT_CUSTOS_FESTAS,
            descricao: c.description || 'Custo da festa',
            detalhe: `festa de ${r.child_name || r.client?.name || 'cliente'} em ${br(r.event_date)}`,
            data: r.event_date,
            valor: Number(c.amount),
          })
        }
      }
    }

    const prefixo = tipo === 'entradas' ? 'e:' : 's:'
    const filtrados = filtro === null ? itens : itens.filter((i) => filtro.includes(prefixo + i.categoria))
    filtrados.sort((a, b) => a.data.localeCompare(b.data))
    setFluxoDetalhe({ tipo, mesLabel, loading: false, filtrado: filtro !== null, itens: filtrados })
  }

  const summaryByUnit = useMemo(() => {
    const result: Record<string, UnitSummary> = {}
    const mesAtual = currentMonthValue()
    for (const u of UNITS) {
      const slug = u.id
      // Despesa fixa já vira lançamento de verdade em `expenses` todo mês
      // (ver ensure_recurring_expenses_current_month), então já está contada
      // aqui dentro — não soma separado, senão conta em dobro.
      // Conta que paga custos já lançados nas festas não entra em total
      // nenhum — o valor dela já está em custosFestas (senão conta em dobro).
      const expensesForUnit = expenses.filter((e) => e.unit_id === slug && !e.covers_festa_costs)
      // Só o que já foi pago de verdade este mês sai do saldo — uma conta "a
      // vencer" ainda não tirou dinheiro nenhum do caixa.
      const despesasPagas = expensesForUnit
        .filter((e) => e.status === 'pago' && e.paid_date?.slice(0, 7) === mesAtual)
        .reduce((s, e) => s + e.amount, 0)
      const aPagar = expensesForUnit.filter((e) => e.status === 'a_vencer').reduce((s, e) => s + e.amount, 0)
      const atrasado = expensesForUnit.filter((e) => e.status === 'atrasado').reduce((s, e) => s + e.amount, 0)
      const entradas = receitaByUnit[slug] ?? 0
      const totalDespesas = despesasPagas
      // Custos das festas que já aconteceram este mês (equipe, despesa fixa
      // das festas, custos lançados na festa) também saem do saldo.
      const custosFestas = festaCostsByUnit[slug]?.realizados ?? 0
      const custosFestasRestantes = festaCostsByUnit[slug]?.restantes ?? 0
      const acertosRecebidos = acertosRecebidosByUnit[slug] ?? 0
      const saldo = entradas + acertosRecebidos - totalDespesas - custosFestas
      const recebimentosPrevistos = recebimentosPrevistosByUnit[slug] ?? 0
      const saldoProjetado = saldo + recebimentosPrevistos - aPagar - atrasado - custosFestasRestantes
      result[slug] = { entradas, acertosRecebidos, aPagar, atrasado, totalDespesas, custosFestas, custosFestasRestantes, saldo, recebimentosPrevistos, saldoProjetado }
    }
    return result
  }, [expenses, receitaByUnit, acertosRecebidosByUnit, recebimentosPrevistosByUnit, festaCostsByUnit])

  // Fluxo de caixa (projeção + gráfico de 6 meses) soma as duas unidades
  // quando "Ambas as unidades" está selecionado — diferente dos cartões de
  // cima, que continuam separados por unidade (contas bancárias diferentes).
  const fluxoResumo = useMemo(() => {
    if (selectedUnit !== 'todas') return summaryByUnit[selectedUnit] ?? null
    const unidades = UNITS.map((u) => summaryByUnit[u.id]).filter((s): s is UnitSummary => !!s)
    if (unidades.length === 0) return null
    return unidades.reduce(
      (acc, s) => ({
        entradas: acc.entradas + s.entradas,
        acertosRecebidos: acc.acertosRecebidos + s.acertosRecebidos,
        aPagar: acc.aPagar + s.aPagar,
        atrasado: acc.atrasado + s.atrasado,
        totalDespesas: acc.totalDespesas + s.totalDespesas,
        custosFestas: acc.custosFestas + s.custosFestas,
        custosFestasRestantes: acc.custosFestasRestantes + s.custosFestasRestantes,
        saldo: acc.saldo + s.saldo,
        recebimentosPrevistos: acc.recebimentosPrevistos + s.recebimentosPrevistos,
        saldoProjetado: acc.saldoProjetado + s.saldoProjetado,
      }),
      { entradas: 0, acertosRecebidos: 0, aPagar: 0, atrasado: 0, totalDespesas: 0, custosFestas: 0, custosFestasRestantes: 0, saldo: 0, recebimentosPrevistos: 0, saldoProjetado: 0 },
    )
  }, [selectedUnit, summaryByUnit])

  // Carrega as séries dos gráficos quando muda o período ou depois de lançar algo.
  const unitIdBySlugAll = useMemo(() => {
    const m: Record<string, string> = {}
    for (const u of UNITS) if (unitDbIds[u.id]) m[u.id] = unitDbIds[u.id].unitId
    return m
  }, [unitDbIds])
  useEffect(() => {
    if (unitDbIdsLoading) return
    let vivo = true
    const faixas = faixasDoPeriodo(fluxoP.periodo)
    loadSerieByUnit(faixas, unitIdBySlugAll).then((dados) => vivo && setFluxoSerie({ faixas, dados }))
    return () => { vivo = false }
  }, [fluxoP.periodo, unitIdBySlugAll, unitDbIdsLoading, recarga])
  useEffect(() => {
    if (unitDbIdsLoading) return
    let vivo = true
    const faixas = faixasDoPeriodo(compP.periodo)
    loadSerieByUnit(faixas, unitIdBySlugAll).then((dados) => vivo && setCompSerie({ faixas, dados }))
    return () => { vivo = false }
  }, [compP.periodo, unitIdBySlugAll, unitDbIdsLoading, recarga])

  // Soma as unidades visíveis de cada faixa (as duas quando "Ambas").
  // Só as categorias escolhidas no filtro entram na conta (null = todas).
  function linhasDaSerie(serie: { faixas: Faixa[]; dados: Record<string, SerieResult>[] } | null, filtro: string[] | null) {
    if (!serie) return []
    const slugs = selectedUnit === 'todas' ? UNITS.map((u) => u.id) : [selectedUnit]
    const vale = (k: string) => filtro === null || filtro.includes(k)
    let acumulado = 0
    return serie.faixas.map((f, i) => {
      let entradas = 0
      let saidas = 0
      for (const s of slugs) {
        const d = serie.dados[i]?.[s]
        if (!d) continue
        for (const [c, v] of Object.entries(d.entradasCat)) if (vale(`e:${c}`)) entradas += v
        for (const [c, v] of Object.entries(d.saidasCat)) if (vale(`s:${c}`)) saidas += v
      }
      acumulado += entradas - saidas
      return { rotulo: f.rotulo, faixa: f, entradas, saidas, saldo: entradas - saidas, acumulado }
    })
  }
  // Categorias que têm valor no período (para a lista do filtro).
  function categoriasDaSerie(serie: { dados: Record<string, SerieResult>[] } | null) {
    const e = new Set<string>()
    const sd = new Set<string>()
    const slugs = selectedUnit === 'todas' ? UNITS.map((u) => u.id) : [selectedUnit]
    for (const faixa of serie?.dados ?? []) {
      for (const s of slugs) {
        for (const c of Object.keys(faixa[s]?.entradasCat ?? {})) e.add(c)
        for (const c of Object.keys(faixa[s]?.saidasCat ?? {})) sd.add(c)
      }
    }
    const ordenar = (set: Set<string>, primeiro: string) => [...set].sort((a, b) => (a === primeiro ? -1 : b === primeiro ? 1 : a.localeCompare(b, 'pt-BR')))
    return { entradas: ordenar(e, CAT_PAGAMENTOS_FESTAS), saidas: ordenar(sd, CAT_CUSTOS_FESTAS) }
  }
  const fluxoCats = useMemo(() => categoriasDaSerie(fluxoSerie), [fluxoSerie, selectedUnit])
  const compCats = useMemo(() => categoriasDaSerie(compSerie), [compSerie, selectedUnit])
  const fluxoChartData = useMemo(() => linhasDaSerie(fluxoSerie, fluxoF.selecionadas), [fluxoSerie, selectedUnit, fluxoF.selecionadas])
  const compChartData = useMemo(() => linhasDaSerie(compSerie, compF.selecionadas), [compSerie, selectedUnit, compF.selecionadas])

  const visibleUnitSlugs = selectedUnit === 'todas' ? UNITS.map((u) => u.id) : [selectedUnit]
  const unitIds = visibleUnitSlugs

  const filteredExpenses = useMemo(
    () => expenses.filter((e) => unitIds.includes(e.unit_id)).sort((a, b) => (a.due_date < b.due_date ? 1 : -1)),
    [expenses, unitIds],
  )

  const filteredRecurring = useMemo(
    () => recurring.filter((r) => unitIds.includes(r.unit_id)).sort((a, b) => a.day_of_month - b.day_of_month),
    [recurring, unitIds],
  )

  // Lançamento deste mês de cada despesa fixa (gerado sozinho ao carregar a
  // tela) — é o que mostra se está pendente, vencida ou já paga.
  const currentExpenseByRecurringId = useMemo(() => {
    const mesAtual = currentMonthValue()
    const map: Record<string, Expense> = {}
    for (const e of expenses) {
      if (!e.recurring_expense_id || e.due_date.slice(0, 7) !== mesAtual) continue
      // mais de uma conta no mês (toda semana, a cada 15 dias): mostra a próxima em aberto
      const atual = map[e.recurring_expense_id]
      const aberta = (x: Expense) => x.status !== 'pago'
      if (!atual || (aberta(e) && (!aberta(atual) || e.due_date < atual.due_date)) || (!aberta(e) && !aberta(atual) && e.due_date > atual.due_date)) map[e.recurring_expense_id] = e
    }
    return map
  }, [expenses])

  // Despesa fixa já vira lançamento de verdade em `expenses` (incluído aqui
  // via filteredExpenses) — não soma o molde de recurring_expenses separado,
  // senão conta em dobro.
  const porCategoria = useMemo(() => {
    const map = new Map<string, number>()
    for (const e of filteredExpenses) if (!e.covers_festa_costs) map.set(e.category, (map.get(e.category) ?? 0) + e.amount)
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1])
  }, [filteredExpenses])

  const totalDespesasGeral = useMemo(() => filteredExpenses.reduce((s, e) => s + (e.covers_festa_costs ? 0 : e.amount), 0), [filteredExpenses])

  // Categorias que já aparecem nas contas e despesas fixas (inclusive as
  // escritas à mão antes do Novo lançamento), para aparecerem na lista.
  const categoriasUsadas = useMemo(() => {
    const set = new Set<string>()
    for (const e of expenses) if (e.category) set.add(e.category)
    for (const r of recurring) if (r.category) set.add(r.category)
    return Array.from(set)
  }, [expenses, recurring])

  const listaCategoriasDespesa = useMemo(() => {
    const base = EXPENSE_CATEGORIES.filter((c) => c !== 'Outros') as string[]
    const extra = [...categoriasCriadas, ...categoriasUsadas].filter((c) => c && c !== 'Estorno' && c !== 'Outros')
    const unicos: string[] = []
    for (const c of [...base, ...extra]) if (!unicos.some((u) => u.toLowerCase() === c.toLowerCase())) unicos.push(c)
    return [...unicos.slice(0, base.length), ...unicos.slice(base.length).sort((a, b) => a.localeCompare(b, 'pt-BR')), 'Outros']
  }, [categoriasCriadas, categoriasUsadas])

  // Cria a categoria nova na hora (no modal de edição) e já seleciona ela.
  async function criarCategoriaEdicao() {
    const nome = (editNovaCat ?? '').trim().replace(/\s+/g, ' ')
    if (!nome) return
    const existente = listaCategoriasDespesa.find((c) => c.toLowerCase() === nome.toLowerCase())
    if (existente) {
      setEditCategory(existente)
      setEditNovaCat(null)
      return
    }
    const { error: err } = await supabase.from('finance_categories').insert({ kind: 'despesa', name: nome })
    if (err && !/duplicate|unique/i.test(err.message)) {
      setError(/finance_categories/.test(err.message) ? 'Falta rodar a migração 087 no banco.' : friendlyDbError(err.message))
      return
    }
    setCategoriasCriadas((p) => [...p, nome])
    setEditCategory(nome)
    setEditNovaCat(null)
  }

  // Contas por aba de Lançamentos: a pagar (mais antigas primeiro) e pagas.
  const contasAPagar = useMemo(
    () => filteredExpenses.filter((e) => e.status !== 'pago' && e.status !== 'cancelado').sort((a, b) => (a.due_date < b.due_date ? -1 : 1)),
    [filteredExpenses],
  )
  const contasDaAba = sub === 'pagas' ? filteredExpenses.filter((e) => e.status === 'pago' || e.status === 'cancelado') : contasAPagar
  const contasAtrasadas = useMemo(
    () => contasAPagar.filter((e) => e.status === 'atrasado' && !e.covers_festa_costs).map((e) => ({ id: e.id, descricao: e.description || e.category, valor: e.amount, vencimento: e.due_date })),
    [contasAPagar],
  )

  const entradasManuaisVisiveis = useMemo(() => entradasManuais.filter((i) => unitIds.includes(i.unit_id)), [entradasManuais, unitIds])

  const listaTiposEntrada = useMemo(() => {
    const unicos: string[] = []
    const base = TIPOS_ENTRADA_BASE.filter((t) => t !== 'Outras entradas')
    const usados = entradasManuais.map((i) => i.category).filter((c): c is string => !!c && c !== 'Outras entradas')
    for (const t of [...base, ...[...tiposEntradaCriados, ...usados].sort((a, b) => a.localeCompare(b, 'pt-BR')), 'Outras entradas'])
      if (!unicos.some((u) => u.toLowerCase() === t.toLowerCase())) unicos.push(t)
    return unicos
  }, [tiposEntradaCriados, entradasManuais])

  function abrirEdicaoEntrada(i: (typeof entradasManuais)[number]) {
    // A descrição é gravada como "Tipo — descrição": separa para editar só a parte livre.
    const tipo = i.category ?? 'Outras entradas'
    const desc = i.description.startsWith(`${tipo} — `) ? i.description.slice(tipo.length + 3) : i.description === tipo ? '' : i.description
    setErroEntrada(null)
    setNovoTipoEntrada(null)
    setEditandoEntrada({ id: i.id, unit: i.unit_id, tipo, descricao: desc, valor: String(i.amount).replace('.', ','), data: i.received_date, forma: i.payment_method ?? 'pix' })
  }

  async function criarTipoEntrada() {
    const nome = (novoTipoEntrada ?? '').trim().replace(/\s+/g, ' ')
    if (!nome || !editandoEntrada) return
    const existente = listaTiposEntrada.find((t) => t.toLowerCase() === nome.toLowerCase())
    if (!existente) {
      const { error: err } = await supabase.from('finance_categories').insert({ kind: 'entrada', name: nome })
      if (err && !/duplicate|unique/i.test(err.message)) return setErroEntrada(friendlyDbError(err.message))
      setTiposEntradaCriados((p) => [...p, nome])
    }
    setEditandoEntrada({ ...editandoEntrada, tipo: existente ?? nome })
    setNovoTipoEntrada(null)
  }

  async function salvarEdicaoEntrada(e: FormEvent) {
    e.preventDefault()
    if (!editandoEntrada) return
    if (novoTipoEntrada !== null) return setErroEntrada('Termine de criar o tipo novo (botão Criar) ou cancele.')
    const valor = Number(editandoEntrada.valor.replace(/\./g, '').replace(',', '.'))
    if (!valor || valor <= 0) return setErroEntrada('Informe o valor que entrou.')
    const unitId = unitDbIds[editandoEntrada.unit]?.unitId
    if (!unitId) return setErroEntrada('Escolha a unidade.')
    setSalvandoEntrada(true)
    const { error: err } = await supabase.rpc('update_other_income', {
      p_id: editandoEntrada.id, p_unit: unitId, p_category: editandoEntrada.tipo, p_description: editandoEntrada.descricao.trim() || null,
      p_amount: valor, p_date: editandoEntrada.data, p_method: editandoEntrada.forma,
    })
    setSalvandoEntrada(false)
    if (err) return setErroEntrada(/update_other_income/.test(err.message) ? 'Falta rodar a migração 090 no banco.' : friendlyDbError(err.message))
    setEditandoEntrada(null)
    await loadAll()
  }

  function removerEntradaManual(id: string, item?: (typeof entradasManuais)[number]) {
    const inc = entradasManuais.find((i) => i.id === id) ?? item
    if (!inc) return
    setEntradasManuais((prev) => prev.filter((i) => i.id !== id))
    scheduleDelete({
      label: `Entrada de ${currency(inc.amount)} removida`,
      commit: async () => {
        const { error: err } = await supabase.rpc('delete_other_income', { p_id: id })
        if (err) {
          setError(friendlyDbError(err.message))
          setEntradasManuais((prev) => [inc, ...prev])
        }
        await loadAggregates()
      },
      undo: async () => {
        const desc = inc.category && inc.description.startsWith(inc.category) ? inc.description.slice(inc.category.length).replace(/^ — /, '') : inc.description
        await supabase.rpc('register_other_income', {
          p_unit: unitDbIds[inc.unit_id]?.unitId, p_category: inc.category, p_description: desc || null, p_amount: inc.amount, p_date: inc.received_date, p_method: inc.payment_method,
        })
        await loadAll()
      },
    })
  }

  // Compra de estoque: exclui pelo banco (desconta estoque e valor juntos). O
  // "Desfazer" relança a mesma compra com os mesmos itens e valores.
  async function removeStockPurchase(expense: Expense, justification: string | null) {
    const { data: lines } = await supabase.from('expense_items').select('inventory_item_id, item_name, quantity, line_value').eq('expense_id', expense.id)
    const { error: rpcError } = await supabase.rpc('delete_stock_purchase', { p_expense_id: expense.id, p_justification: justification })
    if (rpcError) {
      if (rpcError.message.includes('ESTOQUE_NEGATIVO')) {
        setPurchaseDeletion({ expense, justification: '', error: friendlyDbError(rpcError.message) })
      } else {
        setError(friendlyDbError(rpcError.message))
      }
      return
    }
    setPurchaseDeletion(null)
    setExpenses((prev) => prev.filter((e) => e.id !== expense.id))
    await loadAggregates()
    scheduleDelete({
      label: `Compra de estoque removida`,
      commit: async () => {},
      undo: async () => {
        await supabase.rpc('save_stock_purchase', {
          p_expense_id: null,
          p_unit_id: unitDbIds[expense.unit_id]?.unitId,
          p_supplier: expense.supplier,
          p_purchase_date: expense.due_date,
          p_category: expense.category,
          p_paid: expense.status === 'pago',
          p_payment_method: expense.payment_method,
          p_paid_date: expense.paid_date,
          p_due_date: expense.due_date,
          p_other_value: expense.other_items_value,
          p_items: (lines ?? [])
            .filter((l) => l.inventory_item_id)
            .map((l) => ({ inventory_item_id: l.inventory_item_id, item_name: l.item_name, quantity: Number(l.quantity), value: l.line_value != null ? Number(l.line_value) : null })),
          p_justification: null,
        })
        await loadAll()
      },
    })
  }

  function handleRemove(id: string) {
    const expense = expenses.find((e) => e.id === id)
    if (!expense) return
    if (expense.is_stock_purchase) {
      removeStockPurchase(expense, null)
      return
    }
    const linkedItems = expenseItemsByExpense[id] ?? []
    setExpenses((prev) => prev.filter((e) => e.id !== id))
    setExpenseItemsByExpense((prev) => {
      const { [id]: _removed, ...rest } = prev
      return rest
    })
    scheduleDelete({
      label: `Despesa "${expense.description}" removida`,
      commit: async () => {
        // Se essa despesa tinha somado item no estoque, desfaz a soma antes de
        // apagar — senão o estoque fica com uma quantidade que na verdade
        // nunca foi comprada de verdade.
        for (const item of linkedItems) {
          await supabase.rpc('undo_stock_purchase', { p_id: item.id })
        }
        await supabase.from('expenses').delete().eq('id', id)
        await loadAggregates()
      },
      undo: async () => {
        await supabase.from('expenses').insert({ ...expense, unit_id: unitDbIds[expense.unit_id]?.unitId })
        const newItems: typeof linkedItems = []
        for (const item of linkedItems) {
          const { data: newId } = await supabase.rpc('record_stock_purchase', {
            p_expense_id: id,
            p_inventory_item_id: item.inventoryItemId,
            p_item_name: item.itemName,
            p_quantity: item.quantity,
          })
          newItems.push({ ...item, id: newId as string })
        }
        setExpenses((prev) => [...prev, expense])
        if (newItems.length > 0) setExpenseItemsByExpense((prev) => ({ ...prev, [id]: newItems }))
        await loadAggregates()
      },
    })
  }

  // Editar e "marcar pago" usam o mesmo modal — marcar como pago exige dizer
  // a forma de pagamento, então em vez de um link que já muda o status na
  // hora, abre o formulário completo com "Pago" pré-selecionado.
  function openEditExpense(expense: Expense, forcedStatus?: PayableStatus) {
    setEditingExpense(expense)
    setEditDescription(expense.description ?? '')
    setEditSupplier(expense.supplier ?? '')
    setEditCategory(expense.category || 'Outros')
    setEditNovaCat(null)
    setEditAmount(String(expense.amount))
    setEditDueDate(expense.due_date)
    setEditStatus(forcedStatus ?? expense.status)
    setEditPaymentMethod(expense.payment_method ?? 'pix')
    setEditPaidDate(expense.paid_date ?? todayIso())
    setEditCoversFestaCosts(expense.covers_festa_costs)
  }

  async function handleSaveEditExpense(e: FormEvent) {
    e.preventDefault()
    if (!editingExpense) return
    const value = Number(editAmount)
    if (!value || !editDescription.trim()) return
    const finalCategory = editCategory

    const payload: Record<string, unknown> = {
      description: editDescription.trim(),
      supplier: editSupplier.trim() || null,
      category: finalCategory,
      amount: value,
      due_date: editDueDate,
      status: effectiveStatus(editStatus, editDueDate),
      payment_method: editStatus === 'pago' ? editPaymentMethod : null,
      paid_date: editStatus === 'pago' ? editPaidDate : null,
      covers_festa_costs: editCoversFestaCosts,
    }

    setSavingEditExpense(true)
    const { error } = await supabase.from('expenses').update(payload).eq('id', editingExpense.id)
    setSavingEditExpense(false)
    if (error) {
      setError('Não foi possível salvar as alterações.')
      return
    }

    setExpenses((prev) =>
      prev.map((exp) =>
        exp.id === editingExpense.id
          ? {
              ...exp,
              description: editDescription.trim(),
              supplier: editSupplier.trim() || null,
              category: finalCategory as ExpenseCategory,
              amount: value,
              due_date: editDueDate,
              status: effectiveStatus(editStatus, editDueDate),
              payment_method: editStatus === 'pago' ? editPaymentMethod : null,
              paid_date: editStatus === 'pago' ? editPaidDate : null,
              covers_festa_costs: editCoversFestaCosts,
            }
          : exp,
      ),
    )
    setEditingExpense(null)
    await loadAggregates()
  }

  const [editandoFixa, setEditandoFixa] = useState<RecurringExpense | null>(null)

  async function toggleRecurring(id: string) {
    const current = recurring.find((r) => r.id === id)
    if (!current) return
    setRecurring((prev) => prev.map((r) => (r.id === id ? { ...r, active: !r.active } : r)))
    await supabase.from('recurring_expenses').update({ active: !current.active }).eq('id', id)
    await loadAggregates()
  }

  function handleRemoveRecurring(id: string) {
    const rec = recurring.find((r) => r.id === id)
    if (!rec) return
    setRecurring((prev) => prev.filter((r) => r.id !== id))
    scheduleDelete({
      label: `Despesa fixa "${rec.description}" removida`,
      commit: async () => {
        await supabase.from('recurring_expenses').delete().eq('id', id)
        await loadAggregates()
      },
      undo: async () => {
        // sem a 125 o banco não tem período: só manda quando não é todo mês
        const { periodo, start_date, ...resto } = rec
        await supabase.from('recurring_expenses').insert({ ...resto, unit_id: unitDbIds[rec.unit_id]?.unitId, ...(periodo && periodo !== 'mensal' ? { periodo, start_date } : {}) })
        setRecurring((prev) => [...prev, rec])
        await loadAggregates()
      },
    })
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="text-2xl font-semibold">Financeiro</h1>
          <p className="text-sm text-muted mt-1">Lucro, caixa, contas e planejamento. Sempre por unidade, já que são contas bancárias diferentes.</p>
        </div>
        <div className="flex flex-wrap gap-2">
          {relatorioLigado && (
            <Button type="button" variant="secondary" onClick={() => setRelatorioAberto(true)}>
              <FileText className="w-4 h-4" /> Relatório (PDF ou Excel)
            </Button>
          )}
          {(can('action:financeiro.registrar_despesa') || can('action:festa.pagamentos')) && (
            <Button type="button" onClick={() => setNovoAberto(true)}>
              <Plus className="w-4 h-4" /> Novo lançamento
            </Button>
          )}
        </div>
      </div>
      {relatorioAberto && <RelatorioFinanceiroModal onClose={() => setRelatorioAberto(false)} />}
      {novoAberto && (
        <div className="fixed inset-0 z-50 flex items-start justify-center p-4 overflow-y-auto">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setNovoAberto(false)} />
          <div className="relative w-full max-w-3xl my-6">
            <button type="button" onClick={() => setNovoAberto(false)} className="absolute right-3 top-3 z-10 text-muted hover:text-ink" aria-label="Fechar">
              <X className="w-5 h-5" />
            </button>
            <NovoLancamento
              unitDbIds={unitDbIds}
              defaultUnit={selectedUnit === 'todas' ? UNITS[0]?.id ?? '' : selectedUnit}
              categoriasUsadas={categoriasUsadas}
              onSaved={loadAll}
            />
          </div>
        </div>
      )}

      {error && <div className="bg-danger-light text-danger text-sm rounded-lg px-4 py-2.5">{error}</div>}

      {import.meta.env.DEV && <ConferenciaPrevia summaryByUnit={summaryByUnit} unitDbIds={unitDbIds} pronto={agregadosProntos} />}

      <div className="flex flex-wrap rounded-xl border border-line bg-surface p-1 gap-1" role="tablist" aria-label="Financeiro">
        {([
          ['geral', 'Visão geral'],
          ['lancamentos', 'Lançamentos'],
          ['resultado', 'Resultado'],
          ['planejamento', 'Planejamento'],
          ['comparativos', 'Comparativos'],
        ] as const).filter(([k]) => finAvancado || (k !== 'planejamento' && k !== 'comparativos')).map(([k, label]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={aba === k}
            onClick={() => irPara(k)}
            className={`px-3 h-9 rounded-lg text-sm font-medium transition-colors ${aba === k ? 'bg-purple text-white' : 'text-ink/70 hover:bg-paper'}`}
          >
            {label}
          </button>
        ))}
      </div>

      {aba === 'geral' && (
        <VisaoGeral
          unitId={selectedUnit === 'todas' ? null : unitDbIds[selectedUnit]?.unitId ?? null}
          resumo={fluxoResumo ? {
            entradas: fluxoResumo.entradas,
            acertos: fluxoResumo.acertosRecebidos,
            contasPagas: fluxoResumo.totalDespesas,
            custosFestas: fluxoResumo.custosFestas,
            aPagar: fluxoResumo.aPagar,
            atrasado: fluxoResumo.atrasado,
            recebimentosPrevistos: fluxoResumo.recebimentosPrevistos,
            saldoProjetado: fluxoResumo.saldoProjetado,
          } : null}
          contasAtrasadas={contasAtrasadas}
          onIr={irPara}
        />
      )}

      {aba === 'lancamentos' && (
        <>
          <p className="text-sm text-muted">Tudo o que você lança ou paga, em um lugar só. O botão <strong>+ Novo lançamento</strong>, no alto, serve para qualquer um deles.</p>
          <div className="inline-flex flex-wrap rounded-lg border border-line bg-surface p-0.5 gap-0.5" role="tablist">
            {([
              ['pagar', `A pagar (${contasAPagar.length})`],
              ['pagas', 'Pagas'],
              ['entradas', 'Entradas'],
              ['saidas', 'Saídas'],
              ['futuras', 'Contas futuras'],
              ['fixas', `Despesas fixas (${filteredRecurring.length})`],
            ] as const).map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={sub === k} onClick={() => irPara(aba, k)} className={`px-2.5 h-8 rounded-md text-xs font-medium whitespace-nowrap ${sub === k ? 'bg-purple text-white' : 'text-ink/70 hover:bg-paper'}`}>
                {label}
              </button>
            ))}
          </div>
          {(sub === 'pagar' || sub === 'pagas') && (
            <>
        <Card title={sub === 'pagas' ? 'Contas pagas e canceladas' : 'Contas a pagar'}>
          <table className="w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-muted border-b border-line">
                {selectedUnit === 'todas' && <th className="pb-3 font-medium">Unidade</th>}
                <th className="pb-3 font-medium">Vencimento</th>
                <th className="pb-3 font-medium">Categoria</th>
                <th className="pb-3 font-medium">Descrição</th>
                <th className="pb-3 font-medium">Fornecedor</th>
                <th className="pb-3 font-medium">Valor</th>
                <th className="pb-3 font-medium">Status</th>
                <th className="pb-3 font-medium"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {contasDaAba.map((e) => (
                <tr key={e.id}>
                  {selectedUnit === 'todas' && <td className="py-3 text-muted">{UNITS.find((u) => u.id === e.unit_id)?.name}</td>}
                  <td className="py-3 text-muted">{new Date(e.due_date + 'T00:00:00').toLocaleDateString('pt-BR')}</td>
                  <td className="py-3">{e.category}</td>
                  <td className="py-3 font-medium">
                    {e.is_stock_purchase && (
                      <button onClick={() => setExpandedPurchase((prev) => (prev === e.id ? null : e.id))} className="mb-1 inline-flex items-center gap-1 text-[11px] font-semibold text-purple bg-purple-light rounded px-1.5 py-0.5">
                        Compra de estoque <ChevronDown className={`w-3 h-3 transition-transform ${expandedPurchase === e.id ? 'rotate-180' : ''}`} />
                      </button>
                    )}
                    {(e.settlement_batch_id || e.settlement_id) && <span className="mb-1 inline-flex text-[11px] font-semibold text-teal bg-teal-light rounded px-1.5 py-0.5">Acerto entre unidades</span>}
                    {isEstorno(e) && <span className="mb-1 inline-flex text-[11px] font-semibold text-danger bg-danger-light rounded px-1.5 py-0.5">Estorno</span>}
                    {e.commission_payout_id && <span className="mb-1 inline-flex text-[11px] font-semibold text-amber bg-amber-light rounded px-1.5 py-0.5">Comissão</span>}
                    <p className={e.is_stock_purchase && expandedPurchase !== e.id ? 'line-clamp-1' : ''}>{e.description}</p>
                    {expenseItemsByExpense[e.id] && expenseItemsByExpense[e.id].length > 0 && (!e.is_stock_purchase || expandedPurchase === e.id) && (
                      <ul className="text-xs text-muted font-normal mt-1 space-y-0.5">
                        {expenseItemsByExpense[e.id].map((it) => (
                          <li key={it.id}>• {it.itemName.includes('—') ? it.itemName : `${it.quantity}x ${it.itemName}`}{it.lineValue != null ? ` — ${currency(it.lineValue)}` : ''}</li>
                        ))}
                      </ul>
                    )}
                  </td>
                  <td className="py-3 text-muted">{e.supplier ?? '—'}</td>
                  <td className="py-3">{currency(e.amount)}</td>
                  <td className="py-3">
                    <Badge tone={statusTone[e.status]}>{statusLabel[e.status]}</Badge>
                    {e.status === 'pago' && e.payment_method && (
                      <p className="text-xs text-muted mt-0.5">{PAYMENT_METHOD_LABEL[e.payment_method]}</p>
                    )}
                    {e.covers_festa_costs && (
                      <p className="text-xs text-purple mt-0.5" title="Não entra nos totais — o valor já está nos custos das festas">
                        Já nos custos das festas
                      </p>
                    )}
                  </td>
                  <td className="py-3 text-right">
                    <div className="flex items-center justify-end gap-3">
                      {e.status !== 'pago' && !(e.settlement_id && e.status === 'cancelado') && (
                        <Can permission="action:financeiro.marcar_pago">
                          <button onClick={() => openEditExpense(e, 'pago')} className="text-purple text-xs font-medium">
                            Marcar pago
                          </button>
                        </Can>
                      )}
                      {e.settlement_batch_id || e.settlement_id ? (
                        <Link to="/acertos-entre-unidades" className="text-muted hover:text-purple" title="Só muda pela tela Acertos entre unidades" aria-label="Lançamento travado — abrir Acertos entre unidades">
                          <Lock className="w-3.5 h-3.5" />
                        </Link>
                      ) : e.commission_payout_id ? (
                        <Link to="/comissoes" className="text-muted hover:text-purple" title="Só muda pela tela Comissões" aria-label="Conta de comissão — abrir Comissões">
                          <Lock className="w-3.5 h-3.5" />
                        </Link>
                      ) : isEstorno(e) ? (
                        <Link to={`/reservas/${e.reservation_id}`} className="text-muted hover:text-purple" title="O valor do estorno muda pela festa cancelada" aria-label="Estorno — abrir a festa">
                          <Lock className="w-3.5 h-3.5" />
                        </Link>
                      ) : (
                        <>
                          <Can permission="action:financeiro.registrar_despesa">
                            {e.is_stock_purchase ? (
                              <Link to={`/estoque?compra=${e.id}`} className="text-muted hover:text-purple" aria-label="Editar compra de estoque" title="Editar pela Entrada de compra">
                                <Pencil className="w-3.5 h-3.5" />
                              </Link>
                            ) : (
                              <button onClick={() => openEditExpense(e)} className="text-muted hover:text-purple" aria-label="Editar despesa">
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </Can>
                          <Can permission="action:financeiro.remover">
                            <button onClick={() => handleRemove(e.id)} className="text-muted hover:text-danger" aria-label="Remover despesa">
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </Can>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
              {contasDaAba.length === 0 && (
                <tr>
                  <td colSpan={selectedUnit === 'todas' ? 8 : 7} className="py-6 text-center text-muted">
                    {sub === 'pagas' ? 'Nenhuma conta paga ainda.' : 'Nenhuma conta a pagar. Tudo em dia.'}
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </Card>
            </>
          )}
          {sub === 'entradas' && (
            <ListaDeEntradas
              slugs={visibleUnitSlugs}
              unitDbIds={unitDbIds}
              recarga={recarga}
              onEditar={abrirEdicaoEntrada}
              onRemover={(e) => removerEntradaManual(e.id, e)}
            />
          )}
          {sub === 'futuras' && (
            <ContasFuturas slugs={visibleUnitSlugs} unitDbIds={unitDbIds} recarga={recarga} onVerAPagar={() => irPara('lancamentos', 'pagar')} />
          )}
          {sub === 'saidas' && (
            <ListaDeSaidas slugs={visibleUnitSlugs} unitDbIds={unitDbIds} recarga={recarga} onVerPagas={() => irPara('lancamentos', 'pagas')} />
          )}
          {sub === 'fixas' && (
            <>
        <Card
          title="Despesas fixas (recorrentes)"
          action={<span className="text-xs text-muted flex items-center gap-1"><Repeat className="w-3 h-3" /> as contas de cada mês aparecem sozinhas no dia 1º</span>}
        >
          {loading ? (
            <p className="text-sm text-muted py-4 text-center">Carregando...</p>
          ) : (
            <table className="w-full text-sm mb-4">
              <thead>
                <tr className="text-left text-xs text-muted border-b border-line">
                  {selectedUnit === 'todas' && <th className="pb-3 font-medium">Unidade</th>}
                  <th className="pb-3 font-medium">Categoria</th>
                  <th className="pb-3 font-medium">Descrição</th>
                  <th className="pb-3 font-medium">Valor</th>
                  <th className="pb-3 font-medium">Vencimento</th>
                  <th className="pb-3 font-medium">Status deste mês</th>
                  <th className="pb-3 font-medium"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {filteredRecurring.map((r) => {
                  const instancia = currentExpenseByRecurringId[r.id]
                  return (
                  <tr key={r.id} className={r.active ? '' : 'opacity-50'}>
                    {selectedUnit === 'todas' && <td className="py-2.5 text-muted">{UNITS.find((u) => u.id === r.unit_id)?.name}</td>}
                    <td className="py-2.5">{r.category}</td>
                    <td className="py-2.5 font-medium">{r.description}</td>
                    <td className="py-2.5">{currency(r.amount)}</td>
                    <td className="py-2.5 text-muted">
                      {instancia ? new Date(instancia.due_date + 'T00:00:00').toLocaleDateString('pt-BR') : rotuloRepeticao(r)}
                      {instancia && <span className="block text-[11px]">{rotuloRepeticao(r)}</span>}
                    </td>
                    <td className="py-2.5">
                      {!r.active ? (
                        <Badge tone="neutral">Pausada</Badge>
                      ) : instancia ? (
                        <Badge tone={statusTone[instancia.status]}>{statusLabel[instancia.status]}</Badge>
                      ) : r.first_charge_month && r.first_charge_month > `${currentMonthValue()}-01` ? (
                        <Badge tone="neutral">Começa em {new Date(r.first_charge_month + 'T00:00:00').toLocaleDateString('pt-BR', { month: 'long', year: 'numeric' })}</Badge>
                      ) : (
                        <Badge tone="neutral">—</Badge>
                      )}
                    </td>
                    <td className="py-2.5 text-right">
                      <Can permission="action:financeiro.despesas_fixas">
                        <div className="flex items-center justify-end gap-3">
                          {instancia && instancia.status !== 'pago' && (
                            <button onClick={() => openEditExpense(instancia, 'pago')} className="text-purple text-xs font-medium">
                              Marcar pago
                            </button>
                          )}
                          <button onClick={() => setEditandoFixa(r)} className="text-muted hover:text-purple" aria-label="Editar período e valor" title="Editar período e valor">
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button onClick={() => toggleRecurring(r.id)} className="text-muted hover:text-ink" aria-label={r.active ? 'Pausar' : 'Ativar'}>
                            {r.active ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                          </button>
                          <button onClick={() => handleRemoveRecurring(r.id)} className="text-muted hover:text-danger" aria-label="Remover despesa fixa">
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </Can>
                    </td>
                  </tr>
                  )
                })}
                {filteredRecurring.length === 0 && (
                  <tr>
                    <td colSpan={selectedUnit === 'todas' ? 7 : 6} className="py-4 text-center text-muted">
                      Nenhuma despesa fixa cadastrada.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          )}
  
          <p className="text-xs text-muted">Para criar uma despesa fixa, use <strong>Novo lançamento → Conta a pagar → Repete todo mês</strong>.</p>
        </Card>
            </>
          )}
        </>
      )}

      {aba === 'resultado' && (
        <>
          <p className="text-sm text-muted">Se a casa teve lucro ou prejuízo e por quê: o resultado das festas, o lucro de cada uma, o caixa do mês e a explicação da diferença entre caixa e lucro.</p>
          <div className="inline-flex flex-wrap rounded-lg border border-line bg-surface p-0.5 gap-0.5" role="tablist">
            {(([
              ['festas', 'Resultado das festas'],
              ...(can('page:lucro_por_festa') ? [['festa', 'Lucro por festa']] : []),
              ['caixa', 'Caixa do mês'],
              ['ponte', 'Caixa × resultado'],
            ] as [string, string][])).map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={sub === k} onClick={() => irPara(aba, k)} className={`px-2.5 h-8 rounded-md text-xs font-medium whitespace-nowrap ${sub === k ? 'bg-purple text-white' : 'text-ink/70 hover:bg-paper'}`}>
                {label}
              </button>
            ))}
          </div>
          {sub === 'festas' && (
            <ResultadoFestasView
              month={mesVisao}
              onMonthChange={setMesVisao}
              unitId={selectedUnit === 'todas' ? null : unitDbIds[selectedUnit]?.unitId ?? null}
              unitDbIds={unitDbIds}
              mostrarUnidade={selectedUnit === 'todas'}
            />
          )}
          {sub === 'festa' && can('page:lucro_por_festa') && <Profitability embutido />}
          {sub === 'caixa' && (
            <>
        <ExplainBox
          id="caixa"
          titulo="Caixa — o dinheiro que passou pela conta."
          naoE="o lucro do mês."
          exemplo={EXEMPLO_FESTA}
        >
          <p>Mostra o que entrou, o que saiu e o que sobrou neste mês, do jeito que o sistema sempre calculou. Os pagamentos dos clientes contam no mês em que o cliente pagou. As contas contam no mês em que foram pagas. Os custos das festas contam no mês em que a festa acontece. <strong>Por isso, num mês com muitas festas que já foram pagas antes, o saldo pode ficar baixo ou negativo sem que isso seja prejuízo.</strong></p>
          <p>
            Para saber se as festas deram lucro, veja{' '}
            <button onClick={() => irPara('resultado', 'festas')} className="text-purple font-medium underline">Resultado das festas</button>. Para entender a diferença entre os dois, veja{' '}
            <button onClick={() => irPara('resultado', 'ponte')} className="text-purple font-medium underline">Caixa × resultado</button>.
          </p>
        </ExplainBox>
  
        {fluxoResumo && (
          <p className="text-sm bg-surface border border-line rounded-card px-4 py-3">
            Neste mês, entraram {currency(fluxoResumo.entradas + fluxoResumo.acertosRecebidos)} e saíram {currency(fluxoResumo.totalDespesas + fluxoResumo.custosFestas)}. O saldo ficou em {currency(fluxoResumo.saldo)}. Isso mostra o movimento do caixa e não diz, sozinho, se as festas deram lucro.
          </p>
        )}
  
        {visibleUnitSlugs.map((slug) => {
          const s = summaryByUnit[slug]
          const unitName = UNITS.find((u) => u.id === slug)?.name ?? slug
          if (!s) return null
          return (
            <div key={slug} className="space-y-4">
              {selectedUnit === 'todas' && <p className="text-sm font-display font-semibold">{unitName}</p>}
              <div className="grid grid-cols-2 md:grid-cols-5 gap-4">
                <Card>
                  <p className="text-xs text-muted">Entradas do mês</p>
                  <p className="text-xl font-display font-semibold mt-1 text-teal">{currency(s.entradas)}</p>
                  {s.acertosRecebidos > 0 && <p className="text-[11px] text-muted mt-0.5">+ {currency(s.acertosRecebidos)} de outras entradas (lançadas à mão, acertos entre unidades, multa e juros)</p>}
                  <p className="text-[11px] text-muted mt-0.5 leading-snug">Pagamentos de clientes que você recebeu neste mês, de qualquer festa (inclusive festas de meses futuros).</p>
                </Card>
                <Card>
                  <p className="text-xs text-muted">Custos das festas do mês</p>
                  <p className="text-xl font-display font-semibold mt-1">{currency(s.custosFestas)}</p>
                  <p className="text-[11px] text-muted mt-0.5">
                    Custos das festas deste mês que já aconteceram.{s.custosFestasRestantes > 0 ? ` Previstos das que ainda vão acontecer: ${currency(s.custosFestasRestantes)}.` : ''}
                  </p>
                </Card>
                <Card>
                  <p className="text-xs text-muted">A pagar (a vencer)</p>
                  <p className="text-xl font-display font-semibold mt-1 text-amber">{currency(s.aPagar)}</p>
                  <p className="text-[11px] text-muted mt-0.5">Contas que ainda não venceram.</p>
                </Card>
                <Card className={s.atrasado > 0 ? 'border-danger' : ''}>
                  <p className="text-xs text-muted">Atrasado</p>
                  <p className={`text-xl font-display font-semibold mt-1 ${s.atrasado > 0 ? 'text-danger' : ''}`}>{currency(s.atrasado)}</p>
                  <p className="text-[11px] text-muted mt-0.5">Contas vencidas e ainda não pagas.</p>
                </Card>
                <Card className={s.saldo >= 0 ? 'border-teal' : 'border-danger'}>
                  <p className="text-xs text-muted">Saldo do mês (caixa)</p>
                  <p className={`text-xl font-display font-semibold mt-1 ${s.saldo >= 0 ? 'text-teal' : 'text-danger'}`}>{currency(s.saldo)}</p>
                  <p className="text-[11px] text-muted mt-0.5 leading-snug">Entradas + acertos − contas pagas − custos das festas já realizadas.</p>
                </Card>
              </div>
            </div>
          )
        })}
  
        <FinanceBreakdown unitId={selectedUnit === 'todas' ? null : unitDbIds[selectedUnit]?.unitId ?? null} />
            <Card title="Despesas por categoria">
              {porCategoria.length === 0 ? (
                <p className="text-sm text-muted">Nenhuma despesa neste período.</p>
              ) : (
                <div className="space-y-3">
                  {porCategoria.map(([cat, total]) => (
                    <div key={cat}>
                      <div className="flex justify-between text-sm mb-1">
                        <span>{cat}</span>
                        <span className="font-medium">{currency(total)}</span>
                      </div>
                      <div className="h-1.5 bg-paper rounded-full overflow-hidden">
                        <div className="h-full bg-danger rounded-full" style={{ width: `${(total / totalDespesasGeral) * 100}%` }} />
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
              {can('page:resultado_do_mes') && (
                <div className="space-y-2 pt-2">
                  <h2 className="text-lg font-display font-semibold">Lucro pelo caixa (critério de data do pagamento)</h2>
                  <MonthlyResult embutido />
                </div>
              )}
            </>
          )}
          {sub === 'ponte' && (
            <PonteView
              month={mesVisao}
              onMonthChange={setMesVisao}
              unitId={selectedUnit === 'todas' ? null : unitDbIds[selectedUnit]?.unitId ?? null}
              unitDbIds={unitDbIds}
              mostrarUnidade={selectedUnit === 'todas'}
              saldoProjetado={fluxoResumo ? fluxoResumo.saldoProjetado : null}
            />
          )}
        </>
      )}

      {aba === 'planejamento' && finAvancado && (
        <>
          <p className="text-sm text-muted">Olhar para frente: quantas festas a casa precisa fazer para não ter prejuízo, como o caixa deve se comportar nos próximos dias e as metas.</p>
          <PontoEquilibrio unitId={selectedUnit === 'todas' ? null : unitDbIds[selectedUnit]?.unitId ?? null} />
          <ProjecaoCaixa unitId={selectedUnit === 'todas' ? null : unitDbIds[selectedUnit]?.unitId ?? null} unitDbIds={unitDbIds} />
          <InstallmentsForecast unitId={selectedUnit === 'todas' ? null : unitDbIds[selectedUnit]?.unitId ?? null} />
          {can('page:relatorios') && <Reports embutido />}
        </>
      )}

      {aba === 'comparativos' && finAvancado && (
        <>
          <p className="text-sm text-muted">Para ver se a casa está melhorando: ao longo do tempo, uma unidade contra a outra e contra o ano passado.</p>
          <div className="inline-flex flex-wrap rounded-lg border border-line bg-surface p-0.5 gap-0.5" role="tablist">
            {([
              ['tempo', 'Ao longo do tempo'],
              ...(UNITS.length > 1 ? [['unidades', 'Unidades lado a lado']] : []),
              ['mes', 'Mês × mesmo mês do ano passado'],
              ['ano', 'Ano × ano passado'],
            ] as [string, string][]).map(([k, label]) => (
              <button key={k} type="button" role="tab" aria-selected={sub === k} onClick={() => irPara(aba, k)} className={`px-2.5 h-8 rounded-md text-xs font-medium whitespace-nowrap ${sub === k ? 'bg-purple text-white' : 'text-ink/70 hover:bg-paper'}`}>
                {label}
              </button>
            ))}
          </div>
          {sub === 'tempo' && (
            <>
              <Card title={`Fluxo de caixa — ${descreverPeriodo(fluxoP.periodo)}${selectedUnit === 'todas' && UNITS.length > 1 ? ` (${UNITS.map((u) => u.name).join(' + ')})` : ''}`}>
                <div className="mb-3"><PeriodoGrafico periodo={fluxoP.periodo} onChange={fluxoP.setPeriodo} tipo={fluxoP.tipo} onTipo={fluxoP.setTipo} extra={<FiltroCategorias entradas={fluxoCats.entradas} saidas={fluxoCats.saidas} selecionadas={fluxoF.selecionadas} onChange={fluxoF.setSelecionadas} />} /></div>
                <p className="text-xs text-muted mb-2">Clique em Entradas ou Saídas para ver o detalhe. As saídas incluem os custos das festas pela data da festa (inclusive as que ainda vão acontecer).{fluxoF.selecionadas !== null && ' O filtro de categorias vale para o gráfico e para o detalhe.'}</p>
                <GraficoSerie
                  dados={fluxoChartData}
                  tipo={fluxoP.tipo}
                  formatar={currency}
                  series={[
                    { chave: 'entradas', nome: 'Entradas', cor: '#1F7A5C', ajuda: 'Dinheiro que entrou no caixa: pagamentos das festas (pela data em que o cliente pagou) e outras entradas, como aluguel do espaço, multa e juros e acertos entre unidades. Clique para ver cada lançamento.', onClick: (row) => row?.faixa && openFluxoDetalhe(selectedUnit, row.faixa, row.rotulo, 'entradas', fluxoF.selecionadas) },
                    { chave: 'saidas', nome: 'Saídas', cor: '#B23A3A', ajuda: 'Dinheiro que saiu: contas pagas (pela data do pagamento) e custos das festas (pela data da festa, inclusive as que ainda vão acontecer). Contas marcadas como "já nos custos das festas" não contam de novo. Clique para ver cada lançamento.', onClick: (row) => row?.faixa && openFluxoDetalhe(selectedUnit, row.faixa, row.rotulo, 'saidas', fluxoF.selecionadas) },
                  ]}
                />
              </Card>
    
              <Card title={`Comparativo — ${descreverPeriodo(compP.periodo)}`}>
                <div className="mb-3"><PeriodoGrafico periodo={compP.periodo} onChange={compP.setPeriodo} tipo={compP.tipo} onTipo={compP.setTipo} extra={<FiltroCategorias entradas={compCats.entradas} saidas={compCats.saidas} selecionadas={compF.selecionadas} onChange={compF.setSelecionadas} />} /></div>
                <p className="text-xs text-muted mb-2">Entradas, saídas e o que sobrou em cada ponto do período. A linha tracejada é o saldo somado desde o começo do período.</p>
                <GraficoSerie
                  dados={compChartData}
                  tipo={compP.tipo}
                  formatar={currency}
                  altura={260}
                  series={[
                    { chave: 'entradas', nome: 'Entradas', cor: '#1F7A5C', ajuda: 'Dinheiro que entrou no caixa: pagamentos das festas (pela data em que o cliente pagou) e outras entradas, como aluguel do espaço, multa e juros e acertos entre unidades. Clique para ver cada lançamento.', onClick: (row) => row?.faixa && openFluxoDetalhe(selectedUnit, row.faixa, row.rotulo, 'entradas', compF.selecionadas) },
                    { chave: 'saidas', nome: 'Saídas', cor: '#B23A3A', ajuda: 'Dinheiro que saiu: contas pagas (pela data do pagamento) e custos das festas (pela data da festa, inclusive as que ainda vão acontecer). Contas marcadas como "já nos custos das festas" não contam de novo. Clique para ver cada lançamento.', onClick: (row) => row?.faixa && openFluxoDetalhe(selectedUnit, row.faixa, row.rotulo, 'saidas', compF.selecionadas) },
                    { chave: 'saldo', nome: 'Saldo', cor: '#59239B', ajuda: 'Entradas menos saídas de cada ponto do gráfico. Abaixo de zero: saiu mais do que entrou naquele dia ou mês.' },
                    { chave: 'acumulado', nome: 'Saldo acumulado', cor: '#F2900C', tracejada: true, ajuda: 'O saldo somado desde o começo do período escolhido. Mostra se, no conjunto, sobrou ou faltou dinheiro até aquele ponto.' },
                  ]}
                />
                {compChartData.length > 0 && (() => {
                  const e = compChartData.reduce((t, r) => t + r.entradas, 0)
                  const sd = compChartData.reduce((t, r) => t + r.saidas, 0)
                  const melhor = compChartData.reduce((m, r) => (r.saldo > m.saldo ? r : m), compChartData[0])
                  const pior = compChartData.reduce((m, r) => (r.saldo < m.saldo ? r : m), compChartData[0])
                  return (
                    <p className="text-xs text-muted mt-2">
                      No período: entraram {currency(e)}, saíram {currency(sd)}, saldo de {currency(e - sd)}. Melhor: {melhor.rotulo} ({currency(melhor.saldo)}). Pior: {pior.rotulo} ({currency(pior.saldo)}).
                    </p>
                  )
                })()}
              </Card>
            </>
          )}
          {sub === 'unidades' && <ComparaUnidades unitDbIds={unitDbIds} />}
          {sub === 'mes' && <ComparaMesAno unitId={selectedUnit === 'todas' ? null : unitDbIds[selectedUnit]?.unitId ?? null} />}
          {sub === 'ano' && <ComparaAnos unitId={selectedUnit === 'todas' ? null : unitDbIds[selectedUnit]?.unitId ?? null} />}
        </>
      )}

      {editandoFixa && <EditarRepeticao rec={editandoFixa} onClose={() => setEditandoFixa(null)} onSaved={loadAll} />}

      {purchaseDeletion && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setPurchaseDeletion(null)} />
          <div className="relative w-full max-w-md bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto overscroll-contain">
            <h2 className="text-lg font-display font-semibold mb-1">Excluir compra já consumida</h2>
            <p className="text-sm text-muted mb-3">{purchaseDeletion.error}</p>
            <p className="text-sm mb-3">Se continuar, o estoque desse item vai a zero (nunca fica negativo) e a justificativa fica registrada no histórico.</p>
            <textarea
              value={purchaseDeletion.justification}
              onChange={(e) => setPurchaseDeletion((prev) => (prev ? { ...prev, justification: e.target.value } : prev))}
              rows={2}
              placeholder="Justificativa (obrigatória)"
              className="w-full border border-line rounded-lg px-3 py-2 text-sm"
            />
            <div className="flex gap-2 mt-3">
              <Button type="button" variant="secondary" className="flex-1 justify-center" onClick={() => setPurchaseDeletion(null)}>Cancelar</Button>
              <Button
                type="button"
                className="flex-1 justify-center"
                disabled={!purchaseDeletion.justification.trim()}
                onClick={() => removeStockPurchase(purchaseDeletion.expense, purchaseDeletion.justification.trim())}
              >
                Excluir mesmo assim
              </Button>
            </div>
          </div>
        </div>
      )}

      {fluxoDetalhe && (() => {
        const entrada = fluxoDetalhe.tipo === 'entradas'
        const cor = entrada ? 'text-teal' : 'text-danger'
        const grupos = new Map<string, ItemDetalhe[]>()
        for (const it of fluxoDetalhe.itens) grupos.set(it.categoria, [...(grupos.get(it.categoria) ?? []), it])
        const somar = (l: ItemDetalhe[]) => l.reduce((s, i) => s + i.valor, 0)
        const ordem = [...grupos.entries()].sort((a, b) => somar(b[1]) - somar(a[1]))
        return (
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
            <div className="absolute inset-0 bg-ink/40" onClick={() => setFluxoDetalhe(null)} />
            <div className="relative w-full max-w-lg bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto">
              <div className="flex items-center justify-between mb-1">
                <h2 className="text-lg font-display font-semibold">
                  {entrada ? 'Entradas' : 'Saídas'} — {fluxoDetalhe.mesLabel}
                </h2>
                <button onClick={() => setFluxoDetalhe(null)} className="text-muted hover:text-ink" aria-label="Fechar">
                  <X className="w-5 h-5" />
                </button>
              </div>
              <p className="text-xs text-muted mb-4">
                {fluxoDetalhe.filtrado ? 'Só as categorias marcadas no filtro do gráfico.' : 'Todas as categorias.'}
                {!entrada && ' Contas entram pela data do pagamento; custos das festas, pela data da festa.'}
              </p>

              {fluxoDetalhe.loading ? (
                <p className="text-sm text-muted py-6 text-center">Carregando...</p>
              ) : fluxoDetalhe.itens.length === 0 ? (
                <p className="text-sm text-muted py-4 text-center">Nenhum lançamento neste período{fluxoDetalhe.filtrado ? ' nas categorias marcadas' : ''}.</p>
              ) : (
                <div className="space-y-4">
                  {ordem.map(([cat, lista]) => (
                    <div key={cat}>
                      <div className="flex items-center justify-between mb-1.5">
                        <p className="text-xs text-muted font-semibold">{cat} <span className="font-normal">({lista.length})</span></p>
                        <p className={`text-xs font-semibold ${cor}`}>{currency(somar(lista))}</p>
                      </div>
                      <ul className="divide-y divide-line">
                        {lista.map((it) => (
                          <li key={it.id} className="py-2 flex items-start justify-between gap-3 text-sm">
                            <div className="min-w-0">
                              <p className="font-medium">{it.descricao}</p>
                              <p className="text-xs text-muted">{it.detalhe}</p>
                            </div>
                            <span className={`whitespace-nowrap ${cor}`}>{currency(it.valor)}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ))}
                  <div className="flex items-center justify-between pt-3 border-t border-line text-sm font-medium">
                    <span>Total ({fluxoDetalhe.itens.length} lançamento{fluxoDetalhe.itens.length === 1 ? '' : 's'})</span>
                    <span className={cor}>{currency(somar(fluxoDetalhe.itens))}</span>
                  </div>
                </div>
              )}
            </div>
          </div>
        )
      })()}

      {editandoEntrada && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setEditandoEntrada(null)} />
          <div className="relative w-full max-w-md bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-display font-semibold">Editar entrada lançada à mão</h2>
              <button onClick={() => setEditandoEntrada(null)} className="text-muted hover:text-ink" aria-label="Fechar">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={salvarEdicaoEntrada} className="space-y-3">
              <div>
                <label className="block text-xs text-muted mb-1">Tipo de entrada</label>
                {novoTipoEntrada === null ? (
                  <select
                    value={editandoEntrada.tipo}
                    onChange={(e) => (e.target.value === '__nova__' ? setNovoTipoEntrada('') : setEditandoEntrada({ ...editandoEntrada, tipo: e.target.value }))}
                    className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                  >
                    {(listaTiposEntrada.includes(editandoEntrada.tipo) ? listaTiposEntrada : [editandoEntrada.tipo, ...listaTiposEntrada]).map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                    <option value="__nova__">+ Nova categoria…</option>
                  </select>
                ) : (
                  <div className="flex gap-1.5">
                    <input
                      autoFocus
                      value={novoTipoEntrada}
                      onChange={(e) => setNovoTipoEntrada(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') { e.preventDefault(); criarTipoEntrada() }
                        if (e.key === 'Escape') setNovoTipoEntrada(null)
                      }}
                      placeholder="Nome do tipo de entrada"
                      maxLength={60}
                      className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                    />
                    <button type="button" onClick={criarTipoEntrada} disabled={!novoTipoEntrada.trim()} className="px-3 rounded-lg bg-purple text-white text-xs font-medium disabled:opacity-50">Criar</button>
                    <button type="button" onClick={() => setNovoTipoEntrada(null)} className="text-muted hover:text-ink px-1 text-xs" aria-label="Cancelar tipo novo">✕</button>
                  </div>
                )}
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Descrição (opcional)</label>
                <input
                  type="text"
                  value={editandoEntrada.descricao}
                  onChange={(e) => setEditandoEntrada({ ...editandoEntrada, descricao: e.target.value })}
                  placeholder="Ex: aluguel do salão para evento da escola"
                  className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-muted mb-1">Valor</label>
                  <input
                    inputMode="decimal"
                    value={editandoEntrada.valor}
                    onChange={(e) => setEditandoEntrada({ ...editandoEntrada, valor: e.target.value })}
                    className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-muted mb-1">Recebido em</label>
                  <input
                    type="date"
                    value={editandoEntrada.data}
                    onChange={(e) => setEditandoEntrada({ ...editandoEntrada, data: e.target.value })}
                    className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-muted mb-1">Forma</label>
                  <select
                    value={editandoEntrada.forma}
                    onChange={(e) => setEditandoEntrada({ ...editandoEntrada, forma: e.target.value })}
                    className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                  >
                    {PAYMENT_METHODS.map((m) => (
                      <option key={m} value={m}>{PAYMENT_METHOD_LABEL[m]}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-muted mb-1">Unidade</label>
                  <select
                    value={editandoEntrada.unit}
                    onChange={(e) => setEditandoEntrada({ ...editandoEntrada, unit: e.target.value })}
                    className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                  >
                    {UNITS.map((u) => (
                      <option key={u.id} value={u.id}>{u.name}</option>
                    ))}
                  </select>
                </div>
              </div>
              {erroEntrada && <p className="text-sm bg-danger-light text-danger rounded-lg px-3 py-2">{erroEntrada}</p>}
              <Button type="submit" className="w-full justify-center mt-2" disabled={salvandoEntrada}>
                {salvandoEntrada ? 'Salvando...' : 'Salvar alterações'}
              </Button>
            </form>
          </div>
        </div>
      )}

      {editingExpense && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setEditingExpense(null)} />
          <div className="relative w-full max-w-md bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-display font-semibold">Editar conta a pagar</h2>
              <button onClick={() => setEditingExpense(null)} className="text-muted hover:text-ink">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEditExpense} className="space-y-3">
              <div>
                <label className="block text-xs text-muted mb-1">Descrição</label>
                <input
                  type="text"
                  value={editDescription}
                  onChange={(e) => setEditDescription(e.target.value)}
                  className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Fornecedor (opcional)</label>
                <input
                  type="text"
                  value={editSupplier}
                  onChange={(e) => setEditSupplier(e.target.value)}
                  className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-muted mb-1">Categoria</label>
                  {editNovaCat === null ? (
                    <select
                      value={editCategory}
                      onChange={(e) => {
                        if (e.target.value === '__nova__') setEditNovaCat('')
                        else setEditCategory(e.target.value)
                      }}
                      className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                    >
                      {listaCategoriasDespesa.map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                      <option value="__nova__">+ Nova categoria…</option>
                    </select>
                  ) : (
                    <div className="flex gap-1.5">
                      <input
                        autoFocus
                        value={editNovaCat}
                        onChange={(e) => setEditNovaCat(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') { e.preventDefault(); criarCategoriaEdicao() }
                          if (e.key === 'Escape') setEditNovaCat(null)
                        }}
                        placeholder="Nome da categoria"
                        maxLength={60}
                        className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                      />
                      <button type="button" onClick={criarCategoriaEdicao} disabled={!editNovaCat.trim()} className="px-3 rounded-lg bg-purple text-white text-xs font-medium disabled:opacity-50">Criar</button>
                      <button type="button" onClick={() => setEditNovaCat(null)} className="text-muted hover:text-ink px-1 text-xs" aria-label="Cancelar categoria nova">✕</button>
                    </div>
                  )}
                </div>
                <div>
                  <label className="block text-xs text-muted mb-1">Valor</label>
                  <input
                    type="number"
                    value={editAmount}
                    onChange={(e) => setEditAmount(e.target.value)}
                    className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-muted mb-1">Vencimento</label>
                  <input
                    type="date"
                    value={editDueDate}
                    onChange={(e) => setEditDueDate(e.target.value)}
                    className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-muted mb-1">Status</label>
                  <select
                    value={editStatus}
                    onChange={(e) => setEditStatus(e.target.value as PayableStatus)}
                    className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                  >
                    {(Object.keys(statusLabel) as PayableStatus[]).map((s) => (
                      <option key={s} value={s}>{statusLabel[s]}</option>
                    ))}
                  </select>
                </div>
              </div>
              <label className="flex items-start gap-2 text-sm cursor-pointer">
                <input
                  type="checkbox"
                  checked={editCoversFestaCosts}
                  onChange={(e) => setEditCoversFestaCosts(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Paga custos que já estão lançados nas festas
                  <span className="block text-xs text-muted">Marcada, a conta não entra nos totais (evita contar em dobro).</span>
                </span>
              </label>
              {editStatus === 'pago' && (
                <div className="grid grid-cols-2 gap-3 pt-2 border-t border-line">
                  <div>
                    <label className="block text-xs text-muted mb-1">Forma de pagamento</label>
                    <select
                      value={editPaymentMethod}
                      onChange={(e) => setEditPaymentMethod(e.target.value as PaymentMethod)}
                      className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                    >
                      {PAYMENT_METHODS.map((m) => (
                        <option key={m} value={m}>{PAYMENT_METHOD_LABEL[m]}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs text-muted mb-1">Data do pagamento</label>
                    <input
                      type="date"
                      value={editPaidDate}
                      onChange={(e) => setEditPaidDate(e.target.value)}
                      className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                    />
                  </div>
                </div>
              )}
              <Button type="submit" className="w-full justify-center mt-2" disabled={savingEditExpense}>
                {savingEditExpense ? 'Salvando...' : 'Salvar alterações'}
              </Button>
            </form>
          </div>
        </div>
      )}
    </div>
  )
}
