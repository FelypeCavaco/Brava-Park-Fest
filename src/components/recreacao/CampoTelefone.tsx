import { PAISES, ddiDe, montarTelefone } from '../../lib/paises'
import { mascaraTelefone } from '../../lib/recreacao'

// WhatsApp com país: Brasil (+55) já vem escolhido.
export function CampoTelefone({ valor, onChange, required }: { valor: string; onChange: (v: string) => void; required?: boolean }) {
  const ddi = ddiDe(valor)
  const brasil = ddi === '55'
  const mostrado = brasil ? mascaraTelefone(valor) : ddi ? valor.slice(1 + ddi.length) : valor
  function trocarPais(novo: string) {
    // mantém o número já digitado ao trocar de país
    const numero = ddi ? mostrado.replace(/\D/g, '') : ''
    onChange(novo === '' ? '+' : montarTelefone(novo, numero))
  }
  return (
    <span className="flex gap-2">
      <select className="campo !w-36 shrink-0" value={ddi} onChange={(e) => trocarPais(e.target.value)} aria-label="País do telefone">
        <option value="55">Brasil +55</option>
        {PAISES.map(([c, nome]) => <option key={c} value={c}>{nome} +{c}</option>)}
        <option value="">Outro país</option>
      </select>
      <input className="campo flex-1 min-w-0" inputMode="tel" autoComplete="tel" required={required} aria-label="Número do WhatsApp"
        placeholder={brasil ? '(00) 00000-0000' : ddi ? 'número com o código da cidade' : '+ código do país e número'}
        value={mostrado} onChange={(e) => onChange(montarTelefone(ddi || '55', ddi || e.target.value.startsWith('+') ? e.target.value : '+' + e.target.value))} />
    </span>
  )
}
