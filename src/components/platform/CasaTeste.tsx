import { useState } from 'react'
import { Gift, Plus, BadgeCheck, Lock } from 'lucide-react'
import { Card } from '../ui/Card'
import { Button } from '../ui/Button'
import { supabase } from '../../lib/supabaseClient'
import { friendlyDbError } from '../../lib/format'
import { dataBr, testeDaCasa, type Empresa } from './platformTypes'

// Teste grátis da casa (migração 127). Durante o teste tudo fica liberado;
// quando acaba sem assinar, a casa fica bloqueada (nada é apagado) até você
// marcar "virou cliente" ou dar mais dias. Ligar a assinatura no Asaas conta
// como "já assinou": a casa não é bloqueada no fim do teste.

type Acao = 'comecar' | 'mais_dias' | 'virou_cliente' | 'encerrar'

export function CasaTeste({ c, planoNome, onMudou }: { c: Empresa; planoNome: string | null; onMudou: () => Promise<void> | void }) {
  const t = testeDaCasa(c)
  const [dias, setDias] = useState('14')
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null)

  async function fazer(acao: Acao, n?: number) {
    if (acao === 'encerrar' && !window.confirm(`Encerrar o teste da ${c.name} agora? A casa fica bloqueada até assinar (nada é apagado).`)) return
    setBusy(true); setMsg(null)
    const { error } = await supabase.rpc('platform_trial', { p_company: c.id, p_acao: acao, p_dias: n ?? null })
    setBusy(false)
    if (error) {
      const semMigracao = /platform_trial|PGRST202|schema cache/i.test(error.message)
      return setMsg({ ok: false, texto: semMigracao ? 'Falta rodar a migração 127 no banco dos clientes.' : friendlyDbError(error.message) })
    }
    setMsg({ ok: true, texto: acao === 'comecar' ? 'Teste começou.' : acao === 'mais_dias' ? 'Dias de teste adicionados.' : acao === 'virou_cliente' ? 'Pronto: a casa saiu do teste e segue com o plano.' : 'Teste encerrado. A casa está bloqueada até assinar.' })
    await onMudou()
  }

  const nDias = Math.max(1, Math.min(90, Math.round(Number(dias) || 0)))
  const campoDias = (
    <input type="number" min={1} max={90} value={dias} onChange={(e) => setDias(e.target.value)} aria-label="Dias de teste"
      className="h-9 w-20 rounded-lg border border-line bg-surface px-2 text-sm" />
  )

  return (
    <Card title="Teste grátis">
      {!t ? (
        <div className="space-y-3 text-sm">
          <p className="text-muted">Esta casa não está em teste. No teste tudo fica liberado; quando acaba sem assinar, a casa é bloqueada até assinar (nada é apagado).</p>
          <div className="flex flex-wrap items-center gap-2">
            {campoDias}<span className="text-muted">dias</span>
            <Button variant="secondary" disabled={busy} onClick={() => fazer('comecar', nDias)}><Gift className="w-4 h-4" /> Começar teste</Button>
          </div>
        </div>
      ) : t.bloqueada ? (
        <div className="space-y-3 text-sm">
          <p className="flex items-start gap-2 rounded-lg bg-danger-light text-danger px-3 py-2">
            <Lock className="w-4 h-4 shrink-0 mt-0.5" />
            <span>O teste acabou em {dataBr(t.ate)} e a casa está <b>bloqueada</b> esperando assinar. Os dados estão guardados.</span>
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={busy} onClick={() => fazer('virou_cliente')}><BadgeCheck className="w-4 h-4" /> Virou cliente: liberar</Button>
            <span className="text-muted">ou</span>
            {campoDias}
            <Button variant="secondary" disabled={busy} onClick={() => fazer('mais_dias', nDias)}><Plus className="w-4 h-4" /> Dar mais dias</Button>
          </div>
        </div>
      ) : (
        <div className="space-y-3 text-sm">
          <p className={`rounded-lg px-3 py-2 ${t.dias <= 4 && !t.assinou ? 'bg-amber-light' : 'bg-teal-light'}`}>
            Em teste até <b>{dataBr(t.ate)}</b> ({t.dias === 1 ? 'hoje é o último dia' : t.dias === 2 ? 'falta 1 dia' : `faltam ${t.dias - 1} dias`}). Tudo liberado durante o teste.
            {t.assinou
              ? <span className="block text-xs mt-1">Já assinou (assinatura ligada no Asaas): quando o teste acabar, segue{planoNome ? ` com o plano ${planoNome}` : ''} sem bloqueio.</span>
              : <span className="block text-xs mt-1">Se não assinar até lá, a casa fica bloqueada até assinar.</span>}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <Button disabled={busy} onClick={() => fazer('virou_cliente')}><BadgeCheck className="w-4 h-4" /> Virou cliente</Button>
            {campoDias}
            <Button variant="secondary" disabled={busy} onClick={() => fazer('mais_dias', nDias)}><Plus className="w-4 h-4" /> Dar mais dias</Button>
            <button type="button" disabled={busy} onClick={() => fazer('encerrar')} className="text-xs font-medium text-danger ml-auto">Encerrar agora</button>
          </div>
          <p className="text-[11px] text-muted">"Virou cliente" tira a casa do teste e passa a valer o plano{planoNome ? ` ${planoNome}` : ' escolhido na aba Plano e funções'}. Lembre de cadastrar a mensalidade.</p>
        </div>
      )}
      {msg && <p className={`text-xs mt-2 ${msg.ok ? 'text-teal' : 'text-danger'}`}>{msg.texto}</p>}
    </Card>
  )
}
