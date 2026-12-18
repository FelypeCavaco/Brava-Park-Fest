import { Gift, MessageCircle, RefreshCw, Lock, Check } from 'lucide-react'
import { supabase } from '../../lib/supabaseClient'
import { brl } from '../../lib/format'
import { useCompany, type TesteStatus } from '../../lib/CompanyContext'
import { useAuth } from '../../lib/AuthContext'
import { Button } from '../ui/Button'

// Teste grátis do Festou (migração 127): faixa no topo enquanto a casa está
// em teste e a tela de "teste terminou" quando acaba sem assinar. Nada é
// apagado: assinou, o acesso volta do jeito que estava.

const ZAP_PADRAO = '5547992245959'
const dataBr = (iso: string) => iso.slice(0, 10).split('-').reverse().join('/')

export function linkAssinar(t: TesteStatus, casa: string, plano?: string) {
  let n = String(t.whatsapp ?? '').replace(/\D/g, '') || ZAP_PADRAO
  if (n.length <= 11) n = `55${n}`
  const texto = plano
    ? `Olá! Sou da ${casa || 'minha casa de festas'} e quero assinar o plano ${plano} do Festou.`
    : `Olá! Sou da ${casa || 'minha casa de festas'} e quero assinar o Festou.`
  return `https://wa.me/${n}?text=${encodeURIComponent(texto)}`
}

export function TesteEncerradoScreen({ teste }: { teste: TesteStatus }) {
  const { brand, reloadBrand } = useCompany()
  const { profile } = useAuth()
  const admin = !!profile?.role?.isAdmin
  return (
    <div className="min-h-screen flex items-center justify-center bg-brand-mesh px-4 py-8">
      <div className="w-full max-w-lg bg-surface rounded-card p-6 space-y-5 shadow-2xl text-center">
        <img src="/marca/festou.png" alt="Festou" className="h-9 w-auto mx-auto" draggable={false} />
        <span className="w-12 h-12 rounded-full bg-purple-light text-purple flex items-center justify-center mx-auto"><Lock className="w-6 h-6" /></span>
        <div>
          <h1 className="text-xl font-semibold">Seu teste grátis terminou</h1>
          <p className="text-sm text-muted mt-1">
            O período de teste {brand.name ? <>da <b>{brand.name}</b> </> : ''}acabou em {dataBr(teste.ate)}.
            Está tudo guardado: festas, clientes, pagamentos e o que vocês cadastraram. {admin ? 'Assinando, o acesso volta na hora, do jeito que estava.' : 'Fale com o responsável pela casa para assinar e o acesso volta do jeito que estava.'}
          </p>
        </div>
        {admin && teste.planos.length > 0 && (
          <div className="grid gap-2 text-left">
            {teste.planos.map((p) => (
              <a key={p.id} href={linkAssinar(teste, brand.name, p.nome)} target="_blank" rel="noreferrer"
                className={`flex items-center gap-3 rounded-lg border px-4 py-3 hover:border-purple ${p.destaque ? 'border-purple bg-purple-light/40' : 'border-line'}`}>
                <span className="flex-1 min-w-0">
                  <span className="font-semibold">{p.nome}</span>
                  {p.destaque && <span className="ml-2 text-[11px] font-semibold text-purple">mais escolhido</span>}
                  <span className="block text-xs text-muted">{brl(Number(p.preco))} por mês</span>
                </span>
                <span className="text-sm font-medium text-purple whitespace-nowrap">Quero este</span>
              </a>
            ))}
          </div>
        )}
        {admin && (
          <a href={linkAssinar(teste, brand.name)} target="_blank" rel="noreferrer" className="flex items-center justify-center gap-2 w-full h-11 rounded-lg bg-purple text-white font-semibold">
            <MessageCircle className="w-4 h-4" /> Falar com o Festou no WhatsApp
          </a>
        )}
        <div className="flex gap-2 justify-center">
          <Button variant="secondary" onClick={() => reloadBrand()}><RefreshCw className="w-4 h-4" /> Já assinei, verificar</Button>
          <Button variant="ghost" onClick={() => supabase.auth.signOut()}>Sair</Button>
        </div>
      </div>
    </div>
  )
}

// Faixa no topo, só para administradores da casa, durante o teste.
export function TesteBanner({ teste }: { teste: TesteStatus }) {
  const { brand } = useCompany()
  if (teste.encerrado || teste.dias < 0) return null
  if (teste.assinou) {
    return (
      <div role="status" className="mb-5 rounded-lg px-4 py-3 text-sm flex flex-wrap items-center gap-3 bg-teal-light text-ink">
        <Check className="w-4 h-4 shrink-0 text-teal" />
        <span className="flex-1 min-w-[200px]">Teste grátis até {dataBr(teste.ate)}. A assinatura já está feita: depois disso o sistema continua normalmente.</span>
      </div>
    )
  }
  const perto = teste.dias <= 3
  const texto = teste.dias === 0
    ? 'Hoje é o último dia do seu teste grátis do Festou.'
    : `Você está no teste grátis do Festou: ${teste.dias === 1 ? 'falta 1 dia' : `faltam ${teste.dias} dias`} (até ${dataBr(teste.ate)}). Tudo liberado para conhecer.`
  return (
    <div role="status" className={`mb-5 rounded-lg px-4 py-3 text-sm flex flex-wrap items-center gap-3 ${perto ? 'bg-amber-light text-ink' : 'bg-purple-light/60 text-ink'}`}>
      <Gift className={`w-4 h-4 shrink-0 ${perto ? 'text-amber' : 'text-purple'}`} />
      <span className="flex-1 min-w-[200px]">{texto}{perto ? ' Para continuar usando sem parar, assine um plano.' : ''}</span>
      <a href={linkAssinar(teste, brand.name)} target="_blank" rel="noreferrer" className="font-semibold underline underline-offset-2">Quero assinar</a>
    </div>
  )
}
