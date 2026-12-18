import { FormEvent, useEffect, useMemo, useRef, useState } from 'react'
import { useParams } from 'react-router-dom'
import {
  Home, UtensilsCrossed, Users, CreditCard, Menu as MenuIcon, ChevronLeft, ChevronRight, Check, X, Info, Clock,
  Copy, Upload, Lock, Star, MapPin, Download, Music2, AlertTriangle, PartyPopper,
} from 'lucide-react'
import { supabase } from '../lib/supabaseClient'
import { brl, parseDecimal, friendlyDbError } from '../lib/format'
import { downloadPdf } from '../lib/pdfExport'
import { openWhatsApp } from '../lib/whatsapp'
import { useCompany } from '../lib/CompanyContext'
import { gerarPixCopiaECola, cidadeDoEndereco } from '../lib/pixBrCode'
import QRCode from 'qrcode'
import theo from '../assets/theo-vermelho.png'

// Portal do cliente: link sem login (o token da festa). Tudo o que o cliente
// faz aqui grava direto na festa e aparece para a equipe no Painel.


// Cores do portal por tema da empresa (Configurações). "mario" é o visual
// da Brava (azul, vermelho e amarelo); "padrao" usa as cores do sistema de
// gestão (roxo e verde). Os nomes das cores ficaram os do tema original:
// "azul" = cor principal, "vermelho" = destaque, "amarelo" = números do topo.
type Paleta = typeof MARIO
const MARIO = {
  azul: '#2148C0',
  marinho: '#16267A',
  vermelho: '#D62C2C',
  amarelo: '#F5C83A',
  amareloTexto: '#16267A',
  fundo: '#EDF1FA',
  borda: '#DCE3F3',
  linha: '#EAEFF8',
  texto: '#172040',
  muted: '#59627F',
  muted2: '#717A96',
  muted3: '#9AA3BD',
  texto2: '#3C4566',
  sel: '#E8EEFC',
  navSel: '#E3EAFB',
  campo: '#D3DCEE',
  borda3: '#B9C5DE',
  botaoBorda: '#C5D3F5',
  tracejado: '#9AB0E6',
  heroTexto: '#E3E9FB',
  heroFraco: '#C7D3F7',
  heroTexto2: '#DCE4FA',
  heroDivisor: '#3A5FD0',
  estrelaVazia: '#C9D2E6',
}
const PADRAO: Paleta = {
  azul: '#6D28D9',
  marinho: '#4C1D95',
  vermelho: '#7CB92E',
  amarelo: '#EEE6FB',
  amareloTexto: '#4C1D95',
  fundo: '#F5F2FA',
  borda: '#E2DBEE',
  linha: '#EFEAF6',
  texto: '#241B33',
  muted: '#6E6880',
  muted2: '#7A7390',
  muted3: '#A49DB5',
  texto2: '#3F3651',
  sel: '#EEE6FB',
  navSel: '#EEE6FB',
  campo: '#DCD3EA',
  borda3: '#C9BEDD',
  botaoBorda: '#D4C6F2',
  tracejado: '#B49AE6',
  heroTexto: '#EDE6FB',
  heroFraco: '#D9CCF5',
  heroTexto2: '#E6DCF8',
  heroDivisor: '#7C3AED',
  estrelaVazia: '#D3CAE3',
}
// Festou (banco dos clientes): o visual padrão nas cores da logo.
const FESTOU: Paleta = {
  azul: '#59239B',
  marinho: '#301A5B',
  vermelho: '#4FAB7C',
  amarelo: '#F0E8FA',
  amareloTexto: '#301A5B',
  fundo: '#F4EEFA',
  borda: '#E2D6F1',
  linha: '#EEE6F7',
  texto: '#2A1A4E',
  muted: '#6D5E8C',
  muted2: '#7B6D96',
  muted3: '#A69BBD',
  texto2: '#43356A',
  sel: '#F0E8FA',
  navSel: '#F0E8FA',
  campo: '#DCD0EC',
  borda3: '#C8B8E0',
  botaoBorda: '#D3C2EE',
  tracejado: '#AD94DA',
  heroTexto: '#F0E8FA',
  heroFraco: '#DCCBF3',
  heroTexto2: '#E8DCF8',
  heroDivisor: '#7440B8',
  estrelaVazia: '#D6CBE6',
}
// Definida a cada abertura do portal, conforme o tema da empresa da festa
// (uma festa por página, então dá para ser uma variável do arquivo).
let C: Paleta = PADRAO

interface PortalData {
  cliente: string
  cliente_nome: string
  crianca: string | null
  idade: number | null
  tema: string | null
  data: string
  inicio: string
  fim: string
  status: string
  unidade: string
  vila: boolean
  playlist_habilitada?: boolean
  // peças que a casa não usa (Plataforma → Montar a casa)
  pecas_off?: string[]
  idade_minima?: number
  roteiro?: { parabens: number; pratos: number; bolo: number }
  regras?: { titulo: string; texto: string }[]
  empresa?: { nome: string; logo_url: string | null; whatsapp: string | null; tema: 'mario' | 'padrao' } | null
  roteiro_ligado?: boolean
  roteiro_itens?: ItemRoteiro[]
  cardapio?: { secoes: SecaoCardapio[]; escolhas: Record<string, string[]> }
  // Parcelas programadas (empresa no modo "parcelas"); modo livre = como sempre.
  cobranca?: {
    modo: 'livre' | 'parcelas'
    multa_pct: number
    juros_pct: number
    cronograma: { parcelas: ParcelaPortal[]; em_atraso: number; encargos: number } | null
  } | null
  endereco: string | null
  pix: string | null
  google_review_link: string | null
  hora_extra: number | null
  pacote: string | null
  convidados_limite: number
  convidados_a_mais?: number
  pratos_inclusos: number
  pratos_adicionais: number
  pratos: string[]
  bolo_sabor: string | null
  bolo_massa: string | null
  cardapio_confirmado_em: string | null
  cardapio_apos_prazo: boolean
  musica: 'equipe' | 'cliente' | null
  playlist: string | null
  prazo_cardapio: string
  prazo_convidados: string
  prazo_pagamento: string
  hoje: string
  festa_terminou: boolean
  valor_total: number
  pago: number
  saldo: number
  pagamentos: { data: string; valor: number; forma: string | null; obs: string | null }[]
  comprovantes: { id: string; valor: number; status: 'em_analise' | 'lancado' | 'recusado'; motivo: string | null; enviado_em: string }[]
  contrato: { gerado_em: string | null; texto: string | null } | null
  mensagens: { de_cliente: boolean; autor: string | null; texto: string; em: string }[]
  historico: { em: string; texto: string }[]
  avaliou: boolean
  menu: { pratos: string[]; massas: string[]; sabores: string[] }
}

// Seção do cardápio (Pacotes → Cardápio do portal): quantas escolhas a
// festa faz já vem calculada (ex.: pratos quentes pelo pacote).
interface ParcelaPortal {
  seq: number
  label: string
  vencimento: string
  valor: number
  aberto: number
  status: 'paga' | 'atrasada' | 'vence_hoje' | 'parcial' | 'a_vencer'
  dias_atraso: number
  multa: number
  juros: number
  total_hoje: number
  paga_em: string | null
}

interface SecaoCardapio {
  id: string
  nome: string
  ajuda: string | null
  modo: 'uma' | 'varias' | 'pacote'
  quantidade: number
  outro: boolean
  outro_rotulo: string
  opcoes: string[]
}

// Item do roteiro (Configurações → Unidades): X min depois do início ou
// antes do fim; `secao` = só aparece se a festa escolhe algo nessa seção.
interface ItemRoteiro {
  titulo: string
  detalhe: string | null
  ref: 'inicio' | 'fim'
  minutos: number
  secao: string | null
  destaque?: boolean
}

type Tab = 'inicio' | 'cardapio' | 'convidados' | 'pagamento' | 'mais' | 'musica' | 'historico' | 'contrato' | 'programacao' | 'regras' | 'chegar' | 'equipe' | 'avaliacao' | 'privacidade'

const TITULOS: Record<Tab, string> = {
  inicio: 'Minha festa', cardapio: 'Cardápio', convidados: 'Lista de convidados', pagamento: 'Pagamento', mais: 'Mais',
  musica: 'Música da festa', historico: 'Histórico de alterações', contrato: 'Contrato', programacao: 'Programação sugerida',
  regras: 'Regras da casa', chegar: 'Como chegar', equipe: 'Falar com a equipe', avaliacao: 'Avaliar a festa', privacidade: 'Seus dados e privacidade',
}

const FORMA: Record<string, string> = {
  pix: 'Pix', cartao_credito: 'Cartão de crédito', cartao_debito: 'Cartão de débito', dinheiro: 'Dinheiro', boleto: 'Boleto', transferencia: 'Transferência', outro: 'Outro',
}

const dataBr = (iso: string | null | undefined) => (iso ? iso.slice(0, 10).split('-').reverse().join('/') : '')

// "1 dia antes da festa", "1 semana antes da festa"… — pelo prazo da unidade.
function antesDaFesta(festa: string, prazo: string) {
  const n = Math.round((new Date(`${festa.slice(0, 10)}T12:00:00`).getTime() - new Date(`${prazo.slice(0, 10)}T12:00:00`).getTime()) / 86400000)
  if (n <= 0) return 'no dia da festa'
  if (n === 7) return '1 semana antes da festa'
  return `${n} ${n === 1 ? 'dia' : 'dias'} antes da festa`
}

// Minutos → "1h30", "30 min".
function duracao(min: number) {
  if (min < 60) return `${min} min`
  const h = Math.floor(min / 60)
  const m = min % 60
  return m ? `${h}h${String(m).padStart(2, '0')}` : `${h}h`
}
const telefoneBr = (digits: string) => {
  const d = digits.replace(/\D/g, '').replace(/^55(?=\d{10,11}$)/, '')
  return d.length === 11 ? `(${d.slice(0, 2)}) ${d.slice(2, 7)}-${d.slice(7)}` : d.length === 10 ? `(${d.slice(0, 2)}) ${d.slice(2, 6)}-${d.slice(6)}` : digits
}

// Logo da empresa no portal; sem logo, as iniciais do nome.
function LogoEmpresa({ empresa, className }: { empresa: PortalData['empresa']; className: string }) {
  const [falhou, setFalhou] = useState(false)
  if (empresa?.logo_url && !falhou) return <img src={empresa.logo_url} alt={empresa.nome} className={`object-cover ${className}`} onError={() => setFalhou(true)} />
  const ini = (empresa?.nome ?? '').split(/\s+/).filter(Boolean).slice(0, 2).map((p) => p[0]?.toUpperCase()).join('')
  return <span className={`flex items-center justify-center font-display font-semibold text-xs ${className}`} style={{ background: C.amarelo, color: C.amareloTexto }}>{ini}</span>
}
const diaMes = (iso: string) => iso.slice(5, 10).split('-').reverse().join('/')
const dataHora = (iso: string) => new Date(iso).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })

function somaMinutos(hhmm: string, min: number) {
  const [h, m] = hhmm.split(':').map(Number)
  const t = h * 60 + m + min
  return `${String(Math.floor(t / 60) % 24).padStart(2, '0')}h${String(t % 60).padStart(2, '0')}`
}
const hora = (hhmm: string) => hhmm.replace(':', 'h')

function escapeHtml(s: string) {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

export function ClientPortal() {
  const { token } = useParams()
  const { brand } = useCompany()
  const [data, setData] = useState<PortalData | null>(null)
  const [guests, setGuests] = useState<{ id: string; name: string; arrived: boolean }[]>([])
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [tab, setTab] = useState<Tab>('inicio')
  const [voltarPara, setVoltarPara] = useState<Tab>('mais')
  const [aviso, setAviso] = useState<string | null>(null)
  const [ok, setOk] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  // cardápio
  const [escolhas, setEscolhas] = useState<Record<string, string[]>>({})
  // convidados
  const [novoNome, setNovoNome] = useState('')
  const [colar, setColar] = useState('')
  // música
  const [musica, setMusica] = useState<'equipe' | 'cliente' | null>(null)
  const [playlist, setPlaylist] = useState('')
  // pagamento
  const [copiado, setCopiado] = useState(false)
  // "Já paguei": valor + comprovante (obrigatório), conferido pela equipe.
  const [jaPaguei, setJaPaguei] = useState(false)
  const [valorComprovante, setValorComprovante] = useState('')
  // Pix que o cliente gerou e ainda não mandou comprovante (aviso no portal).
  const [pixPendentes, setPixPendentes] = useState<{ id: string; amount: number; created_at: string }[]>([])
  // quando o cliente acabou de gerar o Pix nesta tela, o aviso do próprio QR code já basta
  const [geradoAgora, setGeradoAgora] = useState(false)
  const fileRef = useRef<HTMLInputElement>(null)
  const [arquivo, setArquivo] = useState<File | null>(null)
  // avaliação
  const [notas, setNotas] = useState<Record<string, number>>({})
  const [comentario, setComentario] = useState('')

  useEffect(() => {
    if (token) load(true)
  }, [token])

  async function load(first = false) {
    if (first) setLoading(true)
    const [{ data: d, error }, { data: gs }, pend, pecas] = await Promise.all([
      supabase.rpc('portal_get', { p_token: token }),
      supabase.rpc('portal_list_guests', { p_token: token }),
      // se o banco ainda não tem essa função, o portal segue normal, sem o aviso
      supabase.rpc('portal_pending_pix', { p_token: token }),
      // peças que a casa não usa (migração 124); sem ela, tudo aparece
      supabase.rpc('portal_pecas', { p_token: token }),
    ])
    setPixPendentes(pend.error ? [] : ((pend.data ?? []) as { id: string; amount: number | string; created_at: string }[]).map((x) => ({ id: x.id, amount: Number(x.amount), created_at: x.created_at })))
    if (error || !d) {
      setNotFound(true)
      setLoading(false)
      return
    }
    const p = d as PortalData
    p.pecas_off = !pecas.error && Array.isArray(pecas.data) ? (pecas.data as string[]) : []
    let lista = (gs ?? []) as { id: string; name: string; arrived: boolean }[]
    // Só no computador de desenvolvimento (nunca no site publicado): prévia
    // com nomes fictícios e tema escolhido, para mostrar o portal sem expor
    // dados reais de clientes. Ex.: /portal/<token>?demo=1&tema=padrao
    if (import.meta.env.DEV) {
      const q = new URLSearchParams(window.location.search)
      if (q.get('demo')) {
        Object.assign(p, { cliente: 'Mariana', cliente_nome: 'Mariana Souza', crianca: 'Sofia', idade: 6, tema: 'Jardim encantado', historico: [], mensagens: [] })
        const nomes = ['Mariana Souza', 'Rafael Souza', 'Alice Souza', 'Beatriz Lima', 'Carlos Lima', 'Helena Costa', 'João Pedro Alves', 'Laura Mendes', 'Miguel Rocha', 'Sofia Martins', 'Davi Ferreira', 'Valentina Gomes']
        lista = lista.map((g, i) => ({ ...g, name: nomes[i % nomes.length] }))
      }
      const tema = q.get('tema')
      if ((tema === 'padrao' || tema === 'mario') && p.empresa) {
        p.empresa = { ...p.empresa, tema, ...(tema === 'padrao' ? { nome: 'Festa Feliz', logo_url: null } : {}) }
      }
      // Empresa fictícia com cardápio e roteiro diferentes dos da Brava.
      if (q.get('demo') === 'outra') {
        p.cardapio = {
          secoes: [
            { id: 'd1', nome: 'Salgados', ajuda: 'Servidos durante toda a festa.', modo: 'varias', quantidade: 3, outro: false, outro_rotulo: '', opcoes: ['Coxinha', 'Risole de queijo', 'Kibe', 'Bolinha de queijo', 'Esfiha de carne', 'Enroladinho de salsicha'] },
            { id: 'd2', nome: 'Sabor do bolo', ajuda: null, modo: 'uma', quantidade: 1, outro: true, outro_rotulo: 'Outro sabor (combinar com a equipe)', opcoes: ['Brigadeiro', 'Ninho com morango', 'Prestígio', 'Doce de leite'] },
            { id: 'd3', nome: 'Suco', ajuda: null, modo: 'uma', quantidade: 1, outro: false, outro_rotulo: '', opcoes: ['Uva', 'Laranja', 'Maracujá'] },
          ],
          escolhas: { d1: ['Coxinha', 'Kibe'], d2: ['Ninho com morango'] },
        }
        p.cardapio_confirmado_em = null
        p.roteiro_ligado = true
        p.roteiro_itens = [
          { titulo: 'Brinquedos liberados', detalhe: 'Monitores acompanham as crianças.', ref: 'inicio', minutos: 0, secao: null },
          { titulo: 'Show de mágica', detalhe: '', ref: 'inicio', minutos: 75, secao: null },
          { titulo: 'Parabéns', detalhe: '', ref: 'fim', minutos: 45, secao: null, destaque: true },
          { titulo: 'Entrega das lembrancinhas', detalhe: 'Na saída, com a equipe.', ref: 'fim', minutos: 10, secao: null },
        ]
      }
    }
    setData(p)
    setGuests(lista)
    if (first) {
      setEscolhas(p.cardapio?.escolhas ?? {})
      setMusica(p.musica)
      setPlaylist(p.playlist ?? '')
      const prox = p.cobranca?.modo === 'parcelas' ? (p.cobranca.cronograma?.parcelas ?? []).find((x) => Number(x.aberto) > 0) : undefined
      const sugerido = prox ? Number(prox.total_hoje) : p.saldo
      setValorComprovante(sugerido > 0 ? String(sugerido.toFixed(2)).replace('.', ',') : '')
    }
    setLoading(false)
  }

  function go(t: Tab) {
    setVoltarPara(tab)
    setTab(t)
    setAviso(null)
    setOk(null)
    window.scrollTo({ top: 0 })
  }

  async function run(fn: () => PromiseLike<{ error: { message: string } | null }>, sucesso: string) {
    setBusy(true)
    setAviso(null)
    setOk(null)
    const { error } = await fn()
    setBusy(false)
    if (error) {
      setAviso(friendlyDbError(error.message))
      return false
    }
    setOk(sucesso)
    await load()
    return true
  }

  const derived = useMemo(() => {
    if (!data) return null
    const hoje = data.hoje
    const dias = Math.round((new Date(`${data.data}T00:00:00`).getTime() - new Date(`${hoje}T00:00:00`).getTime()) / 86400000)
    const secoes = data.cardapio?.secoes ?? []
    return {
      dias,
      secoes,
      temCardapio: secoes.length > 0 && !(data.pecas_off ?? []).includes('cardapio'),
      cardapioAposPrazo: hoje > data.prazo_cardapio,
      cardapioFechado: hoje > data.data,
      convidadosFechado: hoje > data.prazo_convidados,
      pagamentoVencido: hoje > data.prazo_pagamento,
    }
  }, [data])

  // No computador de desenvolvimento, ?marca=festou mostra o visual do Festou com dados da Brava.
  const festou = brand.platformManaged || (import.meta.env.DEV && new URLSearchParams(window.location.search).get('marca') === 'festou')
  if (festou && import.meta.env.DEV) document.documentElement.dataset.brand = 'festou'
  C = data?.empresa?.tema === 'mario' ? MARIO : festou ? FESTOU : PADRAO

  if (loading) {
    return <div className="min-h-screen flex items-center justify-center text-sm" style={{ background: C.fundo, color: C.muted }}>Carregando...</div>
  }
  if (notFound || !data || !derived) {
    return (
      <div className="min-h-screen flex items-center justify-center p-6 text-center" style={{ background: C.fundo }}>
        <div>
          <div className="w-16 h-16 rounded-full mx-auto mb-3" style={{ background: C.borda }} />
          <p className="font-display font-semibold text-lg" style={{ color: C.texto }}>Link não encontrado ou encerrado</p>
          <p className="text-sm mt-1" style={{ color: C.muted }}>Confira se o endereço foi copiado certinho. O portal é encerrado alguns dias depois da festa; se precisar de algo, fale com a equipe.</p>
        </div>
      </div>
    )
  }

  const d = data
  const x = derived
  const liga = (id: string) => !(d.pecas_off ?? []).includes(id)
  const temPlaylist = (d.playlist_habilitada ?? d.vila) && liga('musica')
  const temConvidados = liga('convidados')
  const temPix = liga('pagamento_portal')
  const parcelas = d.cobranca?.modo === 'parcelas' ? d.cobranca.cronograma?.parcelas ?? [] : []
  const proxParcela = parcelas.find((p) => Number(p.aberto) > 0)
  const idadeMinima = d.idade_minima ?? 5
  const isSub = !['inicio', 'cardapio', 'convidados', 'pagamento', 'mais'].includes(tab)

  const tarefas = [
    ...(x.temCardapio ? [{
      titulo: 'Cardápio', tab: 'cardapio' as Tab, done: !!d.cardapio_confirmado_em,
      detalhe: d.cardapio_confirmado_em
        ? d.cardapio_apos_prazo ? 'Enviado após o prazo' : 'Confirmado'
        : x.cardapioAposPrazo ? `Prazo encerrado em ${diaMes(d.prazo_cardapio)} — ainda dá para enviar` : `Escolher até ${diaMes(d.prazo_cardapio)}`,
      atrasado: !d.cardapio_confirmado_em && x.cardapioAposPrazo,
    }] : []),
    ...(temConvidados ? [{
      titulo: 'Lista de convidados', tab: 'convidados' as Tab, done: guests.length > 0,
      detalhe: `${guests.length} ${guests.length === 1 ? 'nome' : 'nomes'} · enviar até ${diaMes(d.prazo_convidados)}`,
      atrasado: guests.length === 0 && x.convidadosFechado,
    }] : []),
    ...(temPlaylist
      ? [{ titulo: 'Música da festa', tab: 'musica' as Tab, done: !!d.musica, detalhe: d.musica === 'equipe' ? 'Músicas sugeridas pela equipe' : d.musica === 'cliente' ? 'Playlist enviada' : 'Opcional', atrasado: false }]
      : []),
    {
      ...(parcelas.length > 0
        ? {
            titulo: proxParcela ? `Pagamento: ${proxParcela.label.toLowerCase()}` : 'Pagamento', tab: 'pagamento' as Tab, done: !proxParcela,
            detalhe: !proxParcela ? 'Tudo pago'
              : proxParcela.status === 'atrasada' ? `${brl(Number(proxParcela.total_hoje))} hoje · venceu em ${diaMes(proxParcela.vencimento)}`
              : `${brl(Number(proxParcela.aberto))} · vence em ${diaMes(proxParcela.vencimento)}`,
            atrasado: proxParcela?.status === 'atrasada',
          }
        : {
            titulo: 'Pagamento do saldo', tab: 'pagamento' as Tab, done: d.saldo <= 0.005,
            detalhe: d.saldo <= 0.005 ? 'Tudo pago' : `${brl(d.saldo)} · até ${diaMes(d.prazo_pagamento)}`,
            atrasado: d.saldo > 0.005 && x.pagamentoVencido,
          }),
    },
    ...(liga('contrato') ? [{ titulo: 'Contrato', tab: 'contrato' as Tab, done: !!d.contrato, detalhe: d.contrato ? `Gerado em ${dataBr(d.contrato.gerado_em)}` : 'A equipe vai disponibilizar', atrasado: false }] : []),
  ]
  const feitas = tarefas.filter((t) => t.done).length
  const progresso = Math.round((feitas / tarefas.length) * 100)

  const maisItens: { titulo: string; detalhe: string; tab: Tab }[] = [
    ...(temPlaylist ? [{ titulo: 'Música da festa', detalhe: 'Equipe escolhe ou você envia sua playlist', tab: 'musica' as Tab }] : []),
    ...(liga('historico_portal') ? [{ titulo: 'Histórico de alterações', detalhe: 'Tudo o que foi feito neste portal', tab: 'historico' as Tab }] : []),
    ...(liga('contrato') ? [{ titulo: 'Contrato', detalhe: 'Ver resumo e baixar em PDF', tab: 'contrato' as Tab }] : []),
    ...(liga('programacao') && d.roteiro_ligado && (d.roteiro_itens ?? []).length > 0
      ? [{ titulo: 'Programação sugerida', detalhe: (d.roteiro_itens ?? []).slice(0, 3).map((it) => it.titulo).join(', '), tab: 'programacao' as Tab }]
      : []),
    ...(liga('regras') ? [{ titulo: 'Regras da casa', detalhe: 'Conforme o contrato', tab: 'regras' as Tab }] : []),
    ...(liga('chegar') ? [{ titulo: 'Como chegar', detalhe: 'Endereço e rota', tab: 'chegar' as Tab }] : []),
    ...(liga('falar_equipe') ? [{ titulo: 'Falar com a equipe', detalhe: 'Conversar pelo WhatsApp', tab: 'equipe' as Tab }] : []),
    ...(liga('avaliacao') ? [{ titulo: 'Avaliar a festa', detalhe: d.avaliou ? 'Avaliação enviada' : d.festa_terminou ? 'Disponível agora' : 'Libera ao fim da festa', tab: 'avaliacao' as Tab }] : []),
    { titulo: 'Seus dados e privacidade', detalhe: 'Como usamos as suas informações', tab: 'privacidade' },
  ]

  // ---------- ações ----------
  function chamarNoWhatsApp(assunto?: string) {
    const festa = d.crianca ? `a festa ${/a$/i.test(d.crianca.trim()) ? 'da' : 'do'} ${d.crianca}` : 'minha festa'
    openWhatsApp(d.empresa?.whatsapp ?? null, `Olá! Aqui é ${d.cliente_nome}, sobre ${festa} do dia ${dataBr(d.data)} (${d.unidade}).${assunto ? ` ${assunto}` : ''}`)
  }

  function avisarPrazoCardapio() {
    setAviso('A festa já aconteceu. Para alterar o cardápio, fale com a equipe.')
  }

  function escolher(sc: SecaoCardapio, nome: string) {
    if (x.cardapioFechado) return avisarPrazoCardapio()
    setEscolhas((prev) => {
      const atual = prev[sc.id] ?? []
      let nova: string[]
      if (atual.includes(nome)) nova = sc.quantidade === 1 ? atual : atual.filter((p) => p !== nome)
      else if (sc.quantidade === 1) nova = [nome]
      else if (atual.length >= sc.quantidade) nova = atual
      else nova = [...atual, nome]
      return { ...prev, [sc.id]: nova }
    })
  }

  const faltando = x.secoes.find((sc) => (escolhas[sc.id] ?? []).length !== sc.quantidade)
  const cardapioIncompleto = !!faltando
  const mesmaLista = (a: string[] = [], b: string[] = []) => [...a].sort().join('|') === [...b].sort().join('|')
  const cardapioMudou = !d.cardapio_confirmado_em || x.secoes.some((sc) => !mesmaLista(escolhas[sc.id], d.cardapio?.escolhas?.[sc.id]))

  async function salvarCardapio() {
    if (x.cardapioFechado || cardapioIncompleto) return
    const envio = Object.fromEntries(x.secoes.map((sc) => [sc.id, escolhas[sc.id] ?? []]))
    await run(
      () => supabase.rpc('portal_save_menu_choices', { p_token: token, p_escolhas: envio }),
      x.cardapioAposPrazo ? 'Cardápio enviado! A equipe recebeu o aviso de que foi depois do prazo.' : 'Cardápio confirmado! A equipe já recebeu.',
    )
  }

  async function addConvidado(e: FormEvent) {
    e.preventDefault()
    const nome = novoNome.trim()
    if (!nome) return
    if (await run(() => supabase.rpc('portal_add_guests', { p_token: token, p_names: [nome] }), `${nome} entrou na lista.`)) setNovoNome('')
  }

  async function addColados() {
    const nomes = colar.split('\n').map((n) => n.trim()).filter(Boolean)
    if (nomes.length === 0) return
    if (await run(() => supabase.rpc('portal_add_guests', { p_token: token, p_names: nomes }), `${nomes.length} nomes adicionados.`)) setColar('')
  }

  async function removerConvidado(id: string) {
    await run(() => supabase.rpc('portal_remove_guest', { p_token: token, p_entry_id: id }), 'Nome removido.')
  }

  async function salvarMusica(escolha: 'equipe' | 'cliente') {
    await run(
      () => supabase.rpc('portal_set_music', { p_token: token, p_choice: escolha, p_url: escolha === 'cliente' ? playlist : null }),
      escolha === 'equipe' ? 'Combinado! A equipe cuida da trilha sonora.' : 'Playlist salva. A equipe já recebeu.',
    )
  }

  async function enviarComprovante(e: FormEvent) {
    e.preventDefault()
    const valor = parseDecimal(valorComprovante)
    if (!valor || valor <= 0) return setAviso('Informe o valor que você pagou.')
    if (!arquivo) return setAviso('Anexe a foto ou o PDF do comprovante do Pix.')
    if (arquivo.size > 10 * 1024 * 1024) return setAviso('O arquivo é muito grande (máximo 10 MB).')
    setBusy(true)
    setAviso(null)
    const ext = (arquivo.name.split('.').pop() || 'jpg').toLowerCase().replace(/[^a-z0-9]/g, '')
    const path = `${token}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`
    const { error: upErr } = await supabase.storage.from('portal-comprovantes').upload(path, arquivo, { contentType: arquivo.type || undefined, upsert: false })
    if (upErr) {
      setBusy(false)
      setAviso('Não foi possível enviar o arquivo. Tente uma foto (JPG ou PNG) ou um PDF.')
      return
    }
    setBusy(false)
    if (await run(() => supabase.rpc('portal_submit_receipt', { p_token: token, p_amount: valor, p_path: path }), 'Recebemos! A equipe vai conferir o Pix e o pagamento aparece aqui.')) {
      setArquivo(null)
      setJaPaguei(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  // Cliente tocou em "Gerar Pix": registra para a equipe achar a festa pelo valor e horário.
  // Se o registro falhar, o Pix continua valendo (nunca bloqueia o pagamento).
  async function registrarPix(valor: number, rotulo: string) {
    setGeradoAgora(true)
    try {
      await supabase.rpc('portal_register_pix', { p_token: token, p_amount: valor, p_label: rotulo })
    } catch {
      // segue sem registro
    }
    const { data } = await supabase.rpc('portal_pending_pix', { p_token: token })
    if (data) setPixPendentes((data as { id: string; amount: number | string; created_at: string }[]).map((x) => ({ id: x.id, amount: Number(x.amount), created_at: x.created_at })))
  }

  function jaPagueiDe(valor: number) {
    setValorComprovante(String(valor.toFixed(2)).replace('.', ','))
    setJaPaguei(true)
  }

  async function copiarPix() {
    try {
      await navigator.clipboard.writeText(d.pix ?? '')
      setCopiado(true)
      setTimeout(() => setCopiado(false), 2000)
    } catch {
      // sem permissão de área de transferência: a chave fica visível para copiar à mão
    }
  }




  const categoriasAval = [
    { id: 'pratos', label: 'Pratos quentes' }, { id: 'bolo', label: 'Bolo' }, { id: 'doces', label: 'Docinhos' },
    { id: 'salgados', label: 'Salgadinhos' }, { id: 'atendimento', label: 'Atendimento' },
  ]
  const avaliacaoCompleta = categoriasAval.every((c) => notas[c.id])

  async function enviarAvaliacao() {
    if (!avaliacaoCompleta) return
    await run(
      () => supabase.rpc('portal_submit_review', { p_token: token, p_pratos: notas.pratos, p_bolo: notas.bolo, p_doces: notas.doces, p_salgados: notas.salgados, p_atendimento: notas.atendimento, p_comment: comentario }),
      'Obrigado pela avaliação!',
    )
  }

  async function baixarContrato() {
    if (!d.contrato?.texto) return
    const body = `<div class="contrato">${escapeHtml(d.contrato.texto)}</div>`
    await downloadPdf(body, '.contrato{white-space:pre-wrap;font-family:Arial,sans-serif;font-size:11px;line-height:1.5;color:#111}', `contrato-${d.data}.pdf`)
  }

  // ---------- peças visuais ----------
  const card = 'bg-white border rounded-2xl'
  const secaoTitulo = (t: string) => <h2 className="text-xs font-semibold tracking-wider uppercase mb-2" style={{ color: C.muted }}>{t}</h2>
  const radio = (selected: boolean) => (
    <span className="shrink-0 w-5 h-5 rounded-full flex items-center justify-center" style={{ border: `1.5px solid ${selected ? C.azul : C.borda3}` }}>
      <span className="w-2.5 h-2.5 rounded-full" style={{ background: selected ? C.azul : 'transparent' }} />
    </span>
  )

  const navPrincipal: { tab: Tab; label: string; icon: typeof Home }[] = [
    { tab: 'inicio', label: 'Início', icon: Home },
    ...(x.temCardapio ? [{ tab: 'cardapio' as Tab, label: 'Cardápio', icon: UtensilsCrossed }] : []),
    ...(temConvidados ? [{ tab: 'convidados' as Tab, label: 'Convidados', icon: Users }] : []),
    { tab: 'pagamento', label: 'Pagamento', icon: CreditCard },
  ]

  // Roteiro da unidade: cada item "X min depois do início" ou "X min antes do
  // fim", em ordem de horário, entre o início e o encerramento da festa.
  const minutosDe = (hhmm: string) => { const [h, m] = hhmm.split(':').map(Number); return h * 60 + m }
  const duracaoFesta = ((minutosDe(d.fim) - minutosDe(d.inicio)) + 1440) % 1440 || 1440
  const qtdSecao = (id: string) => x.secoes.find((sc) => sc.id === id)?.quantidade ?? 0
  const itensRoteiro = (d.roteiro_itens ?? [])
    .filter((it) => !it.secao || qtdSecao(it.secao) > 0)
    .map((it) => ({ ...it, offset: it.ref === 'fim' ? duracaoFesta - it.minutos : it.minutos }))
    .filter((it) => it.offset >= 0 && it.offset <= duracaoFesta)
    .sort((a, b) => a.offset - b.offset)
  // Item destacado (bolinha colorida): o que a empresa marcou. Roteiros salvos
  // antes dessa opção existir destacam o primeiro item, como era antes.
  const escolheuDestaque = (d.roteiro_itens ?? []).some((it) => it.destaque !== undefined)
  const horarios = [
    { hora: hora(d.inicio), titulo: 'Início da festa', detalhe: 'A recepção confere os nomes da lista na entrada.', cor: C.azul },
    ...itensRoteiro.map((it, i) => ({
      hora: somaMinutos(d.inicio, it.offset),
      titulo: it.titulo,
      detalhe: it.detalhe?.trim() || (it.ref === 'fim' ? `${duracao(it.minutos)} antes do encerramento.` : `${duracao(it.minutos)} após o início.`),
      cor: (escolheuDestaque ? it.destaque : i === 0) ? C.vermelho : C.azul,
    })),
    { hora: hora(d.fim), titulo: 'Encerramento', detalhe: `Hora extra pode ser contratada com a equipe${d.hora_extra ? ` (${brl(d.hora_extra)} por hora)` : ''}.`, cor: C.azul },
  ]
  const temRoteiro = liga('programacao') && !!d.roteiro_ligado && itensRoteiro.length > 0

  // Regras da casa (Configurações → Unidades). {{convidados}} e {{idade}}
  // viram o limite da festa e a idade que conta como convidado.
  const regras = (d.regras ?? []).map((r) => ({
    titulo: r.titulo,
    texto: r.texto.replace(/\{\{convidados\}\}/g, String(d.convidados_limite)).replace(/\{\{idade\}\}/g, String(idadeMinima)),
  }))

  const vagas = d.convidados_limite - guests.length

  return (
    <div className="min-h-screen" style={{ background: C.fundo, color: C.texto }}>
      <header className="sticky top-0 z-20" style={{ background: C.azul, borderBottom: `3px solid ${C.vermelho}` }}>
        <div className="max-w-6xl mx-auto h-14 md:h-16 px-4 md:px-7 flex items-center gap-3">
          {isSub ? (
            <button onClick={() => go(voltarPara === tab ? 'mais' : voltarPara)} className="md:hidden -ml-2 w-9 h-9 flex items-center justify-center text-white" aria-label="Voltar">
              <ChevronLeft className="w-5 h-5" />
            </button>
          ) : null}
          <LogoEmpresa empresa={d.empresa} className={`w-8 h-8 rounded-full bg-white ${isSub ? 'hidden md:block' : 'flex'}`} />
          <p className="flex-1 font-display font-semibold text-white">{TITULOS[tab]}</p>
          <span className="text-[11px] font-semibold rounded-full px-2.5 py-1" style={{ background: C.amarelo, color: C.marinho }}>{d.unidade}</span>
        </div>
      </header>

      <div className="max-w-6xl mx-auto md:px-7 md:py-6 md:flex md:gap-6 md:items-start">
        {/* Menu lateral (computador) */}
        <aside className="hidden md:flex md:flex-col gap-3 w-60 shrink-0 sticky top-24">
          <nav aria-label="Seções do portal" className={`${card} p-2 flex flex-col gap-0.5`} style={{ borderColor: C.borda }}>
            {navPrincipal.map((n) => (
              <button key={n.tab} onClick={() => go(n.tab)} aria-current={tab === n.tab ? 'page' : undefined}
                className="h-10 rounded-lg px-3 flex items-center gap-2.5 text-sm font-medium text-left"
                style={{ background: tab === n.tab ? C.navSel : 'transparent', color: tab === n.tab ? C.marinho : C.texto2 }}>
                <n.icon className="w-4 h-4" /> {n.label}
              </button>
            ))}
            <div className="h-px my-1.5 mx-1" style={{ background: C.linha }} />
            {maisItens.map((m) => (
              <button key={m.tab} onClick={() => go(m.tab)} className="min-h-[36px] rounded-lg px-3 text-[13px] text-left"
                style={{ background: tab === m.tab ? C.navSel : 'transparent', color: tab === m.tab ? C.marinho : C.texto2, fontWeight: tab === m.tab ? 600 : 500 }}>
                {m.titulo}
              </button>
            ))}
          </nav>
        </aside>

        <main className="flex-1 min-w-0 max-w-3xl px-4 py-4 md:p-0 pb-28 md:pb-0 space-y-4">
          {aviso && (
            <div role="alert" className="rounded-xl px-3 py-2.5 flex gap-2.5 items-start text-sm" style={{ background: '#FCF1DF', border: '1px solid #F1DDB8', color: '#6B4306' }}>
              <AlertTriangle className="w-4 h-4 mt-0.5 shrink-0" />
              <p className="flex-1">
                {aviso}
                {/fale com a equipe/i.test(aviso) && (
                  <button onClick={() => chamarNoWhatsApp()} className="block mt-1 font-semibold underline">Chamar a equipe no WhatsApp</button>
                )}
              </p>
              <button onClick={() => setAviso(null)} aria-label="Fechar aviso"><X className="w-4 h-4" /></button>
            </div>
          )}
          {ok && (
            <div role="status" className="rounded-xl px-3 py-2.5 flex gap-2.5 items-start text-sm" style={{ background: '#E6F2EC', color: '#14523D' }}>
              <Check className="w-4 h-4 mt-0.5 shrink-0" />
              <p className="flex-1">{ok}</p>
              <button onClick={() => setOk(null)} aria-label="Fechar"><X className="w-4 h-4" /></button>
            </div>
          )}

          {/* ===== INÍCIO ===== */}
          {tab === 'inicio' && (
            <>
              <section className="rounded-2xl overflow-hidden text-white" style={{ background: C.marinho }}>
                <div className="flex">
                  <div className="flex-1 p-4 md:p-6 flex flex-col gap-1">
                    <p className="text-xs" style={{ color: C.heroFraco }}>Olá, {d.cliente}</p>
                    <h1 className="font-display font-semibold text-2xl md:text-3xl leading-tight">{d.crianca ? `Festa ${/a$/i.test(d.crianca.trim()) ? 'da' : 'do'} ${d.crianca}` : 'Sua festa'}</h1>
                    <p className="text-sm" style={{ color: C.heroTexto }}>{[d.idade ? `${d.idade} anos` : null, d.tema].filter(Boolean).join(' · ')}</p>
                    <p className="text-xs mt-2" style={{ color: C.heroFraco }}>
                      {new Date(`${d.data}T12:00:00`).toLocaleDateString('pt-BR', { weekday: 'long', day: 'numeric', month: 'long' })}
                      <br />
                      {hora(d.inicio)} às {hora(d.fim)}
                    </p>
                  </div>
                  {d.empresa?.tema === 'mario' ? (
                    <img src={theo} alt="Urso Theo, mascote" className="w-32 md:w-56 h-40 md:h-52 object-cover shrink-0" style={{ objectPosition: 'center 12%' }} />
                  ) : (
                    <div className="flex items-center pr-5 md:pr-10 shrink-0" aria-hidden>
                      <PartyPopper className="w-16 h-16 md:w-24 md:h-24" style={{ color: C.heroFraco, opacity: 0.55 }} />
                    </div>
                  )}
                </div>
                <div className="grid grid-cols-3" style={{ background: C.azul }}>
                  {[
                    { v: x.dias < 0 ? '✓' : String(x.dias), l: x.dias < 0 ? 'festa realizada' : x.dias === 1 ? 'dia para a festa' : 'dias para a festa' },
                    { v: `${progresso}%`, l: 'preparativos' },
                    temConvidados ? { v: String(guests.length), l: 'convidados' } : { v: String(d.convidados_limite), l: 'convidados no pacote' },
                  ].map((s, i) => (
                    <div key={i} className="px-3 py-2.5" style={{ borderRight: i < 2 ? `1px solid ${C.heroDivisor}` : undefined }}>
                      <p className="font-display font-semibold text-xl" style={{ color: d.empresa?.tema === 'mario' ? C.amarelo : '#FFFFFF' }}>{s.v}</p>
                      <p className="text-[11px]" style={{ color: C.heroTexto2 }}>{s.l}</p>
                    </div>
                  ))}
                </div>
                <div className="h-1" style={{ background: C.vermelho }} />
              </section>

              <section>
                <div className="flex justify-between items-baseline">
                  {secaoTitulo('Preparativos')}
                  <span className="text-xs" style={{ color: C.muted }}>{feitas} de {tarefas.length} concluídos</span>
                </div>
                <div className={`${card} overflow-hidden`} style={{ borderColor: C.borda }}>
                  {tarefas.map((t) => (
                    <button key={t.titulo} onClick={() => go(t.tab)} className="w-full flex items-center gap-3 text-left px-4 py-3 min-h-[60px]" style={{ borderBottom: `1px solid ${C.linha}` }}>
                      <span className="shrink-0 w-6 h-6 rounded-full flex items-center justify-center"
                        style={{ border: `1.5px solid ${t.done ? '#1F7A5C' : t.atrasado ? '#B23A3A' : C.borda3}`, background: t.done ? '#1F7A5C' : 'transparent' }}>
                        {t.done && <Check className="w-3.5 h-3.5 text-white" strokeWidth={3} />}
                      </span>
                      <span className="flex-1">
                        <span className="block font-medium text-sm">{t.titulo}</span>
                        <span className="block text-xs" style={{ color: t.atrasado ? '#B23A3A' : C.muted }}>{t.detalhe}</span>
                      </span>
                      <ChevronRight className="w-4 h-4" style={{ color: C.muted3 }} />
                    </button>
                  ))}
                </div>
              </section>
            </>
          )}

          {/* ===== CARDÁPIO ===== */}
          {tab === 'cardapio' && x.temCardapio && (
            <>
              <div className="rounded-xl px-3 py-2.5 flex gap-2.5 items-start text-sm" style={{ background: x.cardapioFechado ? '#F8E5E5' : x.cardapioAposPrazo ? '#FCF1DF' : C.navSel, color: x.cardapioFechado ? '#B23A3A' : x.cardapioAposPrazo ? '#6B4306' : C.marinho }}>
                <Clock className="w-4 h-4 shrink-0 mt-0.5" />
                <span>
                  {x.cardapioFechado
                    ? 'A festa já aconteceu. Para alterar o cardápio, fale com a equipe.'
                    : x.cardapioAposPrazo
                      ? `O prazo era ${diaMes(d.prazo_cardapio)} (${antesDaFesta(d.data, d.prazo_cardapio)}). Você ainda pode enviar, mas a equipe será avisada de que foi enviado depois do prazo.`
                      : `Escolha até ${diaMes(d.prazo_cardapio)} — ${antesDaFesta(d.data, d.prazo_cardapio)}.`}
                  {d.cardapio_confirmado_em && d.cardapio_apos_prazo && <span className="block mt-0.5 font-medium">Seu cardápio foi enviado após o prazo.</span>}
                </span>
              </div>

              {x.secoes.map((sc) => {
                const marcadas = escolhas[sc.id] ?? []
                const opcoes = [...sc.opcoes, ...(sc.outro ? [sc.outro_rotulo] : [])]
                const emGrade = sc.quantidade === 1 && opcoes.length <= 6 && opcoes.every((o) => o.length <= 14)
                return (
                  <section key={sc.id}>
                    <div className="flex justify-between items-baseline mb-2">
                      <h2 className="font-display font-semibold text-lg">{sc.nome}</h2>
                      {sc.quantidade > 1 && <span className="text-sm font-semibold" style={{ color: C.azul }}>{marcadas.length} de {sc.quantidade}</span>}
                    </div>
                    {sc.ajuda && <p className="text-xs mb-2" style={{ color: C.muted }}>{sc.ajuda}</p>}
                    {sc.modo === 'pacote' && (
                      <div className={`${card} px-4 py-2.5 mb-2 text-sm space-y-1`} style={{ borderColor: C.borda, color: C.texto2 }}>
                        <div className="flex justify-between"><span>Inclusos no plano {d.pacote ?? ''}</span><strong>{d.pratos_inclusos}</strong></div>
                        <div className="flex justify-between"><span>Adicionais contratados</span><strong>{d.pratos_adicionais}</strong></div>
                      </div>
                    )}
                    {sc.quantidade === 0 ? (
                      <p className="text-sm" style={{ color: C.muted }}>Seu plano não inclui {sc.nome.toLowerCase()}. Para incluir, fale com a equipe.</p>
                    ) : emGrade ? (
                      <div className="grid grid-cols-3 gap-2">
                        {opcoes.map((o) => {
                          const sel = marcadas.includes(o)
                          return (
                            <button key={o} onClick={() => escolher(sc, o)} aria-pressed={sel} className="h-11 rounded-xl text-sm font-medium px-1"
                              style={{ border: `1.5px solid ${sel ? C.azul : C.borda3}`, background: sel ? C.azul : 'white', color: sel ? 'white' : C.texto }}>
                              {o}
                            </button>
                          )
                        })}
                      </div>
                    ) : (
                      <div className={`${card} overflow-hidden`} style={{ borderColor: C.borda }}>
                        {opcoes.map((o) => {
                          const sel = marcadas.includes(o)
                          return (
                            <button key={o} onClick={() => escolher(sc, o)} aria-pressed={sel} className="w-full flex items-center gap-3 text-left px-4 py-2.5 min-h-[46px] text-sm"
                              style={{ borderBottom: `1px solid ${C.linha}`, background: sel ? C.sel : 'white', color: x.cardapioFechado && !sel ? C.muted2 : C.texto }}>
                              {radio(sel)} {o}
                            </button>
                          )
                        })}
                      </div>
                    )}
                    {sc.outro && marcadas.includes(sc.outro_rotulo) && (
                      <p className="text-xs mt-2 rounded-lg px-3 py-2" style={{ background: '#FFF6DB', color: '#5C4300' }}>
                        Ao confirmar, a equipe recebe o aviso e combina com você.
                        <button onClick={() => chamarNoWhatsApp(`Quero combinar ${sc.nome.toLowerCase()} fora da lista.`)} className="block mt-1.5 font-semibold underline">Combinar pelo WhatsApp agora</button>
                      </p>
                    )}
                  </section>
                )
              })}

              <button onClick={salvarCardapio} disabled={busy || x.cardapioFechado || cardapioIncompleto || !cardapioMudou}
                className="w-full h-12 rounded-xl font-semibold text-white disabled:opacity-100"
                style={{ background: x.cardapioFechado || cardapioIncompleto ? C.borda : !cardapioMudou ? '#1F7A5C' : C.vermelho, color: x.cardapioFechado || cardapioIncompleto ? C.muted2 : 'white' }}>
                {x.cardapioFechado ? 'A festa já aconteceu'
                  : faltando ? (faltando.quantidade === 1 ? `Escolha: ${faltando.nome.toLowerCase()}` : `Escolha ${faltando.quantidade} em ${faltando.nome.toLowerCase()}`)
                  : !cardapioMudou ? (d.cardapio_apos_prazo ? 'Enviado após o prazo' : 'Cardápio confirmado')
                  : busy ? 'Salvando...' : x.cardapioAposPrazo ? 'Enviar mesmo após o prazo' : 'Confirmar cardápio'}
              </button>
              {!x.cardapioFechado && !x.cardapioAposPrazo && <p className="text-xs text-center" style={{ color: C.muted }}>Depois de confirmar, você ainda pode trocar até o prazo.</p>}
            </>
          )}

          {/* ===== CONVIDADOS ===== */}
          {tab === 'convidados' && temConvidados && (
            <>
              <section className={`${card} px-4 py-3 space-y-2`} style={{ borderColor: C.borda }}>
                <div className="flex justify-between items-baseline">
                  <p className="font-display font-semibold text-2xl">{guests.length} <span className="text-sm font-medium" style={{ color: C.muted }}>de {d.convidados_limite}</span></p>
                  <span className="text-xs font-medium" style={{ color: vagas >= 0 ? '#1F7A5C' : '#B23A3A' }}>{vagas >= 0 ? `${vagas} vagas` : `${-vagas} acima do limite`}</span>
                </div>
                <div className="h-1 rounded-full overflow-hidden" style={{ background: C.borda }}>
                  <div className="h-1" style={{ background: C.azul, width: `${Math.min(100, d.convidados_limite ? (guests.length / d.convidados_limite) * 100 : 0)}%` }} />
                </div>
                <p className="text-xs" style={{ color: x.convidadosFechado ? '#B23A3A' : C.muted }}>
                  {x.convidadosFechado ? `Lista fechada (prazo: ${antesDaFesta(d.data, d.prazo_convidados)}). Para incluir alguém, fale com a equipe.` : `Pode alterar até ${diaMes(d.prazo_convidados)} (${antesDaFesta(d.data, d.prazo_convidados)}).`}
                </p>
              </section>
              <div className="rounded-xl px-3 py-2.5 flex gap-2.5 text-[13px]" style={{ background: C.sel, color: C.marinho }}>
                <Info className="w-4 h-4 mt-0.5 shrink-0" />
                <p>Coloque <strong>todas as pessoas que estarão presentes</strong>, incluindo você e o aniversariante. Contamos como convidado quem tem <strong>{idadeMinima} {idadeMinima === 1 ? 'ano' : 'anos'} ou mais</strong>.</p>
              </div>
              {!x.convidadosFechado && (
                <>
                  <form onSubmit={addConvidado} className="flex gap-2">
                    <input value={novoNome} onChange={(e) => setNovoNome(e.target.value)} placeholder="Nome e sobrenome" aria-label="Nome do convidado"
                      className="flex-1 min-w-0 h-11 rounded-xl px-3 text-sm bg-white" style={{ border: `1px solid ${C.campo}` }} />
                    <button type="submit" disabled={busy} className="h-11 px-4 rounded-xl text-white font-semibold text-sm" style={{ background: C.azul }}>Adicionar</button>
                  </form>
                  <details className={`${card} px-3`} style={{ borderColor: C.borda }}>
                    <summary className="min-h-[44px] flex items-center text-[13px] font-medium cursor-pointer" style={{ color: C.azul }}>Colar vários nomes de uma vez</summary>
                    <div className="pb-3 space-y-2">
                      <textarea value={colar} onChange={(e) => setColar(e.target.value)} rows={4} placeholder="Um nome por linha (dá para colar do WhatsApp)" aria-label="Vários nomes"
                        className="w-full rounded-lg p-2.5 text-sm" style={{ border: `1px solid ${C.campo}` }} />
                      <button onClick={addColados} disabled={busy} className="h-10 px-3.5 rounded-lg text-[13px] font-semibold bg-white" style={{ border: `1px solid ${C.botaoBorda}`, color: C.azul }}>Adicionar todos</button>
                    </div>
                  </details>
                </>
              )}
              <section className={`${card} overflow-hidden`} style={{ borderColor: C.borda }}>
                {guests.length === 0 && <p className="text-sm p-4" style={{ color: C.muted }}>Nenhum nome ainda.</p>}
                {guests.map((g, i) => (
                  <div key={g.id} className="flex items-center gap-3 pl-4 pr-1 min-h-[46px] text-sm" style={{ borderBottom: `1px solid ${C.linha}` }}>
                    <span className="w-6 text-xs" style={{ color: C.muted3 }}>{i + 1}</span>
                    <span className="flex-1">{g.name}</span>
                    {!x.convidadosFechado && !g.arrived && (
                      <button onClick={() => removerConvidado(g.id)} aria-label={`Remover ${g.name}`} className="w-11 h-11 flex items-center justify-center" style={{ color: C.muted2 }}>
                        <X className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                ))}
              </section>
              <p className="text-[11px] text-center" style={{ color: C.muted2 }}>Cada nome salvo já aparece na lista da recepção.</p>
            </>
          )}

          {/* ===== MÚSICA ===== */}
          {tab === 'musica' && temPlaylist && (
            <>
              <div>
                <h1 className="font-display font-semibold text-xl">A trilha sonora do grande dia</h1>
                <p className="text-sm mt-1" style={{ color: C.muted }}>Opcional. Escolha como prefere a música da festa.</p>
              </div>
              <div className={`${card} overflow-hidden`} style={{ borderColor: C.borda }}>
                <button onClick={() => { setMusica('equipe'); salvarMusica('equipe') }} className="w-full flex gap-3 items-start text-left p-4" style={{ borderBottom: `1px solid ${C.linha}`, background: musica === 'equipe' ? C.sel : 'white' }}>
                  {radio(musica === 'equipe')}
                  <span><span className="block font-medium text-sm">Músicas sugeridas pela equipe</span><span className="block text-xs" style={{ color: C.muted }}>Seleção infantil e de festa, pensada para cada momento.</span></span>
                </button>
                <button onClick={() => setMusica('cliente')} className="w-full flex gap-3 items-start text-left p-4" style={{ background: musica === 'cliente' ? C.sel : 'white' }}>
                  {radio(musica === 'cliente')}
                  <span><span className="block font-medium text-sm">Quero enviar minha playlist</span><span className="block text-xs" style={{ color: C.muted }}>Cole o link de uma playlist do Spotify.</span></span>
                </button>
              </div>
              {musica === 'cliente' && (
                <div className="space-y-2">
                  <label htmlFor="playlist" className="text-[13px] font-medium flex items-center gap-1.5"><Music2 className="w-4 h-4" /> Link da playlist</label>
                  <input id="playlist" value={playlist} onChange={(e) => setPlaylist(e.target.value)} placeholder="https://open.spotify.com/playlist/..."
                    className="w-full h-11 rounded-xl px-3 text-sm bg-white" style={{ border: `1px solid ${C.campo}` }} />
                  <button onClick={() => salvarMusica('cliente')} disabled={busy} className="w-full h-11 rounded-xl text-white font-semibold" style={{ background: C.azul }}>Salvar playlist</button>
                </div>
              )}
            </>
          )}

          {/* ===== PAGAMENTO ===== */}
          {tab === 'pagamento' && (
            <>
              <section className={`${card} p-4 space-y-3`} style={{ borderColor: C.borda }}>
                <div>
                  <p className="text-xs" style={{ color: C.muted }}>Saldo a pagar</p>
                  <p className="font-display font-semibold text-3xl">{brl(d.saldo)}</p>
                  <p className="text-xs mt-0.5" style={{ color: d.saldo > 0.005 && (parcelas.length ? proxParcela?.status === 'atrasada' : x.pagamentoVencido) ? '#B23A3A' : C.muted }}>
                    {d.saldo <= 0.005 ? 'Tudo pago. Obrigado!' : parcelas.length ? `Em ${parcelas.length} ${parcelas.length === 1 ? 'parcela' : 'parcelas'} — veja abaixo.` : x.pagamentoVencido ? `Prazo encerrado (até ${antesDaFesta(d.data, d.prazo_pagamento)}). Fale com a equipe.` : `Quitar até ${diaMes(d.prazo_pagamento)}, ${antesDaFesta(d.data, d.prazo_pagamento)}.`}
                  </p>
                </div>
                <div className="h-1 rounded-full overflow-hidden" style={{ background: C.borda }}>
                  <div className="h-1" style={{ background: '#1F7A5C', width: `${d.valor_total > 0 ? Math.min(100, (d.pago / d.valor_total) * 100) : 0}%` }} />
                </div>
                <div className="grid grid-cols-2 gap-2 text-[13px]">
                  <div><p style={{ color: C.muted }}>Valor da festa</p><p className="font-medium">{brl(d.valor_total)}</p></div>
                  <div><p style={{ color: C.muted }}>Pago</p><p className="font-medium">{brl(d.pago)}</p></div>
                </div>
              </section>

              {parcelas.length > 0 && (
                <>
                  {proxParcela?.status === 'atrasada' && (
                    <div role="alert" className="rounded-xl px-3 py-2.5 text-[13px]" style={{ background: '#F8E5E5', color: '#B23A3A' }}>
                      <b>A {proxParcela.label.toLowerCase()} venceu em {diaMes(proxParcela.vencimento)}.</b>{' '}
                      {Number(proxParcela.multa) + Number(proxParcela.juros) > 0
                        ? <>Valor para pagamento hoje: <b>{brl(Number(proxParcela.total_hoje))}</b> (parcela {brl(Number(proxParcela.aberto))} + multa {brl(Number(proxParcela.multa))} + juros {brl(Number(proxParcela.juros))}, conforme o contrato).</>
                        : <>Valor: <b>{brl(Number(proxParcela.aberto))}</b>.</>}
                      {temPix ? ' Se já pagou, toque em "Já paguei" e envie o comprovante.' : ''}
                    </div>
                  )}
                  <section className={`${card} p-4`} style={{ borderColor: C.borda }}>
                    {secaoTitulo('Suas parcelas')}
                    {parcelas.map((p) => {
                      const ok = p.status === 'paga'
                      const atr = p.status === 'atrasada'
                      return (
                        <div key={p.seq} className="flex gap-3 items-start py-2.5" style={{ borderBottom: `1px solid ${C.linha}` }}>
                          <span className="w-6 h-6 rounded-full flex items-center justify-center text-xs font-bold shrink-0 mt-0.5"
                            style={ok ? { background: '#1F7A5C', color: '#fff' } : atr ? { background: '#B23A3A', color: '#fff' } : { border: `1.5px solid ${C.borda3}` }}>
                            {ok ? <Check className="w-3.5 h-3.5" /> : atr ? '!' : ''}
                          </span>
                          <div className="flex-1 min-w-0">
                            <p className="text-sm font-medium">{p.label}</p>
                            <p className="text-xs" style={{ color: atr ? '#B23A3A' : C.muted, fontWeight: atr ? 600 : 400 }}>
                              {ok ? (p.paga_em ? `Paga em ${diaMes(p.paga_em)}` : 'Paga')
                                : atr ? `Venceu em ${diaMes(p.vencimento)}${Number(p.multa) + Number(p.juros) > 0 ? ' · com multa e juros' : ''}`
                                : p.status === 'parcial' ? `Paga em parte · falta ${brl(Number(p.aberto))} até ${diaMes(p.vencimento)}`
                                : p.status === 'vence_hoje' ? 'Vence hoje' : `Vence em ${diaMes(p.vencimento)}`}
                            </p>
                          </div>
                          <span className="text-sm font-semibold tabular-nums" style={{ color: atr ? '#B23A3A' : C.texto }}>
                            {brl(atr ? Number(p.total_hoje) : Number(p.valor))}
                          </span>
                        </div>
                      )
                    })}
                  </section>
                </>
              )}

              {d.saldo > 0.005 && !temPix && (
                <section className={`${card} p-4`} style={{ borderColor: C.borda }}>
                  <p className="text-sm" style={{ color: C.texto2 }}>Para pagar o saldo de <b>{brl(d.saldo)}</b>, combine com a equipe.</p>
                  {liga('falar_equipe') && <button onClick={() => chamarNoWhatsApp('Quero pagar o saldo da festa.')} className="mt-2 text-sm font-semibold underline" style={{ color: C.azul }}>Falar com a equipe no WhatsApp</button>}
                </section>
              )}
              {d.saldo > 0.005 && temPix && (
                <section className={`${card} p-4 space-y-3`} style={{ borderColor: C.borda }}>
                  <p className="font-semibold">Pagar com Pix</p>
                  {pixPendentes.length > 0 && !jaPaguei && !geradoAgora && (
                    <div className="rounded-xl px-3 py-2.5 text-[13px] space-y-2" style={{ background: '#FFF3CD', color: '#6B4A00' }} role="status">
                      <p>
                        <b>Você gerou um Pix de {brl(pixPendentes[0].amount)}</b> em {new Date(pixPendentes[0].created_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' })} e ainda não enviou o comprovante.
                        {pixPendentes.length > 1 ? ` Há mais ${pixPendentes.length - 1} Pix gerado${pixPendentes.length > 2 ? 's' : ''} sem comprovante.` : ''} Já pagou? Envie a foto do comprovante para a equipe localizar o seu pagamento.
                      </p>
                      <button type="button" onClick={() => jaPagueiDe(pixPendentes[0].amount)} className="h-9 px-3 rounded-lg text-[13px] font-semibold text-white" style={{ background: C.azul }}>
                        Já paguei, enviar comprovante
                      </button>
                    </div>
                  )}
                  {d.pix ? (
                    <PixPagamento
                      chave={d.pix}
                      nome={d.empresa?.nome ?? d.unidade}
                      cidade={cidadeDoEndereco(d.endereco)}
                      identificador={`${d.crianca ?? d.cliente_nome ?? ""}${d.data.slice(8, 10)}${d.data.slice(5, 7)}`}
                      opcoes={[
                        ...(proxParcela ? [{ label: proxParcela.label, valor: Number(proxParcela.status === "atrasada" ? proxParcela.total_hoje : proxParcela.aberto) }] : []),
                        ...(!proxParcela || Math.abs(Number(proxParcela.aberto) - d.saldo) > 0.005 ? [{ label: "Saldo total", valor: d.saldo }] : []),
                      ]}
                      copiado={copiado}
                      onCopiarChave={copiarPix}
                      onGerar={registrarPix}
                    />
                  ) : (
                    <p className="text-sm" style={{ color: C.muted }}>Peça a chave Pix à equipe.</p>
                  )}
                  {!jaPaguei ? (
                    <div className="space-y-2 pt-1">
                      <button type="button" onClick={() => setJaPaguei(true)} className="w-full h-11 rounded-xl text-white font-semibold" style={{ background: C.azul }}>
                        Já paguei
                      </button>
                      <p className="text-xs" style={{ color: C.muted }}>Depois de pagar, toque em "Já paguei" e envie o comprovante. A equipe confere o Pix e o pagamento aparece aqui em "Pagamentos registrados".</p>
                    </div>
                  ) : (
                    <form onSubmit={enviarComprovante} className="space-y-2 pt-1">
                      <p className="text-[13px] font-medium">Já paguei: envie o comprovante</p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <input value={valorComprovante} onChange={(e) => setValorComprovante(e.target.value)} inputMode="decimal" placeholder="Valor pago (R$)" aria-label="Valor pago"
                          className="h-11 rounded-xl px-3 text-sm bg-white" style={{ border: `1px solid ${C.campo}` }} />
                        <label className="h-11 rounded-xl px-3 text-sm bg-white flex items-center gap-2 cursor-pointer" style={{ border: `1px dashed ${C.tracejado}`, color: C.azul }}>
                          <Upload className="w-4 h-4" />
                          <span className="truncate">{arquivo ? arquivo.name : 'Anexar comprovante (foto ou PDF)'}</span>
                          <input ref={fileRef} type="file" accept="image/*,application/pdf" className="sr-only" onChange={(e) => setArquivo(e.target.files?.[0] ?? null)} />
                        </label>
                      </div>
                      <div className="flex gap-2">
                        <button type="button" onClick={() => { setJaPaguei(false); setArquivo(null) }} className="h-11 px-4 rounded-xl text-sm font-medium" style={{ border: `1px solid ${C.campo}`, color: C.muted }}>Voltar</button>
                        <button type="submit" disabled={busy || !arquivo} className="flex-1 h-11 rounded-xl text-white font-semibold disabled:opacity-60" style={{ background: C.azul }}>{busy ? 'Enviando...' : 'Enviar comprovante'}</button>
                      </div>
                      <p className="text-xs" style={{ color: C.muted }}>O comprovante é obrigatório. A equipe confere o Pix no banco e confirma ou recusa o pagamento.</p>
                    </form>
                  )}
                </section>
              )}

              {d.comprovantes.length > 0 && (
                <section>
                  {secaoTitulo('Comprovantes enviados')}
                  <div className={`${card} px-4`} style={{ borderColor: C.borda }}>
                    {d.comprovantes.map((c) => (
                      <div key={c.id} className="py-3 text-sm" style={{ borderBottom: `1px solid ${C.linha}` }}>
                        <div className="flex justify-between">
                          <span>{brl(c.valor)} · {dataHora(c.enviado_em)}</span>
                          <span className="text-xs font-semibold" style={{ color: c.status === 'lancado' ? '#1F7A5C' : c.status === 'recusado' ? '#B23A3A' : '#B8720A' }}>
                            {c.status === 'lancado' ? 'Confirmado' : c.status === 'recusado' ? 'Recusado' : 'Em análise'}
                          </span>
                        </div>
                        {c.status === 'recusado' && c.motivo && <p className="text-xs mt-0.5" style={{ color: '#B23A3A' }}>Motivo: {c.motivo}. Envie outro comprovante ou fale com a equipe.</p>}
                      </div>
                    ))}
                  </div>
                </section>
              )}

              <section>
                {secaoTitulo('Pagamentos registrados')}
                <div className={`${card} px-4`} style={{ borderColor: C.borda }}>
                  {d.pagamentos.length === 0 && <p className="text-sm py-3" style={{ color: C.muted }}>Nenhum pagamento registrado ainda.</p>}
                  {d.pagamentos.map((p, i) => (
                    <div key={i} className="flex justify-between items-center min-h-[52px] text-sm" style={{ borderBottom: `1px solid ${C.linha}` }}>
                      <div><p className="font-medium">{p.obs || 'Pagamento'}</p><p className="text-xs" style={{ color: C.muted }}>{dataBr(p.data)}{p.forma ? ` · ${FORMA[p.forma] ?? p.forma}` : ''}</p></div>
                      <span className="font-medium tabular-nums">{brl(p.valor)}</span>
                    </div>
                  ))}
                </div>
              </section>
            </>
          )}

          {/* ===== MAIS (celular) ===== */}
          {tab === 'mais' && (
            <div className={`${card} overflow-hidden`} style={{ borderColor: C.borda }}>
              {maisItens.map((m) => (
                <button key={m.tab} onClick={() => go(m.tab)} className="w-full flex items-center gap-3 text-left px-4 py-3 min-h-[58px]" style={{ borderBottom: `1px solid ${C.linha}` }}>
                  <span className="flex-1"><span className="block font-medium text-sm">{m.titulo}</span><span className="block text-xs" style={{ color: C.muted }}>{m.detalhe}</span></span>
                  <ChevronRight className="w-4 h-4" style={{ color: C.muted3 }} />
                </button>
              ))}
            </div>
          )}

          {/* ===== HISTÓRICO ===== */}
          {tab === 'historico' && liga('historico_portal') && (
            <>
              <p className="text-sm" style={{ color: C.muted }}>Tudo o que foi feito neste portal fica registrado aqui e também chega para a equipe.</p>
              <div className={`${card} px-4`} style={{ borderColor: C.borda }}>
                {d.historico.length === 0 && <p className="text-sm py-3" style={{ color: C.muted }}>Nada registrado ainda.</p>}
                {d.historico.map((h, i) => (
                  <div key={i} className="flex gap-3 py-2.5 text-[13px]" style={{ borderBottom: `1px solid ${C.linha}` }}>
                    <span className="w-24 shrink-0 text-xs tabular-nums" style={{ color: C.muted2 }}>{dataHora(h.em)}</span>
                    <span className="flex-1">{h.texto}</span>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* ===== CONTRATO ===== */}
          {tab === 'contrato' && liga('contrato') && (
            <>
              {d.contrato ? (
                <p className="text-sm font-medium flex items-center gap-2" style={{ color: '#1F7A5C' }}><Check className="w-4 h-4" /> Contrato gerado em {dataBr(d.contrato.gerado_em)}</p>
              ) : (
                <p className="text-sm" style={{ color: C.muted }}>O contrato ainda não foi disponibilizado. A equipe avisa quando estiver pronto.</p>
              )}
              <section className={`${card} px-4 text-[13px]`} style={{ borderColor: C.borda }}>
                {[
                  ['Plano', d.pacote ?? '—'],
                  ...x.secoes.filter((sc) => sc.modo === 'pacote').map((sc) => [sc.nome, `${d.pratos_inclusos} do plano${d.pratos_adicionais ? ` + ${d.pratos_adicionais} adicional(is)` : ''}`]),
                  ['Data e horário', `${dataBr(d.data)} · ${hora(d.inicio)} às ${hora(d.fim)}`],
                  ['Convidados', `até ${d.convidados_limite}${d.convidados_a_mais ? ` (${d.convidados_a_mais} a mais incluídos)` : ''}`],
                  ['Valor', brl(d.valor_total)],
                ].map(([k, v]) => (
                  <div key={k} className="flex justify-between gap-3 py-2.5" style={{ borderBottom: `1px solid ${C.linha}` }}>
                    <span style={{ color: C.muted }}>{k}</span><span className="font-medium text-right">{v}</span>
                  </div>
                ))}
              </section>
              {d.contrato?.texto && (
                <button onClick={baixarContrato} className="w-full h-12 rounded-xl text-white font-semibold flex items-center justify-center gap-2" style={{ background: C.azul }}>
                  <Download className="w-4 h-4" /> Baixar contrato (PDF)
                </button>
              )}
            </>
          )}

          {/* ===== PROGRAMAÇÃO ===== */}
          {tab === 'programacao' && temRoteiro && (
            <section className={`${card} p-4`} style={{ borderColor: C.borda }}>
              {horarios.map((h, i) => (
                <div key={h.titulo} className="flex gap-3.5">
                  <div className="w-12 shrink-0 font-display font-semibold text-sm pt-0.5">{h.hora}</div>
                  <div className="flex flex-col items-center shrink-0">
                    <span className="w-2.5 h-2.5 rounded-full mt-1.5" style={{ background: h.cor }} />
                    {i < horarios.length - 1 && <span className="flex-1 w-px" style={{ background: C.borda }} />}
                  </div>
                  <div className="pb-4">
                    <p className="font-medium text-sm">{h.titulo}</p>
                    <p className="text-xs" style={{ color: C.muted }}>{h.detalhe}</p>
                  </div>
                </div>
              ))}
              <p className="text-[11px]" style={{ color: C.muted2 }}>Horários sugeridos — a equipe ajusta no dia conforme o andamento da festa.</p>
            </section>
          )}

          {/* ===== REGRAS ===== */}
          {tab === 'regras' && liga('regras') && (
            <>
              <p className="text-sm" style={{ color: C.muted }}>As mesmas regras do seu contrato, em resumo.</p>
              <div className={`${card} px-4`} style={{ borderColor: C.borda }}>
                {regras.map((r) => (
                  <div key={r.titulo} className="py-3" style={{ borderBottom: `1px solid ${C.linha}` }}>
                    <p className="font-medium text-sm">{r.titulo}</p>
                    <p className="text-[13px] mt-0.5" style={{ color: C.texto2 }}>{r.texto}</p>
                  </div>
                ))}
              </div>
            </>
          )}

          {/* ===== COMO CHEGAR ===== */}
          {tab === 'chegar' && liga('chegar') && (
            <>
              <section className={`${card} p-4 space-y-1`} style={{ borderColor: C.borda }}>
                <p className="font-semibold flex items-center gap-2"><MapPin className="w-4 h-4" style={{ color: C.vermelho }} /> {d.empresa?.nome ? `${d.empresa.nome} · ` : ''}{d.unidade}</p>
                <p className="text-[13px]" style={{ color: C.muted }}>{d.endereco ?? 'Peça o endereço à equipe.'}</p>
              </section>
              {d.endereco && (
                <a href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(d.endereco)}`} target="_blank" rel="noreferrer"
                  className="w-full h-12 rounded-xl text-white font-semibold flex items-center justify-center" style={{ background: C.azul }}>
                  Abrir rota no mapa
                </a>
              )}
            </>
          )}

          {/* ===== PRIVACIDADE (LGPD) ===== */}
          {tab === 'privacidade' && (
            <section className={`${card} p-5 space-y-4 text-sm leading-relaxed`} style={{ borderColor: C.borda }}>
              {([
                ['Quem cuida dos seus dados', `${d.empresa?.nome ?? 'A casa de festas'} é a responsável pelos dados desta festa. O sistema usado pela casa apenas guarda e organiza essas informações para ela, sem usá-las para nenhum outro fim.`],
                ['Quais dados', 'Seu nome, telefone e dados de contato; os dados da festa (data, pacote, cardápio, pagamentos e comprovantes); o nome e a idade do aniversariante; e os nomes da lista de convidados.'],
                ['Para que usamos', 'Para organizar e realizar a festa, cumprir o contrato, controlar os pagamentos, conferir a entrada dos convidados e pedir sua opinião depois da festa.'],
                ['Dados da criança', 'O nome e a idade do aniversariante são usados só para preparar a festa (decoração, bolo, parabéns), com a sua autorização como responsável.'],
                ['Lista de convidados', 'Os nomes servem só para a equipe conferir a entrada no dia da festa.'],
                ['Compartilhamento e segurança', 'Seus dados não são vendidos nem usados para propaganda de outras empresas. Ficam em servidores protegidos, com acesso só da equipe da casa.'],
                ['Por quanto tempo', 'Enquanto durar a relação com a casa e pelo tempo que a lei exigir, como no caso dos registros de pagamento.'],
                ['Seus direitos', 'Você pode pedir para ver, corrigir ou apagar seus dados a qualquer momento, falando com a equipe.'],
              ] as const).map(([t, x]) => (
                <div key={t}>
                  <p className="font-semibold">{t}</p>
                  <p style={{ color: C.muted }}>{x}</p>
                </div>
              ))}
              <button onClick={() => chamarNoWhatsApp('Quero falar sobre os meus dados.')} className="w-full h-11 rounded-xl font-semibold" style={{ border: `1.5px solid ${C.botaoBorda}`, color: C.azul }}>
                Falar com a equipe sobre meus dados
              </button>
              <p className="text-xs" style={{ color: C.muted2 }}>Lei Geral de Proteção de Dados (Lei nº 13.709/2018).</p>
            </section>
          )}

          {/* ===== FALAR COM A EQUIPE (só WhatsApp) ===== */}
          {tab === 'equipe' && liga('falar_equipe') && (
            <section className={`${card} p-5 text-center space-y-3`} style={{ borderColor: C.borda }}>
              <p className="font-display font-semibold text-lg">Fale com a equipe pelo WhatsApp</p>
              <p className="text-sm" style={{ color: C.muted }}>Dúvidas, pedidos ou ajustes da festa: é só chamar. A conversa já abre com os dados da sua festa.</p>
              <button onClick={() => chamarNoWhatsApp()} className="w-full h-12 rounded-xl text-white font-semibold" style={{ background: '#1F7A5C' }}>
                Chamar no WhatsApp
              </button>
              <p className="text-xs" style={{ color: C.muted2 }}>{d.empresa?.whatsapp ? telefoneBr(d.empresa.whatsapp) : ''}</p>
            </section>
          )}

          {/* ===== AVALIAÇÃO ===== */}
          {tab === 'avaliacao' && liga('avaliacao') && (
            <>
              {!d.festa_terminou ? (
                <section className={`${card} p-6 text-center space-y-1.5`} style={{ borderColor: C.borda }}>
                  <Lock className="w-7 h-7 mx-auto" style={{ color: C.muted3 }} />
                  <p className="font-semibold">Disponível ao fim da festa</p>
                  <p className="text-[13px]" style={{ color: C.muted }}>A avaliação libera no dia {dataBr(d.data)}, às {hora(d.fim)}.</p>
                </section>
              ) : d.avaliou ? (
                <section className={`${card} p-6 text-center space-y-2`} style={{ borderColor: C.borda }}>
                  <p className="font-display font-semibold text-lg">Obrigado pela avaliação!</p>
                  <p className="text-[13px]" style={{ color: C.muted }}>Se puder, deixe também sua opinião no Google — ajuda outras famílias a nos conhecer.</p>
                  {d.google_review_link && (
                    <a href={d.google_review_link} target="_blank" rel="noreferrer" className="inline-flex h-11 px-5 rounded-xl text-white font-semibold items-center" style={{ background: C.azul }}>Avaliar no Google</a>
                  )}
                </section>
              ) : (
                <>
                  <section className={`${card} px-4`} style={{ borderColor: C.borda }}>
                    {categoriasAval.map((c) => (
                      <div key={c.id} className="flex items-center justify-between min-h-[50px]" style={{ borderBottom: `1px solid ${C.linha}` }}>
                        <span className="font-medium text-sm">{c.label}</span>
                        <div className="flex">
                          {[1, 2, 3, 4, 5].map((n) => (
                            <button key={n} onClick={() => setNotas((prev) => ({ ...prev, [c.id]: n }))} aria-label={`${c.label}: nota ${n}`} className="w-8 h-11 flex items-center justify-center">
                              <Star className="w-5 h-5" fill={(notas[c.id] ?? 0) >= n ? '#F5B700' : 'none'} style={{ color: (notas[c.id] ?? 0) >= n ? '#F5B700' : C.estrelaVazia }} />
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </section>
                  <textarea value={comentario} onChange={(e) => setComentario(e.target.value)} rows={3} placeholder="Quer contar mais alguma coisa? (opcional)" aria-label="Comentário"
                    className="w-full rounded-xl p-3 text-sm bg-white" style={{ border: `1px solid ${C.campo}` }} />
                  <button onClick={enviarAvaliacao} disabled={!avaliacaoCompleta || busy} className="w-full h-12 rounded-xl font-semibold"
                    style={{ background: avaliacaoCompleta ? C.azul : '#DCE3F3', color: avaliacaoCompleta ? 'white' : C.muted2 }}>
                    {avaliacaoCompleta ? (busy ? 'Enviando...' : 'Enviar avaliação') : 'Dê uma nota para cada item'}
                  </button>
                </>
              )}
            </>
          )}
          {festou && d.empresa?.tema !== 'mario' && (
            <p className="pt-6 pb-2 flex items-center justify-center gap-1.5 text-[11px]" style={{ color: C.muted3 }}>
              feito com <img src="/marca/festou.png" alt="Festou" className="h-3.5 w-auto opacity-70" draggable={false} />
            </p>
          )}
        </main>
      </div>

      {/* Barra de abas (celular) */}
      <nav aria-label="Seções do portal" className="md:hidden fixed bottom-0 inset-x-0 z-20 bg-white grid px-1 pt-1 pb-2" style={{ borderTop: `1px solid ${C.borda}`, gridTemplateColumns: `repeat(${navPrincipal.length + 1}, minmax(0, 1fr))` }}>
        {[...navPrincipal, { tab: 'mais' as Tab, label: 'Mais', icon: MenuIcon }].map((n) => {
          const ativa = n.tab === 'mais' ? isSub || tab === 'mais' : tab === n.tab
          return (
            <button key={n.tab} onClick={() => go(n.tab)} aria-current={ativa ? 'page' : undefined} className="h-14 flex flex-col items-center justify-center gap-0.5 text-[11px] font-medium"
              style={{ color: ativa ? C.azul : C.muted2 }}>
              <n.icon className="w-5 h-5" strokeWidth={1.75} />
              {n.label}
            </button>
          )
        })}
      </nav>
    </div>
  )
}

// Pix com o valor já preenchido: QR code para ler com a câmera do banco e o
// mesmo código para "copia e cola" (quem abre o portal no próprio celular).
function PixPagamento({ chave, nome, cidade, identificador, opcoes, copiado, onCopiarChave, onGerar }: {
  chave: string
  nome: string
  cidade: string
  identificador: string
  opcoes: { label: string; valor: number }[]
  copiado: boolean
  onCopiarChave: () => void
  onGerar: (valor: number, rotulo: string) => Promise<void>
}) {
  const [escolha, setEscolha] = useState(0)
  const [outro, setOutro] = useState('')
  const [svg, setSvg] = useState('')
  const [codigoCopiado, setCodigoCopiado] = useState(false)
  // O QR code só aparece depois de "Gerar Pix": é nesse toque que o sistema registra o Pix para a equipe.
  const [geradoEm, setGeradoEm] = useState<{ valor: number; hora: string } | null>(null)
  const [gerando, setGerando] = useState(false)
  const valor = escolha < opcoes.length ? opcoes[escolha].valor : parseDecimal(outro) ?? 0
  const valorGerado = geradoEm !== null && Math.abs(geradoEm.valor - valor) < 0.005
  const codigo = valor > 0 && valorGerado ? gerarPixCopiaECola({ chave, valor, nome, cidade, identificador }) : ''

  useEffect(() => {
    if (!codigo) return setSvg('')
    let vivo = true
    QRCode.toString(codigo, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#000000', light: '#FFFFFF' } })
      .then((s) => { if (vivo) setSvg(s) })
      .catch(() => { if (vivo) setSvg('') })
    return () => { vivo = false }
  }, [codigo])

  async function copiarCodigo() {
    try {
      await navigator.clipboard.writeText(codigo)
      setCodigoCopiado(true)
      setTimeout(() => setCodigoCopiado(false), 2000)
    } catch {
      // sem permissão de área de transferência: o código fica visível para copiar à mão
    }
  }

  const chip = (ativo: boolean) => ({
    background: ativo ? C.azul : '#fff', color: ativo ? '#fff' : C.azul, border: `1px solid ${ativo ? C.azul : C.botaoBorda}`,
  })

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap gap-2" role="radiogroup" aria-label="Quanto você vai pagar">
        {opcoes.map((o, i) => (
          <button key={o.label} type="button" role="radio" aria-checked={escolha === i} onClick={() => setEscolha(i)}
            className="h-9 px-3 rounded-full text-[13px] font-semibold" style={chip(escolha === i)}>
            {o.label} · {brl(o.valor)}
          </button>
        ))}
        <button type="button" role="radio" aria-checked={escolha === opcoes.length} onClick={() => setEscolha(opcoes.length)}
          className="h-9 px-3 rounded-full text-[13px] font-semibold" style={chip(escolha === opcoes.length)}>
          Outro valor
        </button>
      </div>
      {escolha === opcoes.length && (
        <input value={outro} onChange={(e) => setOutro(e.target.value)} inputMode="decimal" placeholder="Quanto vai pagar (R$)" aria-label="Valor do Pix"
          className="w-full h-11 rounded-xl px-3 text-sm bg-white" style={{ border: `1px solid ${C.campo}` }} />
      )}

      {valor > 0 && !valorGerado && (
        <button type="button" disabled={gerando} onClick={async () => {
          setGerando(true)
          await onGerar(valor, escolha < opcoes.length ? opcoes[escolha].label : 'Outro valor')
          setGeradoEm({ valor, hora: new Date().toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' }) })
          setGerando(false)
        }} className="w-full h-11 rounded-xl text-white font-semibold disabled:opacity-60" style={{ background: C.azul }}>
          {gerando ? 'Gerando...' : `Gerar Pix de ${brl(valor)}`}
        </button>
      )}

      {codigo && (
        <div className="flex flex-col items-center gap-3 rounded-xl p-3" style={{ border: `1px solid ${C.borda}` }}>
          <p className="text-[13px] text-center rounded-lg px-3 py-2 w-full" style={{ background: '#FFF3CD', color: '#6B4A00' }}>
            <b>Pix gerado às {geradoEm?.hora}.</b> Depois de pagar, volte aqui e toque em "Já paguei" para enviar o comprovante.
          </p>
          {svg
            ? <div className="w-48 h-48" role="img" aria-label={`QR code do Pix de ${brl(valor)}`} dangerouslySetInnerHTML={{ __html: svg }} />
            : <div className="w-48 h-48 rounded-lg" style={{ background: C.linha }} />}
          <p className="text-[13px] text-center" style={{ color: C.texto2 }}>
            Abra o app do seu banco, escolha <b>Pix → Ler QR code</b> e aponte para a imagem. O valor de <b>{brl(valor)}</b> já vem preenchido.
          </p>
          <button type="button" onClick={copiarCodigo} className="w-full h-11 rounded-xl text-white font-semibold flex items-center justify-center gap-2" style={{ background: C.azul }}>
            <Copy className="w-4 h-4" /> {codigoCopiado ? 'Código copiado!' : 'Copiar código Pix (copia e cola)'}
          </button>
          <p className="text-xs text-center" style={{ color: C.muted }}>No celular: copie, abra o banco em <b>Pix → Pix copia e cola</b> e cole.</p>
        </div>
      )}

      <div className="flex items-center gap-2 text-[13px]" style={{ color: C.muted }}>
        <span className="flex-1 break-all">Ou use a chave: <span style={{ color: C.texto2 }}>{chave}</span></span>
        <button type="button" onClick={onCopiarChave} className="h-8 px-2.5 rounded-lg text-xs font-semibold bg-white flex items-center gap-1" style={{ border: `1px solid ${C.botaoBorda}`, color: C.azul }}>
          <Copy className="w-3 h-3" /> {copiado ? 'Copiada' : 'Copiar chave'}
        </button>
      </div>
    </div>
  )
}
