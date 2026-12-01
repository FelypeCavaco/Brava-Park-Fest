import { useEffect, useState } from 'react'
import { UserPlus, Minus, Plus, Check, Pencil, X, AlertTriangle } from 'lucide-react'
import { supabase } from '../lib/supabaseClient'
import { useAuth } from '../lib/AuthContext'
import { brl, friendlyDbError, parseDecimal } from '../lib/format'
import { Card } from './ui/Card'
import { Button } from './ui/Button'

// Convidados a mais (migração 120): o plano é de 40 e vieram 45? Lança "5 × R$ 35"
// numa linha só da festa. Entra no total, no saldo e no Financeiro. Lançar de
// novo corrige a mesma linha: nunca soma duas vezes.

const FORMAS: [string, string][] = [['pix', 'Pix'], ['dinheiro', 'Dinheiro'], ['cartao_debito', 'Débito'], ['cartao_credito', 'Crédito']]
const nomeForma = (f: string) => FORMAS.find((x) => x[0] === f)?.[1] ?? f

interface Linha { id: string; quantity: number; price_snapshot: number; lancado_por: string | null; lancado_em: string | null }

export function ConvidadosAMais({ reservationId, packageId, noPlano, chegaram, onMudou }: {
  reservationId: string
  packageId: string | null
  noPlano: number // contratados + cortesia
  chegaram: number | null // check-in (null = não usou a lista)
  onMudou: () => void
}) {
  const { can } = useAuth()
  const podeLancar = can('action:festa.itens_extras')
  const podeReceber = can('action:festa.pagamentos')
  const [linha, setLinha] = useState<Linha | null | undefined>(undefined)
  const [recebido, setRecebido] = useState(0)
  const [pagamentos, setPagamentos] = useState<{ amount: number; payment_method: string }[]>([])
  const [editando, setEditando] = useState(false)
  const [qtd, setQtd] = useState(0)
  const [preco, setPreco] = useState('')
  const [jaRecebeu, setJaRecebeu] = useState(false)
  const [forma, setForma] = useState('')
  const [recebendo, setRecebendo] = useState(false)
  const [salvando, setSalvando] = useState(false)
  const [erro, setErro] = useState<string | null>(null)
  const [precoPacote, setPrecoPacote] = useState<number | null>(null)
  useEffect(() => {
    if (!packageId) return setPrecoPacote(null)
    supabase.from('packages').select('extra_guest_price').eq('id', packageId).maybeSingle()
      .then(({ data }) => setPrecoPacote(data?.extra_guest_price != null ? Number(data.extra_guest_price) : null))
  }, [packageId])

  // vendidos = pessoas a mais já cobradas (antes ou depois da festa); sobra = quem chegou além do plano e do que foi vendido
  const vendidos = linha?.quantity ?? 0
  const sobra = chegaram != null ? Math.max(0, chegaram - noPlano - vendidos) : 0

  async function carregar() {
    const { data } = await supabase.from('reservation_extra_items').select('id, quantity, price_snapshot, lancado_por, lancado_em')
      .eq('reservation_id', reservationId).eq('tipo', 'convidados').maybeSingle()
    const l = data ? { ...data, quantity: Number(data.quantity), price_snapshot: Number(data.price_snapshot) } as Linha : null
    setLinha(l)
    if (l) {
      const { data: pg } = await supabase.from('payments').select('amount, payment_method').eq('extra_row_id', l.id)
      const lista = (pg ?? []).map((p) => ({ amount: Number(p.amount), payment_method: p.payment_method }))
      setPagamentos(lista); setRecebido(lista.reduce((s, p) => s + p.amount, 0))
    } else { setPagamentos([]); setRecebido(0) }
  }
  useEffect(() => { carregar() }, [reservationId]) // eslint-disable-line react-hooks/exhaustive-deps

  function abrir() {
    setQtd(linha ? linha.quantity + sobra : Math.max(1, sobra))
    const p = linha?.price_snapshot ?? precoPacote
    setPreco(p != null ? p.toFixed(2).replace('.', ',') : '')
    setJaRecebeu(false); setForma(''); setErro(null); setEditando(true)
  }

  const precoNum = parseDecimal(preco) ?? NaN
  const total = Number.isFinite(precoNum) ? Math.round(qtd * precoNum * 100) / 100 : 0
  const pendencia = qtd < 1 ? 'Escolha quantas pessoas a mais.' : !Number.isFinite(precoNum) || precoNum <= 0 ? 'Informe o valor por pessoa.' : jaRecebeu && !forma ? 'Escolha como recebeu.' : ''

  async function salvar(q: number, p: number, f: string | null) {
    setSalvando(true); setErro(null)
    const { error } = await supabase.rpc('festa_convidados_a_mais', { p_reservation: reservationId, p_qtd: q, p_preco: p, p_forma: f })
    setSalvando(false)
    if (error) { setErro(friendlyDbError(error.message)); return false }
    setEditando(false); setRecebendo(false)
    await carregar(); onMudou()
    return true
  }

  const falta = linha ? Math.max(0, Math.round((linha.quantity * linha.price_snapshot - recebido) * 100) / 100) : 0

  if (linha === undefined) return null

  // nada a cobrar: uma linha só, para não pesar a tela
  if (!linha && sobra === 0 && !editando) {
    return (
      <div className="bg-surface border border-line rounded-card px-5 py-3 flex flex-wrap items-center gap-3">
        <UserPlus className="w-4 h-4 text-purple shrink-0" />
        <p className="text-sm flex-1 min-w-[12rem]"><b className="font-semibold">Convidados a mais</b> <span className="text-muted">· {chegaram != null ? `chegaram ${chegaram} de ${noPlano} do plano` : `plano de ${noPlano || '—'} convidados`}, nenhuma pessoa a mais vendida</span></p>
        {podeLancar && <Button variant="secondary" className="text-xs px-3 py-1.5" onClick={abrir}><Plus className="w-3.5 h-3.5" />Vender pessoas a mais</Button>}
      </div>
    )
  }

  return (
    <Card title="Convidados a mais" action={<UserPlus className="w-4 h-4 text-purple" />}>
      {/* números do plano */}
      <div className="grid grid-cols-3 gap-2 mb-4">
        <Numero rotulo="No plano" valor={noPlano || '—'} />
        <Numero rotulo="Vendidos a mais" valor={vendidos} dica={vendidos ? `liberado para ${noPlano + vendidos}` : 'nenhum ainda'} />
        <Numero rotulo="Chegaram" valor={chegaram ?? '—'} destaque={sobra > 0} dica={chegaram == null ? 'sem check-in ainda' : sobra > 0 ? `${sobra} além do liberado` : 'pelo check-in'} />
      </div>

      {!editando && !linha && (
        <div className={`rounded-xl px-4 py-3 flex flex-wrap items-center gap-3 ${sobra > 0 ? 'bg-amber-light' : 'bg-paper'}`}>
          {sobra > 0 && <AlertTriangle className="w-4 h-4 text-amber shrink-0" />}
          <p className={`text-sm flex-1 min-w-[12rem] ${sobra > 0 ? 'text-amber font-semibold' : 'text-muted'}`}>
            {sobra > 0 ? `Vieram ${sobra} ${sobra === 1 ? 'pessoa' : 'pessoas'} a mais que o plano e ainda não foi cobrado.` : 'Nenhuma pessoa a mais vendida nesta festa.'}
          </p>
          {podeLancar && <Button className="text-xs px-3 py-1.5" onClick={abrir}><Plus className="w-3.5 h-3.5" />{sobra > 0 ? `Cobrar ${sobra} a mais` : 'Vender pessoas a mais'}</Button>}
        </div>
      )}

      {!editando && linha && (
        <div className="rounded-xl border border-line px-4 py-3 space-y-2">
          <div className="flex flex-wrap items-baseline justify-between gap-2">
            <p className="text-sm"><b className="text-base">{linha.quantity} {linha.quantity === 1 ? 'pessoa vendida' : 'pessoas vendidas'} a mais</b> × {brl(linha.price_snapshot)}</p>
            <p className="font-display text-xl font-semibold">{brl(linha.quantity * linha.price_snapshot)}</p>
          </div>
          <div className="flex flex-wrap items-center gap-2 text-xs">
            {falta <= 0.005
              ? <span className="inline-flex items-center gap-1 rounded-full bg-teal-light text-teal font-semibold px-2.5 py-1"><Check className="w-3 h-3" />Recebido{pagamentos.length ? ` (${[...new Set(pagamentos.map((p) => nomeForma(p.payment_method)))].join(' + ')})` : ''}</span>
              : <span className="rounded-full bg-amber-light text-amber font-semibold px-2.5 py-1">{recebido > 0 ? `Recebido ${brl(recebido)} · falta ${brl(falta)}` : `Falta receber ${brl(falta)}`}</span>}
            {linha.lancado_por && <span className="text-muted">Lançado por {linha.lancado_por}{linha.lancado_em ? ` em ${new Date(linha.lancado_em).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}` : ''}</span>}
          </div>
          <p className="text-xs text-muted">A lista de convidados do portal já aceita {noPlano + linha.quantity} nomes ({noPlano} do plano + {linha.quantity} a mais).</p>
          {sobra > 0 && <p className="text-xs text-amber font-semibold">Chegaram {chegaram}: {sobra} além das {noPlano + linha.quantity} liberadas. Toque em Alterar para cobrar {linha.quantity + sobra}.</p>}

          {recebendo ? (
            <div className="flex flex-wrap items-center gap-1.5 pt-1">
              <span className="text-xs text-muted mr-1">Recebeu {brl(falta)} no:</span>
              {FORMAS.map(([v, l]) => <button key={v} type="button" disabled={salvando} onClick={() => salvar(linha.quantity, linha.price_snapshot, v)} className="px-3 h-8 rounded-full text-xs font-semibold border border-line bg-surface hover:border-purple hover:text-purple">{l}</button>)}
              <button type="button" onClick={() => setRecebendo(false)} className="text-xs text-muted ml-1">Cancelar</button>
            </div>
          ) : (
            <div className="flex flex-wrap gap-2 pt-1">
              {falta > 0.005 && podeReceber && <Button className="text-xs px-3 py-1.5" onClick={() => setRecebendo(true)}><Check className="w-3.5 h-3.5" />Receber agora</Button>}
              {podeLancar && <Button variant="secondary" className="text-xs px-3 py-1.5" onClick={abrir}><Pencil className="w-3.5 h-3.5" />Alterar</Button>}
              {podeLancar && recebido <= 0.005 && (
                <button type="button" className="text-xs text-muted hover:text-danger px-2" disabled={salvando}
                  onClick={() => { if (window.confirm('Tirar a cobrança das pessoas a mais? O valor sai do total da festa.')) salvar(0, 0, null) }}>Tirar cobrança</button>
              )}
            </div>
          )}
        </div>
      )}

      {editando && (
        <div className="rounded-xl border-2 border-purple/40 bg-purple-light/30 p-4 space-y-4">
          <div className="flex flex-wrap items-end gap-4">
            <div>
              <p className="text-xs font-medium text-muted mb-1">Pessoas a mais</p>
              <div className="flex items-center gap-1">
                <button type="button" onClick={() => setQtd((n) => Math.max(1, n - 1))} className="w-9 h-9 rounded-lg border border-line bg-surface flex items-center justify-center" aria-label="Uma a menos"><Minus className="w-4 h-4" /></button>
                <input aria-label="Pessoas a mais" inputMode="numeric" value={qtd || ''} onChange={(e) => setQtd(Math.min(2000, Number(e.target.value.replace(/\D/g, '')) || 0))} className="w-16 h-9 text-center border border-line rounded-lg font-display text-lg font-semibold" />
                <button type="button" onClick={() => setQtd((n) => Math.min(2000, n + 1))} className="w-9 h-9 rounded-lg border border-line bg-surface flex items-center justify-center" aria-label="Uma a mais"><Plus className="w-4 h-4" /></button>
              </div>
            </div>
            <span className="text-muted pb-2">×</span>
            <label className="text-xs font-medium text-muted">Valor por pessoa
              <span className="flex items-center mt-1 border border-line rounded-lg bg-surface h-9 px-2 w-32"><span className="text-sm text-muted mr-1">R$</span><input inputMode="decimal" value={preco} onChange={(e) => setPreco(e.target.value)} placeholder="0,00" className="w-full outline-none text-sm text-ink bg-transparent" /></span>
            </label>
            <span className="text-muted pb-2">=</span>
            <div className="pb-1"><p className="text-xs text-muted">Total</p><p className="font-display text-2xl font-semibold">{brl(total)}</p></div>
          </div>
          {precoPacote == null && !linha && <p className="text-[11px] text-muted -mt-2">Dica: em Pacotes, preencha "Valor por convidado a mais" e ele já vem aqui sozinho.</p>}

          {podeReceber && (
            <div className="space-y-2">
              <div className="inline-flex rounded-lg border border-line bg-surface p-0.5 text-xs font-semibold">
                <button type="button" onClick={() => setJaRecebeu(false)} className={`px-3 py-1.5 rounded-md ${!jaRecebeu ? 'bg-ink text-white' : 'text-muted'}`}>Somar no saldo da festa</button>
                <button type="button" onClick={() => setJaRecebeu(true)} className={`px-3 py-1.5 rounded-md ${jaRecebeu ? 'bg-ink text-white' : 'text-muted'}`}>Já recebi agora</button>
              </div>
              {jaRecebeu && (
                <div className="flex flex-wrap gap-1.5">
                  {FORMAS.map(([v, l]) => <button key={v} type="button" onClick={() => setForma(v)} className={`px-3 h-8 rounded-full text-xs font-semibold border ${forma === v ? 'bg-purple text-white border-purple' : 'border-line bg-surface'}`}>{l}</button>)}
                </div>
              )}
            </div>
          )}

          <p className="text-[11px] text-muted">Pode vender antes da festa: a lista de convidados do portal passa a aceitar {noPlano + qtd} nomes. Entra no total da festa e no Financeiro{jaRecebeu ? ', já como pagamento recebido' : ', como valor a receber'}. Se lançar de novo, o valor é corrigido: nunca soma duas vezes.</p>

          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={salvando || !!pendencia} onClick={() => salvar(qtd, precoNum, jaRecebeu ? forma : null)}>
              <Check className="w-4 h-4" />{salvando ? 'Lançando...' : linha ? `Salvar ${brl(total)}` : `Lançar ${brl(total)}`}
            </Button>
            <Button variant="ghost" onClick={() => setEditando(false)}><X className="w-4 h-4" />Cancelar</Button>
            {pendencia && <span className="text-xs text-amber">{pendencia}</span>}
          </div>
        </div>
      )}

      {erro && <div className="mt-3 bg-danger-light text-danger text-sm rounded-lg px-4 py-2.5">{erro}</div>}
    </Card>
  )
}

function Numero({ rotulo, valor, dica, destaque }: { rotulo: string; valor: number | string; dica?: string; destaque?: boolean }) {
  return (
    <div className={`rounded-xl px-3 py-2 ${destaque ? 'bg-amber-light' : 'bg-paper'}`}>
      <p className="text-[11px] text-muted">{rotulo}</p>
      <p className={`font-display text-xl font-semibold ${destaque ? 'text-amber' : ''}`}>{valor}</p>
      {dica && <p className="text-[10px] text-muted">{dica}</p>}
    </div>
  )
}
