import { useEffect, useMemo, useState } from 'react'
import { InstallmentNotices } from '../components/InstallmentNotices'
import { useSearchParams, useNavigate, Link } from 'react-router-dom'
import { addDays, format, parseISO, differenceInCalendarDays, differenceInCalendarMonths } from 'date-fns'
import { AlertTriangle, Sparkles, BellRing, ArrowLeftRight } from 'lucide-react'
import { Card } from '../components/ui/Card'
import { Badge } from '../components/ui/Badge'
import { DashboardMascot } from '../components/mascot/DashboardMascot'
import { QuickActionsBar } from '../components/layout/QuickActionsBar'
import { PortalNotices } from '../components/PortalNotices'
import { AgendaNotices } from '../components/AgendaNotices'
import { FestasPorMesChart } from '../components/FestasPorMesChart'
import { useAuth } from '../lib/AuthContext'
import { BrandLogo } from '../components/BrandLogo'
import { useCompany } from '../lib/CompanyContext'
import { moduloLigado } from '../lib/modules'
import { loadLegacyMenuFields } from '../lib/menuSections'
import { useUnit, UNITS, allUnitsLabel } from '../lib/UnitContext'
import { supabase } from '../lib/supabaseClient'
import { describeAudit, type AuditEntry } from '../lib/auditLabels'
import { currentMonthValue, monthBounds, daysInMonth } from '../lib/monthUtils'
import { loadMonthByUnit, loadExpectedRemainingByUnit, loadSerieByUnit, type MonthResult } from '../lib/financeAggregates'
import { faixasDoPeriodo, descreverPeriodo } from '../lib/periodo'
import { PeriodoGrafico, GraficoSerie, usePeriodo } from '../components/PeriodoGrafico'

const CLOSED_STATUSES = ['confirmada', 'sinal_pago', 'quitada']

function currency(v: number) {
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

// Anima o número subindo de 0 até o valor real quando ele muda — só efeito
// visual, não atrasa nada (o valor de verdade já chegou, só a exibição sobe).
function useCountUp(target: number, duration = 900) {
  const [value, setValue] = useState(0)
  useEffect(() => {
    let raf: number
    const start = performance.now()
    function tick(now: number) {
      const progress = Math.min(1, (now - start) / duration)
      const eased = 1 - Math.pow(1 - progress, 3)
      setValue(target * eased)
      if (progress < 1) raf = requestAnimationFrame(tick)
    }
    raf = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(raf)
  }, [target, duration])
  return value
}

interface SaldoPendente {
  id: string
  cliente: string
  data: string
  eventDateIso: string
  saldo: number
}

interface AtividadeEntry {
  id: string
  usuario: string
  acao: string
  quando: string
}

interface PendenciaFesta {
  id: string
  cliente: string
  data: string
  diasRestantes: number
  faltando: string[]
}

interface ReativacaoProxima {
  id: string
  cliente: string
  childName: string
  mesesFaltam: number
}

interface LembreteObservacao {
  id: string
  texto: string
  remindOn: string
  reservationId: string
  cliente: string
  dataFesta: string
}

interface ContaAPagar {
  id: string
  descricao: string
  fornecedor: string | null
  valor: number
  vencimento: string
  diasParaVencer: number
  vencida: boolean
}

// Mesma lógica da tela de Reativação: próxima ocorrência do aniversário da
// criança a partir de hoje (já rolando pro ano que vem se já passou este ano).
function nextBirthdayOccurrence(birthdayIso: string, today: Date) {
  const bday = parseISO(birthdayIso)
  let next = new Date(today.getFullYear(), bday.getMonth(), bday.getDate())
  if (differenceInCalendarDays(next, today) < 0) {
    next = new Date(today.getFullYear() + 1, bday.getMonth(), bday.getDate())
  }
  return next
}

export function Dashboard() {
  const { selectedUnit, unitDbIds, unitDbIdsLoading } = useUnit()
  // Faturamento recebido por unidade, no período escolhido.
  const fatP = usePeriodo('painel-faturamento', 6, 'barras')
  useEffect(() => {
    if (unitDbIdsLoading) return
    const unitIdBySlug: Record<string, string> = {}
    for (const u of UNITS) if (unitDbIds[u.id]) unitIdBySlug[u.id] = unitDbIds[u.id].unitId
    const faixas = faixasDoPeriodo(fatP.periodo)
    let vivo = true
    loadSerieByUnit(faixas, unitIdBySlug).then((dados) => {
      if (!vivo) return
      setFaturamentoMensal(faixas.map((f, i) => {
        const entry: Record<string, string | number> = { rotulo: f.rotulo }
        for (const slug of Object.keys(unitIdBySlug)) entry[slug] = dados[i]?.[slug]?.receita ?? 0
        return entry
      }))
    })
    return () => { vivo = false }
  }, [fatP.periodo, unitDbIds, unitDbIdsLoading])
  const { profile } = useAuth()
  const navigate = useNavigate()
  const [searchParams, setSearchParams] = useSearchParams()
  const acessoNegado = searchParams.get('acesso_negado') === '1'
  const [loading, setLoading] = useState(true)
  const [byUnit, setByUnit] = useState<Record<string, MonthResult>>({})
  const [previstoByUnit, setPrevistoByUnit] = useState<Record<string, number>>({})
  const [festasConfirmadasByUnit, setFestasConfirmadasByUnit] = useState<Record<string, number>>({})
  const [ocupacaoByUnit, setOcupacaoByUnit] = useState<Record<string, number>>({})
  const [cacByUnit, setCacByUnit] = useState<Record<string, number>>({})
  const [faturamentoMensal, setFaturamentoMensal] = useState<Record<string, string | number>[]>([])
  const [saldosPendentes, setSaldosPendentes] = useState<SaldoPendente[]>([])
  const [atividade, setAtividade] = useState<AtividadeEntry[]>([])
  const [goalsByUnit, setGoalsByUnit] = useState<Record<string, number>>({})
  const [pendenciasFesta, setPendenciasFesta] = useState<PendenciaFesta[]>([])
  const [reativacoesProximas, setReativacoesProximas] = useState<ReativacaoProxima[]>([])
  const [contasAPagar, setContasAPagar] = useState<ContaAPagar[]>([])
  const [lembretes, setLembretes] = useState<LembreteObservacao[]>([])
  // Acertos entre unidades pendentes, somados por direção (quem paga → quem recebe).
  const [acertosPendentes, setAcertosPendentes] = useState<{ de: string; para: string; total: number; count: number }[]>([])

  const unitIds = selectedUnit === 'todas' ? UNITS.map((u) => u.id) : [selectedUnit]
  const { brand } = useCompany()
  const unitLabel = selectedUnit === 'todas' ? allUnitsLabel() : UNITS.find((u) => u.id === selectedUnit)?.name

  useEffect(() => {
    if (unitDbIdsLoading) return
    const nomePorId: Record<string, string> = {}
    for (const u of UNITS) if (unitDbIds[u.id]) nomePorId[unitDbIds[u.id].unitId] = u.name
    supabase
      .from('unit_settlements')
      .select('from_unit_id, to_unit_id, amount')
      .eq('status', 'pendente')
      .then(({ data }) => {
        const map = new Map<string, { de: string; para: string; total: number; count: number }>()
        for (const r of data ?? []) {
          const k = r.to_unit_id + '>' + r.from_unit_id
          const cur = map.get(k) ?? { de: nomePorId[r.to_unit_id] ?? '', para: nomePorId[r.from_unit_id] ?? '', total: 0, count: 0 }
          cur.total += Number(r.amount)
          cur.count += 1
          map.set(k, cur)
        }
        setAcertosPendentes(Array.from(map.values()))
      })
  }, [unitDbIdsLoading, unitDbIds])

  useEffect(() => {
    if (!unitDbIdsLoading) loadAll()
  }, [unitDbIdsLoading, unitDbIds])

  async function loadAll() {
    setLoading(true)
    // Garante que as despesas fixas do mês já viraram lançamento pendente,
    // mesmo que ninguém tenha aberto o Financeiro ainda este mês.
    await supabase.rpc('ensure_recurring_expenses_current_month')
    const unitIdBySlug: Record<string, string> = {}
    for (const u of UNITS) if (unitDbIds[u.id]) unitIdBySlug[u.id] = unitDbIds[u.id].unitId
    const slugByUnitId: Record<string, string> = {}
    for (const slug of Object.keys(unitIdBySlug)) slugByUnitId[unitIdBySlug[slug]] = slug

    const currentMonth = currentMonthValue()
    const { startIso, endIso } = monthBounds(currentMonth)

    const [monthData, { data: confirmedData }, { data: allMonthReservations }, { data: spendData }, { data: goalsData }] = await Promise.all([
      loadMonthByUnit(currentMonth, unitIdBySlug),
      supabase.from('reservations').select('id, unit_id').in('status', CLOSED_STATUSES).gte('event_date', startIso).lt('event_date', endIso),
      supabase.from('reservations').select('unit_id, event_date').neq('status', 'cancelada').gte('event_date', startIso).lt('event_date', endIso),
      supabase.from('marketing_spend').select('amount, unit_id').eq('month', startIso),
      supabase.from('unit_goals').select('unit_id, goal_amount').eq('month', startIso),
    ])
    setByUnit(monthData)

    const goalsBySlug: Record<string, number> = {}
    for (const g of goalsData ?? []) {
      const slug = slugByUnitId[g.unit_id]
      if (slug) goalsBySlug[slug] = Number(g.goal_amount)
    }
    setGoalsByUnit(goalsBySlug)

    const confirmadasBySlug: Record<string, number> = {}
    for (const r of confirmedData ?? []) {
      const slug = slugByUnitId[r.unit_id]
      if (slug) confirmadasBySlug[slug] = (confirmadasBySlug[slug] ?? 0) + 1
    }
    setFestasConfirmadasByUnit(confirmadasBySlug)

    const datesBySlug: Record<string, Set<string>> = {}
    for (const r of allMonthReservations ?? []) {
      const slug = slugByUnitId[r.unit_id]
      if (!slug) continue
      if (!datesBySlug[slug]) datesBySlug[slug] = new Set()
      datesBySlug[slug].add(r.event_date)
    }
    const totalDays = daysInMonth(currentMonth)
    const ocupacao: Record<string, number> = {}
    for (const slug of Object.keys(unitIdBySlug)) ocupacao[slug] = ((datesBySlug[slug]?.size ?? 0) / totalDays) * 100
    setOcupacaoByUnit(ocupacao)

    const spendBySlug: Record<string, number> = {}
    for (const s of spendData ?? []) {
      const slug = slugByUnitId[s.unit_id]
      if (slug) spendBySlug[slug] = (spendBySlug[slug] ?? 0) + Number(s.amount)
    }
    const cac: Record<string, number> = {}
    for (const slug of Object.keys(unitIdBySlug)) {
      const fechadas = confirmadasBySlug[slug] ?? 0
      cac[slug] = fechadas > 0 ? (spendBySlug[slug] ?? 0) / fechadas : 0
    }
    setCacByUnit(cac)

    const previsto: Record<string, number> = {}
    for (const slug of Object.keys(unitIdBySlug)) {
      previsto[slug] = await loadExpectedRemainingByUnit(currentMonth, { [slug]: unitIdBySlug[slug] })
    }
    setPrevistoByUnit(previsto)


    const in7days = format(addDays(new Date(), 7), 'yyyy-MM-dd')
    const today = format(new Date(), 'yyyy-MM-dd')
    const { data: upcoming } = await supabase
      .from('reservations')
      .select('id, event_date, unit_id, final_value, client:clients(name), payments(amount)')
      .in('unit_id', Object.values(unitIdBySlug))
      .neq('status', 'cancelada')
      .gte('event_date', today)
      .lte('event_date', in7days)
      .order('event_date')

    setSaldosPendentes(
      (upcoming ?? [])
        .map((r: any) => {
          const pago = (r.payments ?? []).reduce((s: number, p: any) => s + Number(p.amount), 0)
          return {
            id: r.id,
            cliente: r.client?.name ?? '—',
            data: format(parseISO(r.event_date), 'dd/MM'),
            eventDateIso: r.event_date,
            saldo: Number(r.final_value) - pago,
          }
        })
        .filter((r) => r.saldo > 0.005),
    )

    const in14days = format(addDays(new Date(), 14), 'yyyy-MM-dd')
    const camposCardapio = await loadLegacyMenuFields()
    const { data: proximasFestas } = await supabase
      .from('reservations')
      .select('id, event_date, theme, child_name, child_age, hot_dish_flavors, cake_flavor, unit_id, client:clients(name)')
      .in('unit_id', Object.values(unitIdBySlug))
      .neq('status', 'cancelada')
      .gte('event_date', today)
      .lte('event_date', in14days)
      .order('event_date')

    setPendenciasFesta(
      (proximasFestas ?? [])
        .map((r: any) => {
          const faltando: string[] = []
          if (!r.theme) faltando.push('tema')
          if (!r.child_name) faltando.push('nome do aniversariante')
          if (r.child_age == null) faltando.push('idade')
          if (camposCardapio.has('hot_dish_flavors') && !r.hot_dish_flavors) faltando.push('sabor do prato quente')
          if (camposCardapio.has('cake_flavor') && !r.cake_flavor) faltando.push('sabor do bolo')
          return {
            id: r.id,
            cliente: r.client?.name ?? '—',
            data: format(parseISO(r.event_date), 'dd/MM'),
            diasRestantes: differenceInCalendarDays(parseISO(r.event_date), new Date()),
            faltando,
          }
        })
        .filter((p) => p.faltando.length > 0),
    )

    const [{ data: reactivationClients }, { data: allReservations }] = await Promise.all([
      supabase.from('clients').select('id, name, child_name, child_birthday').not('child_birthday', 'is', null).neq('reactivation_status', 'sem_interesse'),
      supabase.from('reservations').select('client_id, event_date').neq('status', 'cancelada'),
    ])
    const reservationYearsByClient: Record<string, Set<number>> = {}
    for (const r of allReservations ?? []) {
      const year = parseISO(r.event_date).getFullYear()
      if (!reservationYearsByClient[r.client_id]) reservationYearsByClient[r.client_id] = new Set()
      reservationYearsByClient[r.client_id].add(year)
    }
    const hojeReativacao = new Date()
    setReativacoesProximas(
      (reactivationClients ?? [])
        .map((c) => {
          const proximo = nextBirthdayOccurrence(c.child_birthday as string, hojeReativacao)
          const mesesFaltam = differenceInCalendarMonths(proximo, hojeReativacao)
          const jaTemFesta = reservationYearsByClient[c.id]?.has(proximo.getFullYear()) ?? false
          return { id: c.id, cliente: c.name, childName: c.child_name ?? '', mesesFaltam, jaTemFesta }
        })
        .filter((c) => [1, 2, 3].includes(c.mesesFaltam) && !c.jaTemFesta)
        .sort((a, b) => a.mesesFaltam - b.mesesFaltam),
    )

    const { data: expensesData } = await supabase
      .from('expenses')
      .select('id, description, supplier, amount, due_date, unit_id')
      .in('status', ['a_vencer', 'atrasado'])
      .lte('due_date', in14days)
      .in('unit_id', Object.values(unitIdBySlug))
    setContasAPagar(
      (expensesData ?? [])
        .map((e) => ({
          id: e.id,
          descricao: e.description ?? e.supplier ?? 'Despesa',
          fornecedor: e.supplier,
          valor: Number(e.amount),
          vencimento: format(parseISO(e.due_date), 'dd/MM'),
          diasParaVencer: differenceInCalendarDays(parseISO(e.due_date), new Date()),
          vencida: e.due_date < today,
        }))
        .sort((a, b) => a.diasParaVencer - b.diasParaVencer),
    )

    // Observações com lembrete: aparecem a partir da data escolhida até alguém
    // marcar como concluído.
    const { data: notesData } = await supabase
      .from('reservation_notes')
      .select('id, body, remind_on, reservation:reservations(id, event_date, unit_id, client:clients(name))')
      .eq('reminder_done', false)
      .not('remind_on', 'is', null)
      .lte('remind_on', today)
      .order('remind_on')
    const allowedUnitIds = new Set(Object.values(unitIdBySlug))
    setLembretes(
      (notesData ?? [])
        .filter((n: any) => n.reservation && allowedUnitIds.has(n.reservation.unit_id))
        .map((n: any) => ({
          id: n.id,
          texto: n.body,
          remindOn: n.remind_on,
          reservationId: n.reservation.id,
          cliente: n.reservation.client?.name ?? '—',
          dataFesta: format(parseISO(n.reservation.event_date), 'dd/MM'),
        })),
    )

    const { data: auditData } = await supabase
      .from('audit_log')
      .select('id, created_at, user_name, action, entity, details')
      .order('created_at', { ascending: false })
      .limit(40)
    setAtividade(
      ((auditData ?? []) as AuditEntry[])
        .map((a) => ({ a, desc: describeAudit(a) }))
        .filter(({ a, desc }) => a.action !== 'alterou' || desc.changes.length > 0)
        .slice(0, 10)
        .map(({ a, desc }) => ({
          id: a.id,
          usuario: desc.who,
          acao: desc.changes.length > 0 ? `${desc.text} (${desc.changes.join('; ')})` : desc.text,
          quando: new Date(a.created_at).toLocaleString('pt-BR'),
        })),
    )

    setLoading(false)
  }

  async function concluirLembrete(noteId: string) {
    const previous = lembretes
    setLembretes((prev) => prev.filter((l) => l.id !== noteId))
    const { error } = await supabase.from('reservation_notes').update({ reminder_done: true }).eq('id', noteId)
    if (error) setLembretes(previous)
  }

  const stats = useMemo(() => {
    let faturamentoRecebido = 0
    let faturamentoPrevisto = 0
    let festasConfirmadas = 0
    let ocupacaoSum = 0
    let cacSum = 0
    let ticketSum = 0
    for (const id of unitIds) {
      faturamentoRecebido += byUnit[id]?.receita ?? 0
      faturamentoPrevisto += previstoByUnit[id] ?? 0
      festasConfirmadas += festasConfirmadasByUnit[id] ?? 0
      ocupacaoSum += ocupacaoByUnit[id] ?? 0
      cacSum += cacByUnit[id] ?? 0
      ticketSum += byUnit[id]?.ticketMedio ?? 0
    }
    return {
      faturamentoRecebido,
      faturamentoPrevisto,
      festasConfirmadas,
      taxaOcupacao: unitIds.length > 0 ? ocupacaoSum / unitIds.length : 0,
      cacMedio: unitIds.length > 0 ? cacSum / unitIds.length : 0,
      ticketMedio: unitIds.length > 0 ? ticketSum / unitIds.length : 0,
    }
  }, [unitIds, byUnit, previstoByUnit, festasConfirmadasByUnit, ocupacaoByUnit, cacByUnit])

  const goalProgress = useMemo(
    () =>
      unitIds.map((id) => {
        const meta = goalsByUnit[id] ?? 0
        const atual = byUnit[id]?.receita ?? 0
        const pct = meta > 0 ? Math.min(100, (atual / meta) * 100) : 0
        return { id, name: UNITS.find((u) => u.id === id)?.name ?? id, meta, atual, pct, falta: Math.max(meta - atual, 0) }
      }),
    [unitIds, goalsByUnit, byUnit],
  )

  const faturamentoAnimado = useCountUp(stats.faturamentoRecebido)
  const festasAnimadas = useCountUp(stats.festasConfirmadas, 700)
  const ocupacaoAnimada = useCountUp(stats.taxaOcupacao, 700)
  const cacAnimado = useCountUp(stats.cacMedio)
  const ticketAnimado = useCountUp(stats.ticketMedio)

  // Administrador e Financeiro veem os avisos de dinheiro primeiro.
  const avisosFinanceiroNoTopo = !!profile?.role?.isAdmin || /financeir/i.test(profile?.role?.name ?? '')

  const saldoEmAbertoCard = (
    <Card title="Saldo em aberto (próximos 7 dias)">
      <ul className="divide-y divide-line">
        {saldosPendentes.map((p) => (
          <li key={p.id} className="py-3 flex items-center justify-between">
            <div>
              <p className="text-sm font-medium">{p.cliente}</p>
              <p className="text-xs text-muted">Festa em {p.data}</p>
            </div>
            <div className="text-right">
              <p className="text-sm font-medium">{currency(p.saldo)}</p>
              <Badge tone="amber">saldo devedor</Badge>
            </div>
          </li>
        ))}
        {saldosPendentes.length === 0 && <p className="text-sm text-muted py-2">Nada em aberto essa semana.</p>}
      </ul>
    </Card>
  )

  return (
    <div className="space-y-6">
      {brand.mascotEnabled && <DashboardMascot />}
      {acessoNegado && (
        <div className="bg-amber-light text-amber text-sm rounded-lg px-4 py-2.5 flex items-center justify-between gap-3">
          Seu perfil não tem acesso a essa página.
          <button onClick={() => setSearchParams({}, { replace: true })} className="text-amber font-medium shrink-0">
            Ok
          </button>
        </div>
      )}

      <div className="relative overflow-hidden rounded-card bg-brand-mesh px-6 py-7 text-white shadow-xl">
        <span className="pointer-events-none absolute -top-8 right-10 w-32 h-32 rounded-full bg-green/20 blur-3xl animate-float-slow" />
        <span className="pointer-events-none absolute bottom-0 left-1/3 w-24 h-24 rounded-full bg-orange/20 blur-3xl animate-float-slow" style={{ animationDelay: '2s' }} />
        <div className="relative flex items-center gap-4">
          <BrandLogo className="w-14 h-14 rounded-full shadow-lg ring-2 ring-white/20 hover:animate-logo-drift shrink-0 text-lg" />
          <div>
            <h1 className="text-2xl font-display font-semibold">Painel</h1>
            <p className="text-sm text-white/70 mt-0.5">{unitLabel} · mês atual</p>
          </div>
        </div>
      </div>

      {avisosFinanceiroNoTopo && !loading && (
        <section className="space-y-4" aria-label="Avisos do financeiro">
          <p className="text-xs font-semibold text-muted uppercase tracking-wide -mb-1">Financeiro</p>
          <PortalNotices mode="financeiro" />
          {acertosPendentes.length > 0 && (
            <Card className="border-orange/50 bg-orange-light">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2 text-sm">
                  <ArrowLeftRight className="w-4 h-4 text-orange mt-0.5" />
                  <div>
                    <p className="font-medium">Acertos entre unidades pendentes</p>
                    {acertosPendentes.map((a) => (
                      <p key={a.de + a.para} className="text-xs text-ink/80">
                        {a.de} precisa enviar {a.total.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} para {a.para} ({a.count} transferência{a.count > 1 ? 's' : ''})
                      </p>
                    ))}
                  </div>
                </div>
                <Link to="/acertos-entre-unidades" className="text-sm font-medium text-purple">Ver acertos →</Link>
              </div>
            </Card>
          )}
          {contasAPagar.length > 0 && (
            <Card className={contasAPagar.some((c) => c.vencida) ? 'border-danger/50 bg-danger-light' : 'border-amber/40 bg-amber-light'}>
              <div className="flex items-center gap-2 mb-3">
                <AlertTriangle className={`w-4 h-4 ${contasAPagar.some((c) => c.vencida) ? 'text-danger' : 'text-amber'}`} />
                <p className="text-sm font-medium text-ink/80">
                  {contasAPagar.length} conta{contasAPagar.length > 1 ? 's' : ''} a pagar nos próximos 14 dias
                </p>
              </div>
              <ul className="divide-y divide-line/60">
                {contasAPagar.map((c) => (
                  <li key={c.id} className="py-2.5 flex items-center justify-between gap-3">
                    <button onClick={() => navigate('/financeiro')} className="text-left min-w-0">
                      <p className="text-sm font-medium truncate">{c.descricao}{c.fornecedor ? ` — ${c.fornecedor}` : ''}</p>
                      <p className="text-xs text-muted">{currency(c.valor)} · vence {c.vencimento}</p>
                    </button>
                    <Badge tone={c.vencida ? 'danger' : 'amber'}>
                      {c.vencida ? 'Venceu' : c.diasParaVencer === 0 ? 'Vence hoje' : c.diasParaVencer === 1 ? 'Vence amanhã' : `${c.diasParaVencer} dias`}
                    </Badge>
                  </li>
                ))}
              </ul>
            </Card>
          )}
          {saldosPendentes.length > 0 && saldoEmAbertoCard}
        </section>
      )}

      <div>
        <p className="text-xs font-semibold text-muted uppercase tracking-wide mb-2">Ações rápidas</p>
        <QuickActionsBar size="large" />
      </div>

      {loading ? (
        <Card><p className="text-sm text-muted py-6 text-center">Carregando...</p></Card>
      ) : (
        <>
          <AgendaNotices />
          <InstallmentNotices />
          <PortalNotices mode={avisosFinanceiroNoTopo ? 'operacao' : 'all'} />
          {!avisosFinanceiroNoTopo && (
            <>
          {acertosPendentes.length > 0 && (
            <Card className="border-orange/50 bg-orange-light">
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex items-start gap-2 text-sm">
                  <ArrowLeftRight className="w-4 h-4 text-orange mt-0.5" />
                  <div>
                    <p className="font-medium">Acertos entre unidades pendentes</p>
                    {acertosPendentes.map((a) => (
                      <p key={a.de + a.para} className="text-xs text-ink/80">
                        {a.de} precisa enviar {a.total.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} para {a.para} ({a.count} transferência{a.count > 1 ? 's' : ''})
                      </p>
                    ))}
                  </div>
                </div>
                <Link to="/acertos-entre-unidades" className="text-sm font-medium text-purple">Ver acertos →</Link>
              </div>
            </Card>
          )}
            </>
          )}
          {lembretes.length > 0 && (
            <Card className="border-purple/40 bg-purple-light">
              <div className="flex items-center gap-2 mb-3">
                <BellRing className="w-4 h-4 text-purple-dark" />
                <p className="text-sm font-medium text-purple-dark">
                  {lembretes.length} lembrete{lembretes.length > 1 ? 's' : ''} de observações das festas
                </p>
              </div>
              <ul className="divide-y divide-purple/10">
                {lembretes.map((l) => (
                  <li key={l.id} className="py-2.5 flex items-start justify-between gap-3">
                    <button onClick={() => navigate(`/reservas/${l.reservationId}`)} className="text-left min-w-0">
                      <p className="text-sm font-medium whitespace-pre-wrap">{l.texto}</p>
                      <p className="text-xs text-muted mt-0.5">
                        Festa de {l.cliente} — {l.dataFesta}
                        {l.remindOn < format(new Date(), 'yyyy-MM-dd') ? ` · lembrete desde ${format(parseISO(l.remindOn), 'dd/MM')}` : ''}
                      </p>
                    </button>
                    <button
                      onClick={() => concluirLembrete(l.id)}
                      className="shrink-0 text-xs font-medium text-purple border border-purple/30 rounded-full px-2.5 py-1 hover:bg-surface"
                    >
                      Concluir
                    </button>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          {pendenciasFesta.length > 0 && (
            <Card className="border-amber/40 bg-amber-light">
              <div className="flex items-center gap-2 mb-3">
                <AlertTriangle className="w-4 h-4 text-amber" />
                <p className="text-sm font-medium text-ink/80">
                  {pendenciasFesta.length} festa{pendenciasFesta.length > 1 ? 's' : ''} nos próximos 14 dias com detalhe pendente
                </p>
              </div>
              <ul className="divide-y divide-amber/20">
                {pendenciasFesta.map((p) => (
                  <li key={p.id} className="py-2.5 flex items-center justify-between gap-3">
                    <button onClick={() => navigate(`/reservas/${p.id}`)} className="text-left min-w-0">
                      <p className="text-sm font-medium truncate">{p.cliente} — {p.data}</p>
                      <p className="text-xs text-muted">
                        Falta: {p.faltando.join(', ')}
                      </p>
                    </button>
                    <Badge tone={p.diasRestantes <= 3 ? 'danger' : 'amber'}>
                      {p.diasRestantes === 0 ? 'É hoje' : p.diasRestantes === 1 ? 'Amanhã' : `${p.diasRestantes} dias`}
                    </Badge>
                  </li>
                ))}
              </ul>
            </Card>
          )}


          {!avisosFinanceiroNoTopo && (
            <>
          {contasAPagar.length > 0 && (
            <Card className={contasAPagar.some((c) => c.vencida) ? 'border-danger/50 bg-danger-light' : 'border-amber/40 bg-amber-light'}>
              <div className="flex items-center gap-2 mb-3">
                <AlertTriangle className={`w-4 h-4 ${contasAPagar.some((c) => c.vencida) ? 'text-danger' : 'text-amber'}`} />
                <p className="text-sm font-medium text-ink/80">
                  {contasAPagar.length} conta{contasAPagar.length > 1 ? 's' : ''} a pagar nos próximos 14 dias
                </p>
              </div>
              <ul className="divide-y divide-line/60">
                {contasAPagar.map((c) => (
                  <li key={c.id} className="py-2.5 flex items-center justify-between gap-3">
                    <button onClick={() => navigate('/financeiro')} className="text-left min-w-0">
                      <p className="text-sm font-medium truncate">{c.descricao}{c.fornecedor ? ` — ${c.fornecedor}` : ''}</p>
                      <p className="text-xs text-muted">{currency(c.valor)} · vence {c.vencimento}</p>
                    </button>
                    <Badge tone={c.vencida ? 'danger' : 'amber'}>
                      {c.vencida ? 'Venceu' : c.diasParaVencer === 0 ? 'Vence hoje' : c.diasParaVencer === 1 ? 'Vence amanhã' : `${c.diasParaVencer} dias`}
                    </Badge>
                  </li>
                ))}
              </ul>
            </Card>
          )}
            </>
          )}

          {reativacoesProximas.length > 0 && moduloLigado('reativacao', brand.disabledModules) && (
            <Card className="border-purple/30 bg-purple-light">
              <div className="flex items-center gap-2 mb-3">
                <Sparkles className="w-4 h-4 text-purple-dark" />
                <p className="text-sm font-medium text-purple-dark">
                  {reativacoesProximas.length} cliente{reativacoesProximas.length > 1 ? 's' : ''} com aniversário da criança chegando — bom momento para reativação
                </p>
              </div>
              <ul className="divide-y divide-purple/10">
                {reativacoesProximas.map((r) => (
                  <li key={r.id} className="py-2 flex items-center justify-between gap-3">
                    <button onClick={() => navigate('/reativacao')} className="text-left min-w-0">
                      <p className="text-sm font-medium truncate">{r.cliente}{r.childName ? ` — ${r.childName}` : ''}</p>
                    </button>
                    <Badge tone="purple">faltam {r.mesesFaltam} {r.mesesFaltam === 1 ? 'mês' : 'meses'}</Badge>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card title="Meta de faturamento do mês">
            <div className="space-y-4">
              {goalProgress.map((g) => (
                <div key={g.id}>
                  <div className="flex justify-between text-sm mb-1">
                    <span className="font-medium">{g.name}</span>
                    <span className="text-muted">
                      {currency(g.atual)} de {g.meta > 0 ? currency(g.meta) : 'meta não definida'}{' '}
                      {g.meta > 0 ? `(${g.pct.toFixed(0)}%)` : ''}
                    </span>
                  </div>
                  <div className="h-2.5 bg-paper rounded-full overflow-hidden">
                    <div
                      className={`h-full rounded-full transition-all ${g.pct >= 100 ? 'bg-teal' : 'bg-purple'}`}
                      style={{ width: `${g.meta > 0 ? g.pct : 0}%` }}
                    />
                  </div>
                  {g.meta > 0 && g.falta > 0 && <p className="text-xs text-muted mt-1">Faltam {currency(g.falta)} para bater a meta</p>}
                </div>
              ))}
              {goalProgress.every((g) => g.meta === 0) && (
                <p className="text-sm text-muted">
                  Nenhuma meta definida ainda pra este mês — defina em "Relatórios e metas".
                </p>
              )}
            </div>
          </Card>

          <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
            <Card>
              <p className="text-xs text-muted">Faturamento recebido</p>
              <p className="text-2xl font-display font-semibold mt-1">{currency(faturamentoAnimado)}</p>
              <p className="text-xs text-muted mt-1">Ainda a receber: {currency(stats.faturamentoPrevisto)}</p>
            </Card>
            <Card>
              <p className="text-xs text-muted">Festas confirmadas</p>
              <p className="text-2xl font-display font-semibold mt-1">{Math.round(festasAnimadas)}</p>
              <p className="text-xs text-muted mt-1">neste mês</p>
            </Card>
            <Card>
              <p className="text-xs text-muted">Ocupação dos espaços</p>
              <p className="text-2xl font-display font-semibold mt-1">{Math.round(ocupacaoAnimada)}%</p>
              <p className="text-xs text-muted mt-1">datas vendidas no mês</p>
            </Card>
            <Card>
              <p className="text-xs text-muted">CAC / Ticket médio</p>
              <p className="text-2xl font-display font-semibold mt-1">
                {currency(cacAnimado)} <span className="text-muted text-base font-sans">/ {currency(ticketAnimado)}</span>
              </p>
              <p className="text-xs text-muted mt-1">custo por cliente fechado</p>
            </Card>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <Card title={`Faturamento recebido por unidade — ${descreverPeriodo(fatP.periodo)}`} className={avisosFinanceiroNoTopo ? 'lg:col-span-3' : 'lg:col-span-2'}>
              <div className="mb-3"><PeriodoGrafico periodo={fatP.periodo} onChange={fatP.setPeriodo} tipo={fatP.tipo} onTipo={fatP.setTipo} /></div>
              <GraficoSerie
                dados={faturamentoMensal}
                tipo={fatP.tipo}
                altura={260}
                formatar={currency}
                series={UNITS.map((u) => ({ chave: u.id, nome: u.name, cor: u.color, ajuda: `Pagamentos de clientes recebidos pela ${u.name}, pela data em que o cliente pagou (de qualquer festa, inclusive de meses futuros).` }))}
              />
            </Card>

            {!avisosFinanceiroNoTopo && saldoEmAbertoCard}
          </div>

          <FestasPorMesChart />

          <Card title="Atividade recente">
            <ul className="divide-y divide-line text-sm">
              {atividade.map((a) => (
                <li key={a.id} className="py-2.5 flex items-center justify-between">
                  <span>
                    <strong className="font-medium">{a.usuario}</strong> {a.acao}
                  </span>
                  <span className="text-xs text-muted shrink-0 ml-3">{a.quando}</span>
                </li>
              ))}
              {atividade.length === 0 && (
                <p className="text-sm text-muted py-2">
                  Nenhuma atividade registrada ainda — o registro automático de ações (quem fez o quê) é um passo futuro.
                </p>
              )}
            </ul>
          </Card>
        </>
      )}
    </div>
  )
}
