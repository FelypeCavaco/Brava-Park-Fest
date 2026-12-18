import { useEffect, useState } from 'react'
import { Lock, Check, RotateCcw } from 'lucide-react'
import { supabase } from '../../lib/supabaseClient'
import { Card } from '../ui/Card'
import { Button } from '../ui/Button'
import { friendlyDbError } from '../../lib/format'
import { MODULOS } from '../../lib/modules'
import { GRUPOS_PECA, MODULOS_COMO_PECA, PECAS, type GrupoPeca } from '../../lib/pecas'

// "Montar a casa": o administrador do Festou liga ou desliga cada peça que a
// casa usa. Desligada, a peça some do menu, da Central da festa, do portal da
// família e das pendências. Não mexe na mensalidade.

interface Linha { id: string; label: string; descricao: string; onde: string[]; travada?: string }

function Chave({ ligada, onChange, disabled, rotulo }: { ligada: boolean; onChange: () => void; disabled?: boolean; rotulo: string }) {
  return (
    <button type="button" role="switch" aria-checked={ligada} aria-label={rotulo} disabled={disabled} onClick={onChange}
      className={`relative shrink-0 w-11 h-6 rounded-full transition-colors ${disabled ? 'bg-line cursor-not-allowed' : ligada ? 'bg-purple' : 'bg-muted/40'}`}>
      <span className={`absolute top-0.5 w-5 h-5 rounded-full bg-white shadow transition-all ${ligada ? 'left-[22px]' : 'left-0.5'}`} />
    </button>
  )
}

export function MontarCasa({ companyId, pecasOff, disabledModules, modulosDoPlano, onSalvo }: {
  companyId: string
  pecasOff: string[]
  disabledModules: string[]
  // funções que a casa pode usar pelo plano (null = casa sem plano: vale o que está ligado à mão)
  modulosDoPlano: string[] | null
  onSalvo?: () => void
}) {
  const [off, setOff] = useState<string[]>(pecasOff)
  const [orig, setOrig] = useState(JSON.stringify([...pecasOff].sort()))
  const [busy, setBusy] = useState(false)
  const [msg, setMsg] = useState<{ ok: boolean; texto: string } | null>(null)
  const [carregado, setCarregado] = useState(false)

  // as peças vêm direto do banco (a lista das casas não traz)
  useEffect(() => {
    supabase.rpc('platform_get_pecas', { p_company: companyId }).then(({ data, error }) => {
      if (error) setMsg({ ok: false, texto: error.message.includes('platform_get_pecas') ? 'Rode a migração 124 para montar a casa.' : friendlyDbError(error.message) })
      else { const lista = (data ?? []) as string[]; setOff(lista); setOrig(JSON.stringify([...lista].sort())) }
      setCarregado(true)
    })
  }, [companyId])

  const liberada = (modId: string) => (modulosDoPlano ? modulosDoPlano.includes(modId) : true) && !disabledModules.includes(modId)
  const linhas = (g: GrupoPeca): Linha[] => {
    const base: Linha[] = PECAS.filter((p) => p.grupo === g)
    if (g !== 'telas') return base
    const doPlano: Linha[] = MODULOS.filter((m) => MODULOS_COMO_PECA.includes(m.id)).map((m) => ({
      id: m.id, label: m.label, descricao: m.descricao, onde: ['Menu'],
      travada: liberada(m.id) ? undefined : 'Não está no plano desta casa',
    }))
    return [...base, ...doPlano]
  }
  const total = GRUPOS_PECA.reduce((s, g) => s + linhas(g.id).filter((l) => !l.travada).length, 0)
  const desligadas = GRUPOS_PECA.reduce((s, g) => s + linhas(g.id).filter((l) => !l.travada && off.includes(l.id)).length, 0)
  const mudou = JSON.stringify([...off].sort()) !== orig

  function alternar(id: string) {
    setMsg(null)
    setOff((o) => (o.includes(id) ? o.filter((x) => x !== id) : [...o, id]))
  }

  async function salvar() {
    setBusy(true)
    const { error } = await supabase.rpc('platform_set_pecas', { p_company: companyId, p_pecas_off: off })
    setBusy(false)
    if (error) return setMsg({ ok: false, texto: error.message.includes('platform_set_pecas') ? 'Rode a migração 124 para montar a casa.' : friendlyDbError(error.message) })
    setOrig(JSON.stringify([...off].sort()))
    setMsg({ ok: true, texto: 'Casa montada. As mudanças valem na hora para a equipe e para o portal das famílias.' })
    onSalvo?.()
  }

  if (!carregado) return <Card><p className="text-sm text-muted">Carregando as peças da casa...</p></Card>

  return (
    <div className="space-y-5">
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="font-semibold">Montar a casa</p>
            <p className="text-sm text-muted mt-0.5">Ligue só o que esta casa usa. O que ficar desligado some do sistema e do portal da família. A mensalidade não muda.</p>
          </div>
          <div className="flex items-center gap-2">
            <span className="text-sm text-muted">{total - desligadas} de {total} peças ligadas</span>
            {off.length > 0 && <Button variant="secondary" onClick={() => { setOff([]); setMsg(null) }} disabled={busy}><RotateCcw className="w-4 h-4" /> Ligar tudo</Button>}
            <Button onClick={salvar} disabled={busy || !mudou}>{busy ? 'Salvando...' : 'Salvar'}</Button>
          </div>
        </div>
        {msg && <p className={`text-sm mt-3 flex items-center gap-1.5 ${msg.ok ? 'text-teal' : 'text-danger'}`}>{msg.ok && <Check className="w-4 h-4" />}{msg.texto}</p>}
      </Card>

      {GRUPOS_PECA.map((g) => (
        <Card key={g.id} title={g.titulo}>
          <p className="text-xs text-muted -mt-1 mb-2">{g.ajuda}</p>
          <ul className="divide-y divide-line">
            {linhas(g.id).map((l) => {
              const ligada = !l.travada && !off.includes(l.id)
              return (
                <li key={l.id} className={`py-3 flex items-start gap-3 ${ligada ? '' : 'opacity-70'}`}>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium flex items-center gap-1.5">{l.travada && <Lock className="w-3.5 h-3.5 text-muted" />}{l.label}</p>
                    <p className="text-xs text-muted mt-0.5">{l.travada ?? l.descricao}</p>
                    {!l.travada && (
                      <p className="text-[11px] mt-1 flex flex-wrap gap-1">
                        <span className="text-muted">{ligada ? 'Aparece em:' : 'Sumiu de:'}</span>
                        {l.onde.map((o) => (
                          <span key={o} className={`rounded-full px-2 py-px ${ligada ? 'bg-purple-light text-purple-dark' : 'bg-line text-muted line-through'}`}>{o}</span>
                        ))}
                      </p>
                    )}
                  </div>
                  <Chave ligada={ligada} disabled={!!l.travada || busy} onChange={() => alternar(l.id)} rotulo={`${l.label}: ${ligada ? 'ligada' : 'desligada'}`} />
                </li>
              )
            })}
          </ul>
        </Card>
      ))}
    </div>
  )
}
