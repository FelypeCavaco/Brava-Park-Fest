import { useEffect, useMemo, useState } from 'react'
import { Link } from 'react-router-dom'
import { AlertTriangle } from 'lucide-react'
import { Card } from '../components/ui/Card'
import { Badge } from '../components/ui/Badge'
import { useUnit, UNITS, allUnitsLabel } from '../lib/UnitContext'
import { currentMonthValue } from '../lib/monthUtils'
import { faixasDoPeriodo, descreverPeriodo, type Faixa } from '../lib/periodo'
import { PeriodoGrafico, GraficoSerie, usePeriodo } from '../components/PeriodoGrafico'
import { loadMonthByUnit, loadSerieByUnit, type MonthResult } from '../lib/financeAggregates'

// Lucro = receita − estornos − taxas − despesas gerais − custos das festas
// + recuperação de custo de estoque (acerto recebido de outra unidade, que
// reduz despesa e não conta como faturamento).
function lucroDe(r: MonthResult) {
  return r.receita - r.estornos - r.taxasCartao - r.despesas - r.custos + r.recuperacao
}

function currency(v: number) {
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

// embutido: dentro do Financeiro (aba Resultado › Caixa do mês), sem o título próprio.
export function MonthlyResult({ embutido = false }: { embutido?: boolean } = {}) {
  const { selectedUnit, unitDbIds, unitDbIdsLoading } = useUnit()
  const [loading, setLoading] = useState(true)
  const [byUnit, setByUnit] = useState<Record<string, MonthResult>>({})
  const lucroP = usePeriodo('resultado-lucro', 6, 'linhas')
  const [serie, setSerie] = useState<{ faixas: Faixa[]; dados: Record<string, MonthResult>[] } | null>(null)
  useEffect(() => {
    if (unitDbIdsLoading) return
    const unitIdBySlug: Record<string, string> = {}
    for (const u of UNITS) if (unitDbIds[u.id]) unitIdBySlug[u.id] = unitDbIds[u.id].unitId
    const faixas = faixasDoPeriodo(lucroP.periodo)
    let vivo = true
    loadSerieByUnit(faixas, unitIdBySlug).then((dados) => vivo && setSerie({ faixas, dados }))
    return () => { vivo = false }
  }, [lucroP.periodo, unitDbIds, unitDbIdsLoading])

  const unitIds = selectedUnit === 'todas' ? UNITS.map((u) => u.id) : [selectedUnit]

  useEffect(() => {
    if (!unitDbIdsLoading) loadData()
  }, [unitDbIdsLoading, unitDbIds])

  async function loadData() {
    setLoading(true)
    const unitIdBySlug: Record<string, string> = {}
    for (const u of UNITS) if (unitDbIds[u.id]) unitIdBySlug[u.id] = unitDbIds[u.id].unitId

    const current = await loadMonthByUnit(currentMonthValue(), unitIdBySlug)
    setByUnit(current)

    setLoading(false)
  }

  const unidadesGrafico = selectedUnit === 'todas' ? UNITS.map((u) => u.id) : [selectedUnit]
  const historico = useMemo(() => {
    if (!serie) return []
    return serie.faixas.map((f, i) => {
      const row: Record<string, string | number> = { rotulo: f.rotulo, lucro: 0 }
      for (const slug of unidadesGrafico) {
        const r = serie.dados[i]?.[slug]
        const l = r ? lucroDe(r) : 0
        row[slug] = l
        row.lucro = (row.lucro as number) + l
      }
      return row
    })
  }, [serie, selectedUnit])

  const porUnidade = useMemo(
    () =>
      unitIds.map((id) => {
        const r = byUnit[id] ?? { receita: 0, taxasCartao: 0, despesas: 0, estornos: 0, recuperacao: 0, custos: 0, festas: 0, ticketMedio: 0 }
        const lucro = lucroDe(r)
        const margem = r.receita > 0 ? (lucro / r.receita) * 100 : 0
        return {
          id,
          name: UNITS.find((u) => u.id === id)?.name ?? id,
          receita: r.receita,
          taxasCartao: r.taxasCartao,
          despesas: r.despesas,
          estornos: r.estornos,
          recuperacao: r.recuperacao,
          custos: r.custos,
          lucro,
          margem,
        }
      }),
    [unitIds, byUnit],
  )

  const totais = porUnidade.reduce(
    (acc, u) => {
      acc.receita += u.receita
      acc.taxasCartao += u.taxasCartao
      acc.despesas += u.despesas
      acc.estornos += u.estornos
      acc.recuperacao += u.recuperacao
      acc.custos += u.custos
      acc.lucro += u.lucro
      return acc
    },
    { receita: 0, taxasCartao: 0, despesas: 0, estornos: 0, recuperacao: 0, custos: 0, lucro: 0 },
  )
  const margemTotal = totais.receita > 0 ? (totais.lucro / totais.receita) * 100 : 0

  const unitLabel = selectedUnit === 'todas' ? allUnitsLabel() : UNITS.find((u) => u.id === selectedUnit)?.name

  return (
    <div className="space-y-6">
      {!embutido && (
        <div>
          <h1 className="text-2xl font-semibold">Resultado do mês</h1>
          <p className="text-sm text-muted mt-1">{unitLabel} · quanto sobrou de verdade, depois de tudo</p>
        </div>
      )}

      <p className="text-sm bg-purple-light/40 border border-purple/20 rounded-lg px-4 py-2.5">
        Esta parte conta pelo critério de data do pagamento. Para o resultado por festa realizada, veja{' '}
        <Link to="/financeiro?aba=resultado&sub=festas" className="text-purple font-medium underline">Resultado das festas</Link>.
      </p>

      {loading ? (
        <Card><p className="text-sm text-muted py-6 text-center">Carregando...</p></Card>
      ) : (
        <>
          <Card>
            <div className="grid grid-cols-2 lg:grid-cols-7 divide-y lg:divide-y-0 lg:divide-x divide-line gap-y-3">
              <div className="pb-3 sm:pb-0 sm:pr-4">
                <p className="text-xs text-muted">Receita recebida</p>
                <p className="text-xl font-display font-semibold mt-1">{currency(totais.receita)}</p>
              </div>
              <div className="py-3 sm:py-0 sm:px-4">
                <p className="text-xs text-muted">(−) Estornos</p>
                <p className="text-xl font-display font-semibold mt-1 text-danger">{currency(totais.estornos)}</p>
                <p className="text-[11px] text-muted mt-0.5">devoluções de festas canceladas</p>
              </div>
              <div className="py-3 sm:py-0 sm:px-4">
                <p className="text-xs text-muted">(−) Taxas de cartão</p>
                <p className="text-xl font-display font-semibold mt-1 text-danger">{currency(totais.taxasCartao)}</p>
              </div>
              <div className="py-3 sm:py-0 sm:px-4">
                <p className="text-xs text-muted">(−) Despesas gerais</p>
                <p className="text-xl font-display font-semibold mt-1 text-danger">{currency(totais.despesas)}</p>
              </div>
              <div className="py-3 sm:py-0 sm:px-4">
                <p className="text-xs text-muted">(−) Custos das festas</p>
                <p className="text-xl font-display font-semibold mt-1 text-danger">{currency(totais.custos)}</p>
              </div>
              <div className="py-3 sm:py-0 sm:px-4">
                <p className="text-xs text-muted">(+) Recuperação de custo de estoque</p>
                <p className="text-xl font-display font-semibold mt-1 text-teal">{currency(totais.recuperacao)}</p>
                <p className="text-[11px] text-muted mt-0.5">acertos recebidos de outra unidade</p>
              </div>
              <div className="pt-3 sm:pt-0 sm:pl-4">
                <p className="text-xs text-muted">= Lucro líquido</p>
                <p className={`text-xl font-display font-semibold mt-1 ${totais.lucro >= 0 ? 'text-teal' : 'text-danger'}`}>
                  {currency(totais.lucro)}
                </p>
                <p className="text-xs text-muted mt-0.5">margem de {margemTotal.toFixed(0)}%</p>
              </div>
            </div>
          </Card>
          <p className="text-xs text-muted -mt-4">
            Receita = pagamentos recebidos este mês (valor bruto). Como os pagamentos podem chegar antes ou depois da
            festa, esse número não é exatamente "faturamento das festas deste mês" — é o dinheiro que entrou de fato.
            O lucro líquido já desconta a taxa estimada da maquininha de cada pagamento, conforme a forma de pagamento
            (ajustável em Pagamentos). Estornos reduzem a receita no mês em que foram devolvidos. Acertos entre unidades
            recebidos entram como recuperação de custo (reduzem despesa) e não contam como faturamento.
          </p>

          {selectedUnit === 'todas' && (
            <Card title="Resultado por unidade">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-left text-xs text-muted border-b border-line">
                    <th className="pb-3 font-medium">Unidade</th>
                    <th className="pb-3 font-medium">Receita</th>
                    <th className="pb-3 font-medium">Estornos</th>
                    <th className="pb-3 font-medium">Taxas de cartão</th>
                    <th className="pb-3 font-medium">Despesas gerais</th>
                    <th className="pb-3 font-medium">Custos de festa</th>
                    <th className="pb-3 font-medium">Recuperação</th>
                    <th className="pb-3 font-medium">Lucro líquido</th>
                    <th className="pb-3 font-medium">Margem</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {porUnidade.map((u) => (
                    <tr key={u.id}>
                      <td className="py-3 font-medium">{u.name}</td>
                      <td className="py-3">{currency(u.receita)}</td>
                      <td className="py-3 text-danger">{currency(u.estornos)}</td>
                      <td className="py-3 text-danger">{currency(u.taxasCartao)}</td>
                      <td className="py-3 text-danger">{currency(u.despesas)}</td>
                      <td className="py-3 text-danger">{currency(u.custos)}</td>
                      <td className="py-3 text-teal">{currency(u.recuperacao)}</td>
                      <td className={`py-3 font-medium ${u.lucro >= 0 ? 'text-teal' : 'text-danger'}`}>{currency(u.lucro)}</td>
                      <td className="py-3">
                        <div className="flex items-center gap-1.5">
                          <Badge tone={u.margem >= 25 ? 'teal' : u.margem >= 10 ? 'amber' : 'danger'}>{u.margem.toFixed(0)}%</Badge>
                          {u.margem < 10 && (
                            <span title="Margem baixa">
                              <AlertTriangle className="w-3.5 h-3.5 text-danger" />
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </Card>
          )}

          <Card title={`Lucro líquido — ${descreverPeriodo(lucroP.periodo)}`}>
            <div className="mb-3"><PeriodoGrafico periodo={lucroP.periodo} onChange={lucroP.setPeriodo} tipo={lucroP.tipo} onTipo={lucroP.setTipo} /></div>
            <GraficoSerie
              dados={historico}
              tipo={lucroP.tipo}
              formatar={currency}
              series={[
                ...(unidadesGrafico.length > 1 ? unidadesGrafico.map((slug) => ({ chave: slug, nome: UNITS.find((u) => u.id === slug)?.name ?? slug, cor: UNITS.find((u) => u.id === slug)?.color ?? '#6E6880', tracejada: true, ajuda: 'Lucro líquido só desta unidade: pagamentos recebidos e outras entradas, menos taxa da maquininha, despesas pagas, estornos e custos das festas.' })) : []),
                { chave: 'lucro', nome: unidadesGrafico.length > 1 ? 'Lucro líquido (total)' : 'Lucro líquido', cor: '#1F7A5C', ajuda: 'Pagamentos recebidos e outras entradas, menos taxa da maquininha, despesas pagas, estornos e custos das festas do período. É o mesmo cálculo do Resultado do mês.' },
              ]}
            />
          </Card>
        </>
      )}
    </div>
  )
}
