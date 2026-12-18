import { ChangeEvent, FormEvent, useEffect, useMemo, useState } from 'react'
import { InstallmentsCard } from '../components/InstallmentsCard'
import { useLegacyMenuFields } from '../lib/menuSections'
import { useNavigate, useParams, useSearchParams } from 'react-router-dom'
import { subDays, parseISO, isPast, format } from 'date-fns'
import {
  ArrowLeft,
  Plus,
  Trash2,
  CheckCircle2,
  Circle,
  AlertTriangle,
  Beer,
  Ban,
  Receipt,
  File as FileIcon,
  Link as LinkIcon,
  Copy,
  Users,
  History,
  Truck,
  X,
  Pencil,
  ArrowDownAZ,
  Maximize2,
  Contact,
  StickyNote,
  Bell,
  BellOff,
  Music,
  ChevronDown,
  UserPlus,
  Repeat,
  Flag,
} from 'lucide-react'
import { Card } from '../components/ui/Card'
import { Badge } from '../components/ui/Badge'
import { Button } from '../components/ui/Button'
import { Can } from '../components/Can'
import { supabase } from '../lib/supabaseClient'
import { useAuth } from '../lib/AuthContext'
import { useModulo } from '../lib/useModulo'
import { useUndo } from '../lib/UndoContext'
import { useUnit } from '../lib/UnitContext'
import { SendReviewModal } from '../components/SendReviewModal'
import { VendasBar, type TotaisBar } from '../components/VendasBar'
import { ConvidadosAMais } from '../components/ConvidadosAMais'
import { Peca } from '../components/Peca'
import { monthBounds } from '../lib/monthUtils'
import { downloadPdf } from '../lib/pdfExport'
import { escHtml } from '../lib/format'
import { describeAudit, type AuditEntry } from '../lib/auditLabels'
import { todayIso, friendlyDbError, brl } from '../lib/format'
import { openWhatsApp, buildMessage, MESSAGE_TEMPLATES, MESSAGE_TEMPLATE_LABEL, type MessageTemplateKey } from '../lib/whatsapp'
import {
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABEL,
  packagePriceForDate,
  packageValidOn,
  comparePackageNames,
  type ReservationStatus,
  type PaymentMethod,
  type InvoiceStatus,
  type DiscountType,
} from '../types'

interface FestaDetalhada {
  id: string
  unitId: string
  unidadeNome: string
  playlistHabilitada: boolean
  unidadePix: string | null
  unidadeWhatsappGroupLink: string | null
  googleReviewLink: string | null
  // Portal encerrado automaticamente (7 dias depois da festa quitada, migração 092).
  portalEncerradoEm: string | null
  convidadosNaLista: number | null
  convidadosChegaram: number | null
  cliente: string
  clientId: string
  clientPhone: string | null
  data: string
  eventDateIso: string
  horario: string
  startTimeRaw: string
  endTimeRaw: string
  status: ReservationStatus
  tipoEvento: string
  convidados: number
  valorTotal: number
  finalValue: number
  childName: string | null
  childAge: number | null
  theme: string | null
  hotDishFlavors: string | null
  cakeFlavor: string | null
  courtesyGuests: number | null
  discountType: DiscountType | null
  discountValue: number | null
  packageId: string | null
  packageName: string | null
  cancellationReason: string | null
  cancellationFeePercent: number | null
  refundAmount: number | null
  consumptionFinalized: boolean
  excludeFromAverages: boolean
  excludeReason: string | null
}

interface FestaNote {
  id: string
  body: string
  remindOn: string | null
  reminderDone: boolean
  createdByName: string | null
  createdAt: string
}

interface ClientData {
  name: string
  phone: string | null
  email: string | null
  cpf: string | null
  birthday: string | null
  cep: string | null
  street: string | null
  addressNumber: string | null
  neighborhood: string | null
  city: string | null
  state: string | null
  childName: string | null
  childBirthday: string | null
  source: string | null
  notes: string | null
}

interface PackageOption {
  id: string
  name: string
  base_price: number
  weekday_price: number | null
  weekend_price: number | null
  guest_limit: number | null
}

interface FestaExtraItem {
  id: string
  extraItemId: string
  name: string
  quantity: number
  priceSnapshot: number
  tipo: string | null
}

interface PackageHistoryEntry {
  id: string
  createdAt: string
  userName: string
  oldPackageName: string
  newPackageName: string
  diff: number
}

const statusTone: Record<ReservationStatus, 'purple' | 'orange' | 'teal' | 'amber' | 'danger'> = {
  orcamento: 'orange',
  confirmada: 'teal',
  sinal_pago: 'amber',
  quitada: 'teal',
  cancelada: 'danger',
}
const statusLabel: Record<ReservationStatus, string> = {
  orcamento: 'Orçamento',
  confirmada: 'Confirmada',
  sinal_pago: 'Sinal pago',
  quitada: 'Quitada',
  cancelada: 'Cancelada',
}

interface PaymentRow {
  id: string
  valor: number
  data: string
  paymentMethod: string | null
  notes: string | null
}

function paymentMethodLabel(method: string | null) {
  if (!method) return '—'
  return (PAYMENT_METHOD_LABEL as Record<string, string>)[method] ?? method
}

const EVENT_TYPES = ['Aniversário infantil', 'Debutante', 'Casamento', 'Corporativo', 'Outro']

interface CostItem { id: string; description: string; amount: number; fixed?: boolean }
// bar: lançado pelas Vendas no bar (na conta do dono); só sai cancelando a venda
interface ConsumptionItem { id: string; item: string; quantity: number; unitPrice: number; bar?: boolean }
interface ChecklistItem { id: string; description: string; done: boolean; dueDate: string | null }
interface StaffRow {
  id: string
  name: string
  role: string
  staffMemberId: string | null
  attended: boolean
  paymentCostId: string | null
  status: 'escalado' | 'substituido'
  substitutedByName: string | null
  substitutionReason: string | null
}

interface StaffMember { id: string; name: string; phone: string | null; defaultRole: string | null; hourlyRate: number | null }

interface StaffPayRow { assignmentId: string; name: string; role: string; amount: string; include: boolean; conta: string }

const DEFAULT_STAFF_PAYMENT = 150

function horasDaFesta(inicio: string | undefined, fim: string | undefined): number | null {
  if (!inicio || !fim) return null
  const [hi, mi] = inicio.split(':').map(Number)
  const [hf, mf] = fim.split(':').map(Number)
  if ([hi, mi, hf, mf].some((x) => Number.isNaN(x))) return null
  let min = hf * 60 + mf - (hi * 60 + mi)
  if (min <= 0) min += 24 * 60
  return min / 60
}
function horasTexto(h: number) {
  return Number.isInteger(h) ? `${h}h` : `${h.toLocaleString('pt-BR', { maximumFractionDigits: 2 })}h`
}

function mapStaffRow(s: any): StaffRow {
  return {
    id: s.id,
    name: s.staff_name,
    role: s.role ?? 'Equipe',
    staffMemberId: s.staff_member_id ?? null,
    attended: !!s.attended,
    paymentCostId: s.payment_cost_id ?? null,
    status: s.status === 'substituido' ? 'substituido' : 'escalado',
    substitutedByName: s.substituted_by_name ?? null,
    substitutionReason: s.substitution_reason ?? null,
  }
}
interface ContactEntry { id: string; type: string; created_at: string; user_name: string | null }

const CHECKLIST_TEMPLATE = [
  'Confirmar a lista de convidados',
  'Confirmar horário da festa',
  'Confirmar decoração',
  'Confirmar extras contratados',
  'Conferir pagamentos',
  'Conferir estoque necessário',
  'Conferir equipe escalada',
]

interface InventoryItemLite {
  id: string
  name: string
  quantity: number
  unitOfMeasure: string
}

interface StockConsumptionEntry {
  id: string
  itemName: string
  quantity: number
  hasInventoryLink: boolean
  // Custo congelado no momento do consumo (só informativo, Lucro por festa).
  totalCost: number | null
  noCost: boolean
  // 'bar' = baixa de uma venda no bar (não aparece no consumo pós-festa)
  origem?: string
}

interface RefundExpense {
  id: string
  amount: number
  status: string
  dueDate: string
  paidDate: string | null
  paymentMethod: string | null
}

function currency(v: number) {
  return v.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL', minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

// Aceita tanto "12,5" quanto "12.5" — o teclado numérico do celular, em
// muitos aparelhos, só mostra vírgula (ou nem mostra separador nenhum),
// então um input type="number" (que exige ponto) acaba impedindo ou
// truncando a parte decimal.
function parseDecimal(raw: string): number {
  const normalized = raw.trim().replace(',', '.')
  const value = Number(normalized)
  return Number.isFinite(value) ? value : 0
}

function formatHour(t: string) {
  const [h, m] = t.split(':')
  return m === '00' ? `${Number(h)}h` : `${Number(h)}h${m}`
}

// Fornecedores sempre entregam 1h antes do início da festa.
function oneHourBefore(t: string) {
  const [h, m] = t.split(':').map(Number)
  const total = (h * 60 + m - 60 + 24 * 60) % (24 * 60)
  const hh = Math.floor(total / 60)
  const mm = total % 60
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

export function FestaDetalhe() {
  const { id } = useParams<{ id: string }>()
  const navigate = useNavigate()
  const { session, can, profile } = useAuth()
  const currentUserName = profile?.name ?? session?.user?.email ?? 'Equipe'
  const { scheduleDelete } = useUndo()
  const { units, unitDbIds } = useUnit()

  const [festa, setFesta] = useState<FestaDetalhada | null>(null)
  const [loading, setLoading] = useState(true)
  const [notFound, setNotFound] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const [searchParams] = useSearchParams()
  const [tab, setTab] = useState<'geral' | 'financeiro' | 'checklist' | 'equipe' | 'estoque'>(searchParams.get('aba') === 'financeiro' ? 'financeiro' : 'geral')
  // ---------- Portal do cliente ----------
  const [portalReceipts, setPortalReceipts] = useState<{ id: string; amount: number; status: string; storagePath: string; createdAt: string; rejectReason: string | null; decidedBy: string | null }[]>([])
  const [receiptDrafts, setReceiptDrafts] = useState<Record<string, { amount: string; date: string; method: PaymentMethod }>>({})
  const [rejectingReceipt, setRejectingReceipt] = useState<{ id: string; reason: string } | null>(null)
  const [portalMessages, setPortalMessages] = useState<{ id: string; fromClient: boolean; author: string | null; body: string; createdAt: string }[]>([])
  const [portalEvents, setPortalEvents] = useState<{ id: string; description: string; createdAt: string }[]>([])
  const [portalInfo, setPortalInfo] = useState<{ cakeDough: string | null; menuConfirmedAt: string | null; musicChoice: string | null; menuLate: boolean } | null>(null)
  const camposCardapio = useLegacyMenuFields()
  // Cardápio escolhido, por seção ("Pratos quentes: A, B · Massa do bolo: X").
  const [menuResumo, setMenuResumo] = useState<string | null>(null)
  const [portalReply, setPortalReply] = useState('')

  const [payments, setPayments] = useState<PaymentRow[]>([])
  const [costs, setCosts] = useState<CostItem[]>([])
  const [consumption, setConsumption] = useState<ConsumptionItem[]>([])
  const [checklist, setChecklist] = useState<ChecklistItem[]>([])
  const [staff, setStaff] = useState<StaffRow[]>([])
  const [contactHistory, setContactHistory] = useState<ContactEntry[]>([])

  const [payValor, setPayValor] = useState('')
  const [payData, setPayData] = useState(() => new Date().toISOString().slice(0, 10))
  const [payMetodo, setPayMetodo] = useState<PaymentMethod>('pix')
  const [payMetodoOutro, setPayMetodoOutro] = useState('')
  const [payNotes, setPayNotes] = useState('')

  const [consumoItem, setConsumoItem] = useState('Chopp (litro)')
  const [consumoQtd, setConsumoQtd] = useState('1')
  const [consumoPreco, setConsumoPreco] = useState('25')
  const [custoDesc, setCustoDesc] = useState('')
  const [custoValor, setCustoValor] = useState('')
  const [custoObs, setCustoObs] = useState('')
  const [custoAviso, setCustoAviso] = useState<{ id: string; description: string | null; supplier: string | null; category: string; amount: number }[] | null>(null)
  const [staffMembers, setStaffMembers] = useState<StaffMember[]>([])
  const [rosterSelection, setRosterSelection] = useState<Record<string, string>>({})
  const [escalando, setEscalando] = useState(false)
  const [showNewMember, setShowNewMember] = useState(false)
  const [newMemberName, setNewMemberName] = useState('')
  const [newMemberPhone, setNewMemberPhone] = useState('')
  const [newMemberRole, setNewMemberRole] = useState('')
  const [newMemberRate, setNewMemberRate] = useState('')
  const [selectedAssignments, setSelectedAssignments] = useState<string[]>([])
  const [payRows, setPayRows] = useState<StaffPayRow[] | null>(null)
  const [savingPay, setSavingPay] = useState(false)
  const [editingRoleId, setEditingRoleId] = useState<string | null>(null)
  const [editingRoleValue, setEditingRoleValue] = useState('')
  const [undoAttendance, setUndoAttendance] = useState<StaffRow | null>(null)
  const [substituting, setSubstituting] = useState<StaffRow | null>(null)
  const [subMemberId, setSubMemberId] = useState('')
  const [subNewName, setSubNewName] = useState('')
  const [subRole, setSubRole] = useState('')
  const [subReason, setSubReason] = useState('')

  const [showCancelModal, setShowCancelModal] = useState(false)
  const [cancelReason, setCancelReason] = useState('')
  const [cancelFeePercent, setCancelFeePercent] = useState('20')
  // Estorno (valor devolvido): vira saída "Estorno" no Financeiro da unidade.
  const [refundValue, setRefundValue] = useState('')
  const [refundPaid, setRefundPaid] = useState(true)
  const [refundMethod, setRefundMethod] = useState<PaymentMethod>('pix')
  const [refundDate, setRefundDate] = useState(todayIso())
  const [refundDueDate, setRefundDueDate] = useState(todayIso())
  const [refundDuplicates, setRefundDuplicates] = useState<{ description: string | null; amount: number; due_date: string }[] | null>(null)
  const [refundExpense, setRefundExpense] = useState<RefundExpense | null>(null)
  const [showRefundEdit, setShowRefundEdit] = useState(false)
  const [savingRefund, setSavingRefund] = useState(false)
  const [excludeDraft, setExcludeDraft] = useState<string | null>(null)

  const [showDeleteModal, setShowDeleteModal] = useState(false)
  const [deleting, setDeleting] = useState(false)

  const [contractId, setContractId] = useState<string | null>(null)
  const [nfeStatus, setNfeStatus] = useState<InvoiceStatus>('nao_emitida')
  const [nfeNumber, setNfeNumber] = useState('')

  // bucket: 'festa-documentos' (enviados pela equipe/contrato) ou 'portal-comprovantes'
  // (comprovante aceito do portal — o arquivo é o próprio comprovante).
  const [documents, setDocuments] = useState<{ id: string; name: string; date: string; storagePath: string; bucket: string; receiptId: string | null }[]>([])
  const [uploadingDoc, setUploadingDoc] = useState(false)

  const [unitPackages, setUnitPackages] = useState<PackageOption[]>([])
  const [showSwapPackage, setShowSwapPackage] = useState(false)
  const [swapPackageId, setSwapPackageId] = useState('')
  const [packageHistory, setPackageHistory] = useState<PackageHistoryEntry[]>([])

  const [unitInventoryItems, setUnitInventoryItems] = useState<InventoryItemLite[]>([])
  const [stockConsumption, setStockConsumption] = useState<StockConsumptionEntry[]>([])
  const [barTotais, setBarTotais] = useState<TotaisBar>({ pagoNaHora: 0, naConta: 0, custo: 0 })
  const [consumptionForm, setConsumptionForm] = useState<Record<string, string>>({})
  // Como a quantidade é informada: o que foi consumido, ou o que sobrou no
  // estoque depois da festa (consumido = estoque antes − o que sobrou).
  const [consumoModo, setConsumoModo] = useState<'consumido' | 'sobrou'>('consumido')
  const [outroQtd, setOutroQtd] = useState('')
  const [outroDesc, setOutroDesc] = useState('')
  const [editingConsumptionId, setEditingConsumptionId] = useState<string | null>(null)
  const [editingConsumptionValue, setEditingConsumptionValue] = useState('')
  const [savingConsumption, setSavingConsumption] = useState(false)

  const [extraCatalog, setExtraCatalog] = useState<{ id: string; name: string; price: number }[]>([])
  const [festaExtras, setFestaExtras] = useState<FestaExtraItem[]>([])
  const [novoExtraId, setNovoExtraId] = useState('')
  const [novoExtraQtd, setNovoExtraQtd] = useState('1')
  const [novoExtraCortesia, setNovoExtraCortesia] = useState(false)
  // Cadastro rápido de item extra que ainda não está no catálogo.
  const [extraRapido, setExtraRapido] = useState<{ name: string; price: string; saving: boolean; error: string | null } | null>(null)

  const [guestListToken, setGuestListToken] = useState<string | null>(null)
  const [guestPlaylistUrl, setGuestPlaylistUrl] = useState<string | null>(null)
  const [guestEntries, setGuestEntries] = useState<{ id: string; name: string; arrived: boolean; flagged: boolean }[]>([])
  const [manualGuestName, setManualGuestName] = useState('')
  const [manualGuestFlagged, setManualGuestFlagged] = useState(false)
  const [pasteGuests, setPasteGuests] = useState('')
  const [pasteGuestsMsg, setPasteGuestsMsg] = useState<{ ok: boolean; texto: string } | null>(null)
  const [pasteGuestsBusy, setPasteGuestsBusy] = useState(false)
  const [linkCopied, setLinkCopied] = useState(false)
  const [guestSortAlpha, setGuestSortAlpha] = useState(false)
  const [guestListFullscreen, setGuestListFullscreen] = useState(false)
  const [fornecedoresCopiado, setFornecedoresCopiado] = useState(false)
  const [fornecedoresMessage, setFornecedoresMessage] = useState<string | null>(null)
  const [fornecedoresTemplate, setFornecedoresTemplate] = useState<string>(MESSAGE_TEMPLATES.confirmar_fornecedores)
  const [observacaoFornecedores, setObservacaoFornecedores] = useState('')
  const [showEditFornecedoresTemplate, setShowEditFornecedoresTemplate] = useState(false)
  const [editingFornecedoresTemplate, setEditingFornecedoresTemplate] = useState('')
  const [savingFornecedoresTemplate, setSavingFornecedoresTemplate] = useState(false)
  const [generatingLink, setGeneratingLink] = useState(false)
  const [costSuggestions, setCostSuggestions] = useState<{ category: string; amount: number }[]>([])
  const [showReviewModal, setShowReviewModal] = useState(false)
  // Pedido de avaliação faz parte da função Satisfação (plano Master no Festou).
  const avaliacaoLigada = useModulo('satisfacao')
  // Vindo do sininho (?avaliacao=1): abre a aba Geral, rola até o contato com o
  // cliente e já abre a janela de pedir avaliação.
  const [avaliacaoPedida, setAvaliacaoPedida] = useState(() => searchParams.get('avaliacao') === '1')
  useEffect(() => {
    if (!avaliacaoPedida || !festa) return
    setAvaliacaoPedida(false)
    setTab('geral')
    window.setTimeout(() => {
      document.getElementById('contato-cliente')?.scrollIntoView({ behavior: 'smooth', block: 'center' })
      if (avaliacaoLigada) setShowReviewModal(true)
    }, 300)
  }, [avaliacaoPedida, festa, avaliacaoLigada])
  const [notes, setNotes] = useState<FestaNote[]>([])
  const [showNotes, setShowNotes] = useState(false)
  const [showPendencias, setShowPendencias] = useState(false)
  const [auditEntries, setAuditEntries] = useState<AuditEntry[]>([])
  const [showFullHistory, setShowFullHistory] = useState(false)
  const [noteBody, setNoteBody] = useState('')
  const [noteReminderOn, setNoteReminderOn] = useState(false)
  const [noteRemindDate, setNoteRemindDate] = useState('')
  const [savingNote, setSavingNote] = useState(false)
  const [editingReminderNoteId, setEditingReminderNoteId] = useState<string | null>(null)
  const [editingReminderDate, setEditingReminderDate] = useState('')
  const [showClientData, setShowClientData] = useState(false)
  const [clientData, setClientData] = useState<ClientData | null>(null)
  const [loadingClientData, setLoadingClientData] = useState(false)
  const [showEditDados, setShowEditDados] = useState(false)
  const [editData, setEditData] = useState('')
  const [editInicio, setEditInicio] = useState('')
  const [editFim, setEditFim] = useState('')
  const [editTipoEvento, setEditTipoEvento] = useState('')
  // Quem cadastrou a festa (vale para a comissão).
  const [cadastradaPor, setCadastradaPor] = useState<{ id: string | null; name: string | null }>({ id: null, name: null })
  const [editCadastradaPor, setEditCadastradaPor] = useState('')
  const [usuariosAtivos, setUsuariosAtivos] = useState<{ id: string; name: string }[]>([])
  useEffect(() => {
    if (id) loadCadastradaPor()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id])
  const [editTipoEventoOutro, setEditTipoEventoOutro] = useState('')
  const [editConvidados, setEditConvidados] = useState('')
  const [editValorTotal, setEditValorTotal] = useState('')
  const [editDescontoTipo, setEditDescontoTipo] = useState<DiscountType | ''>('')
  const [editDescontoValor, setEditDescontoValor] = useState('')
  const [editCortesia, setEditCortesia] = useState('')
  // troca de unidade: para qual unidade vai e o que fazer com o pacote
  const [editUnitId, setEditUnitId] = useState('')
  const [editPkgModo, setEditPkgModo] = useState<'manter' | 'trocar'>('manter')
  const [editPkgId, setEditPkgId] = useState('')
  const [pacotesDestino, setPacotesDestino] = useState<(PackageOption & { unit_id: string | null })[] | null>(null)
  const [pacoteAtualGeral, setPacoteAtualGeral] = useState<boolean | null>(null) // o pacote atual vale para todas as unidades?
  const [editChildName, setEditChildName] = useState('')
  const [editChildAge, setEditChildAge] = useState('')
  const [editKids, setEditKids] = useState<{ id: string; name: string; age: string }[]>([])
  const [savingEditDados, setSavingEditDados] = useState(false)
  const [birthdayKids, setBirthdayKids] = useState<{ id: string; name: string; age: number | null }[]>([])
  const [novoKidNome, setNovoKidNome] = useState('')
  const [novoKidIdade, setNovoKidIdade] = useState('')

  useEffect(() => {
    if (!id) return
    loadFesta()
    loadPayments()
    loadCosts()
    loadConsumption()
    loadChecklist()
    loadStaff()
    loadContract()
    loadExtraCatalog()
    loadFestaExtras()
    loadGuestList()
    loadPortal()
    loadDocuments()
    loadStockConsumption()
    loadPackageHistory()
    loadFornecedoresTemplate()
    loadBirthdayKids()
    loadNotes()
    loadAuditHistory()
  }, [id])

  // Atualiza o histórico sempre que volta para a aba Geral (pega o que foi feito nas outras abas).
  useEffect(() => {
    if (id && tab === 'geral') loadAuditHistory()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [tab])

  async function loadAuditHistory() {
    if (!id) return
    const { data } = await supabase
      .from('audit_log')
      .select('id, created_at, user_name, action, entity, details')
      .or(`details->>reservation_id.eq.${id},entity_id.eq.${id}`)
      .order('created_at', { ascending: false })
      .limit(150)
    const entries = ((data ?? []) as AuditEntry[]).filter((e) => {
      if (e.action !== 'alterou') return true
      return describeAudit(e).changes.length > 0
    })
    setAuditEntries(entries)
  }

  async function loadNotes() {
    const { data } = await supabase
      .from('reservation_notes')
      .select('id, body, remind_on, reminder_done, created_by_name, created_at')
      .eq('reservation_id', id)
      .order('created_at', { ascending: false })
    setNotes(
      (data ?? []).map((n) => ({
        id: n.id,
        body: n.body,
        remindOn: n.remind_on,
        reminderDone: n.reminder_done,
        createdByName: n.created_by_name,
        createdAt: n.created_at,
      })),
    )
  }

  async function handleAddNote(e: FormEvent) {
    e.preventDefault()
    if (!noteBody.trim()) return
    if (noteReminderOn && !noteRemindDate) {
      setError('Escolha a data do lembrete (ou desmarque "Ativar lembrete").')
      return
    }
    setSavingNote(true)
    const { data, error } = await supabase
      .from('reservation_notes')
      .insert({
        reservation_id: id,
        body: noteBody.trim(),
        remind_on: noteReminderOn ? noteRemindDate : null,
        created_by_name: profile?.name ?? null,
      })
      .select()
      .single()
    setSavingNote(false)
    if (error || !data) {
      setError('Não foi possível salvar a observação.')
      return
    }
    setNotes((prev) => [
      {
        id: data.id,
        body: data.body,
        remindOn: data.remind_on,
        reminderDone: data.reminder_done,
        createdByName: data.created_by_name,
        createdAt: data.created_at,
      },
      ...prev,
    ])
    setNoteBody('')
    setNoteReminderOn(false)
    setNoteRemindDate('')
  }

  function handleRemoveNote(noteId: string) {
    const note = notes.find((n) => n.id === noteId)
    if (!note) return
    setNotes((prev) => prev.filter((n) => n.id !== noteId))
    scheduleDelete({
      label: 'Observação removida',
      commit: async () => {
        await supabase.from('reservation_notes').delete().eq('id', noteId)
      },
      undo: async () => {
        await supabase.from('reservation_notes').insert({
          id: note.id,
          reservation_id: id,
          body: note.body,
          remind_on: note.remindOn,
          reminder_done: note.reminderDone,
          created_by_name: note.createdByName,
          created_at: note.createdAt,
        })
        setNotes((prev) => [note, ...prev].sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)))
      },
    })
  }

  async function updateNoteReminder(noteId: string, remindOn: string | null) {
    const previous = notes
    setNotes((prev) => prev.map((n) => (n.id === noteId ? { ...n, remindOn, reminderDone: false } : n)))
    setEditingReminderNoteId(null)
    const { error } = await supabase.from('reservation_notes').update({ remind_on: remindOn, reminder_done: false }).eq('id', noteId)
    if (error) {
      setNotes(previous)
      setError('Não foi possível atualizar o lembrete.')
    }
  }

  async function loadBirthdayKids() {
    const { data } = await supabase.from('reservation_birthday_kids').select('id, name, age').eq('reservation_id', id).order('created_at')
    setBirthdayKids((data ?? []).map((k) => ({ id: k.id, name: k.name, age: k.age })))
  }

  async function handleAddBirthdayKid(e: FormEvent) {
    e.preventDefault()
    if (!novoKidNome.trim()) return
    const { data } = await supabase
      .from('reservation_birthday_kids')
      .insert({ reservation_id: id, name: novoKidNome.trim(), age: novoKidIdade ? Number(novoKidIdade) : null })
      .select()
      .single()
    if (data) setBirthdayKids((prev) => [...prev, { id: data.id, name: data.name, age: data.age }])
    setNovoKidNome('')
    setNovoKidIdade('')
  }

  function handleRemoveBirthdayKid(kidId: string) {
    const kid = birthdayKids.find((k) => k.id === kidId)
    if (!kid) return
    setBirthdayKids((prev) => prev.filter((k) => k.id !== kidId))
    scheduleDelete({
      label: `"${kid.name}" removido dos aniversariantes`,
      commit: async () => {
        await supabase.from('reservation_birthday_kids').delete().eq('id', kidId)
      },
      undo: async () => {
        await supabase.from('reservation_birthday_kids').insert({ id: kidId, reservation_id: id, name: kid.name, age: kid.age })
        setBirthdayKids((prev) => [...prev, kid])
      },
    })
  }

  async function loadFornecedoresTemplate() {
    const { data } = await supabase.from('message_templates').select('body').eq('key', 'confirmar_fornecedores').maybeSingle()
    if (data?.body) setFornecedoresTemplate(data.body)
  }

  // Sugestões de custo a partir da ficha técnica do pacote (cadastrada em
  // Pacotes) — só preenchem o formulário abaixo, não lançam sozinhas: dá pra
  // ajustar o valor (pode ter saído diferente do padrão) e por observação.
  useEffect(() => {
    if (festa?.packageId) loadCostSuggestions(festa.packageId)
    else setCostSuggestions([])
  }, [festa?.packageId])

  async function loadCostSuggestions(packageId: string) {
    const { data } = await supabase.from('package_costs').select('category, amount').eq('package_id', packageId)
    setCostSuggestions((data ?? []).map((c) => ({ category: c.category, amount: Number(c.amount) })))
  }

  function handleUseCustoSugerido(category: string, amount: number) {
    setCustoDesc(category)
    setCustoValor(String(amount))
    setCustoAviso(null)
  }

  useEffect(() => {
    if (festa?.cliente) loadContactHistory(festa.cliente)
  }, [festa?.cliente])

  async function loadFesta() {
    setLoading(true)
    const { data, error } = await supabase
      .from('reservations')
      .select('*, client:clients(name, phone), unit:units(name, staff_whatsapp_group_link, google_review_link, playlist_enabled, pix_key), package:packages(name)')
      .eq('id', id)
      .maybeSingle()

    if (error || !data) {
      setNotFound(true)
      setLoading(false)
      return
    }

    setFesta({
      id: data.id,
      unitId: data.unit_id,
      unidadeNome: data.unit?.name ?? '',
      playlistHabilitada: !!data.unit?.playlist_enabled,
      unidadePix: data.unit?.pix_key ?? null,
      unidadeWhatsappGroupLink: data.unit?.staff_whatsapp_group_link ?? null,
      googleReviewLink: data.unit?.google_review_link ?? null,
      portalEncerradoEm: data.portal_encerrado_em ?? null,
      convidadosNaLista: data.convidados_na_lista ?? null,
      convidadosChegaram: data.convidados_chegaram ?? null,
      cliente: data.client?.name ?? '—',
      clientId: data.client_id,
      clientPhone: data.client?.phone ?? null,
      data: format(parseISO(data.event_date), 'dd/MM/yyyy'),
      eventDateIso: data.event_date,
      horario: `${formatHour(String(data.start_time).slice(0, 5))}–${formatHour(String(data.end_time).slice(0, 5))}`,
      startTimeRaw: String(data.start_time).slice(0, 5),
      endTimeRaw: String(data.end_time).slice(0, 5),
      status: data.status,
      tipoEvento: data.event_type ?? 'Outro',
      convidados: data.guest_count ?? 0,
      valorTotal: Number(data.total_value) || 0,
      finalValue: Number(data.final_value) || Number(data.total_value) || 0,
      childName: data.child_name,
      childAge: data.child_age,
      theme: data.theme,
      hotDishFlavors: data.hot_dish_flavors,
      cakeFlavor: data.cake_flavor,
      courtesyGuests: data.courtesy_guests,
      discountType: data.discount_type,
      discountValue: data.discount_value !== null ? Number(data.discount_value) : null,
      packageId: data.package_id,
      packageName: data.package?.name ?? null,
      cancellationReason: data.cancellation_reason,
      cancellationFeePercent: data.cancellation_fee_percent !== null ? Number(data.cancellation_fee_percent) : null,
      refundAmount: data.refund_amount !== null ? Number(data.refund_amount) : null,
      consumptionFinalized: !!data.consumption_finalized,
      excludeFromAverages: !!data.exclude_from_averages,
      excludeReason: data.exclude_reason ?? null,
    })
    setLoading(false)
    if (data.status === 'cancelada') loadRefundExpense()

    if (data.unit_id) {
      const { data: pkgs } = await supabase
        .from('packages')
        .select('id, name, base_price, weekday_price, weekend_price, guest_limit, valid_from, valid_until, active')
        .or(`unit_id.is.null,unit_id.eq.${data.unit_id}`)
        .order('name')
      // Só os planos ativos que valem na data desta festa. O plano atual dela
      // continua aparecendo mesmo fora do período ou já fora de uso.
      setUnitPackages(
        (pkgs ?? []).filter((p) => p.id === data.package_id || (p.active && packageValidOn(p, data.event_date))).map((p) => ({
          id: p.id,
          name: p.name,
          base_price: Number(p.base_price),
          weekday_price: p.weekday_price != null ? Number(p.weekday_price) : null,
          weekend_price: p.weekend_price != null ? Number(p.weekend_price) : null,
          guest_limit: p.guest_limit,
        })).sort(comparePackageNames),
      )

      await loadUnitInventory(data.unit_id)
    }
  }

  async function openClientData() {
    if (!festa) return
    setShowClientData(true)
    setLoadingClientData(true)
    const { data } = await supabase
      .from('clients')
      .select('name, phone, email, cpf, birthday, cep, street, address_number, neighborhood, city, state, child_name, child_birthday, source, notes')
      .eq('id', festa.clientId)
      .maybeSingle()
    setClientData(
      data
        ? {
            name: data.name,
            phone: data.phone,
            email: data.email,
            cpf: data.cpf,
            birthday: data.birthday,
            cep: data.cep,
            street: data.street,
            addressNumber: data.address_number,
            neighborhood: data.neighborhood,
            city: data.city,
            state: data.state,
            childName: data.child_name,
            childBirthday: data.child_birthday,
            source: data.source,
            notes: data.notes,
          }
        : null,
    )
    setLoadingClientData(false)
  }

  async function loadUnitInventory(unitId: string) {
    const { data: inv } = await supabase
      .from('inventory_items')
      .select('id, name, quantity, unit_of_measure')
      .eq('unit_id', unitId)
      .order('name')
    setUnitInventoryItems(
      (inv ?? []).map((item) => ({ id: item.id, name: item.name, quantity: Number(item.quantity), unitOfMeasure: item.unit_of_measure })),
    )
  }

  async function loadExtraCatalog() {
    const { data } = await supabase.from('extra_items').select('id, name, price').order('name')
    setExtraCatalog((data ?? []).map((e) => ({ id: e.id, name: e.name, price: Number(e.price) })))
  }

  async function loadFestaExtras() {
    const { data } = await supabase
      .from('reservation_extra_items')
      .select('id, quantity, price_snapshot, extra_item_id, tipo, extra_item:extra_items(name)')
      .eq('reservation_id', id)
    setFestaExtras(
      (data ?? []).map((e: any) => ({
        id: e.id,
        extraItemId: e.extra_item_id,
        name: e.extra_item?.name ?? '—',
        quantity: Number(e.quantity),
        priceSnapshot: Number(e.price_snapshot),
        tipo: e.tipo ?? null,
      })),
    )
  }

  async function loadPackageHistory() {
    const { data } = await supabase
      .from('audit_log')
      .select('id, created_at, details, user_name')
      .eq('entity', 'reservation')
      .eq('entity_id', id)
      .eq('action', 'alterou_pacote')
      .order('created_at', { ascending: false })
    setPackageHistory(
      (data ?? []).map((a: any) => ({
        id: a.id,
        createdAt: new Date(a.created_at).toLocaleString('pt-BR'),
        userName: a.user_name ?? 'Alguém da equipe',
        oldPackageName: a.details?.old_package_name ?? '—',
        newPackageName: a.details?.new_package_name ?? '—',
        diff: Number(a.details?.diff ?? 0),
      })),
    )
  }

  async function loadGuestList() {
    const { data } = await supabase.from('guest_list_pages').select('token, playlist_url').eq('reservation_id', id).maybeSingle()
    if (data) {
      setGuestListToken(data.token)
      setGuestPlaylistUrl(data.playlist_url ?? null)
      loadGuestEntries(data.token)
    }
  }

  async function loadGuestEntries(token: string) {
    const { data } = await supabase.from('guest_list_entries').select('id, name, arrived, flagged').eq('token', token).order('created_at')
    setGuestEntries((data ?? []).map((e) => ({ id: e.id, name: e.name, arrived: e.arrived, flagged: !!e.flagged })))
  }

  async function toggleGuestFlag(entryId: string, currentlyFlagged: boolean) {
    const previous = guestEntries
    setGuestEntries((prev) => prev.map((g) => (g.id === entryId ? { ...g, flagged: !currentlyFlagged } : g)))
    const { error } = await supabase.from('guest_list_entries').update({ flagged: !currentlyFlagged }).eq('id', entryId)
    if (error) {
      setGuestEntries(previous)
      setError('Não foi possível sinalizar o convidado.')
    }
  }

  function handleSendFlaggedToClient() {
    if (!festa) return
    const flagged = guestEntries.filter((g) => g.flagged)
    if (flagged.length === 0) return
    const message =
      `Olá, ${festa.cliente}! Segue a lista de pessoas que vieram à festa do dia ${festa.data} mas não estavam na lista de convidados:\n\n` +
      flagged.map((g) => `- ${g.name}`).join('\n') +
      `\n\nTotal: ${flagged.length} pessoa(s).`
    openWhatsApp(festa.clientPhone, message)
  }

  async function toggleGuestArrived(entryId: string, currentlyArrived: boolean) {
    const previous = guestEntries
    setGuestEntries((prev) => prev.map((g) => (g.id === entryId ? { ...g, arrived: !currentlyArrived } : g)))
    const { error } = await supabase
      .from('guest_list_entries')
      .update({ arrived: !currentlyArrived, arrived_at: !currentlyArrived ? new Date().toISOString() : null })
      .eq('id', entryId)
    if (error) {
      setGuestEntries(previous)
      setError('Não foi possível atualizar o check-in.')
    }
  }

  async function handleGenerateGuestLink() {
    if (!festa) return
    setGeneratingLink(true)
    const currentPackage = unitPackages.find((p) => p.id === festa.packageId)
    const { data, error } = await supabase
      .from('guest_list_pages')
      .insert({
        reservation_id: id,
        unit_name: festa.unidadeNome,
        event_date: festa.eventDateIso,
        theme: festa.theme,
        child_name: festa.childName,
        guest_limit: currentPackage?.guest_limit ?? null,
      })
      .select('token')
      .single()
    setGeneratingLink(false)
    if (error) {
      setError('Não foi possível gerar o link.')
      return
    }
    setGuestListToken(data.token)
  }

  function guestListUrl() {
    return guestListToken ? `${window.location.origin}/portal/${guestListToken}` : ''
  }

  async function handleCopyLink() {
    try {
      await navigator.clipboard.writeText(guestListUrl())
      setLinkCopied(true)
      setTimeout(() => setLinkCopied(false), 2000)
    } catch {
      // navegador sem permissão de clipboard — usuário pode selecionar e copiar manualmente
    }
  }

  function handleSendGuestLinkWhatsApp() {
    if (!festa) return
    const message = buildMessage(MESSAGE_TEMPLATES.lista_convidados, { cliente: festa.cliente, link: guestListUrl() })
    openWhatsApp(festa.clientPhone, message)
  }

  async function handleAddGuestManual(e: FormEvent) {
    e.preventDefault()
    if (!guestListToken || !manualGuestName.trim()) return
    // Quem é sinalizado na hora de adicionar é alguém que chegou sem estar na
    // lista — então já entra também como "chegou".
    const { data, error } = await supabase
      .from('guest_list_entries')
      .insert({
        token: guestListToken,
        name: manualGuestName.trim(),
        flagged: manualGuestFlagged,
        arrived: manualGuestFlagged,
        arrived_at: manualGuestFlagged ? new Date().toISOString() : null,
      })
      .select()
      .single()
    if (error) {
      setError('Não foi possível adicionar o nome.')
      return
    }
    setGuestEntries((prev) => [...prev, { id: data.id, name: data.name, arrived: !!data.arrived, flagged: !!data.flagged }])
    setManualGuestName('')
    setManualGuestFlagged(false)
  }

  // Lista colada (um nome por linha, como no portal do cliente): tira numeração e marcadores,
  // junta repetidos e pula quem já está na lista.
  const semAcento = (t: string) => t.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim()
  function nomesColados(texto: string) {
    const vistos = new Set<string>()
    const out: string[] = []
    for (const linha of texto.split(/\r?\n/)) {
      const nome = linha.replace(/^\s*(?:\d+\s*[.)\-:]+|[-•*·]+)\s*/, '').replace(/\s+/g, ' ').trim()
      if (nome.length < 2) continue
      const chave = semAcento(nome)
      if (vistos.has(chave)) continue
      vistos.add(chave); out.push(nome.slice(0, 120))
    }
    return out
  }
  async function handleAddPastedGuests() {
    if (!guestListToken) return
    const naLista = new Set(guestEntries.map((g) => semAcento(g.name)))
    const todos = nomesColados(pasteGuests)
    const novos = todos.filter((n) => !naLista.has(semAcento(n)))
    if (!todos.length) return setPasteGuestsMsg({ ok: false, texto: 'Cole os nomes, um embaixo do outro.' })
    if (!novos.length) return setPasteGuestsMsg({ ok: false, texto: 'Todos esses nomes já estão na lista.' })
    if (novos.length > 300) return setPasteGuestsMsg({ ok: false, texto: 'Muitos nomes de uma vez (máximo 300). Cole em partes.' })
    setPasteGuestsBusy(true); setPasteGuestsMsg(null)
    const agora = new Date().toISOString()
    const { data, error } = await supabase
      .from('guest_list_entries')
      .insert(novos.map((name) => ({ token: guestListToken, name, flagged: manualGuestFlagged, arrived: manualGuestFlagged, arrived_at: manualGuestFlagged ? agora : null })))
      .select()
    setPasteGuestsBusy(false)
    if (error || !data) return setPasteGuestsMsg({ ok: false, texto: 'Não foi possível adicionar os nomes.' })
    setGuestEntries((prev) => [...prev, ...data.map((d) => ({ id: d.id, name: d.name, arrived: !!d.arrived, flagged: !!d.flagged }))])
    setPasteGuests('')
    const pulados = todos.length - novos.length
    setPasteGuestsMsg({ ok: true, texto: `${novos.length} nome${novos.length === 1 ? '' : 's'} adicionado${novos.length === 1 ? '' : 's'}${pulados ? ` (${pulados} já estava${pulados === 1 ? '' : 'm'} na lista)` : ''}.` })
  }

  function handleRemoveGuest(entryId: string) {
    const guest = guestEntries.find((g) => g.id === entryId)
    if (!guest) return
    setGuestEntries((prev) => prev.filter((g) => g.id !== entryId))
    scheduleDelete({
      label: `"${guest.name}" removido da lista de convidados`,
      commit: async () => {
        await supabase.from('guest_list_entries').delete().eq('id', entryId)
      },
      undo: async () => {
        await supabase.from('guest_list_entries').insert({ id: entryId, token: guestListToken, name: guest.name, arrived: guest.arrived, flagged: guest.flagged })
        setGuestEntries((prev) => [...prev, guest])
      },
    })
  }

  function renderGuestListBody(large: boolean) {
    return (
      <div>
        <div className="flex items-center gap-2 mb-3">
          <input readOnly value={guestListUrl()} className="flex-1 border border-line rounded-lg px-3 py-2 text-xs text-muted bg-paper" />
          <button onClick={handleCopyLink} className="text-muted hover:text-purple shrink-0" aria-label="Copiar link">
            <Copy className="w-4 h-4" />
          </button>
        </div>
        {linkCopied && <p className="text-xs text-teal mb-2">Link copiado!</p>}
        <Can permission="action:festa.lista_convidados">
          <Button variant="secondary" className="text-xs px-3 py-1.5 mb-4" onClick={handleSendGuestLinkWhatsApp}>
            Enviar por WhatsApp
          </Button>
        </Can>

        {sobraSemCobranca > 0 && !large && (
          <button type="button" onClick={irParaConvidadosAMais} className="w-full mb-3 rounded-xl bg-amber-light text-amber px-3 py-2.5 text-left text-xs font-semibold flex items-center justify-between gap-2">
            <span>Chegaram {chegaramCheckin} e o plano é de {noPlano}{convidadosCobrados ? ` + ${convidadosCobrados} vendidos a mais` : ''}: {sobraSemCobranca} a mais sem cobrança.</span>
            <span className="shrink-0 underline">Cobrar →</span>
          </button>
        )}
        <div className="flex items-center justify-between mb-2">
          <p className="text-xs text-muted">
            {guestEntries.filter((g) => g.arrived).length} de {guestEntries.length} convidado(s) chegaram
          </p>
          <button
            onClick={() => setGuestSortAlpha((v) => !v)}
            className={`text-xs flex items-center gap-1 ${guestSortAlpha ? 'text-purple font-medium' : 'text-muted'}`}
          >
            <ArrowDownAZ className="w-3.5 h-3.5" /> Ordem alfabética
          </button>
        </div>
        {festa?.playlistHabilitada && (
          <Peca id="musica"><div className="flex items-center justify-between gap-2 mb-3 border border-line rounded-lg px-3 py-2 flex-wrap">
            <p className="text-xs flex items-center gap-1.5">
              <Music className="w-3.5 h-3.5 text-[#1DB954]" />
              {guestPlaylistUrl ? 'Playlist do Spotify enviada pelo contratante' : 'O contratante ainda não enviou playlist do Spotify'}
            </p>
            {guestPlaylistUrl && (
              <a
                href={guestPlaylistUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="text-xs font-medium text-white bg-[#1DB954] rounded-full px-3 py-1 hover:brightness-110"
              >
                Abrir no Spotify
              </a>
            )}
          </div></Peca>
        )}
        {guestEntries.some((g) => g.flagged) && (
          <div className="flex items-center justify-between gap-2 mb-2 bg-amber-light rounded-lg px-3 py-2 flex-wrap">
            <p className="text-xs text-amber font-medium flex items-center gap-1">
              <Flag className="w-3.5 h-3.5" /> {guestEntries.filter((g) => g.flagged).length} sinalizado(s) — vieram sem estar na lista
            </p>
            <button onClick={handleSendFlaggedToClient} className="text-xs font-medium text-amber underline">
              Enviar ao cliente (WhatsApp)
            </button>
          </div>
        )}
        <ul className={`divide-y divide-line overflow-y-auto mb-3 ${large ? 'max-h-[70vh]' : 'max-h-40'}`}>
          {sortedGuestEntries.map((g) => (
            <li
              key={g.id}
              className={`py-1.5 flex items-center justify-between text-sm gap-2 ${g.flagged ? 'bg-amber-light -mx-2 px-2 rounded' : ''}`}
            >
              <label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer">
                <input
                  type="checkbox"
                  checked={g.arrived}
                  onChange={() => toggleGuestArrived(g.id, g.arrived)}
                  disabled={!can('action:festa.lista_convidados')}
                  className="shrink-0"
                />
                <span className={`truncate ${g.flagged ? 'text-amber font-semibold' : g.arrived ? 'text-muted line-through' : ''}`}>{g.name}</span>
              </label>
              <Can permission="action:festa.lista_convidados">
                <button
                  onClick={() => toggleGuestFlag(g.id, g.flagged)}
                  className={`shrink-0 ${g.flagged ? 'text-amber' : 'text-muted hover:text-amber'}`}
                  aria-label={g.flagged ? 'Remover sinalização' : 'Sinalizar convidado'}
                  title={g.flagged ? 'Remover sinalização' : 'Sinalizar (veio sem estar na lista)'}
                >
                  <Flag className={`w-3.5 h-3.5 ${g.flagged ? 'fill-amber' : ''}`} />
                </button>
                <button onClick={() => handleRemoveGuest(g.id)} className="text-muted hover:text-danger shrink-0">
                  <Trash2 className="w-3.5 h-3.5" />
                </button>
              </Can>
            </li>
          ))}
          {sortedGuestEntries.length === 0 && <p className="text-sm text-muted py-2">Ninguém enviado ainda.</p>}
        </ul>
        <Can permission="action:festa.lista_convidados">
          <form onSubmit={handleAddGuestManual} className="space-y-2">
            <div className="flex gap-2">
              <input
                value={manualGuestName}
                onChange={(e) => setManualGuestName(e.target.value)}
                placeholder="Adicionar nome manualmente"
                className="flex-1 border border-line rounded-lg px-3 py-1.5 text-sm"
              />
              <Button type="submit" className="text-xs px-3 py-1.5"><Plus className="w-3.5 h-3.5" /></Button>
            </div>
            <label className="flex items-center gap-2 text-xs text-muted cursor-pointer">
              <input type="checkbox" checked={manualGuestFlagged} onChange={(e) => setManualGuestFlagged(e.target.checked)} />
              <Flag className="w-3.5 h-3.5 text-amber" /> Sinalizar — chegou sem estar na lista
            </label>
          </form>
          <details className="mt-3 rounded-lg border border-line px-3" open={pasteGuests.length > 0}>
            <summary className="py-2 text-xs font-semibold text-purple cursor-pointer">Colar a lista de convidados (um nome embaixo do outro)</summary>
            <div className="pb-3 space-y-2">
              <textarea
                value={pasteGuests}
                onChange={(e) => { setPasteGuests(e.target.value); setPasteGuestsMsg(null) }}
                rows={5}
                placeholder={'Cole aqui, um nome por linha (dá para colar do WhatsApp ou de uma planilha)'}
                aria-label="Colar lista de convidados"
                className="w-full border border-line rounded-lg px-3 py-2 text-sm"
              />
              <div className="flex flex-wrap items-center gap-3">
                <Button type="button" onClick={handleAddPastedGuests} disabled={pasteGuestsBusy || nomesColados(pasteGuests).length === 0} className="text-xs px-3 py-1.5">
                  {pasteGuestsBusy ? 'Adicionando...' : `Adicionar ${nomesColados(pasteGuests).length || ''} nome${nomesColados(pasteGuests).length === 1 ? '' : 's'}`}
                </Button>
                <span className="text-[11px] text-muted">Números e marcadores no começo da linha são ignorados; nomes repetidos entram uma vez só.</span>
              </div>
              {pasteGuestsMsg && <p className={`text-xs font-semibold ${pasteGuestsMsg.ok ? 'text-teal' : 'text-danger'}`}>{pasteGuestsMsg.texto}</p>}
            </div>
          </details>
        </Can>
      </div>
    )
  }

  async function loadPayments() {
    const { data } = await supabase.from('payments').select('*').eq('reservation_id', id).order('payment_date')
    setPayments(
      (data ?? []).map((p) => ({
        id: p.id,
        valor: Number(p.amount),
        data: format(parseISO(p.payment_date), 'dd/MM/yyyy'),
        paymentMethod: p.payment_method,
        notes: p.notes,
      })),
    )
  }

  async function loadCosts() {
    const { data } = await supabase.from('reservation_costs').select('*').eq('reservation_id', id)
    setCosts((data ?? []).map((c) => ({ id: c.id, description: c.description, amount: Number(c.amount), fixed: !!c.fixed_cost_id })))
  }

  async function loadConsumption() {
    const { data } = await supabase.from('reservation_consumption').select('*').eq('reservation_id', id)
    setConsumption((data ?? []).map((c) => ({ id: c.id, item: c.item, quantity: Number(c.quantity), unitPrice: Number(c.unit_price), bar: !!c.bar_venda_id })))
  }

  async function loadChecklist() {
    // Só cria a lista padrão se ela realmente ainda não existir — nunca
    // mexe numa lista que já existe, pra não sobrescrever o que já foi marcado.
    const { data: existing } = await supabase.from('checklist_items').select('*').eq('reservation_id', id).order('description')
    if (existing && existing.length > 0) {
      setChecklist(existing.map((c) => ({ id: c.id, description: c.description, done: c.done, dueDate: c.due_date })))
      return
    }

    const { data: reservationData } = await supabase.from('reservations').select('event_date').eq('id', id).maybeSingle()
    const defaultDueDate = reservationData ? subDays(parseISO(reservationData.event_date), 7).toISOString().slice(0, 10) : null

    const rows = CHECKLIST_TEMPLATE.map((description) => ({ reservation_id: id, description, done: false, due_date: defaultDueDate }))
    const { data: inserted, error: insertError } = await supabase.from('checklist_items').insert(rows).select()

    if (insertError) {
      // Provavelmente a lista já foi criada nesse exato instante (ex: dois
      // carregamentos ao mesmo tempo) — busca de novo em vez de duplicar.
      const { data: retry } = await supabase.from('checklist_items').select('*').eq('reservation_id', id).order('description')
      setChecklist((retry ?? []).map((c) => ({ id: c.id, description: c.description, done: c.done, dueDate: c.due_date })))
      return
    }

    setChecklist((inserted ?? []).map((c) => ({ id: c.id, description: c.description, done: c.done, dueDate: c.due_date })))
  }

  async function loadStaff() {
    const [{ data }, { data: members }] = await Promise.all([
      supabase.from('staff_assignments').select('*').eq('reservation_id', id).order('created_at'),
      supabase.from('staff_members').select('*').eq('active', true).order('name'),
    ])
    setStaff((data ?? []).map(mapStaffRow))
    setStaffMembers((members ?? []).map((m: any) => ({ id: m.id, name: m.name, phone: m.phone, defaultRole: m.default_role, hourlyRate: m.hourly_rate != null ? Number(m.hourly_rate) : null })))
  }

  async function loadContract() {
    const { data } = await supabase.from('contracts').select('id, nfe_number, nfe_status').eq('reservation_id', id).maybeSingle()
    if (data) {
      setContractId(data.id)
      setNfeStatus((data.nfe_status as InvoiceStatus) ?? 'nao_emitida')
      setNfeNumber(data.nfe_number ?? '')
    }
  }

  async function loadContactHistory(clientName: string) {
    const { data } = await supabase
      .from('contact_history')
      .select('id, type, created_at, user_name')
      .eq('client_name', clientName)
      .order('created_at', { ascending: false })
      .limit(10)
    setContactHistory(data ?? [])
  }

  const dueDate = festa ? subDays(parseISO(festa.eventDateIso), 7) : null

  const totalPago = payments.reduce((s, p) => s + p.valor, 0)
  const totalConsumo = consumption.reduce((s, c) => s + c.quantity * c.unitPrice, 0)
  const totalExtrasFesta = festaExtras.reduce((s, e) => s + e.quantity * e.priceSnapshot, 0)
  const totalContrato = (festa?.finalValue ?? 0) + totalConsumo + totalExtrasFesta
  const saldoDevedor = totalContrato - totalPago

  // Insumos do estoque gastos na festa (Consumo pós-festa), pelo custo congelado
  // de cada lançamento. Só gerencial: no caixa a compra já foi contada.
  // As bebidas vendidas no bar ficam separadas: custo do bar.
  const consumoPosFesta = stockConsumption.filter((c) => c.origem !== 'bar')
  const custoDe = (l: StockConsumptionEntry[]) => l.reduce((s, c) => s + (c.hasInventoryLink && !c.noCost && c.totalCost != null ? c.totalCost : 0), 0)
  const totalInsumos = custoDe(consumoPosFesta)
  const custoBar = custoDe(stockConsumption.filter((c) => c.origem === 'bar'))
  const insumosSemCusto = consumoPosFesta.filter((c) => c.hasInventoryLink && (c.noCost || c.totalCost == null)).length
  const totalCustosLancados = costs.reduce((s, c) => s + c.amount, 0)
  const totalCustos = totalCustosLancados + totalInsumos + custoBar
  // A venda paga na hora no bar não entra no valor da festa (já foi paga), mas é receita dela.
  const lucroEstimado = totalContrato + barTotais.pagoNaHora - totalCustos

  const checklistConcluidos = checklist.filter((c) => c.done).length

  // convidados a mais: plano x check-in
  const noPlano = (festa?.convidados ?? 0) + (festa?.courtesyGuests ?? 0)
  const chegaramCheckin = guestListToken ? (guestEntries.length ? guestEntries.filter((g) => g.arrived).length : null) : festa?.portalEncerradoEm ? (festa.convidadosChegaram ?? null) : null
  const convidadosCobrados = festaExtras.find((e) => e.tipo === 'convidados')?.quantity ?? 0
  const sobraSemCobranca = chegaramCheckin != null && noPlano > 0 ? Math.max(0, chegaramCheckin - noPlano - convidadosCobrados) : 0
  function irParaConvidadosAMais() {
    setTab('financeiro')
    setTimeout(() => document.getElementById('convidados-a-mais')?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 80)
  }

  const sortedGuestEntries = useMemo(
    () => (guestSortAlpha ? [...guestEntries].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')) : guestEntries),
    [guestEntries, guestSortAlpha],
  )

  // Cada pendência com o detalhe do que falta e a aba onde resolver.
  const pendenciaItens = useMemo(() => {
    const itens: { key: string; titulo: string; tone: 'danger' | 'amber'; detalhes: string[]; aba: typeof tab; acao: string }[] = []
    if (saldoDevedor > 0.005 && dueDate && isPast(dueDate)) {
      itens.push({
        key: 'saldo',
        titulo: 'Saldo em aberto perto da festa',
        tone: 'danger',
        detalhes: [`Faltam ${currency(saldoDevedor)} — o pagamento deveria estar quitado até ${format(dueDate, 'dd/MM/yyyy')} (7 dias antes da festa).`],
        aba: 'financeiro',
        acao: 'Ver pagamentos',
      })
    }
    const pendentes = checklist.filter((c) => !c.done)
    const atrasadas = pendentes.filter((c) => {
      const itemDue = c.dueDate ? parseISO(c.dueDate) : dueDate
      return itemDue && isPast(itemDue)
    })
    if (atrasadas.length > 0) {
      itens.push({
        key: 'atrasadas',
        titulo: `${atrasadas.length} tarefa(s) do checklist atrasada(s)`,
        tone: 'amber',
        detalhes: atrasadas.map((c) => {
          const due = c.dueDate ? parseISO(c.dueDate) : dueDate
          return `${c.description}${due ? ` — prazo era ${format(due, 'dd/MM/yyyy')}` : ''}`
        }),
        aba: 'checklist',
        acao: 'Abrir checklist',
      })
    }
    const noPrazo = pendentes.filter((c) => !atrasadas.includes(c))
    if (noPrazo.length > 0) {
      itens.push({
        key: 'checklist',
        titulo: `${noPrazo.length} tarefa(s) do checklist ainda não concluída(s)`,
        tone: 'amber',
        detalhes: noPrazo.map((c) => {
          const due = c.dueDate ? parseISO(c.dueDate) : dueDate
          return `${c.description}${due ? ` — prazo ${format(due, 'dd/MM/yyyy')}` : ''}`
        }),
        aba: 'checklist',
        acao: 'Abrir checklist',
      })
    }
    if (sobraSemCobranca > 0 && can('peca:convidados_a_mais')) {
      itens.unshift({
        key: 'convidados',
        titulo: `${sobraSemCobranca} ${sobraSemCobranca === 1 ? 'convidado' : 'convidados'} acima do plano sem cobrança`,
        tone: 'amber',
        detalhes: [`O plano é de ${noPlano} e o check-in marcou ${chegaramCheckin}.`],
        aba: 'financeiro',
        acao: 'Cobrar',
      })
    }
    return itens
  }, [saldoDevedor, dueDate, checklist, sobraSemCobranca, noPlano, chegaramCheckin])
  const pendencias = pendenciaItens.length

  if (loading) {
    return <p className="text-sm text-muted py-10 text-center">Carregando festa...</p>
  }

  if (notFound || !festa) {
    return (
      <div className="space-y-4">
        <button onClick={() => navigate('/reservas')} className="flex items-center gap-1.5 text-sm text-muted hover:text-ink">
          <ArrowLeft className="w-4 h-4" /> Voltar para o mapa de reservas
        </button>
        <Card>
          <p className="text-sm text-muted">Não encontrei essa festa — o link pode estar errado ou ela foi excluída.</p>
        </Card>
      </div>
    )
  }

  async function salvarExtraRapido() {
    if (!extraRapido || !extraRapido.name.trim()) return
    const price = parseDecimal(extraRapido.price)
    if (!Number.isFinite(price) || price < 0 || extraRapido.price.trim() === "") {
      setExtraRapido({ ...extraRapido, error: 'Informe o preço.' })
      return
    }
    setExtraRapido({ ...extraRapido, saving: true, error: null })
    const { data, error: insErr } = await supabase.from('extra_items').insert({ name: extraRapido.name.trim(), price }).select('id, name, price').single()
    if (insErr || !data) {
      setExtraRapido({ ...extraRapido, saving: false, error: friendlyDbError(insErr?.message) || 'Não foi possível cadastrar o item extra.' })
      return
    }
    setExtraCatalog((prev) => [...prev, { id: data.id, name: data.name, price: Number(data.price) }].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')))
    setNovoExtraId(data.id)
    setExtraRapido(null)
  }

  async function handleWhatsAppAction(templateKey: MessageTemplateKey) {
    if (!festa) return
    // No lembrete de pagamento o valor é o que falta pagar (saldo devedor),
    // não o total da festa.
    if (templateKey === 'lembrete_pagamento' && saldoDevedor <= 0.009) {
      window.alert('Esta festa não tem saldo a pagar: o cliente já pagou o valor total.')
      return
    }
    const message = buildMessage(MESSAGE_TEMPLATES[templateKey], {
      cliente: festa.cliente,
      data: festa.data,
      horario: festa.horario,
      unidade: festa.unidadeNome,
      valor: currency(templateKey === 'lembrete_pagamento' ? saldoDevedor : totalContrato),
      aniversariante: festa.childName || 'aniversariante(a)',
    })
    openWhatsApp(festa.clientPhone, message)
    await supabase.from('contact_history').insert({ client_name: festa.cliente, type: MESSAGE_TEMPLATE_LABEL[templateKey], channel: 'whatsapp', user_name: currentUserName })
    loadContactHistory(festa.cliente)
  }

  function handleConfirmarFornecedores() {
    if (!festa) return
    const message = buildMessage(fornecedoresTemplate, {
      unidade: festa.unidadeNome,
      horario_entrega: formatHour(oneHourBefore(festa.startTimeRaw)),
      tema: festa.theme || 'a definir',
      aniversariante_idade: `${festa.childName || 'Aniversariante a definir'} completando ${festa.childAge != null ? festa.childAge : '—'} anos`,
      observacao: observacaoFornecedores.trim() || 'Nenhuma',
    })
    setFornecedoresMessage(message)
  }

  async function handleCopyFornecedoresMessage() {
    if (!fornecedoresMessage) return
    try {
      await navigator.clipboard.writeText(fornecedoresMessage)
    } catch {
      // navegador bloqueou a cópia automática — a pessoa ainda consegue
      // selecionar o texto na caixa e copiar manualmente (Ctrl+C)
    }
    setFornecedoresCopiado(true)
    setTimeout(() => setFornecedoresCopiado(false), 3000)
  }

  async function handleAbrirGrupoFornecedores() {
    if (!festa || !festa.unidadeWhatsappGroupLink) return
    window.open(festa.unidadeWhatsappGroupLink, '_blank')
    setFornecedoresMessage(null)
    setFornecedoresCopiado(false)
    setObservacaoFornecedores('')
    await supabase.from('contact_history').insert({ client_name: festa.cliente, type: 'Confirmação com fornecedores', channel: 'whatsapp', user_name: currentUserName })
    loadContactHistory(festa.cliente)
  }

  async function handleSaveFornecedoresTemplate() {
    if (!editingFornecedoresTemplate.trim()) return
    setSavingFornecedoresTemplate(true)
    const { error } = await supabase
      .from('message_templates')
      .upsert({ key: 'confirmar_fornecedores', body: editingFornecedoresTemplate, updated_at: new Date().toISOString() }, { onConflict: 'company_id,key' })
    setSavingFornecedoresTemplate(false)
    if (error) {
      setError('Não foi possível salvar a mensagem padrão.')
      return
    }
    setFornecedoresTemplate(editingFornecedoresTemplate)
    setShowEditFornecedoresTemplate(false)
  }

  async function loadDocuments() {
    const { data } = await supabase.from('reservation_documents').select('*').eq('reservation_id', id).order('uploaded_at', { ascending: false })
    setDocuments(
      (data ?? []).map((d) => ({
        id: d.id,
        name: d.file_name,
        date: new Date(d.uploaded_at).toLocaleDateString('pt-BR'),
        storagePath: d.storage_path,
        bucket: d.bucket ?? 'festa-documentos',
        receiptId: d.receipt_id ?? null,
      })),
    )
  }

  async function handleUploadDoc(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0]
    if (!file) return
    e.target.value = ''

    setUploadingDoc(true)
    const path = `${id}/${Date.now()}-${file.name}`
    const { error: uploadError } = await supabase.storage.from('festa-documentos').upload(path, file)
    if (uploadError) {
      setUploadingDoc(false)
      setError('Não foi possível enviar o arquivo.')
      return
    }

    const { data, error } = await supabase
      .from('reservation_documents')
      .insert({ reservation_id: id, file_name: file.name, storage_path: path })
      .select()
      .single()
    setUploadingDoc(false)

    if (error) {
      setError('O arquivo foi enviado, mas não foi possível salvar o registro dele.')
      return
    }

    setDocuments((prev) => [{ id: data.id, name: data.file_name, date: new Date(data.uploaded_at).toLocaleDateString('pt-BR'), storagePath: data.storage_path, bucket: 'festa-documentos', receiptId: null }, ...prev])
  }

  async function handleViewDoc(doc: { storagePath: string; bucket?: string }) {
    const { data, error } = await supabase.storage.from(doc.bucket ?? 'festa-documentos').createSignedUrl(doc.storagePath, 60)
    if (error || !data) {
      setError('Não foi possível abrir o arquivo.')
      return
    }
    window.open(data.signedUrl, '_blank')
  }

  function handleRemoveDoc(doc: { id: string; storagePath: string }) {
    const fullDoc = documents.find((d) => d.id === doc.id)
    if (!fullDoc) return
    setDocuments((prev) => prev.filter((d) => d.id !== doc.id))
    // O arquivo em si (Storage) só é apagado de verdade depois da janela de
    // desfazer, e só se o documento não foi restaurado. Comprovante do portal
    // nunca é apagado daqui: tirar da lista não mexe no comprovante nem no
    // pagamento.
    if (fullDoc.bucket === 'festa-documentos') {
      setTimeout(async () => {
        const { data: aindaExiste } = await supabase.from('reservation_documents').select('id').eq('id', doc.id).maybeSingle()
        if (!aindaExiste) supabase.storage.from('festa-documentos').remove([doc.storagePath])
      }, 6500)
    }
    scheduleDelete({
      label: `Arquivo "${fullDoc.name}" removido`,
      commit: async () => {
        await supabase.from('reservation_documents').delete().eq('id', doc.id)
      },
      undo: async () => {
        await supabase.from('reservation_documents').insert({
          id: doc.id, reservation_id: id, file_name: fullDoc.name, storage_path: doc.storagePath,
          ...(fullDoc.bucket !== 'festa-documentos' ? { bucket: fullDoc.bucket, receipt_id: fullDoc.receiptId } : {}),
        })
        setDocuments((prev) => [fullDoc, ...prev])
      },
    })
  }

  async function loadStockConsumption() {
    const { data } = await supabase
      .from('reservation_stock_consumption')
      .select('id, item_name, quantity, inventory_item_id, total_cost, no_cost, origem')
      .eq('reservation_id', id)
      .order('created_at', { ascending: false })
    setStockConsumption(
      (data ?? []).map((c) => ({
        id: c.id,
        itemName: c.item_name,
        quantity: Number(c.quantity),
        hasInventoryLink: c.inventory_item_id !== null,
        totalCost: c.total_cost != null ? Number(c.total_cost) : null,
        noCost: !!c.no_cost,
        origem: c.origem ?? 'consumo',
      })),
    )
  }

  async function handleConsumptionStatus(finalized: boolean, exclude: boolean, reason: string | null) {
    if (!festa) return
    const { error: rpcError } = await supabase.rpc('set_consumption_status', { p_id: festa.id, p_finalized: finalized, p_exclude: exclude, p_reason: reason })
    if (rpcError) {
      setError(friendlyDbError(rpcError.message))
      return
    }
    setFesta((prev) => (prev ? { ...prev, consumptionFinalized: finalized, excludeFromAverages: exclude, excludeReason: exclude ? reason : null } : prev))
    setExcludeDraft(null)
  }

  async function loadPortal() {
    const [{ data: rc }, { data: msgs }, { data: evs }, { data: info }, { data: resumo }] = await Promise.all([
      supabase.from('portal_receipts').select('id, amount, status, storage_path, created_at, reject_reason, decided_by_name').eq('reservation_id', id).order('created_at', { ascending: false }),
      supabase.from('portal_messages').select('id, from_client, author_name, body, created_at').eq('reservation_id', id).order('created_at'),
      supabase.from('portal_events').select('id, description, created_at').eq('reservation_id', id).order('created_at', { ascending: false }).limit(15),
      supabase.from('reservations').select('cake_dough, menu_confirmed_at, music_choice, menu_sent_late').eq('id', id).maybeSingle(),
      supabase.rpc('festas_menu_resumo', { p_reservations: [id] }),
    ])
    setMenuResumo(((resumo ?? []) as { resumo: string | null }[])[0]?.resumo ?? null)
    const receipts = (rc ?? []).map((r) => ({
      id: r.id, amount: Number(r.amount), status: r.status, storagePath: r.storage_path, createdAt: r.created_at, rejectReason: r.reject_reason, decidedBy: r.decided_by_name,
    }))
    setPortalReceipts(receipts)
    setReceiptDrafts((prev) => {
      const next = { ...prev }
      for (const r of receipts) if (!next[r.id]) next[r.id] = { amount: String(r.amount).replace('.', ','), date: todayIso(), method: 'pix' }
      return next
    })
    setPortalMessages((msgs ?? []).map((m) => ({ id: m.id, fromClient: m.from_client, author: m.author_name, body: m.body, createdAt: m.created_at })))
    setPortalEvents((evs ?? []).map((e) => ({ id: e.id, description: e.description, createdAt: e.created_at })))
    setPortalInfo(info ? { cakeDough: info.cake_dough, menuConfirmedAt: info.menu_confirmed_at, musicChoice: info.music_choice, menuLate: !!info.menu_sent_late } : null)
  }

  async function viewReceipt(path: string) {
    const { data, error: err } = await supabase.storage.from('portal-comprovantes').createSignedUrl(path, 300)
    if (err || !data) {
      setError('Não foi possível abrir o comprovante.')
      return
    }
    window.open(data.signedUrl, '_blank', 'noopener')
  }

  async function launchReceipt(receiptId: string) {
    const draft = receiptDrafts[receiptId]
    const amount = draft ? parseDecimal(draft.amount) : 0
    if (!amount || amount <= 0) {
      setError('Informe o valor do pagamento.')
      return
    }
    const { error: rpcError } = await supabase.rpc('launch_portal_receipt', { p_receipt: receiptId, p_amount: amount, p_date: draft.date, p_method: draft.method })
    if (rpcError) {
      setError(friendlyDbError(rpcError.message))
      return
    }
    await Promise.all([loadPortal(), loadPayments(), loadFesta(), loadAuditHistory(), loadDocuments()])
  }

  async function rejectReceipt() {
    if (!rejectingReceipt || !rejectingReceipt.reason.trim()) return
    const { error: rpcError } = await supabase.rpc('reject_portal_receipt', { p_receipt: rejectingReceipt.id, p_reason: rejectingReceipt.reason.trim() })
    if (rpcError) {
      setError(friendlyDbError(rpcError.message))
      return
    }
    setRejectingReceipt(null)
    await loadPortal()
  }

  async function sendPortalReply(e: FormEvent) {
    e.preventDefault()
    if (!portalReply.trim()) return
    const { error: rpcError } = await supabase.rpc('staff_reply_portal', { p_reservation: id, p_body: portalReply.trim() })
    if (rpcError) {
      setError(friendlyDbError(rpcError.message))
      return
    }
    setPortalReply('')
    await loadPortal()
  }

  async function loadRefundExpense() {
    const { data } = await supabase
      .from('expenses')
      .select('id, amount, status, due_date, paid_date, payment_method')
      .eq('reservation_id', id)
      .eq('category', 'Estorno')
      .neq('status', 'cancelado')
      .maybeSingle()
    setRefundExpense(data ? { id: data.id, amount: Number(data.amount), status: data.status, dueDate: data.due_date, paidDate: data.paid_date, paymentMethod: data.payment_method } : null)
  }

  // Quantidade consumida de um item a partir do que foi digitado. No modo
  // "sobrou", campo vazio = item não contado; sobra maior que o estoque é erro.
  function consumoDoItem(item: { id: string; quantity: number }): { qty: number; invalido: boolean } {
    const raw = (consumptionForm[item.id] ?? '').trim()
    if (!raw) return { qty: 0, invalido: false }
    const n = parseDecimal(raw) || 0
    if (consumoModo === 'consumido') return { qty: n, invalido: false }
    if (n > item.quantity + 1e-9) return { qty: 0, invalido: true }
    return { qty: Math.round((item.quantity - n) * 1000) / 1000, invalido: false }
  }

  async function handleSaveConsumption(e: FormEvent) {
    e.preventDefault()
    const invalidos = unitInventoryItems.filter((item) => consumoDoItem(item).invalido)
    if (invalidos.length > 0) {
      setError(`O que sobrou não pode ser maior que o estoque: ${invalidos.map((i) => i.name).join(', ')}. Confira as quantidades.`)
      return
    }
    setSavingConsumption(true)
    setError(null)

    const calls: any[] = []
    for (const item of unitInventoryItems) {
      const qty = consumoDoItem(item).qty
      if (!qty) continue
      calls.push(
        supabase.rpc('record_stock_consumption', {
          p_reservation_id: id,
          p_inventory_item_id: item.id,
          p_item_name: item.name,
          p_quantity: qty,
        }),
      )
    }
    const outroQtdNum = outroQtd ? parseDecimal(outroQtd) : 0
    if (outroQtdNum && outroDesc.trim()) {
      calls.push(
        supabase.rpc('record_stock_consumption', {
          p_reservation_id: id,
          p_inventory_item_id: null,
          p_item_name: `Outro — ${outroDesc.trim()}`,
          p_quantity: outroQtdNum,
        }),
      )
    }

    if (calls.length === 0) {
      setSavingConsumption(false)
      return
    }

    const results = await Promise.all(calls)
    setSavingConsumption(false)

    if (results.some((r) => r.error)) {
      setError('Não foi possível salvar todo o consumo — confira e tente de novo.')
    }

    setConsumptionForm({})
    setOutroQtd('')
    setOutroDesc('')
    await loadStockConsumption()
    if (festa) await loadUnitInventory(festa.unitId)
  }

  async function handleUndoConsumption(entryId: string) {
    const previous = stockConsumption
    setStockConsumption((prev) => prev.filter((c) => c.id !== entryId))
    const { error } = await supabase.rpc('undo_stock_consumption', { p_id: entryId })
    if (error) {
      setStockConsumption(previous)
      setError('Não foi possível desfazer esse lançamento.')
      return
    }
    if (festa) await loadUnitInventory(festa.unitId)
    await loadStockConsumption()
  }

  function startEditConsumption(entry: StockConsumptionEntry) {
    setEditingConsumptionId(entry.id)
    setEditingConsumptionValue(String(entry.quantity))
  }

  async function handleSaveEditConsumption(entryId: string) {
    const previous = stockConsumption
    const newQuantity = parseDecimal(editingConsumptionValue)
    setStockConsumption((prev) => prev.map((c) => (c.id === entryId ? { ...c, quantity: newQuantity } : c)))
    setEditingConsumptionId(null)
    const { error } = await supabase.rpc('update_stock_consumption', { p_id: entryId, p_new_quantity: newQuantity })
    if (error) {
      setStockConsumption(previous)
      setError('Não foi possível editar esse lançamento.')
      return
    }
    if (festa) await loadUnitInventory(festa.unitId)
    await loadStockConsumption()
  }

  function openCancelModal() {
    setCancelFeePercent('20')
    setRefundValue(String(Math.round(totalPago * 0.8 * 100) / 100).replace('.', ','))
    setRefundPaid(true)
    setRefundDate(todayIso())
    setRefundDueDate(todayIso())
    setRefundDuplicates(null)
    setShowCancelModal(true)
  }

  // Aviso anti-duplicidade: devolução já lançada à mão como conta a pagar no mesmo mês.
  async function findRefundDuplicates(amount: number, refDate: string) {
    if (!festa) return []
    const month = refDate.slice(0, 7)
    const [y, m] = month.split('-').map(Number)
    const end = `${m === 12 ? y + 1 : y}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01`
    const { data } = await supabase
      .from('expenses')
      .select('id, description, supplier, amount, due_date, category, reservation_id')
      .eq('unit_id', festa.unitId)
      .gte('due_date', `${month}-01`)
      .lt('due_date', end)
    const nome = festa.cliente.toLowerCase()
    return (data ?? [])
      .filter((e) => !(e.category === 'Estorno' && e.reservation_id === festa.id))
      .filter((e) => Math.abs(Number(e.amount) - amount) < 0.01 || (nome.length > 2 && `${e.description ?? ''} ${e.supplier ?? ''}`.toLowerCase().includes(nome)))
      .map((e) => ({ description: e.description, amount: Number(e.amount), due_date: e.due_date }))
  }

  async function handleConfirmCancel(e: FormEvent, skipDuplicateCheck = false) {
    e.preventDefault()
    const feePercent = Math.min(100, Math.max(0, Number(cancelFeePercent) || 0))
    const refund = Math.max(0, Math.round((parseDecimal(refundValue) || 0) * 100) / 100)
    if (refund > 0 && !can('action:festa.estorno')) {
      setError('Seu perfil não tem permissão para registrar estorno. Peça para o Administrador, Financeiro ou Comercial cancelar esta festa.')
      return
    }
    if (refund > 0 && !skipDuplicateCheck) {
      const dups = await findRefundDuplicates(refund, refundPaid ? refundDate : refundDueDate)
      if (dups.length > 0) {
        setRefundDuplicates(dups)
        return
      }
    }

    const { error: rpcError } = await supabase.rpc('cancel_reservation', {
      p_id: id,
      p_reason: cancelReason.trim() || null,
      p_fee_percent: feePercent,
      p_refund: refund,
      p_refund_paid: refundPaid,
      p_payment_method: refundPaid ? refundMethod : null,
      p_paid_date: refundPaid ? refundDate : null,
      p_due_date: refundPaid ? null : refundDueDate,
    })
    if (rpcError) {
      setError(friendlyDbError(rpcError.message) || 'Não foi possível cancelar a festa.')
      return
    }

    setFesta((prev) => (prev ? { ...prev, status: 'cancelada', cancellationReason: cancelReason.trim() || null, cancellationFeePercent: feePercent, refundAmount: refund } : prev))
    setShowCancelModal(false)
    setRefundDuplicates(null)
    await loadRefundExpense()
  }

  function openRefundEdit() {
    const current = refundExpense?.amount ?? festa?.refundAmount ?? 0
    setRefundValue(String(current).replace('.', ','))
    setRefundPaid(refundExpense ? refundExpense.status === 'pago' : true)
    setRefundMethod((refundExpense?.paymentMethod as PaymentMethod) ?? 'pix')
    setRefundDate(refundExpense?.paidDate ?? todayIso())
    setRefundDueDate(refundExpense?.dueDate ?? todayIso())
    setShowRefundEdit(true)
  }

  async function handleSaveRefund(e: FormEvent) {
    e.preventDefault()
    const refund = Math.max(0, Math.round((parseDecimal(refundValue) || 0) * 100) / 100)
    setSavingRefund(true)
    const { error: rpcError } = await supabase.rpc('save_cancellation_refund', {
      p_id: id,
      p_refund: refund,
      p_refund_paid: refundPaid,
      p_payment_method: refundPaid ? refundMethod : null,
      p_paid_date: refundPaid ? refundDate : null,
      p_due_date: refundPaid ? null : refundDueDate,
    })
    setSavingRefund(false)
    if (rpcError) {
      setError(friendlyDbError(rpcError.message))
      return
    }
    setFesta((prev) => (prev ? { ...prev, refundAmount: refund } : prev))
    setShowRefundEdit(false)
    await loadRefundExpense()
  }

  async function toggleChecklistItem(itemId: string, currentlyDone: boolean) {
    setChecklist((prev) => prev.map((c) => (c.id === itemId ? { ...c, done: !currentlyDone } : c)))
    const { error } = await supabase.from('checklist_items').update({ done: !currentlyDone }).eq('id', itemId)
    if (error) {
      setChecklist((prev) => prev.map((c) => (c.id === itemId ? { ...c, done: currentlyDone } : c)))
      setError('Não foi possível salvar o checklist.')
    }
  }

  async function updateChecklistDueDate(itemId: string, newDueDate: string) {
    const previous = checklist
    setChecklist((prev) => prev.map((c) => (c.id === itemId ? { ...c, dueDate: newDueDate || null } : c)))
    const { error } = await supabase.from('checklist_items').update({ due_date: newDueDate || null }).eq('id', itemId)
    if (error) {
      setChecklist(previous)
      setError('Não foi possível salvar a data do checklist.')
    }
  }

  // Conta da troca de pacote. Com pacote antigo conhecido: valor atual −
  // preço do antigo + preço do novo (preserva ajustes feitos à mão). Sem
  // pacote vinculado (ex: valor digitado direto no cadastro): o valor passa a
  // ser o preço do pacote novo — antes ele era SOMADO ao valor que já existia,
  // dobrando o valor da festa.
  function computePackageSwap(newPackageId: string) {
    if (!festa) return null
    const newPackage = unitPackages.find((p) => p.id === newPackageId)
    if (!newPackage) return null
    const oldPackage = unitPackages.find((p) => p.id === festa.packageId) ?? null
    const newPrice = packagePriceForDate(newPackage, festa.eventDateIso)
    if (oldPackage) {
      const oldPrice = packagePriceForDate(oldPackage, festa.eventDateIso)
      const diff = newPrice - oldPrice
      return { newPackage, oldPackage, oldPrice, newPrice, diff, newTotalValue: Math.round((festa.valorTotal + diff) * 100) / 100 }
    }
    const diff = newPrice - festa.valorTotal
    return { newPackage, oldPackage: null, oldPrice: null, newPrice, diff, newTotalValue: newPrice }
  }

  async function handleSwapPackage() {
    if (!festa || !swapPackageId) return
    const swap = computePackageSwap(swapPackageId)
    if (!swap) return
    const { newPackage, oldPackage, diff, newTotalValue } = swap
    let newFinalValue = newTotalValue
    if (festa.discountType === 'percentual') newFinalValue = newTotalValue * (1 - (festa.discountValue ?? 0) / 100)
    else if (festa.discountType === 'valor_fixo') newFinalValue = newTotalValue - (festa.discountValue ?? 0)
    newFinalValue = Math.round(newFinalValue * 100) / 100
    const newGuestCount = newPackage.guest_limit ?? festa.convidados

    const { error } = await supabase
      .from('reservations')
      .update({ package_id: newPackage.id, total_value: newTotalValue, final_value: newFinalValue, guest_count: newGuestCount })
      .eq('id', id)

    if (error) {
      setError('Não foi possível trocar o pacote.')
      return
    }

    setFesta((prev) =>
      prev
        ? { ...prev, packageId: newPackage.id, packageName: newPackage.name, valorTotal: newTotalValue, finalValue: newFinalValue, convidados: newGuestCount }
        : prev,
    )
    setShowSwapPackage(false)
    setSwapPackageId('')

    const { data: logEntry } = await supabase
      .from('audit_log')
      .insert({
        user_id: session?.user?.id ?? null,
        user_name: currentUserName,
        action: 'alterou_pacote',
        entity: 'reservation',
        entity_id: id,
        details: {
          old_package_name: oldPackage?.name ?? 'Sem pacote definido',
          new_package_name: newPackage.name,
          diff: Math.round(diff * 100) / 100,
        },
      })
      .select('id, created_at')
      .single()

    if (logEntry) {
      setPackageHistory((prev) => [
        {
          id: logEntry.id,
          createdAt: new Date(logEntry.created_at).toLocaleString('pt-BR'),
          userName: currentUserName,
          oldPackageName: oldPackage?.name ?? 'Sem pacote definido',
          newPackageName: newPackage.name,
          diff: Math.round(diff * 100) / 100,
        },
        ...prev,
      ])
    }
  }

  async function handleAddExtraFesta(e: FormEvent) {
    e.preventDefault()
    const extra = extraCatalog.find((x) => x.id === novoExtraId)
    const qtd = Number(novoExtraQtd)
    if (!extra || !qtd) return
    const preco = novoExtraCortesia ? 0 : extra.price
    const { data, error } = await supabase
      .from('reservation_extra_items')
      .insert({ reservation_id: id, extra_item_id: extra.id, quantity: qtd, price_snapshot: preco })
      .select()
      .single()
    if (error) {
      setError('Não foi possível adicionar o item extra.')
      return
    }
    setFestaExtras((prev) => [...prev, { id: data.id, extraItemId: extra.id, name: extra.name, quantity: qtd, priceSnapshot: preco, tipo: null }])
    setNovoExtraQtd('1')
    setNovoExtraCortesia(false)
  }

  function handleRemoveExtraFesta(rowId: string) {
    const extra = festaExtras.find((e) => e.id === rowId)
    if (!extra) return
    setFestaExtras((prev) => prev.filter((e) => e.id !== rowId))
    scheduleDelete({
      label: `Item extra "${extra.name}" removido`,
      commit: async () => {
        await supabase.from('reservation_extra_items').delete().eq('id', rowId)
      },
      undo: async () => {
        await supabase.from('reservation_extra_items').insert({
          id: rowId,
          reservation_id: id,
          extra_item_id: extra.extraItemId,
          quantity: extra.quantity,
          price_snapshot: extra.priceSnapshot,
        })
        setFestaExtras((prev) => [...prev, extra])
      },
    })
  }

  async function handleExportEscala() {
    if (!festa) return
    const escalados = staff.filter((s) => s.status === 'escalado')
    const rows = escalados.length
      ? escalados.map((s) => `<tr><td>${escHtml(s.name)}</td><td>${escHtml(s.role)}</td></tr>`).join('')
      : '<tr><td colspan="2">Nenhum funcionário escalado ainda.</td></tr>'
    const styles = `
      .pdf-body { font-family: Arial, Helvetica, sans-serif; color: #241B33; padding: 32px; }
      h1 { color: #6D28D9; font-size: 18px; margin-bottom: 4px; }
      p.subtitle { color: #6E6880; margin-top: 0; }
      table { width: 100%; border-collapse: collapse; margin-top: 16px; }
      th, td { text-align: left; padding: 8px 6px; border-bottom: 1px solid #E2DBEE; font-size: 14px; }
    `
    const bodyHtml = `
      <h1>${escHtml(festa.unidadeNome)} — ${escHtml(festa.tipoEvento)} de ${escHtml(festa.cliente)}</h1>
      <p class="subtitle">${escHtml(festa.data)} · ${escHtml(festa.horario)}</p>
      <table>
        <thead><tr><th>Nome</th><th>Função</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
    `
    await downloadPdf(bodyHtml, styles, `escala-${festa.cliente.replace(/\s+/g, '-').toLowerCase()}.pdf`)
  }

  async function loadCadastradaPor() {
    const { data } = await supabase
      .from('reservations')
      .select('registered_by, quem:user_profiles!reservations_registered_by_fkey(name)')
      .eq('id', id)
      .maybeSingle()
    setCadastradaPor({ id: (data as any)?.registered_by ?? null, name: (data as any)?.quem?.name ?? null })
  }

  function openEditDados() {
    if (!festa) return
    setEditCadastradaPor(cadastradaPor.id ?? '')
    if (usuariosAtivos.length === 0) {
      supabase
        .from('user_profiles')
        .select('id, name')
        .eq('active', true)
        .order('name')
        .then(({ data }) => setUsuariosAtivos((data ?? []) as { id: string; name: string }[]))
    }
    setEditData(festa.eventDateIso)
    setEditInicio(festa.startTimeRaw)
    setEditFim(festa.endTimeRaw)
    const isCustomType = !EVENT_TYPES.includes(festa.tipoEvento)
    setEditTipoEvento(isCustomType ? 'Outro' : festa.tipoEvento)
    setEditTipoEventoOutro(isCustomType ? festa.tipoEvento : '')
    setEditConvidados(String(festa.convidados))
    setEditValorTotal(String(festa.valorTotal))
    setEditDescontoTipo(festa.discountType ?? '')
    setEditDescontoValor(festa.discountValue != null ? String(festa.discountValue) : '')
    setEditCortesia(festa.courtesyGuests != null ? String(festa.courtesyGuests) : '')
    setEditChildName(festa.childName ?? '')
    setEditChildAge(festa.childAge != null ? String(festa.childAge) : '')
    setEditKids(birthdayKids.map((k) => ({ id: k.id, name: k.name, age: k.age != null ? String(k.age) : '' })))
    setEditUnitId(festa.unitId)
    setEditPkgModo('manter')
    setEditPkgId('')
    setPacotesDestino(null)
    setPacoteAtualGeral(null)
    if (festa.packageId) {
      supabase.from('packages').select('unit_id').eq('id', festa.packageId).maybeSingle()
        .then(({ data }) => setPacoteAtualGeral(data ? data.unit_id == null : null))
    }
    setShowEditDados(true)
  }

  // Unidades que a festa pode ir (todas as da casa) e os nomes.
  const nomeUnidadeDb = (unitId: string) => {
    const slug = Object.keys(unitDbIds).find((s) => unitDbIds[s].unitId === unitId)
    return units.find((u) => u.id === slug)?.name ?? ''
  }
  const unidadesDb = Object.entries(unitDbIds).map(([slug, d]) => ({ id: d.unitId, nome: units.find((u) => u.id === slug)?.name ?? slug }))
  const trocandoUnidade = !!festa && !!editUnitId && editUnitId !== festa.unitId

  async function escolherUnidadeEdit(unitId: string) {
    if (!festa) return
    setEditUnitId(unitId)
    setEditPkgId('')
    setPacotesDestino(null)
    // volta para a unidade de antes: desfaz a troca de pacote
    if (unitId === festa.unitId) {
      setEditPkgModo('manter')
      setEditValorTotal(String(festa.valorTotal))
      setEditConvidados(String(festa.convidados))
      return
    }
    // pacote atual só da unidade antiga: precisa escolher um da nova
    setEditPkgModo(pacoteAtualGeral === true ? 'manter' : 'trocar')
    if (pacoteAtualGeral !== true) { setEditValorTotal(String(festa.valorTotal)); setEditConvidados(String(festa.convidados)) }
    const { data } = await supabase.from('packages')
      .select('id, name, base_price, weekday_price, weekend_price, guest_limit, valid_from, valid_until, active, unit_id')
      .or(`unit_id.is.null,unit_id.eq.${unitId}`).order('name')
    setPacotesDestino((data ?? []).filter((p) => p.active && packageValidOn(p, editData || festa.eventDateIso)).map((p) => ({
      id: p.id, name: p.name, base_price: Number(p.base_price),
      weekday_price: p.weekday_price != null ? Number(p.weekday_price) : null,
      weekend_price: p.weekend_price != null ? Number(p.weekend_price) : null,
      guest_limit: p.guest_limit, unit_id: p.unit_id,
    })).sort(comparePackageNames))
  }

  // Escolheu o pacote da nova unidade: o valor total e os convidados já se ajustam (dá para mexer depois).
  function escolherPacoteDestino(pkgId: string) {
    if (!festa) return
    setEditPkgId(pkgId)
    const novo = pacotesDestino?.find((p) => p.id === pkgId)
    if (!novo) return
    const data = editData || festa.eventDateIso
    const antigo = unitPackages.find((p) => p.id === festa.packageId) ?? null
    const novoPreco = packagePriceForDate(novo, data)
    const total = antigo ? festa.valorTotal - packagePriceForDate(antigo, data) + novoPreco : novoPreco
    setEditValorTotal(String(Math.round(total * 100) / 100))
    if (novo.guest_limit != null) setEditConvidados(String(novo.guest_limit))
  }

  async function handleSaveEditDados(e: FormEvent) {
    e.preventDefault()
    if (!festa) return

    const destino = editUnitId || festa.unitId
    const mudouUnidade = destino !== festa.unitId
    if (mudouUnidade && editPkgModo === 'trocar' && !editPkgId) {
      setError('Escolha o pacote da nova unidade (ou mantenha o pacote atual, se ele valer para as duas).')
      return
    }
    if (mudouUnidade && editPkgModo === 'manter' && festa.packageId && pacoteAtualGeral !== true) {
      setError(`O pacote atual é só de ${festa.unidadeNome}. Escolha um pacote da nova unidade.`)
      return
    }
    let espacoDestino: string | null = null
    if (mudouUnidade) {
      espacoDestino = Object.values(unitDbIds).find((d) => d.unitId === destino)?.spaceId ?? null
      if (!espacoDestino) {
        const { data: esp } = await supabase.from('spaces').select('id').eq('unit_id', destino).limit(1).maybeSingle()
        espacoDestino = esp?.id ?? null
      }
      if (!espacoDestino) { setError('A unidade escolhida não tem espaço cadastrado. Cadastre em Configurações → Unidades.'); return }
    }

    if (editData !== festa.eventDateIso || mudouUnidade) {
      const { data: conflitos } = await supabase
        .from('reservations')
        .select('id')
        .eq('unit_id', destino)
        .eq('event_date', editData)
        .neq('status', 'cancelada')
        .neq('id', festa.id)
        .limit(1)
      if ((conflitos ?? []).length > 0) {
        setError('Já existe uma festa não cancelada nesta data, nesta unidade. Só é possível ter duas festas no mesmo dia se uma delas estiver cancelada.')
        return
      }
    }

    const totalValue = Number(editValorTotal) || 0
    const descontoValor = Number(editDescontoValor) || 0
    let finalValue = totalValue
    if (editDescontoTipo === 'percentual') finalValue = totalValue * (1 - descontoValor / 100)
    else if (editDescontoTipo === 'valor_fixo') finalValue = totalValue - descontoValor
    const eventType = editTipoEvento === 'Outro' ? editTipoEventoOutro.trim() || 'Outro' : editTipoEvento

    setSavingEditDados(true)
    const { error } = await supabase
      .from('reservations')
      .update({
        event_date: editData,
        start_time: editInicio,
        end_time: editFim,
        event_type: eventType,
        guest_count: Number(editConvidados) || 0,
        total_value: totalValue,
        discount_type: editDescontoTipo || null,
        discount_value: editDescontoTipo ? descontoValor : null,
        final_value: Math.round(finalValue * 100) / 100,
        courtesy_guests: editCortesia ? Number(editCortesia) : null,
        child_name: editChildName.trim() || null,
        child_age: editChildAge.trim() === '' ? null : Math.max(0, Math.round(Number(editChildAge))),
        registered_by: editCadastradaPor || null,
        ...(mudouUnidade ? { unit_id: destino, space_id: espacoDestino } : {}),
        ...(mudouUnidade && editPkgModo === 'trocar' && editPkgId ? { package_id: editPkgId } : {}),
      })
      .eq('id', festa.id)
    if (!error) loadCadastradaPor()
    if (!error && mudouUnidade) {
      // nome da unidade que aparece no link da lista de convidados
      await supabase.from('guest_list_pages').update({ unit_name: nomeUnidadeDb(destino) || null }).eq('reservation_id', festa.id)
      if (editPkgModo === 'trocar' && editPkgId) {
        const novo = pacotesDestino?.find((p) => p.id === editPkgId)
        await supabase.from('audit_log').insert({
          user_id: session?.user?.id ?? null, user_name: currentUserName, action: 'alterou_pacote', entity: 'reservation', entity_id: festa.id,
          details: { old_package_name: festa.packageName ?? 'Sem pacote definido', new_package_name: novo?.name ?? '', diff: Math.round(((Number(editValorTotal) || 0) - festa.valorTotal) * 100) / 100, motivo: `troca de unidade: ${festa.unidadeNome} → ${nomeUnidadeDb(destino)}` },
        })
        loadPackageHistory()
      }
    }

    // Aniversariantes adicionais (irmãos na mesma festa): só grava os que mudaram.
    let kidsError = false
    for (const k of editKids) {
      const original = birthdayKids.find((b) => b.id === k.id)
      const age = k.age.trim() === '' ? null : Math.max(0, Math.round(Number(k.age)))
      if (!original || !k.name.trim() || (original.name === k.name.trim() && original.age === age)) continue
      const { error: kidErr } = await supabase.from('reservation_birthday_kids').update({ name: k.name.trim(), age }).eq('id', k.id)
      if (kidErr) kidsError = true
    }
    setSavingEditDados(false)

    if (error || kidsError) {
      setError('Não foi possível salvar as alterações.')
      return
    }
    await loadBirthdayKids()

    setShowEditDados(false)
    await loadFesta()
  }

  function handleDeleteFesta() {
    setShowDeleteModal(false)
    const festaId = id
    const clienteNome = festa?.cliente ?? ''
    scheduleDelete({
      label: `Festa de "${clienteNome}" removida`,
      irreversible: true,
      commit: async () => {
        await supabase.from('reservations').delete().eq('id', festaId)
      },
      undo: () => navigate(`/reservas/${festaId}`),
    })
    navigate('/reservas')
  }

  async function handleAddConsumo(e: FormEvent) {
    e.preventDefault()
    const qtd = Number(consumoQtd)
    const preco = Number(consumoPreco)
    if (!consumoItem.trim() || !qtd || !preco) return
    const { data } = await supabase
      .from('reservation_consumption')
      .insert({ reservation_id: id, item: consumoItem.trim(), quantity: qtd, unit_price: preco })
      .select()
      .single()
    if (data) setConsumption((prev) => [...prev, { id: data.id, item: data.item, quantity: Number(data.quantity), unitPrice: Number(data.unit_price) }])
    setConsumoQtd('1')
  }

  function handleRemoveConsumo(itemId: string) {
    const consumo = consumption.find((c) => c.id === itemId)
    if (!consumo) return
    setConsumption((prev) => prev.filter((c) => c.id !== itemId))
    scheduleDelete({
      label: `"${consumo.item}" removido do consumo`,
      commit: async () => {
        await supabase.from('reservation_consumption').delete().eq('id', itemId)
      },
      undo: async () => {
        await supabase.from('reservation_consumption').insert({ id: itemId, reservation_id: id, item: consumo.item, quantity: consumo.quantity, unit_price: consumo.unitPrice })
        setConsumption((prev) => [...prev, consumo])
      },
    })
  }

  // Antes de lançar, confere se já não existe uma despesa geral parecida
  // (mesmo valor, ou descrição/fornecedor parecido) lançada em Financeiro no
  // mês da festa — pra evitar contar a mesma compra duas vezes no resultado.
  // Se achar algo parecido, só avisa na primeira tentativa; clicando
  // "Lançar" de novo, lança mesmo assim.
  async function checkCustoDuplicado(): Promise<typeof custoAviso> {
    if (!festa) return null
    const valor = Number(custoValor)
    const descLower = custoDesc.trim().toLowerCase()
    const { startIso, endIso } = monthBounds(festa.eventDateIso.slice(0, 7))
    const { data } = await supabase
      .from('expenses')
      .select('id, description, supplier, category, amount')
      .eq('unit_id', festa.unitId)
      // Conta já marcada como "paga custos das festas" não conta em dobro.
      .eq('covers_festa_costs', false)
      .gte('due_date', startIso)
      .lt('due_date', endIso)

    const matches = (data ?? []).filter((e) => {
      const amountMatch = Math.abs(Number(e.amount) - valor) < 0.01
      const textFields = [e.description, e.supplier, e.category].filter(Boolean).map((t) => String(t).toLowerCase())
      const textMatch = descLower.length > 2 && textFields.some((t) => t.includes(descLower) || descLower.includes(t))
      return amountMatch || textMatch
    })

    return matches.length > 0 ? matches.map((m) => ({ id: m.id, description: m.description, supplier: m.supplier, category: m.category, amount: Number(m.amount) })) : null
  }

  async function handleAddCusto(e: FormEvent) {
    e.preventDefault()
    const valor = Number(custoValor)
    if (!custoDesc.trim() || !valor) return

    if (!custoAviso) {
      const aviso = await checkCustoDuplicado()
      if (aviso) {
        setCustoAviso(aviso)
        return
      }
    }

    const descricaoFinal = custoObs.trim() ? `${custoDesc.trim()} — ${custoObs.trim()}` : custoDesc.trim()
    const { data } = await supabase
      .from('reservation_costs')
      .insert({ reservation_id: id, description: descricaoFinal, amount: valor })
      .select()
      .single()
    if (data) setCosts((prev) => [...prev, { id: data.id, description: data.description, amount: Number(data.amount) }])
    setCustoDesc('')
    setCustoValor('')
    setCustoObs('')
    setCustoAviso(null)
  }

  function handleRemoveCusto(itemId: string) {
    const cost = costs.find((c) => c.id === itemId)
    if (!cost) return
    const linkedAssignment = staff.find((s) => s.paymentCostId === itemId)
    setCosts((prev) => prev.filter((c) => c.id !== itemId))
    // se era o pagamento de alguém da equipe, ele volta a aparecer como "sem
    // pagamento lançado" (no banco o vínculo some sozinho ao apagar o custo)
    if (linkedAssignment) setStaff((prev) => prev.map((s) => (s.id === linkedAssignment.id ? { ...s, paymentCostId: null } : s)))
    scheduleDelete({
      label: `Custo "${cost.description}" removido`,
      commit: async () => {
        await supabase.from('reservation_costs').delete().eq('id', itemId)
      },
      undo: async () => {
        await supabase.from('reservation_costs').insert({ id: itemId, reservation_id: id, description: cost.description, amount: cost.amount })
        setCosts((prev) => [...prev, cost])
        if (linkedAssignment) {
          await supabase.from('staff_assignments').update({ payment_cost_id: itemId }).eq('id', linkedAssignment.id)
          setStaff((prev) => prev.map((s) => (s.id === linkedAssignment.id ? { ...s, paymentCostId: itemId } : s)))
        }
      },
    })
  }

  async function updateTema(newTema: string) {
    const previous = festa?.theme ?? null
    const value = newTema.trim() || null
    setFesta((prev) => (prev ? { ...prev, theme: value } : prev))
    const { error } = await supabase.from('reservations').update({ theme: value }).eq('id', id)
    if (error) {
      setFesta((prev) => (prev ? { ...prev, theme: previous } : prev))
      setError('Não foi possível salvar o tema.')
    }
  }

  async function updateHotDishFlavors(newValue: string) {
    const previous = festa?.hotDishFlavors ?? null
    const value = newValue.trim() || null
    setFesta((prev) => (prev ? { ...prev, hotDishFlavors: value } : prev))
    const { error } = await supabase.from('reservations').update({ hot_dish_flavors: value }).eq('id', id)
    if (error) {
      setFesta((prev) => (prev ? { ...prev, hotDishFlavors: previous } : prev))
      setError('Não foi possível salvar os sabores do prato quente.')
    }
  }

  async function updateCakeFlavor(newValue: string) {
    const previous = festa?.cakeFlavor ?? null
    const value = newValue.trim() || null
    setFesta((prev) => (prev ? { ...prev, cakeFlavor: value } : prev))
    const { error } = await supabase.from('reservations').update({ cake_flavor: value }).eq('id', id)
    if (error) {
      setFesta((prev) => (prev ? { ...prev, cakeFlavor: previous } : prev))
      setError('Não foi possível salvar o sabor do bolo.')
    }
  }

  const activeStaff = staff.filter((s) => s.status === 'escalado')
  const substitutedStaff = staff.filter((s) => s.status === 'substituido')
  const assignedMemberIds = new Set(activeStaff.map((s) => s.staffMemberId).filter(Boolean) as string[])
  const availableMembers = staffMembers.filter((m) => !assignedMemberIds.has(m.id))

  async function salvarValorHora(member: StaffMember, texto: string) {
    const v = texto.trim() === '' ? null : parseDecimal(texto)
    if (v !== null && (Number.isNaN(v) || v < 0)) return
    if (v === member.hourlyRate) return
    const anterior = member.hourlyRate
    setStaffMembers((prev) => prev.map((m) => (m.id === member.id ? { ...m, hourlyRate: v } : m)))
    const { error: err } = await supabase.from('staff_members').update({ hourly_rate: v }).eq('id', member.id)
    if (err) {
      setStaffMembers((prev) => prev.map((m) => (m.id === member.id ? { ...m, hourlyRate: anterior } : m)))
      setError(/hourly_rate/.test(err.message) ? 'Falta rodar a migração 091 no banco para salvar o valor por hora.' : 'Não foi possível salvar o valor por hora.')
    }
  }

  function toggleRosterMember(member: StaffMember) {
    setRosterSelection((prev) => {
      if (member.id in prev) {
        const { [member.id]: _, ...rest } = prev
        return rest
      }
      return { ...prev, [member.id]: member.defaultRole ?? '' }
    })
  }

  async function handleEscalarEquipe() {
    const rows = Object.entries(rosterSelection).flatMap(([memberId, role]) => {
      const member = staffMembers.find((m) => m.id === memberId)
      return member ? [{ reservation_id: id, staff_member_id: member.id, staff_name: member.name, role: role.trim() || 'Equipe' }] : []
    })
    if (rows.length === 0) return
    setEscalando(true)
    const { data, error } = await supabase.from('staff_assignments').insert(rows).select()
    setEscalando(false)
    if (error) {
      setError('Não foi possível escalar a equipe.')
      return
    }
    setStaff((prev) => [...prev, ...(data ?? []).map(mapStaffRow)])
    setRosterSelection({})
  }

  async function handleCreateMember(e: FormEvent) {
    e.preventDefault()
    if (!newMemberName.trim()) return
    const { data, error } = await supabase
      .from('staff_members')
      .insert({ name: newMemberName.trim(), phone: newMemberPhone.trim() || null, default_role: newMemberRole.trim() || null, ...(parseDecimal(newMemberRate) > 0 ? { hourly_rate: parseDecimal(newMemberRate) } : {}) })
      .select()
      .single()
    if (error || !data) {
      setError('Não foi possível cadastrar o funcionário.')
      return
    }
    const member: StaffMember = { id: data.id, name: data.name, phone: data.phone, defaultRole: data.default_role, hourlyRate: data.hourly_rate != null ? Number(data.hourly_rate) : null }
    setStaffMembers((prev) => [...prev, member].sort((a, b) => a.name.localeCompare(b.name)))
    // já deixa marcado pra escalar nesta festa
    setRosterSelection((prev) => ({ ...prev, [member.id]: member.defaultRole ?? '' }))
    setShowNewMember(false)
    setNewMemberName('')
    setNewMemberPhone('')
    setNewMemberRole('')
    setNewMemberRate('')
  }

  function toggleAssignmentSelected(assignmentId: string) {
    setSelectedAssignments((prev) => (prev.includes(assignmentId) ? prev.filter((x) => x !== assignmentId) : [...prev, assignmentId]))
  }

  // Marca presença e já pergunta se quer lançar o pagamento nos custos da
  // festa (só pra quem ainda não teve pagamento lançado).
  async function handleMarkAttended(assignmentIds: string[]) {
    if (assignmentIds.length === 0) return
    const previous = staff
    const now = new Date().toISOString()
    setStaff((prev) => prev.map((s) => (assignmentIds.includes(s.id) ? { ...s, attended: true } : s)))
    const { error } = await supabase.from('staff_assignments').update({ attended: true, attended_at: now }).in('id', assignmentIds)
    if (error) {
      setStaff(previous)
      setError('Não foi possível marcar a presença.')
      return
    }
    setSelectedAssignments([])
    openPayModal(assignmentIds)
  }

  function openPayModal(assignmentIds: string[]) {
    const rows = staff
      .filter((s) => assignmentIds.includes(s.id) && !s.paymentCostId)
      .map((s) => {
        const membro = staffMembers.find((m) => m.id === s.staffMemberId)
        const horas = horasDaFesta(festa?.startTimeRaw, festa?.endTimeRaw)
        if (membro?.hourlyRate && horas) {
          const valor = Math.round(membro.hourlyRate * horas * 100) / 100
          return { assignmentId: s.id, name: s.name, role: s.role, amount: String(valor).replace('.', ','), include: true, conta: `${currency(membro.hourlyRate)}/h × ${horasTexto(horas)}` }
        }
        return { assignmentId: s.id, name: s.name, role: s.role, amount: String(DEFAULT_STAFF_PAYMENT), include: true, conta: 'sem valor por hora cadastrado: valor padrão' }
      })
    if (rows.length > 0) setPayRows(rows)
  }

  // Desfaz o "Compareceu" (apertou errado). Se o pagamento já tinha sido
  // lançado, pede confirmação e tira o pagamento dos custos junto.
  async function handleUndoAttended(row: StaffRow) {
    if (row.paymentCostId) {
      setUndoAttendance(row)
      return
    }
    setStaff((prev) => prev.map((s) => (s.id === row.id ? { ...s, attended: false } : s)))
    await supabase.from('staff_assignments').update({ attended: false, attended_at: null }).eq('id', row.id)
  }

  async function handleConfirmUndoAttended() {
    if (!undoAttendance?.paymentCostId) return
    const row = undoAttendance
    const costId = row.paymentCostId!
    setUndoAttendance(null)
    const { error } = await supabase.from('reservation_costs').delete().eq('id', costId)
    if (error) {
      setError('Não foi possível remover o pagamento lançado.')
      return
    }
    await supabase.from('staff_assignments').update({ attended: false, attended_at: null, payment_cost_id: null }).eq('id', row.id)
    setCosts((prev) => prev.filter((c) => c.id !== costId))
    setStaff((prev) => prev.map((s) => (s.id === row.id ? { ...s, attended: false, paymentCostId: null } : s)))
  }

  async function handleSaveRole(assignmentId: string) {
    const role = editingRoleValue.trim() || 'Equipe'
    const previous = staff
    setStaff((prev) => prev.map((s) => (s.id === assignmentId ? { ...s, role } : s)))
    setEditingRoleId(null)
    const { error } = await supabase.from('staff_assignments').update({ role }).eq('id', assignmentId)
    if (error) {
      setStaff(previous)
      setError('Não foi possível alterar a função.')
    }
  }

  async function handleConfirmPay() {
    if (!payRows) return
    const toLaunch = payRows.filter((r) => r.include && parseDecimal(r.amount) > 0)
    if (toLaunch.length === 0) {
      setPayRows(null)
      return
    }
    setSavingPay(true)
    const results = await Promise.all(
      toLaunch.map(async (r) => {
        const { data, error } = await supabase
          .from('reservation_costs')
          .insert({ reservation_id: id, description: `Equipe — ${r.name} (${r.role})`, amount: parseDecimal(r.amount) })
          .select()
          .single()
        if (error || !data) return null
        await supabase.from('staff_assignments').update({ payment_cost_id: data.id }).eq('id', r.assignmentId)
        return { assignmentId: r.assignmentId, cost: { id: data.id, description: data.description, amount: Number(data.amount) } }
      }),
    )
    setSavingPay(false)
    const ok = results.filter(Boolean) as { assignmentId: string; cost: CostItem }[]
    setCosts((prev) => [...prev, ...ok.map((o) => o.cost)])
    setStaff((prev) => prev.map((s) => {
      const launched = ok.find((o) => o.assignmentId === s.id)
      return launched ? { ...s, paymentCostId: launched.cost.id } : s
    }))
    if (ok.length < toLaunch.length) setError('Alguns pagamentos não foram lançados — confira os custos da festa.')
    setPayRows(null)
  }

  function openSubstitute(row: StaffRow) {
    setSubstituting(row)
    setSubMemberId('')
    setSubNewName('')
    setSubRole(row.role)
    setSubReason('')
  }

  async function handleConfirmSubstitute(e: FormEvent) {
    e.preventDefault()
    if (!substituting || !subReason.trim()) return
    let memberId: string | null = null
    let newName = ''
    if (subMemberId === '__novo__') {
      if (!subNewName.trim()) return
      const { data, error } = await supabase
        .from('staff_members')
        .insert({ name: subNewName.trim(), default_role: subRole.trim() || null })
        .select()
        .single()
      if (error || !data) {
        setError('Não foi possível cadastrar o substituto.')
        return
      }
      memberId = data.id
      newName = data.name
      setStaffMembers((prev) => [...prev, { id: data.id, name: data.name, phone: data.phone, defaultRole: data.default_role, hourlyRate: null }].sort((a, b) => a.name.localeCompare(b.name)))
    } else {
      const member = staffMembers.find((m) => m.id === subMemberId)
      if (!member) return
      memberId = member.id
      newName = member.name
    }

    const { error: updError } = await supabase
      .from('staff_assignments')
      .update({ status: 'substituido', substituted_by_name: newName, substitution_reason: subReason.trim() })
      .eq('id', substituting.id)
    if (updError) {
      setError('Não foi possível registrar a substituição.')
      return
    }
    const { data: inserted } = await supabase
      .from('staff_assignments')
      .insert({
        reservation_id: id,
        staff_member_id: memberId,
        staff_name: newName,
        role: subRole.trim() || substituting.role,
        replaces_assignment_id: substituting.id,
      })
      .select()
      .single()
    const original = substituting
    setStaff((prev) => [
      ...prev.map((s) =>
        s.id === original.id ? { ...s, status: 'substituido' as const, substitutedByName: newName, substitutionReason: subReason.trim() } : s,
      ),
      ...(inserted ? [mapStaffRow(inserted)] : []),
    ])
    setSubstituting(null)
  }

  function handleRemoveStaff(staffId: string) {
    const member = staff.find((s) => s.id === staffId)
    if (!member) return
    setStaff((prev) => prev.filter((s) => s.id !== staffId))
    scheduleDelete({
      label: `"${member.name}" removido da equipe`,
      commit: async () => {
        await supabase.from('staff_assignments').delete().eq('id', staffId)
      },
      undo: async () => {
        await supabase.from('staff_assignments').insert({
          id: staffId,
          reservation_id: id,
          staff_name: member.name,
          role: member.role,
          staff_member_id: member.staffMemberId,
          attended: member.attended,
          payment_cost_id: member.paymentCostId,
          status: member.status,
          substituted_by_name: member.substitutedByName,
          substitution_reason: member.substitutionReason,
        })
        setStaff((prev) => [...prev, member])
      },
    })
  }

  async function handleAddPayment(e: FormEvent) {
    e.preventDefault()
    const valor = Number(payValor)
    if (!valor) return
    const metodo = payMetodo === 'outro' ? payMetodoOutro.trim() || 'Outro' : payMetodo
    const { data, error } = await supabase
      .from('payments')
      .insert({ reservation_id: id, amount: valor, payment_date: payData, payment_method: metodo, notes: payNotes.trim() || null })
      .select()
      .single()
    if (error) {
      setError('Não foi possível registrar o pagamento.')
      return
    }
    if (data) {
      setPayments((prev) => [
        ...prev,
        { id: data.id, valor: Number(data.amount), data: format(parseISO(data.payment_date), 'dd/MM/yyyy'), paymentMethod: data.payment_method, notes: data.notes },
      ])
    }
    setPayValor('')
    setPayMetodoOutro('')
    setPayNotes('')
  }

  function handleRemovePayment(paymentId: string) {
    const payment = payments.find((p) => p.id === paymentId)
    if (!payment) return
    setPayments((prev) => prev.filter((p) => p.id !== paymentId))
    scheduleDelete({
      label: `Pagamento de ${payment.valor.toLocaleString('pt-BR', { style: 'currency', currency: 'BRL' })} removido`,
      commit: async () => {
        await supabase.from('payments').delete().eq('id', paymentId)
      },
      undo: async () => {
        const [d, m, y] = payment.data.split('/')
        await supabase.from('payments').insert({
          id: paymentId,
          reservation_id: id,
          amount: payment.valor,
          payment_date: `${y}-${m}-${d}`,
          payment_method: payment.paymentMethod,
          notes: payment.notes,
        })
        setPayments((prev) => [...prev, payment])
      },
    })
  }

  async function saveNfe(newStatus: InvoiceStatus, newNumber: string) {
    if (contractId) {
      await supabase.from('contracts').update({ nfe_status: newStatus, nfe_number: newNumber || null }).eq('id', contractId)
    } else {
      const { data } = await supabase
        .from('contracts')
        .insert({ reservation_id: id, nfe_status: newStatus, nfe_number: newNumber || null })
        .select('id')
        .single()
      if (data) setContractId(data.id)
    }
  }

  return (
    <div className="space-y-6">
      <button onClick={() => navigate('/reservas')} className="flex items-center gap-1.5 text-sm text-muted hover:text-ink">
        <ArrowLeft className="w-4 h-4" /> Voltar para o mapa de reservas
      </button>

      {error && <div className="bg-danger-light text-danger text-sm rounded-lg px-4 py-2.5">{error}</div>}

      <div className="flex items-start justify-between flex-wrap gap-3">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <h1 className="text-2xl font-semibold">{festa.tipoEvento} — {festa.cliente}</h1>
            <button
              onClick={openClientData}
              className="flex items-center gap-1 text-xs font-medium text-purple border border-purple/30 rounded-full px-2.5 py-1 hover:bg-purple-light"
            >
              <Contact className="w-3.5 h-3.5" /> Dados
            </button>
            <button
              onClick={() => setShowNotes(true)}
              className="flex items-center gap-1 text-xs font-medium text-purple border border-purple/30 rounded-full px-2.5 py-1 hover:bg-purple-light"
            >
              <StickyNote className="w-3.5 h-3.5" /> Observações
              {notes.length > 0 && (
                <span className="ml-0.5 min-w-[18px] h-[18px] rounded-full bg-purple text-white text-[10px] leading-[18px] text-center px-1">
                  {notes.length}
                </span>
              )}
            </button>
          </div>
          <p className="text-sm text-muted mt-1">
            {festa.data} · {festa.horario} · {festa.unidadeNome} · {festa.convidados} convidados{convidadosCobrados ? ` + ${convidadosCobrados} a mais` : ''}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Badge tone={statusTone[festa.status]}>{statusLabel[festa.status]}</Badge>
          <Can permission="action:festa.editar_dados">
            <button onClick={openEditDados} className="text-muted hover:text-purple" aria-label="Editar dados da festa" title="Editar dados da festa">
              <Pencil className="w-4 h-4" />
            </button>
          </Can>
          {festa.status !== 'cancelada' && (
            <Button variant="secondary" className="text-xs px-3 py-1.5" onClick={openCancelModal}>
              <Ban className="w-3.5 h-3.5" /> Cancelar festa
            </Button>
          )}
          <Can permission="action:festa.excluir_festa">
            <Button variant="secondary" className="text-xs px-3 py-1.5 !text-danger" onClick={() => setShowDeleteModal(true)}>
              <Trash2 className="w-3.5 h-3.5" /> Excluir festa
            </Button>
          </Can>
        </div>
      </div>

      {festa.status === 'cancelada' && (
        <Card className="border-danger">
          <p className="text-sm font-medium text-danger">Festa cancelada</p>
          <p className="text-xs text-muted mt-1">
            Motivo: {festa.cancellationReason ?? 'não informado'} · Multa retida: {festa.cancellationFeePercent}% · Valor devolvido ao cliente: {brl(festa.refundAmount ?? 0)}
          </p>
          <div className="flex flex-wrap items-center gap-3 mt-2 text-xs">
            {refundExpense ? (
              <span className={refundExpense.status === 'pago' ? 'text-teal' : 'text-amber'}>
                Estorno no Financeiro: {brl(refundExpense.amount)} ·{' '}
                {refundExpense.status === 'pago'
                  ? `devolvido em ${(refundExpense.paidDate ?? '').split('-').reverse().join('/')}`
                  : `a devolver até ${refundExpense.dueDate.split('-').reverse().join('/')}`}
              </span>
            ) : (
              (festa.refundAmount ?? 0) > 0 && <span className="text-amber">O valor devolvido ainda não está lançado como estorno no Financeiro.</span>
            )}
            <Can permission="action:festa.estorno">
              <button onClick={openRefundEdit} className="text-purple font-medium">{refundExpense ? 'Editar estorno' : 'Lançar estorno'}</button>
            </Can>
          </div>
        </Card>
      )}

      <Card className={pendencias > 0 ? 'border-amber' : 'border-teal'}>
        <button
          type="button"
          onClick={() => pendencias > 0 && setShowPendencias((v) => !v)}
          className={`w-full flex items-center gap-2 text-sm flex-wrap text-left ${pendencias > 0 ? 'cursor-pointer' : 'cursor-default'}`}
          aria-expanded={showPendencias}
        >
          {pendencias > 0 ? <AlertTriangle className="w-4 h-4 text-amber" /> : <CheckCircle2 className="w-4 h-4 text-teal" />}
          <span className="font-medium">
            {pendencias === 0 ? 'Tudo em dia com esta festa' : `${pendencias} pendência${pendencias > 1 ? 's' : ''} nesta festa`}
          </span>
          {pendenciaItens.map((p) => (
            <Badge key={p.key} tone={p.tone}>{p.titulo}</Badge>
          ))}
          {pendencias > 0 && (
            <span className="ml-auto text-xs text-purple font-medium flex items-center gap-1">
              {showPendencias ? 'Esconder' : 'Ver quais são'}
              <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showPendencias ? 'rotate-180' : ''}`} />
            </span>
          )}
        </button>
        {showPendencias && pendencias > 0 && (
          <div className="mt-3 pt-3 border-t border-line space-y-3">
            {pendenciaItens.map((p) => (
              <div key={p.key}>
                <div className="flex items-center justify-between gap-2 flex-wrap">
                  <p className={`text-sm font-semibold ${p.tone === 'danger' ? 'text-danger' : 'text-amber'}`}>{p.titulo}</p>
                  <button onClick={() => setTab(p.aba)} className="text-xs text-purple font-medium">{p.acao} →</button>
                </div>
                <ul className="mt-1 space-y-0.5">
                  {p.detalhes.map((d, i) => (
                    <li key={i} className="text-xs text-muted">• {d}</li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
        )}
      </Card>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
        <Card>
          <p className="text-xs text-muted">Valor total (contrato + consumo)</p>
          <p className="text-xl font-display font-semibold mt-1">{currency(totalContrato)}</p>
        </Card>
        <Card>
          <p className="text-xs text-muted">Pago</p>
          <p className="text-xl font-display font-semibold mt-1 text-teal">{currency(totalPago)}</p>
        </Card>
        <Card>
          <p className="text-xs text-muted">Saldo devedor</p>
          <p className="text-xl font-display font-semibold mt-1 text-danger">{currency(saldoDevedor)}</p>
        </Card>
        <Card>
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs text-muted">Aniversariante{birthdayKids.length > 0 ? 's' : ''}</p>
            <Can permission="action:festa.editar_dados">
              <button onClick={openEditDados} className="text-muted hover:text-purple" aria-label="Editar aniversariante" title="Editar nome e idade">
                <Pencil className="w-3 h-3" />
              </button>
            </Can>
          </div>
          <p className="text-lg font-display font-semibold mt-1">{festa.childName ? `${festa.childName}${festa.childAge != null ? ` (${festa.childAge})` : ''}` : '—'}</p>
          {birthdayKids.map((k) => (
            <div key={k.id} className="flex items-center justify-between gap-2 mt-0.5">
              <p className="text-sm text-muted">{k.name}{k.age != null ? ` (${k.age})` : ''}</p>
              <Can permission="action:festa.editar_dados">
                <button onClick={() => handleRemoveBirthdayKid(k.id)} className="text-muted hover:text-danger shrink-0" aria-label="Remover aniversariante">
                  <Trash2 className="w-3 h-3" />
                </button>
              </Can>
            </div>
          ))}
          <Can permission="action:festa.editar_dados">
            <form onSubmit={handleAddBirthdayKid} className="flex gap-1.5 mt-2">
              <input
                value={novoKidNome}
                onChange={(e) => setNovoKidNome(e.target.value)}
                placeholder="Outro aniversariante"
                className="flex-1 min-w-0 border border-line rounded-lg px-2 py-1 text-xs"
              />
              <input
                type="number"
                min={0}
                value={novoKidIdade}
                onChange={(e) => setNovoKidIdade(e.target.value)}
                placeholder="Idade"
                className="w-14 border border-line rounded-lg px-2 py-1 text-xs"
              />
              <button type="submit" className="text-purple shrink-0"><Plus className="w-4 h-4" /></button>
            </form>
          </Can>
        </Card>
      </div>

      <div className="flex gap-2 flex-wrap text-sm">
        {[
          { id: 'geral', label: 'Visão geral' },
          { id: 'financeiro', label: 'Financeiro' },
          { id: 'checklist', label: `Checklist (${checklistConcluidos}/${checklist.length})` },
          ...(can('peca:equipe_festa') ? [{ id: 'equipe', label: 'Equipe' }] : []),
          ...(can('peca:checklist') ? [{ id: 'estoque', label: 'Consumo pós-festa' }] : []),
        ].map((t) => (
          <button
            key={t.id}
            onClick={() => setTab(t.id as typeof tab)}
            className={`px-3 py-1.5 rounded-lg border transition-colors ${
              tab === t.id ? 'bg-ink text-white border-ink' : 'bg-surface text-ink border-line hover:bg-paper'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {tab === 'geral' && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <Card title="Cliente e pacote">
            <dl className="text-sm space-y-2">
              <div className="flex justify-between"><dt className="text-muted">Cliente</dt><dd className="font-medium">{festa.cliente}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Tipo de evento</dt><dd>{festa.tipoEvento}</dd></div>
              <div className="flex justify-between"><dt className="text-muted">Cadastrada por</dt><dd>{cadastradaPor.name ?? '—'}</dd></div>
              <div className="flex justify-between items-center">
                <dt className="text-muted">Tema</dt>
                <dd>
                  {can('action:festa.editar_dados') ? (
                    <input
                      type="text"
                      defaultValue={festa.theme ?? ''}
                      key={festa.theme ?? ''}
                      onBlur={(e) => { if (e.target.value.trim() !== (festa.theme ?? '')) updateTema(e.target.value) }}
                      placeholder="Ainda não definido"
                      className="text-right border-b border-dashed border-line focus:border-purple focus:outline-none text-sm bg-transparent placeholder:text-muted placeholder:italic"
                    />
                  ) : (
                    festa.theme || '—'
                  )}
                </dd>
              </div>
              {camposCardapio.has('hot_dish_flavors') && (
              <div className="flex justify-between items-center gap-3">
                <dt className="text-muted shrink-0">Sabores prato quente</dt>
                <dd className="flex-1">
                  {can('action:festa.editar_dados') ? (
                    <input
                      type="text"
                      defaultValue={festa.hotDishFlavors ?? ''}
                      key={festa.hotDishFlavors ?? ''}
                      onBlur={(e) => { if (e.target.value.trim() !== (festa.hotDishFlavors ?? '')) updateHotDishFlavors(e.target.value) }}
                      placeholder="Ex: Linguiça/Carne seca"
                      className="w-full text-right border-b border-dashed border-line focus:border-purple focus:outline-none text-sm bg-transparent placeholder:text-muted placeholder:italic"
                    />
                  ) : (
                    <span className="block text-right">{festa.hotDishFlavors || '—'}</span>
                  )}
                </dd>
              </div>
              )}
              {camposCardapio.has('cake_flavor') && (
              <div className="flex justify-between items-center gap-3">
                <dt className="text-muted shrink-0">Sabor do bolo</dt>
                <dd className="flex-1">
                  {can('action:festa.editar_dados') ? (
                    <input
                      type="text"
                      defaultValue={festa.cakeFlavor ?? ''}
                      key={festa.cakeFlavor ?? ''}
                      onBlur={(e) => { if (e.target.value.trim() !== (festa.cakeFlavor ?? '')) updateCakeFlavor(e.target.value) }}
                      placeholder="Ainda não definido"
                      className="w-full text-right border-b border-dashed border-line focus:border-purple focus:outline-none text-sm bg-transparent placeholder:text-muted placeholder:italic"
                    />
                  ) : (
                    <span className="block text-right">{festa.cakeFlavor || '—'}</span>
                  )}
                </dd>
              </div>
              )}
              <div className="flex justify-between">
                <dt className="text-muted">Convidados</dt>
                <dd>{festa.convidados}{festa.courtesyGuests ? ` + ${festa.courtesyGuests} cortesia` : ''}{convidadosCobrados ? ` + ${convidadosCobrados} a mais` : ''}</dd>
              </div>
              <div className="flex justify-between"><dt className="text-muted">Unidade</dt><dd>{festa.unidadeNome}</dd></div>
              <div className="flex justify-between items-center">
                <dt className="text-muted">Pacote</dt>
                <dd className="flex items-center gap-2">
                  {festa.packageName ?? 'Sem pacote definido'}
                  {unitPackages.length > 0 && festa.status !== 'cancelada' && (
                    <Can permission="action:festa.trocar_pacote">
                      <button onClick={() => { setSwapPackageId(festa.packageId ?? ''); setShowSwapPackage(true) }} className="text-xs text-purple font-medium">
                        Trocar
                      </button>
                    </Can>
                  )}
                </dd>
              </div>
              {festa.finalValue !== festa.valorTotal && (
                <div className="flex justify-between"><dt className="text-muted">Valor cheio (antes do desconto)</dt><dd>{currency(festa.valorTotal)}</dd></div>
              )}
              <div className="flex justify-between"><dt className="text-muted">Valor firmado</dt><dd className="font-medium">{currency(festa.finalValue)}</dd></div>
            </dl>
          </Card>

          {packageHistory.length > 0 && (
            <Card title="Histórico de alterações de pacote" action={<History className="w-4 h-4 text-muted" />} className="md:col-span-2">
              <ul className="divide-y divide-line text-sm">
                {packageHistory.map((h) => (
                  <li key={h.id} className="py-2.5">
                    <p>
                      Plano alterado de <strong className="font-medium">{h.oldPackageName}</strong> para{' '}
                      <strong className="font-medium">{h.newPackageName}</strong> — valor total{' '}
                      {h.diff >= 0 ? (
                        <span className="text-danger font-medium">aumentou {currency(h.diff)}</span>
                      ) : (
                        <span className="text-teal font-medium">diminuiu {currency(Math.abs(h.diff))}</span>
                      )}
                    </p>
                    <p className="text-xs text-muted mt-0.5">{h.userName} · {h.createdAt}</p>
                  </li>
                ))}
              </ul>
            </Card>
          )}

          <Card title="Histórico da festa — quem fez o quê" action={<History className="w-4 h-4 text-muted" />} className="md:col-span-2">
            {auditEntries.length === 0 ? (
              <p className="text-sm text-muted">Nenhuma alteração registrada ainda.</p>
            ) : (
              <>
                <ul className="divide-y divide-line text-sm">
                  {(showFullHistory ? auditEntries : auditEntries.slice(0, 8)).map((entry) => {
                    const desc = describeAudit(entry)
                    return (
                      <li key={entry.id} className="py-2.5">
                        <p>
                          <strong className="font-medium">{desc.who}</strong> {desc.text}
                        </p>
                        {desc.changes.length > 0 && (
                          <ul className="mt-0.5 space-y-0.5">
                            {desc.changes.map((c, i) => (
                              <li key={i} className="text-xs text-ink/80">• {c}</li>
                            ))}
                          </ul>
                        )}
                        <p className="text-xs text-muted mt-0.5">{new Date(entry.created_at).toLocaleString('pt-BR')}</p>
                      </li>
                    )
                  })}
                </ul>
                {auditEntries.length > 8 && (
                  <button onClick={() => setShowFullHistory((v) => !v)} className="text-xs text-purple font-medium mt-2">
                    {showFullHistory ? 'Mostrar menos' : `Ver histórico completo (${auditEntries.length})`}
                  </button>
                )}
              </>
            )}
          </Card>

          <Card title="Portal do cliente" className="md:col-span-2">
            {!guestListToken && festa.portalEncerradoEm ? (
              <p className="text-sm text-muted">
                Portal encerrado em {new Date(festa.portalEncerradoEm).toLocaleDateString('pt-BR')}. Os portais são encerrados sozinhos 7 dias depois da festa quitada: o link deixa de funcionar e a lista de convidados e as mensagens são apagadas. Pagamentos, contrato, documentos e avaliação continuam aqui.
              </p>
            ) : !guestListToken ? (
              <div className="flex flex-wrap items-center gap-3">
                <p className="text-sm text-muted flex-1">O cliente escolhe o cardápio, envia a lista de convidados, acompanha os pagamentos e fala com a equipe por um link só.</p>
                <Can permission="action:festa.lista_convidados">
                  <Button variant="secondary" className="text-xs px-3 py-1.5" onClick={handleGenerateGuestLink} disabled={generatingLink}>
                    <LinkIcon className="w-3.5 h-3.5" /> {generatingLink ? 'Gerando...' : 'Gerar link do portal'}
                  </Button>
                </Can>
              </div>
            ) : (
              <div className="space-y-4">
                <div className="flex flex-wrap items-center gap-2">
                  <input readOnly value={guestListUrl()} aria-label="Link do portal" className="flex-1 min-w-[220px] border border-line rounded-lg px-3 py-2 text-xs text-muted bg-paper" />
                  <button onClick={handleCopyLink} className="text-muted hover:text-purple" aria-label="Copiar link do portal"><Copy className="w-4 h-4" /></button>
                  <Can permission="action:festa.lista_convidados">
                    <Button variant="secondary" className="text-xs px-3 py-1.5" onClick={handleSendGuestLinkWhatsApp}>Enviar por WhatsApp</Button>
                  </Can>
                  <a href={guestListUrl()} target="_blank" rel="noreferrer" className="text-xs text-purple font-medium">Abrir como o cliente vê</a>
                </div>
                {linkCopied && <p className="text-xs text-teal -mt-2">Link copiado!</p>}
                <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
                  <Peca id="cardapio"><div className="bg-paper rounded-lg px-3 py-2">
                    <p className="text-xs text-muted">Cardápio</p>
                    {portalInfo?.menuConfirmedAt ? (
                      <>
                        {(menuResumo ?? '').split(' · ').filter(Boolean).map((linha) => (
                          <p key={linha} className="text-xs"><span className="text-muted">{linha.split(': ')[0]}:</span> <span className="font-medium">{linha.split(': ').slice(1).join(': ')}</span></p>
                        ))}
                        <p className={`text-[11px] ${portalInfo.menuLate ? 'text-amber font-semibold' : 'text-teal'}`}>
                          {portalInfo.menuLate ? 'Enviado APÓS O PRAZO em' : 'Confirmado em'} {new Date(portalInfo.menuConfirmedAt).toLocaleDateString('pt-BR')}
                        </p>
                      </>
                    ) : (
                      <p className="text-amber text-xs mt-0.5">Ainda não confirmado</p>
                    )}
                  </div></Peca>
                  <Peca id="convidados"><div className="bg-paper rounded-lg px-3 py-2">
                    <p className="text-xs text-muted">Lista de convidados</p>
                    <p className="font-medium">{guestEntries.length} nome(s)</p>
                  </div></Peca>
                  <Peca id="musica"><div className="bg-paper rounded-lg px-3 py-2">
                    <p className="text-xs text-muted">Música</p>
                    <p className="font-medium">
                      {portalInfo?.musicChoice === 'equipe' ? 'Equipe escolhe' : portalInfo?.musicChoice === 'cliente' ? 'Playlist do cliente' : '—'}
                    </p>
                    {guestPlaylistUrl && <a href={guestPlaylistUrl} target="_blank" rel="noreferrer" className="text-xs text-purple">Abrir playlist</a>}
                  </div></Peca>
                </div>

                {portalMessages.length > 0 && (
                  <div>
                    <p className="text-sm font-semibold mb-2">Mensagens antigas do portal</p>
                    <ul className="space-y-2 max-h-48 overflow-y-auto">
                      {portalMessages.map((m) => (
                        <li key={m.id} className={`text-sm rounded-lg px-3 py-2 ${m.fromClient ? 'bg-purple-light' : 'bg-paper'}`}>
                          <p className="text-[11px] text-muted">{m.fromClient ? `Cliente (${m.author ?? festa.cliente})` : m.author ?? 'Equipe'} · {new Date(m.createdAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}</p>
                          <p className="whitespace-pre-wrap">{m.body}</p>
                        </li>
                      ))}
                    </ul>
                    <p className="text-[11px] text-muted mt-1">A conversa com o cliente agora é só pelo WhatsApp.</p>
                  </div>
                )}

                {portalEvents.length > 0 && (
                  <div>
                    <p className="text-sm font-semibold mb-1">O que o cliente fez no portal</p>
                    <ul className="text-xs text-muted space-y-0.5">
                      {portalEvents.map((ev) => (
                        <li key={ev.id}>{new Date(ev.createdAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })} — {ev.description}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </Card>

          <Peca id="documentos"><Card title="Documentos da festa">
            <ul className="divide-y divide-line mb-3">
              {documents.map((d) => (
                <li key={d.id} className="py-2 flex items-center justify-between text-sm gap-2">
                  <button onClick={() => handleViewDoc(d)} className="flex items-center gap-1.5 text-left hover:text-purple min-w-0">
                    <FileIcon className="w-3.5 h-3.5 text-muted shrink-0" /> <span className="truncate">{d.name}</span>
                  </button>
                  <div className="flex items-center gap-2 shrink-0">
                    <span className="text-xs text-muted">{d.date}</span>
                    <Can permission="action:festa.documentos">
                      <button onClick={() => handleRemoveDoc(d)} className="text-muted hover:text-danger" aria-label="Remover documento">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </Can>
                  </div>
                </li>
              ))}
              {documents.length === 0 && <p className="text-sm text-muted py-2">Nenhum documento anexado ainda.</p>}
            </ul>
            <Can permission="action:festa.documentos">
              <label className="text-xs text-purple font-medium cursor-pointer">
                <input type="file" className="hidden" onChange={handleUploadDoc} disabled={uploadingDoc} />
                {uploadingDoc ? 'Enviando...' : '+ Anexar documento'}
              </label>
            </Can>
            <p className="text-xs text-muted mt-2">
              Os arquivos ficam guardados de forma privada — clique no nome pra abrir/baixar.
            </p>
          </Card></Peca>

          <Peca id="convidados"><Card
            title="Lista de convidados"
            action={
              <div className="flex items-center gap-3">
                {guestListToken && (
                  <button onClick={() => setGuestListFullscreen(true)} className="text-muted hover:text-purple" aria-label="Ver em tela cheia">
                    <Maximize2 className="w-4 h-4" />
                  </button>
                )}
                <Users className="w-4 h-4 text-muted" />
              </div>
            }
          >
            {!guestListToken && festa.portalEncerradoEm ? (
              <div className="text-sm">
                <p>
                  <strong>{festa.convidadosNaLista ?? 0}</strong> convidado{festa.convidadosNaLista === 1 ? '' : 's'} na lista
                  {' · '}<strong>{festa.convidadosChegaram ?? 0}</strong> chegaram (check-in)
                </p>
                <p className="text-xs text-muted mt-1">Os nomes foram apagados quando o portal foi encerrado. Ficaram guardados só os números.</p>
              </div>
            ) : !guestListToken ? (
              <div>
                <p className="text-sm text-muted mb-3">
                  Gere um link para o contratante enviar a lista de convidados direto, sem precisar de login — os
                  nomes já salvam sozinhos no sistema.
                </p>
                <Can permission="action:festa.lista_convidados">
                  <Button variant="secondary" className="text-xs px-3 py-1.5" onClick={handleGenerateGuestLink} disabled={generatingLink}>
                    <LinkIcon className="w-3.5 h-3.5" /> {generatingLink ? 'Gerando...' : 'Gerar link do portal do cliente'}
                  </Button>
                </Can>
              </div>
            ) : (
              renderGuestListBody(false)
            )}
          </Card></Peca>

          <Card id="contato-cliente" title="Contato com o cliente (WhatsApp)" className="md:col-span-2">
            <div className="flex flex-wrap gap-2 mb-4">
              {(['confirmar_festa', 'lembrete_festa', 'localizacao', 'lembrete_pagamento', 'pedidos'] as MessageTemplateKey[]).map((key) => (
                <Button key={key} variant="secondary" className="text-xs px-3 py-1.5" onClick={() => handleWhatsAppAction(key)}>
                  {MESSAGE_TEMPLATE_LABEL[key]}
                </Button>
              ))}
              {avaliacaoLigada && (
                <Button variant="secondary" className="text-xs px-3 py-1.5" onClick={() => setShowReviewModal(true)}>
                  Pedir avaliação
                </Button>
              )}
            </div>
            {contactHistory.length > 0 && (
              <ul className="text-xs text-muted space-y-1">
                {contactHistory.map((h) => (
                  <li key={h.id}>{new Date(h.created_at).toLocaleString('pt-BR')} — {h.type} — {h.user_name || 'Equipe'}</li>
                ))}
              </ul>
            )}
          </Card>

          <Peca id="confirmar_fornecedores"><Card
            title="Confirmar festa com os fornecedores"
            className="md:col-span-2"
            action={
              <button
                onClick={() => {
                  setEditingFornecedoresTemplate(fornecedoresTemplate)
                  setShowEditFornecedoresTemplate(true)
                }}
                className="text-xs text-purple font-medium"
              >
                Editar mensagem padrão
              </button>
            }
          >
            {festa.unidadeWhatsappGroupLink ? (
              <>
                <p className="text-xs text-muted mb-3">
                  Monta a mensagem com horário de entrega, tema e aniversariante — na próxima tela dá pra copiar e
                  abrir o grupo de WhatsApp da equipe/fornecedores de {festa.unidadeNome}.
                </p>
                <div className="mb-3">
                  <label className="block text-xs text-muted mb-1">Observação (opcional)</label>
                  <input
                    type="text"
                    value={observacaoFornecedores}
                    onChange={(e) => setObservacaoFornecedores(e.target.value)}
                    placeholder="Ex: festa alterada para 50 pessoas"
                    className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                  />
                </div>
                <Button variant="secondary" className="text-xs px-3 py-1.5" onClick={handleConfirmarFornecedores}>
                  <Truck className="w-3.5 h-3.5" /> Confirmar com fornecedores
                </Button>
              </>
            ) : (
              <p className="text-xs text-muted">
                Ainda não tem o link do grupo de WhatsApp de {festa.unidadeNome} cadastrado. Peça pro Claude te ajudar
                a configurar isso.
              </p>
            )}
          </Card></Peca>
        </div>
      )}

      {tab === 'financeiro' && (
        <div className="space-y-4">
          {portalReceipts.length > 0 && (
            <Card title="Comprovantes enviados pelo portal" className={portalReceipts.some((r) => r.status === 'em_analise') ? 'border-purple' : ''}>
              <ul className="divide-y divide-line">
                {portalReceipts.map((r) => {
                  const draft = receiptDrafts[r.id]
                  return (
                    <li key={r.id} className="py-3 space-y-2">
                      <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
                        <span>
                          <strong className="font-medium">{brl(r.amount)}</strong> · enviado em {new Date(r.createdAt).toLocaleString('pt-BR', { dateStyle: 'short', timeStyle: 'short' })}
                        </span>
                        <span className="flex items-center gap-3">
                          <button onClick={() => viewReceipt(r.storagePath)} className="text-xs text-purple font-medium">Ver comprovante</button>
                          {r.status === 'lancado' && <Badge tone="teal">Lançado{r.decidedBy ? ` por ${r.decidedBy}` : ''}</Badge>}
                          {r.status === 'recusado' && <Badge tone="danger">Recusado</Badge>}
                          {r.status === 'em_analise' && <Badge tone="amber">Em análise</Badge>}
                        </span>
                      </div>
                      {r.status === 'recusado' && r.rejectReason && <p className="text-xs text-danger">Motivo: {r.rejectReason}{r.decidedBy ? ` · ${r.decidedBy}` : ''}</p>}
                      {r.status === 'em_analise' && draft && (
                        <Can permission="action:festa.pagamentos">
                          <div className="flex flex-wrap items-end gap-2">
                            <div>
                              <label className="block text-[11px] text-muted mb-0.5">Valor</label>
                              <input value={draft.amount} onChange={(e) => setReceiptDrafts((prev) => ({ ...prev, [r.id]: { ...draft, amount: e.target.value } }))} inputMode="decimal" className="w-28 border border-line rounded-lg px-2 py-1.5 text-sm" />
                            </div>
                            <div>
                              <label className="block text-[11px] text-muted mb-0.5">Data</label>
                              <input type="date" value={draft.date} onChange={(e) => setReceiptDrafts((prev) => ({ ...prev, [r.id]: { ...draft, date: e.target.value } }))} className="border border-line rounded-lg px-2 py-1.5 text-sm" />
                            </div>
                            <div>
                              <label className="block text-[11px] text-muted mb-0.5">Forma</label>
                              <select value={draft.method} onChange={(e) => setReceiptDrafts((prev) => ({ ...prev, [r.id]: { ...draft, method: e.target.value as PaymentMethod } }))} className="border border-line rounded-lg px-2 py-1.5 text-sm">
                                {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABEL[m]}</option>)}
                              </select>
                            </div>
                            <Button className="text-xs px-3 py-2" onClick={() => launchReceipt(r.id)}>Registrar pagamento</Button>
                            <button onClick={() => setRejectingReceipt({ id: r.id, reason: '' })} className="text-xs text-danger font-medium py-2">Recusar</button>
                          </div>
                          {rejectingReceipt?.id === r.id && (
                            <div className="flex flex-wrap items-center gap-2">
                              <input autoFocus value={rejectingReceipt.reason} onChange={(e) => setRejectingReceipt({ id: r.id, reason: e.target.value })} placeholder="Justificativa (obrigatória — o cliente vê no portal)" className="flex-1 min-w-[220px] border border-line rounded-lg px-2 py-1.5 text-sm" />
                              <Button variant="secondary" className="text-xs px-3 py-1.5" disabled={!rejectingReceipt.reason.trim()} onClick={rejectReceipt}>Confirmar recusa</Button>
                              <button onClick={() => setRejectingReceipt(null)} className="text-xs text-muted">Cancelar</button>
                            </div>
                          )}
                        </Can>
                      )}
                    </li>
                  )
                })}
              </ul>
            </Card>
          )}
          <Peca id="convidados_a_mais"><div id="convidados-a-mais">
            <ConvidadosAMais reservationId={festa.id} packageId={festa.packageId} noPlano={noPlano} chegaram={chegaramCheckin}
              onMudou={() => { loadFestaExtras(); loadPayments(); loadFesta() }} />
          </div></Peca>
          <InstallmentsCard
            reservationId={id!}
            cliente={festa.cliente}
            telefone={festa.clientPhone}
            crianca={festa.childName}
            pix={festa.unidadePix}
            linkPortal={guestListUrl() || null}
            podeLancar={can('action:festa.pagamentos')}
            onChanged={() => { loadPayments(); loadFesta() }}
          />
          <Card title="Pagamentos recebidos">
            <p className="text-xs text-muted mb-3">
              Sem parcelas fixas: registre aqui cada valor conforme o cliente for pagando, na forma e data que for. O
              saldo devedor é sempre recalculado automaticamente.
            </p>
            <table className="w-full text-sm mb-3">
              <thead>
                <tr className="text-left text-xs text-muted border-b border-line">
                  <th className="pb-2 font-medium">Data</th>
                  <th className="pb-2 font-medium">Valor</th>
                  <th className="pb-2 font-medium">Forma</th>
                  <th className="pb-2 font-medium">Observação</th>
                  <th className="pb-2 font-medium"></th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {payments.map((p) => (
                  <tr key={p.id}>
                    <td className="py-2 text-muted">{p.data}</td>
                    <td className="py-2 font-medium">{currency(p.valor)}</td>
                    <td className="py-2">{paymentMethodLabel(p.paymentMethod)}</td>
                    <td className="py-2 text-muted">{p.notes ?? '—'}</td>
                    <td className="py-2 text-right">
                      <Can permission="action:festa.pagamentos">
                        <button onClick={() => handleRemovePayment(p.id)} className="text-muted hover:text-danger" aria-label="Remover pagamento">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </Can>
                    </td>
                  </tr>
                ))}
                {payments.length === 0 && (
                  <tr><td colSpan={5} className="py-4 text-center text-muted">Nenhum pagamento registrado ainda.</td></tr>
                )}
              </tbody>
            </table>
            <p className="text-sm font-semibold mb-3">Saldo devedor: {currency(saldoDevedor)}</p>
            <Can permission="action:festa.pagamentos">
              <form onSubmit={handleAddPayment} className="flex flex-wrap gap-2">
                <input type="number" value={payValor} onChange={(e) => setPayValor(e.target.value)} placeholder="Valor" className="w-28 border border-line rounded-lg px-3 py-1.5 text-sm" />
                <input type="date" value={payData} onChange={(e) => setPayData(e.target.value)} className="border border-line rounded-lg px-3 py-1.5 text-sm" />
                <select value={payMetodo} onChange={(e) => setPayMetodo(e.target.value as PaymentMethod)} className="border border-line rounded-lg px-3 py-1.5 text-sm">
                  {PAYMENT_METHODS.map((m) => (
                    <option key={m} value={m}>{PAYMENT_METHOD_LABEL[m]}</option>
                  ))}
                </select>
                {payMetodo === 'outro' && (
                  <input
                    value={payMetodoOutro}
                    onChange={(e) => setPayMetodoOutro(e.target.value)}
                    placeholder="Qual forma de pagamento?"
                    className="border border-line rounded-lg px-3 py-1.5 text-sm w-44"
                  />
                )}
                <input value={payNotes} onChange={(e) => setPayNotes(e.target.value)} placeholder="Observação (opcional)" className="border border-line rounded-lg px-3 py-1.5 text-sm flex-1 min-w-[140px]" />
                <Button type="submit" className="text-xs px-3 py-1.5"><Plus className="w-3.5 h-3.5" /> Registrar pagamento</Button>
              </form>
            </Can>
          </Card>

          <Peca id="itens_extras"><Card title="Itens extras da festa">
            <p className="text-xs text-muted mb-3">
              Itens do catálogo (fotógrafo, número em LED, etc.) cobrados nesta festa — o valor entra
              automaticamente no total.
            </p>
            <table className="w-full text-sm mb-3">
              <tbody className="divide-y divide-line">
                {festaExtras.filter((e) => e.tipo !== 'convidados').map((e) => (
                  <tr key={e.id}>
                    <td className="py-2">{e.name}</td>
                    <td className="py-2 text-muted">{e.priceSnapshot === 0 ? `+${e.quantity} · cortesia` : `${e.quantity}x ${currency(e.priceSnapshot)}`}</td>
                    <td className="py-2 font-medium">{e.priceSnapshot === 0 ? 'sem custo' : currency(e.quantity * e.priceSnapshot)}</td>
                    <td className="py-2 text-right">
                      <Can permission="action:festa.itens_extras">
                        <button onClick={() => handleRemoveExtraFesta(e.id)} className="text-muted hover:text-danger">
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </Can>
                    </td>
                  </tr>
                ))}
                {festaExtras.filter((e) => e.tipo !== 'convidados').length === 0 && (
                  <tr><td colSpan={4} className="py-3 text-center text-muted">Nenhum item extra adicionado ainda.</td></tr>
                )}
              </tbody>
            </table>
            <Can permission="action:festa.itens_extras">
              {extraCatalog.length > 0 ? (
                <form onSubmit={handleAddExtraFesta} className="flex flex-wrap gap-2">
                  <select value={novoExtraId} onChange={(e) => setNovoExtraId(e.target.value)} className="border border-line rounded-lg px-3 py-1.5 text-sm flex-1 min-w-[160px]">
                    <option value="" disabled>Escolha um item...</option>
                    {extraCatalog.map((ex) => (
                      <option key={ex.id} value={ex.id}>{ex.name} — {currency(ex.price)}</option>
                    ))}
                  </select>
                  <input type="number" min={1} value={novoExtraQtd} onChange={(e) => setNovoExtraQtd(e.target.value)} className="w-20 border border-line rounded-lg px-3 py-1.5 text-sm" />
                  <Button type="submit" className="text-xs px-3 py-1.5" disabled={!novoExtraId}><Plus className="w-3.5 h-3.5" /> Adicionar</Button>
                  {(festa.courtesyGuests ?? 0) > 0 && (
                    <label className="w-full flex items-center gap-2 text-xs text-purple-dark bg-purple-light rounded-lg px-3 py-2 cursor-pointer">
                      <input type="checkbox" checked={novoExtraCortesia} onChange={(e) => setNovoExtraCortesia(e.target.checked)} />
                      Consumo a mais da cortesia ({festa.courtesyGuests} convidados): sai sem custo, o pacote não muda
                    </label>
                  )}
                </form>
              ) : (
                <p className="text-xs text-muted">Nenhum item extra cadastrado ainda.</p>
              )}
              <Can permission="action:pacotes.criar_editar">
                {extraRapido ? (
                  <div className="mt-2 bg-paper rounded-lg p-3 space-y-2">
                    <p className="text-xs font-semibold">Cadastrar item extra novo (entra no catálogo de "Pacotes e itens")</p>
                    <div className="flex flex-wrap gap-2">
                      <input autoFocus value={extraRapido.name} onChange={(e) => setExtraRapido({ ...extraRapido, name: e.target.value })} placeholder="Nome (ex: Cabine de fotos)" className="flex-1 min-w-[180px] border border-line rounded-lg px-3 py-1.5 text-sm" />
                      <input value={extraRapido.price} onChange={(e) => setExtraRapido({ ...extraRapido, price: e.target.value })} inputMode="decimal" placeholder="Preço (R$)" className="w-28 border border-line rounded-lg px-3 py-1.5 text-sm" />
                      <Button type="button" className="text-xs px-3 py-1.5" onClick={salvarExtraRapido} disabled={extraRapido.saving || !extraRapido.name.trim()}>{extraRapido.saving ? 'Cadastrando…' : 'Cadastrar'}</Button>
                      <Button type="button" variant="secondary" className="text-xs px-3 py-1.5" onClick={() => setExtraRapido(null)}>Cancelar</Button>
                    </div>
                    {extraRapido.error && <p className="text-xs text-danger">{extraRapido.error}</p>}
                  </div>
                ) : (
                  <button type="button" onClick={() => setExtraRapido({ name: '', price: '', saving: false, error: null })} className="mt-2 text-xs text-purple font-medium flex items-center gap-1">
                    <Plus className="w-3 h-3" /> Cadastrar item extra novo
                  </button>
                )}
              </Can>
            </Can>
          </Card></Peca>

          {festa && (
            <Peca id="bar"><VendasBar reservationId={festa.id} unitId={festa.unitId} onTotais={setBarTotais}
              onMudou={() => { loadConsumption(); loadStockConsumption(); loadUnitInventory(festa.unitId) }} /></Peca>
          )}

          <Peca id="bar"><Card title="Consumo do dia lançado à mão" action={<Beer className="w-4 h-4 text-amber" />}>
            <p className="text-xs text-muted mb-3">
              Para cobrar do dono da festa algo que não está no estoque. O valor entra no total da festa e fecha junto com
              o pagamento final. Bebidas do estoque: use <b>Vendas no bar</b>, que já baixa o estoque.
            </p>
            <table className="w-full text-sm mb-3">
              <tbody className="divide-y divide-line">
                {consumption.filter((c) => !c.bar).map((c) => (
                  <tr key={c.id}>
                    <td className="py-2">{c.item}</td>
                    <td className="py-2 text-muted">{c.quantity} un</td>
                    <td className="py-2 text-muted">{currency(c.unitPrice)}/un</td>
                    <td className="py-2 font-medium">{currency(c.quantity * c.unitPrice)}</td>
                    <td className="py-2 text-right">
                      <button onClick={() => handleRemoveConsumo(c.id)} className="text-muted hover:text-danger">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
                {consumption.filter((c) => !c.bar).length === 0 && (
                  <tr><td colSpan={5} className="py-3 text-center text-muted">Nenhum consumo lançado à mão.</td></tr>
                )}
              </tbody>
            </table>
            <p className="text-sm font-semibold mb-3">
              Total do consumo: {currency(totalConsumo)}
              {barTotais.naConta > 0 && <span className="block text-[11px] font-normal text-muted">inclui {currency(barTotais.naConta)} do bar na conta do dono</span>}
            </p>
            <form onSubmit={handleAddConsumo} className="flex flex-wrap gap-2">
              <input value={consumoItem} onChange={(e) => setConsumoItem(e.target.value)} placeholder="Item" className="border border-line rounded-lg px-3 py-1.5 text-sm flex-1 min-w-[140px]" />
              <input type="number" value={consumoQtd} onChange={(e) => setConsumoQtd(e.target.value)} placeholder="Qtd" className="w-20 border border-line rounded-lg px-3 py-1.5 text-sm" />
              <input type="number" value={consumoPreco} onChange={(e) => setConsumoPreco(e.target.value)} placeholder="Preço unit." className="w-28 border border-line rounded-lg px-3 py-1.5 text-sm" />
              <Button type="submit" className="text-xs px-3 py-1.5"><Plus className="w-3.5 h-3.5" /> Lançar</Button>
            </form>
          </Card></Peca>

          <Peca id="custos_festa"><Card title="Custos da festa e lucro estimado">
            <p className="text-xs text-muted mb-3">
              Lance aqui só gastos específicos <strong>desta festa</strong> (extras, um fornecedor contratado só pra
              ela, etc). Compras gerais de estoque ou despesas do negócio já entram em "Registrar conta a pagar", no
              Financeiro — lançar a mesma coisa nos dois lugares conta o gasto em dobro no resultado do mês.
            </p>
            <table className="w-full text-sm mb-3">
              <tbody className="divide-y divide-line">
                {costs.map((c) => (
                  <tr key={c.id}>
                    <td className="py-2">
                      {c.description}
                      {c.fixed && (
                        <span className="ml-2 text-[10px] font-medium text-purple bg-purple-light rounded-full px-1.5 py-0.5" title="Lançado automaticamente pelos valores de despesa fixa das festas">
                          fixo
                        </span>
                      )}
                    </td>
                    <td className="py-2 text-danger">{currency(c.amount)}</td>
                    <td className="py-2 text-right">
                      <button onClick={() => handleRemoveCusto(c.id)} className="text-muted hover:text-danger">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </td>
                  </tr>
                ))}
                {costs.length === 0 && <tr><td colSpan={3} className="py-3 text-center text-muted">Nenhum custo lançado.</td></tr>}
                <tr className="bg-paper/60">
                  <td className="py-2">
                    Insumos do estoque (consumo pós-festa)
                    <span className="block text-[11px] text-muted">
                      {stockConsumption.some((c) => c.hasInventoryLink)
                        ? `${stockConsumption.filter((c) => c.hasInventoryLink).length} item(ns) lançado(s)${insumosSemCusto > 0 ? ` · ${insumosSemCusto} sem custo (defina o custo em Estoque)` : ''}`
                        : 'Nada lançado ainda'}
                    </span>
                  </td>
                  <td className="py-2 text-danger">{currency(totalInsumos)}</td>
                  <td className="py-2 text-right">
                    <button onClick={() => setTab('estoque')} className="text-xs text-purple font-medium whitespace-nowrap">Ver consumo</button>
                  </td>
                </tr>
                {(custoBar > 0 || barTotais.pagoNaHora > 0) && (
                  <tr className="bg-paper/60">
                    <td className="py-2">
                      Bebidas vendidas no bar (custo)
                      <span className="block text-[11px] text-muted">
                        {barTotais.pagoNaHora > 0 ? `${currency(barTotais.pagoNaHora)} pagos na hora entram no lucro` : 'vendas na conta do dono já estão no valor da festa'}
                      </span>
                    </td>
                    <td className="py-2 text-danger">{currency(custoBar)}</td>
                    <td />
                  </tr>
                )}
              </tbody>
            </table>
            {costSuggestions.filter((s) => !costs.some((c) => c.description === s.category || c.description.startsWith(`${s.category} — `))).length > 0 && (
              <div className="mb-3">
                <p className="text-xs text-muted mb-1.5">Sugestões da ficha técnica do pacote:</p>
                <div className="flex flex-wrap gap-2">
                  {costSuggestions
                    .filter((s) => !costs.some((c) => c.description === s.category || c.description.startsWith(`${s.category} — `)))
                    .map((s) => (
                      <button
                        key={s.category}
                        type="button"
                        onClick={() => handleUseCustoSugerido(s.category, s.amount)}
                        className="text-xs border border-purple/30 bg-purple-light text-purple-dark rounded-lg px-3 py-1.5 flex items-center gap-1.5"
                      >
                        <Plus className="w-3 h-3" /> {s.category} — {currency(s.amount)}
                      </button>
                    ))}
                </div>
                <p className="text-xs text-muted mt-1.5">Clique pra preencher o formulário abaixo — dá pra ajustar o valor e a observação antes de lançar.</p>
              </div>
            )}
            {custoAviso && (
              <div className="bg-amber-light text-amber text-xs rounded-lg px-3 py-2.5 mb-3">
                <p className="font-medium mb-1">Já existe uma despesa geral parecida este mês</p>
                <ul className="space-y-0.5">
                  {custoAviso.map((m) => (
                    <li key={m.id}>
                      {m.description || m.supplier || m.category} — {currency(m.amount)}
                    </li>
                  ))}
                </ul>
                <p className="mt-1">Confira se não é a mesma compra antes de lançar aqui também.</p>
              </div>
            )}
            <form onSubmit={handleAddCusto} className="flex flex-wrap gap-2 mb-3">
              <input
                value={custoDesc}
                onChange={(e) => { setCustoDesc(e.target.value); setCustoAviso(null) }}
                placeholder="Descrição (ex: Buffet)"
                className="border border-line rounded-lg px-3 py-1.5 text-sm flex-1 min-w-[140px]"
              />
              <input
                type="number"
                value={custoValor}
                onChange={(e) => { setCustoValor(e.target.value); setCustoAviso(null) }}
                placeholder="Valor"
                className="w-28 border border-line rounded-lg px-3 py-1.5 text-sm"
              />
              <input value={custoObs} onChange={(e) => setCustoObs(e.target.value)} placeholder="Observação (opcional)" className="border border-line rounded-lg px-3 py-1.5 text-sm flex-1 min-w-[140px]" />
              <Button type="submit" className="text-xs px-3 py-1.5">
                <Plus className="w-3.5 h-3.5" /> {custoAviso ? 'Lançar mesmo assim' : 'Lançar'}
              </Button>
            </form>
            <div className="flex items-center justify-between pt-3 border-t border-line">
              <span className="text-sm text-muted">
                Custos totais: {currency(totalCustos)}
                {(totalInsumos > 0 || custoBar > 0) && <span className="block text-[11px]">{currency(totalCustosLancados)} lançados + {currency(totalInsumos)} de insumos{custoBar > 0 ? ` + ${currency(custoBar)} do bar` : ''}</span>}
                {barTotais.pagoNaHora > 0 && <span className="block text-[11px]">Receita: valor da festa + {currency(barTotais.pagoNaHora)} do bar pagos na hora</span>}
              </span>
              <span className={`font-display font-semibold ${lucroEstimado >= 0 ? 'text-teal' : 'text-danger'}`}>
                Lucro estimado: {currency(lucroEstimado)}
              </span>
            </div>
          </Card></Peca>

          <Peca id="nota_fiscal"><Card title="Nota fiscal" action={<Receipt className="w-4 h-4 text-muted" />}>
            <div className="flex flex-wrap items-end gap-3">
              <div>
                <label className="block text-xs text-muted mb-1">Status</label>
                <select
                  value={nfeStatus}
                  onChange={(e) => {
                    const v = e.target.value as InvoiceStatus
                    setNfeStatus(v)
                    saveNfe(v, nfeNumber)
                  }}
                  className="border border-line rounded-lg px-3 py-2 text-sm"
                >
                  <option value="nao_emitida">Não emitida</option>
                  <option value="emitida">Emitida</option>
                  <option value="cancelada">Cancelada</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Número da nota</label>
                <input
                  type="text"
                  value={nfeNumber}
                  onChange={(e) => setNfeNumber(e.target.value)}
                  onBlur={() => saveNfe(nfeStatus, nfeNumber)}
                  placeholder="Ex: 000123"
                  className="border border-line rounded-lg px-3 py-2 text-sm"
                  disabled={nfeStatus === 'nao_emitida'}
                />
              </div>
            </div>
          </Card></Peca>
        </div>
      )}

      {tab === 'checklist' && (
        <Card>
          <div className="mb-4">
            <div className="flex justify-between text-sm mb-1">
              <span>Progresso</span>
              <span className="font-medium">{checklistConcluidos}/{checklist.length} concluídas</span>
            </div>
            <div className="h-2 bg-paper rounded-full overflow-hidden">
              <div className="h-full bg-purple rounded-full" style={{ width: `${checklist.length ? (checklistConcluidos / checklist.length) * 100 : 0}%` }} />
            </div>
          </div>
          <ul className="divide-y divide-line">
            {checklist.map((c) => {
              const itemDue = c.dueDate ? parseISO(c.dueDate) : dueDate
              const atrasada = !c.done && !!itemDue && isPast(itemDue)
              return (
                <li key={c.id} className="py-3 flex items-center justify-between gap-3">
                  {can('action:festa.checklist') ? (
                    <button onClick={() => toggleChecklistItem(c.id, c.done)} className="flex items-center gap-3 text-left flex-1">
                      {c.done ? <CheckCircle2 className="w-5 h-5 text-teal shrink-0" /> : <Circle className="w-5 h-5 text-muted shrink-0" />}
                      <span className={`text-sm ${c.done ? 'line-through text-muted' : ''}`}>{c.description}</span>
                    </button>
                  ) : (
                    <div className="flex items-center gap-3 flex-1">
                      {c.done ? <CheckCircle2 className="w-5 h-5 text-teal shrink-0" /> : <Circle className="w-5 h-5 text-muted shrink-0" />}
                      <span className={`text-sm ${c.done ? 'line-through text-muted' : ''}`}>{c.description}</span>
                    </div>
                  )}
                  <div className="flex items-center gap-2 shrink-0">
                    {atrasada && <Badge tone="danger">Atrasada</Badge>}
                    <input
                      type="date"
                      value={c.dueDate ?? ''}
                      onChange={(e) => updateChecklistDueDate(c.id, e.target.value)}
                      disabled={!can('action:festa.checklist')}
                      className="border border-line rounded-lg px-2 py-1 text-xs text-muted disabled:opacity-50"
                    />
                  </div>
                </li>
              )
            })}
          </ul>
        </Card>
      )}

      {tab === 'equipe' && (
        <Peca id="equipe_festa"><Card
          title="Equipe escalada"
          action={
            <Button variant="secondary" className="text-xs px-3 py-1.5" onClick={handleExportEscala}>
              <FileIcon className="w-3.5 h-3.5" /> Exportar escala
            </Button>
          }
        >
          {activeStaff.length > 0 && (
            <Can permission="action:festa.equipe">
              <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                <label className="flex items-center gap-2 text-xs text-muted cursor-pointer">
                  <input
                    type="checkbox"
                    checked={selectedAssignments.length > 0 && selectedAssignments.length === activeStaff.length}
                    onChange={(e) => setSelectedAssignments(e.target.checked ? activeStaff.map((s) => s.id) : [])}
                  />
                  Selecionar todos
                </label>
                {selectedAssignments.length > 0 && (
                  <Button className="text-xs px-3 py-1.5" onClick={() => handleMarkAttended(selectedAssignments)}>
                    <CheckCircle2 className="w-3.5 h-3.5" /> Compareceram ({selectedAssignments.length})
                  </Button>
                )}
              </div>
            </Can>
          )}
          <ul className="divide-y divide-line mb-4">
            {activeStaff.map((s) => (
              <li key={s.id} className="py-2.5 flex items-center justify-between gap-3 text-sm flex-wrap">
                <div className="flex items-center gap-2 min-w-0">
                  <Can permission="action:festa.equipe">
                    <input type="checkbox" checked={selectedAssignments.includes(s.id)} onChange={() => toggleAssignmentSelected(s.id)} />
                  </Can>
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <p className="font-medium truncate">{s.name}</p>
                      {s.attended && (
                        <span className="inline-flex items-center gap-1 text-[11px] font-medium text-teal bg-teal-light rounded-full px-2 py-0.5">
                          <CheckCircle2 className="w-3 h-3" /> Compareceu
                          {s.paymentCostId && (
                            <> · {currency(costs.find((c) => c.id === s.paymentCostId)?.amount ?? 0)} lançado</>
                          )}
                        </span>
                      )}
                    </div>
                    {editingRoleId === s.id ? (
                      <div className="flex items-center gap-2 mt-1">
                        <input
                          autoFocus
                          value={editingRoleValue}
                          onChange={(e) => setEditingRoleValue(e.target.value)}
                          onKeyDown={(e) => {
                            if (e.key === 'Enter') handleSaveRole(s.id)
                            if (e.key === 'Escape') setEditingRoleId(null)
                          }}
                          className="w-36 border border-line rounded-lg px-2 py-0.5 text-xs"
                          aria-label="Nova função"
                        />
                        <button onClick={() => handleSaveRole(s.id)} className="text-xs text-purple font-medium">Salvar</button>
                        <button onClick={() => setEditingRoleId(null)} className="text-xs text-muted">Cancelar</button>
                      </div>
                    ) : (
                      <p className="text-xs text-muted flex items-center gap-1">
                        {s.role}
                        <Can permission="action:festa.equipe">
                          <button
                            onClick={() => {
                              setEditingRoleId(s.id)
                              setEditingRoleValue(s.role)
                            }}
                            className="text-muted hover:text-purple"
                            aria-label="Alterar função"
                            title="Alterar função"
                          >
                            <Pencil className="w-3 h-3" />
                          </button>
                        </Can>
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2 flex-wrap justify-end">
                  <Can permission="action:festa.equipe">
                    {s.attended ? (
                      <>
                        {!s.paymentCostId && (
                          <button onClick={() => openPayModal([s.id])} className="text-xs text-purple font-medium">
                            Lançar pagamento
                          </button>
                        )}
                        <button
                          onClick={() => handleUndoAttended(s)}
                          className="inline-flex items-center gap-1 text-xs text-muted hover:text-danger border border-line rounded-full px-2.5 py-1"
                          title="Desfazer presença (marcou errado)"
                        >
                          <X className="w-3.5 h-3.5" /> Desfazer presença
                        </button>
                      </>
                    ) : (
                      <button
                        onClick={() => handleMarkAttended([s.id])}
                        className="inline-flex items-center gap-1 text-xs font-medium text-ink border border-line rounded-full px-2.5 py-1 hover:border-teal hover:text-teal"
                      >
                        <Circle className="w-3.5 h-3.5" /> Compareceu
                      </button>
                    )}
                    <button onClick={() => openSubstitute(s)} className="inline-flex items-center gap-1 text-xs text-muted hover:text-purple" title="Substituir">
                      <Repeat className="w-3.5 h-3.5" /> Substituir
                    </button>
                    <button onClick={() => handleRemoveStaff(s.id)} className="text-muted hover:text-danger" aria-label="Remover da equipe">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </Can>
                </div>
              </li>
            ))}
            {activeStaff.length === 0 && <p className="text-sm text-muted py-2">Nenhum funcionário escalado ainda.</p>}
          </ul>

          {substitutedStaff.length > 0 && (
            <div className="mb-4">
              <p className="text-xs font-semibold text-muted uppercase tracking-wide mb-1.5">Substituições</p>
              <ul className="space-y-1.5">
                {substitutedStaff.map((s) => (
                  <li key={s.id} className="text-xs text-muted bg-paper rounded-lg px-3 py-2">
                    <span className="line-through">{s.name}</span> ({s.role}) foi substituído(a) por{' '}
                    <strong className="text-ink">{s.substitutedByName}</strong>
                    {s.substitutionReason && <> — motivo: {s.substitutionReason}</>}
                  </li>
                ))}
              </ul>
            </div>
          )}

          <Can permission="action:festa.equipe">
            <div className="border-t border-line pt-4">
              <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                <p className="text-sm font-semibold">Montar equipe</p>
                <button onClick={() => setShowNewMember(true)} className="inline-flex items-center gap-1 text-xs font-medium text-purple">
                  <UserPlus className="w-3.5 h-3.5" /> Cadastrar funcionário novo
                </button>
              </div>
              <p className="text-xs text-muted mb-3">Marque quem vai trabalhar nesta festa, ajuste a função e clique em "Escalar equipe".</p>
              {availableMembers.length === 0 ? (
                <p className="text-sm text-muted py-2">
                  {staffMembers.length === 0 ? 'Nenhum funcionário cadastrado ainda.' : 'Todos os funcionários cadastrados já estão nesta festa.'}
                </p>
              ) : (
                <ul className="divide-y divide-line border border-line rounded-lg mb-3 max-h-80 overflow-y-auto">
                  {availableMembers.map((m) => {
                    const selected = m.id in rosterSelection
                    return (
                      <li key={m.id} className={`flex items-center gap-3 px-3 py-2 ${selected ? 'bg-purple-light/60' : ''}`}>
                        <label className="flex items-center gap-2 flex-1 min-w-0 cursor-pointer">
                          <input type="checkbox" checked={selected} onChange={() => toggleRosterMember(m)} />
                          <span className="text-sm truncate">{m.name}</span>
                        </label>
                        <input
                          value={selected ? rosterSelection[m.id] : m.defaultRole ?? ''}
                          disabled={!selected}
                          onChange={(e) => setRosterSelection((prev) => ({ ...prev, [m.id]: e.target.value }))}
                          placeholder="Função"
                          className="w-36 border border-line rounded-lg px-2 py-1 text-xs disabled:bg-paper disabled:text-muted"
                        />
                        <label className="flex items-center gap-1 text-xs text-muted" title="Valor por hora deste funcionário (usado para sugerir o pagamento quando ele comparece)">
                          R$
                          <input
                            key={`${m.id}-${m.hourlyRate ?? ''}`}
                            defaultValue={m.hourlyRate != null ? String(m.hourlyRate).replace('.', ',') : ''}
                            onBlur={(e) => salvarValorHora(m, e.target.value)}
                            onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur() }}
                            inputMode="decimal"
                            placeholder="0,00"
                            aria-label={`Valor por hora de ${m.name}`}
                            className="w-16 border border-line rounded-lg px-2 py-1 text-xs text-right"
                          />
                          /h
                        </label>
                      </li>
                    )
                  })}
                </ul>
              )}
              <Button onClick={handleEscalarEquipe} disabled={escalando || Object.keys(rosterSelection).length === 0}>
                <Users className="w-4 h-4" /> {escalando ? 'Escalando...' : `Escalar equipe${Object.keys(rosterSelection).length ? ` (${Object.keys(rosterSelection).length})` : ''}`}
              </Button>
            </div>
          </Can>
        </Card></Peca>
      )}

      {tab === 'estoque' && (
        <Peca id="checklist"><Card title="Checklist de consumo pós-festa">
          <p className="text-xs text-muted mb-4">
            Preencha o que foi consumido de verdade nesta festa — a quantidade lançada aqui já desconta
            automaticamente do estoque da unidade. A lista é a mesma cadastrada em "Estoque": qualquer item novo que
            você adicionar lá para esta unidade aparece aqui sozinho.
          </p>
          <Can permission="action:festa.consumo_pos_festa">
            <form onSubmit={handleSaveConsumption} className="space-y-3 mb-5">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-xs text-muted">Vou informar:</span>
                <div className="inline-flex rounded-lg border border-line p-0.5">
                  {([
                    ['consumido', 'O que foi consumido'],
                    ['sobrou', 'O que sobrou no estoque'],
                  ] as const).map(([k, label]) => (
                    <button
                      key={k}
                      type="button"
                      onClick={() => setConsumoModo(k)}
                      className={`px-2.5 h-8 rounded-md text-xs font-medium ${consumoModo === k ? 'bg-purple text-white' : 'text-ink/70 hover:bg-paper'}`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
                {consumoModo === 'sobrou' && (
                  <span className="text-[11px] text-muted">Conte o que ficou no estoque depois da festa. O sistema calcula o consumido (estoque − o que sobrou). Item em branco não é contado.</span>
                )}
              </div>
              {unitInventoryItems.length === 0 ? (
                <p className="text-sm text-muted">Nenhum item cadastrado no estoque desta unidade ainda.</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {unitInventoryItems.map((item) => (
                    <div key={item.id}>
                      <label className="block text-xs text-muted mb-1">
                        {item.name} (tem {item.quantity} {item.unitOfMeasure} em estoque){consumoModo === 'sobrou' ? ' — quanto sobrou?' : ''}
                      </label>
                      <input
                        type="text"
                        inputMode="decimal"
                        value={consumptionForm[item.id] ?? ''}
                        onChange={(e) => setConsumptionForm((prev) => ({ ...prev, [item.id]: e.target.value }))}
                        placeholder="0"
                        className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                      />
                      {consumoModo === 'consumido' && (parseDecimal(consumptionForm[item.id] ?? '') || 0) > item.quantity && (
                        <p className="text-[11px] text-amber mt-0.5">Maior que o estoque: o estoque vai a zero (nunca fica negativo).</p>
                      )}
                      {consumoModo === 'sobrou' && (consumptionForm[item.id] ?? '').trim() !== '' && (
                        consumoDoItem(item).invalido ? (
                          <p className="text-[11px] text-danger mt-0.5">Sobrou mais do que tinha no estoque — confira.</p>
                        ) : (
                          <p className="text-[11px] text-teal mt-0.5">Consumido: {consumoDoItem(item).qty} {item.unitOfMeasure}</p>
                        )
                      )}
                    </div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-line">
                <div>
                  <label className="block text-xs text-muted mb-1">Outros — descrição</label>
                  <input
                    type="text"
                    value={outroDesc}
                    onChange={(e) => setOutroDesc(e.target.value)}
                    placeholder="O que mais foi consumido?"
                    className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs text-muted mb-1">Outros — quantidade</label>
                  <input
                    type="text"
                    inputMode="decimal"
                    value={outroQtd}
                    onChange={(e) => setOutroQtd(e.target.value)}
                    placeholder="0"
                    className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                  />
                </div>
              </div>
              <p className="text-xs text-muted">
                "Outros" fica registrado no histórico, mas como não é um item específico do estoque, não desconta nada
                automaticamente.
              </p>

              <Button type="submit" disabled={savingConsumption}>
                {savingConsumption ? 'Salvando...' : 'Salvar consumo'}
              </Button>
            </form>
          </Can>

          {(() => {
            const convidados = (festa.convidados ?? 0) + (festa.courtesyGuests ?? 0)
            const custoTotal = consumoPosFesta.reduce((s, c) => s + (c.totalCost ?? 0), 0)
            const semCusto = consumoPosFesta.filter((c) => c.hasInventoryLink && c.noCost).length
            return (
              <div className="mb-4 grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="bg-paper rounded-lg px-3 py-2">
                  <p className="text-xs text-muted">Custo dos insumos (estoque)</p>
                  <p className="font-display font-semibold">{brl(custoTotal)}</p>
                  {semCusto > 0 && <p className="text-[11px] text-amber">{semCusto} item(ns) sem custo</p>}
                </div>
                <div className="bg-paper rounded-lg px-3 py-2">
                  <p className="text-xs text-muted">Convidados usados no cálculo</p>
                  <p className="font-display font-semibold">{convidados > 0 ? convidados : '—'}</p>
                  <p className="text-[11px] text-muted">{convidados > 0 ? 'contratados + cortesias' : 'sem nº de convidados: não entra nas médias'}</p>
                </div>
                <div className="bg-paper rounded-lg px-3 py-2">
                  <p className="text-xs text-muted">Custo de insumos por convidado</p>
                  <p className="font-display font-semibold">{convidados > 0 ? brl(custoTotal / convidados) : '—'}</p>
                </div>
              </div>
            )
          })()}

          <Can permission="action:festa.consumo_pos_festa">
            <div className="mb-4 flex flex-wrap items-center gap-2 text-sm">
              {festa.consumptionFinalized ? (
                <>
                  <Badge tone="teal">Consumo finalizado</Badge>
                  <button onClick={() => handleConsumptionStatus(false, festa.excludeFromAverages, festa.excludeReason)} className="text-xs text-muted hover:text-purple">Reabrir</button>
                </>
              ) : (
                <Button variant="secondary" className="text-xs px-3 py-1.5" onClick={() => handleConsumptionStatus(true, festa.excludeFromAverages, festa.excludeReason)}>
                  Marcar consumo como finalizado
                </Button>
              )}
              {festa.excludeFromAverages ? (
                <>
                  <Badge tone="amber">Fora das médias{festa.excludeReason ? `: ${festa.excludeReason}` : ''}</Badge>
                  <button onClick={() => handleConsumptionStatus(festa.consumptionFinalized, false, null)} className="text-xs text-muted hover:text-purple">Voltar a contar</button>
                </>
              ) : excludeDraft !== null ? (
                <span className="flex items-center gap-2">
                  <input autoFocus value={excludeDraft} onChange={(e) => setExcludeDraft(e.target.value)} placeholder="Motivo (ex: consumo atípico)" className="border border-line rounded-lg px-2 py-1 text-xs" />
                  <button disabled={!excludeDraft.trim()} onClick={() => handleConsumptionStatus(festa.consumptionFinalized, true, excludeDraft.trim())} className="text-xs text-purple font-medium disabled:opacity-40">Salvar</button>
                  <button onClick={() => setExcludeDraft(null)} className="text-xs text-muted">Cancelar</button>
                </span>
              ) : (
                <button onClick={() => setExcludeDraft('')} className="text-xs text-muted hover:text-purple">Excluir das médias de consumo</button>
              )}
            </div>
            <p className="text-[11px] text-muted -mt-2 mb-4">
              Só festas com "Consumo finalizado" entram nas médias de consumo por convidado (Estoque → Consumo por convidado). O custo é só informativo: aparece no Lucro por festa e não mexe no caixa.
            </p>
          </Can>

          <p className="text-sm font-semibold mb-2">Histórico desta festa</p>
          <ul className="divide-y divide-line">
            {consumoPosFesta.map((c) => (
              <li key={c.id} className="py-2.5 flex items-center justify-between text-sm gap-3">
                {editingConsumptionId === c.id ? (
                  <div className="flex items-center gap-2 flex-1">
                    <span className="text-muted">{c.itemName} —</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      autoFocus
                      value={editingConsumptionValue}
                      onChange={(e) => setEditingConsumptionValue(e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') handleSaveEditConsumption(c.id)
                        if (e.key === 'Escape') setEditingConsumptionId(null)
                      }}
                      className="w-24 border border-line rounded-lg px-2 py-1 text-sm"
                    />
                    <button onClick={() => handleSaveEditConsumption(c.id)} className="text-xs text-purple font-medium">
                      Salvar
                    </button>
                    <button onClick={() => setEditingConsumptionId(null)} className="text-xs text-muted">
                      Cancelar
                    </button>
                  </div>
                ) : (
                  <>
                    <span>
                      {c.itemName} — {c.quantity}
                      {!c.hasInventoryLink && <span className="text-xs text-muted"> (não descontou do estoque)</span>}
                      {c.hasInventoryLink && (
                        <span className="block text-xs text-muted">
                          {c.noCost || c.totalCost == null ? 'sem custo' : `custo ${brl(c.totalCost)}`}
                          {(() => {
                            const g = (festa.convidados ?? 0) + (festa.courtesyGuests ?? 0)
                            if (g <= 0) return null
                            const porConv = c.quantity / g
                            return ` · ${porConv.toLocaleString('pt-BR', { maximumFractionDigits: 3 })} por convidado${c.totalCost != null && !c.noCost ? ` (${brl(c.totalCost / g)})` : ''}`
                          })()}
                        </span>
                      )}
                    </span>
                    <Can permission="action:festa.consumo_pos_festa">
                      <div className="flex items-center gap-3 shrink-0">
                        <button onClick={() => startEditConsumption(c)} className="text-muted hover:text-purple" aria-label="Editar quantidade">
                          <Pencil className="w-3.5 h-3.5" />
                        </button>
                        <button onClick={() => handleUndoConsumption(c.id)} className="text-xs text-muted hover:text-danger">
                          Desfazer
                        </button>
                      </div>
                    </Can>
                  </>
                )}
              </li>
            ))}
            {stockConsumption.length === 0 && <p className="text-sm text-muted py-2">Nada lançado ainda.</p>}
          </ul>
        </Card></Peca>
      )}

      {showCancelModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setShowCancelModal(false)} />
          <div className="relative w-full max-w-md bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto overscroll-contain">
            <h2 className="text-lg font-display font-semibold mb-1">Cancelar festa</h2>
            <p className="text-sm text-muted mb-4">
              Já foi pago {currency(totalPago)} até agora. Defina a multa retida para calcular o valor a devolver.
            </p>
            <form onSubmit={(e) => handleConfirmCancel(e)} className="space-y-3">
              <div>
                <label className="block text-xs text-muted mb-1">Motivo do cancelamento</label>
                <input
                  type="text"
                  value={cancelReason}
                  onChange={(e) => setCancelReason(e.target.value)}
                  placeholder="Ex: Cliente desistiu, mudança de data..."
                  className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Multa retida (%)</label>
                <input
                  type="number"
                  min={0}
                  max={100}
                  value={cancelFeePercent}
                  onChange={(e) => setCancelFeePercent(e.target.value)}
                  className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Valor devolvido ao cliente (R$)</label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={refundValue}
                  onChange={(e) => setRefundValue(e.target.value)}
                  className="w-full border border-line rounded-lg px-3 py-2 text-sm"
                />
                <p className="text-[11px] text-muted mt-1">
                  Pela multa de {Math.min(100, Math.max(0, Number(cancelFeePercent) || 0))}%: {brl(Math.round(totalPago * (1 - Math.min(100, Math.max(0, Number(cancelFeePercent) || 0)) / 100) * 100) / 100)}.{' '}
                  <button
                    type="button"
                    className="text-purple font-medium"
                    onClick={() => setRefundValue(String(Math.round(totalPago * (1 - Math.min(100, Math.max(0, Number(cancelFeePercent) || 0)) / 100) * 100) / 100).replace('.', ','))}
                  >
                    Usar esse valor
                  </button>
                </p>
              </div>
              {(parseDecimal(refundValue) || 0) > 0 && (
                <div className="border-t border-line pt-3 space-y-2">
                  <p className="text-xs text-muted">O valor devolvido vira uma saída "Estorno" no Financeiro da unidade.</p>
                  <div className="flex gap-2">
                    <button type="button" onClick={() => setRefundPaid(true)} className={`px-3 py-1.5 rounded-lg text-sm border ${refundPaid ? 'bg-purple text-white border-purple' : 'border-line'}`}>Já devolvi</button>
                    <button type="button" onClick={() => setRefundPaid(false)} className={`px-3 py-1.5 rounded-lg text-sm border ${!refundPaid ? 'bg-purple text-white border-purple' : 'border-line'}`}>Ainda não devolvi</button>
                  </div>
                  {refundPaid ? (
                    <div className="grid grid-cols-2 gap-2">
                      <select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value as PaymentMethod)} aria-label="Forma da devolução" className="border border-line rounded-lg px-2 py-2 text-sm">
                        {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABEL[m]}</option>)}
                      </select>
                      <input type="date" value={refundDate} onChange={(e) => setRefundDate(e.target.value)} aria-label="Data da devolução" className="border border-line rounded-lg px-2 py-2 text-sm" />
                    </div>
                  ) : (
                    <div>
                      <label className="block text-xs text-muted mb-1">Vencimento da devolução</label>
                      <input type="date" value={refundDueDate} onChange={(e) => setRefundDueDate(e.target.value)} className="w-full border border-line rounded-lg px-2 py-2 text-sm" />
                      <p className="text-[11px] text-muted mt-1">Fica como conta a pagar e só sai do caixa quando for marcada como paga.</p>
                    </div>
                  )}
                </div>
              )}
              {refundDuplicates && (
                <div className="bg-amber-light rounded-lg p-3 text-sm">
                  <p className="font-medium text-amber flex items-center gap-1.5"><AlertTriangle className="w-4 h-4" /> Já existe conta parecida neste mês</p>
                  <ul className="text-xs mt-1 space-y-0.5">
                    {refundDuplicates.map((d, i) => <li key={i}>• {d.description ?? 'Despesa'} — {brl(d.amount)} (venc. {d.due_date.split('-').reverse().join('/')})</li>)}
                  </ul>
                  <p className="text-xs mt-1">Se a devolução já foi lançada à mão, confira antes para não contar duas vezes.</p>
                  <div className="flex gap-2 mt-2">
                    <Button type="button" variant="secondary" onClick={() => setRefundDuplicates(null)}>Voltar</Button>
                    <Button type="button" onClick={(e) => { setRefundDuplicates(null); handleConfirmCancel(e as unknown as FormEvent, true) }}>Cancelar a festa mesmo assim</Button>
                  </div>
                </div>
              )}
              <div className={`flex gap-2 pt-2 ${refundDuplicates ? 'hidden' : ''}`}>
                <Button type="button" variant="secondary" className="flex-1 justify-center" onClick={() => setShowCancelModal(false)}>
                  Voltar
                </Button>
                <Button type="submit" className="flex-1 justify-center !bg-danger hover:!bg-danger">
                  Confirmar cancelamento
                </Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showRefundEdit && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setShowRefundEdit(false)} />
          <div className="relative w-full max-w-md bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto overscroll-contain">
            <h2 className="text-lg font-display font-semibold mb-1">{refundExpense ? 'Editar estorno' : 'Lançar estorno'}</h2>
            <p className="text-sm text-muted mb-4">Atualiza o mesmo lançamento "Estorno" no Financeiro — nunca cria outro. Valor zero remove o estorno.</p>
            <form onSubmit={handleSaveRefund} className="space-y-3">
              <div>
                <label className="block text-xs text-muted mb-1">Valor devolvido (R$)</label>
                <input type="text" inputMode="decimal" value={refundValue} onChange={(e) => setRefundValue(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
              </div>
              <div className="flex gap-2">
                <button type="button" onClick={() => setRefundPaid(true)} className={`px-3 py-1.5 rounded-lg text-sm border ${refundPaid ? 'bg-purple text-white border-purple' : 'border-line'}`}>Já devolvi</button>
                <button type="button" onClick={() => setRefundPaid(false)} className={`px-3 py-1.5 rounded-lg text-sm border ${!refundPaid ? 'bg-purple text-white border-purple' : 'border-line'}`}>Ainda não devolvi</button>
              </div>
              {refundPaid ? (
                <div className="grid grid-cols-2 gap-2">
                  <select value={refundMethod} onChange={(e) => setRefundMethod(e.target.value as PaymentMethod)} aria-label="Forma da devolução" className="border border-line rounded-lg px-2 py-2 text-sm">
                    {PAYMENT_METHODS.map((m) => <option key={m} value={m}>{PAYMENT_METHOD_LABEL[m]}</option>)}
                  </select>
                  <input type="date" value={refundDate} onChange={(e) => setRefundDate(e.target.value)} aria-label="Data da devolução" className="border border-line rounded-lg px-2 py-2 text-sm" />
                </div>
              ) : (
                <input type="date" value={refundDueDate} onChange={(e) => setRefundDueDate(e.target.value)} aria-label="Vencimento da devolução" className="w-full border border-line rounded-lg px-2 py-2 text-sm" />
              )}
              <div className="flex gap-2 pt-2">
                <Button type="button" variant="secondary" className="flex-1 justify-center" onClick={() => setShowRefundEdit(false)}>Voltar</Button>
                <Button type="submit" className="flex-1 justify-center" disabled={savingRefund}>{savingRefund ? 'Salvando...' : 'Salvar'}</Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showDeleteModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setShowDeleteModal(false)} />
          <div className="relative w-full max-w-md bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto overscroll-contain">
            <h2 className="text-lg font-display font-semibold mb-1">Excluir festa</h2>
            <p className="text-sm text-muted mb-4">
              Isso apaga essa festa e tudo relacionado a ela (pagamentos, checklist, contrato) para sempre — não pode
              ser desfeito. Se você só quer liberar a data ou registrar uma desistência, use "Cancelar festa" em vez
              disso, que mantém o histórico.
            </p>
            <div className="flex gap-2 pt-2">
              <Button type="button" variant="secondary" className="flex-1 justify-center" onClick={() => setShowDeleteModal(false)}>
                Voltar
              </Button>
              <Button type="button" className="flex-1 justify-center !bg-danger hover:!bg-danger" onClick={handleDeleteFesta} disabled={deleting}>
                {deleting ? 'Excluindo...' : 'Excluir definitivamente'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {showSwapPackage && festa && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setShowSwapPackage(false)} />
          <div className="relative w-full max-w-md bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto overscroll-contain">
            <h2 className="text-lg font-display font-semibold mb-4">Trocar pacote</h2>
            <div className="space-y-3">
              <div>
                <label className="block text-xs text-muted mb-1">Novo pacote</label>
                <select value={swapPackageId} onChange={(e) => setSwapPackageId(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm">
                  <option value="" disabled>Escolha um pacote...</option>
                  {unitPackages.map((p) => (
                    <option key={p.id} value={p.id}>{p.name}</option>
                  ))}
                </select>
              </div>
              {swapPackageId && swapPackageId !== festa.packageId && (() => {
                const swap = computePackageSwap(swapPackageId)
                if (!swap) return null
                return (
                  <div className="text-sm bg-paper rounded-lg p-3 space-y-1">
                    {swap.oldPackage ? (
                      <div className="flex justify-between"><span className="text-muted">Pacote atual</span><span>{currency(swap.oldPrice ?? 0)}</span></div>
                    ) : (
                      <p className="text-xs text-muted pb-1">
                        Esta festa não tinha pacote vinculado — o valor do pacote passa a ser o preço do pacote novo (não é somado).
                      </p>
                    )}
                    <div className="flex justify-between"><span className="text-muted">Pacote novo</span><span>{currency(swap.newPrice)}</span></div>
                    <div className="flex justify-between"><span className="text-muted">Valor atual da festa</span><span>{currency(festa.valorTotal)}</span></div>
                    <div className="flex justify-between font-semibold pt-1 border-t border-line">
                      <span>Valor da festa depois da troca</span>
                      <span>{currency(swap.newTotalValue)}</span>
                    </div>
                  </div>
                )
              })()}
              <div className="flex gap-2 pt-2">
                <Button type="button" variant="secondary" className="flex-1 justify-center" onClick={() => setShowSwapPackage(false)}>
                  Cancelar
                </Button>
                <Button type="button" className="flex-1 justify-center" onClick={handleSwapPackage} disabled={!swapPackageId || swapPackageId === festa.packageId}>
                  Confirmar troca
                </Button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showEditFornecedoresTemplate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setShowEditFornecedoresTemplate(false)} />
          <div className="relative w-full max-w-lg bg-surface rounded-card p-6 shadow-xl max-h-[85vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-1">
              <h2 className="text-lg font-display font-semibold">Editar mensagem padrão</h2>
              <button onClick={() => setShowEditFornecedoresTemplate(false)} className="text-muted hover:text-ink">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-sm text-muted mb-3">
              Essa mensagem vale pra todas as festas, de qualquer unidade. Pode usar estes campos que o sistema
              preenche sozinho: <code className="text-xs bg-paper px-1 rounded">{'{{horario_entrega}}'}</code>{' '}
              <code className="text-xs bg-paper px-1 rounded">{'{{tema}}'}</code>{' '}
              <code className="text-xs bg-paper px-1 rounded">{'{{aniversariante_idade}}'}</code>{' '}
              <code className="text-xs bg-paper px-1 rounded">{'{{observacao}}'}</code>
            </p>
            <textarea
              value={editingFornecedoresTemplate}
              onChange={(e) => setEditingFornecedoresTemplate(e.target.value)}
              rows={12}
              className="w-full border border-line rounded-lg px-3 py-2 text-sm font-mono"
            />
            <Button className="w-full justify-center mt-3" onClick={handleSaveFornecedoresTemplate} disabled={savingFornecedoresTemplate}>
              {savingFornecedoresTemplate ? 'Salvando...' : 'Salvar mensagem padrão'}
            </Button>
          </div>
        </div>
      )}

      {fornecedoresMessage && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setFornecedoresMessage(null)} />
          <div className="relative w-full max-w-md bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between mb-3">
              <h2 className="text-lg font-display font-semibold">Confirmar com fornecedores</h2>
              <button onClick={() => setFornecedoresMessage(null)} className="text-muted hover:text-ink">
                <X className="w-5 h-5" />
              </button>
            </div>
            <p className="text-xs text-muted mb-2">
              Copie a mensagem abaixo (clique dentro da caixa que ela já fica selecionada, Ctrl+C) e cole no grupo
              depois de abrir.
            </p>
            <textarea
              readOnly
              value={fornecedoresMessage}
              rows={10}
              onFocus={(e) => e.target.select()}
              className="w-full border border-line rounded-lg px-3 py-2 text-sm mb-3"
            />
            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1 justify-center text-xs" onClick={handleCopyFornecedoresMessage}>
                <Copy className="w-3.5 h-3.5" /> Copiar mensagem
              </Button>
              <Button className="flex-1 justify-center text-xs" onClick={handleAbrirGrupoFornecedores}>
                <Truck className="w-3.5 h-3.5" /> Abrir grupo no WhatsApp
              </Button>
            </div>
            {fornecedoresCopiado && <p className="text-xs text-teal mt-2">Copiado!</p>}
          </div>
        </div>
      )}

      {showEditDados && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setShowEditDados(false)} />
          <div className="relative w-full max-w-md bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-display font-semibold">Editar dados da festa</h2>
              <button onClick={() => setShowEditDados(false)} className="text-muted hover:text-ink">
                <X className="w-5 h-5" />
              </button>
            </div>
            <form onSubmit={handleSaveEditDados} className="space-y-3">
              {unidadesDb.length > 1 && (
                <div>
                  <label className="block text-xs text-muted mb-1" htmlFor="edit-unidade">Unidade</label>
                  <select id="edit-unidade" value={editUnitId} onChange={(e) => escolherUnidadeEdit(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm">
                    {unidadesDb.map((u) => <option key={u.id} value={u.id}>{u.nome}{u.id === festa.unitId ? ' (atual)' : ''}</option>)}
                  </select>
                  {trocandoUnidade && (
                    <div className="mt-2 rounded-lg border border-purple/30 bg-purple-light/40 p-3 space-y-2 text-sm">
                      <p className="font-semibold">A festa vai para {nomeUnidadeDb(editUnitId)}. E o pacote?</p>
                      {festa.packageId ? (
                        <label className={`flex items-start gap-2 ${pacoteAtualGeral === true ? 'cursor-pointer' : 'opacity-60'}`}>
                          <input type="radio" name="pkg-modo" className="mt-1" disabled={pacoteAtualGeral !== true} checked={editPkgModo === 'manter'}
                            onChange={() => { setEditPkgModo('manter'); setEditPkgId(''); setEditValorTotal(String(festa.valorTotal)); setEditConvidados(String(festa.convidados)) }} />
                          <span>
                            Manter o pacote atual ({festa.packageName ?? 'sem nome'})
                            {pacoteAtualGeral !== true && <span className="block text-xs text-muted">{pacoteAtualGeral === false ? `Este pacote é só de ${festa.unidadeNome}.` : 'Conferindo o pacote...'}</span>}
                            {pacoteAtualGeral === true && <span className="block text-xs text-muted">Vale para as duas unidades. O valor da festa não muda.</span>}
                          </span>
                        </label>
                      ) : (
                        <p className="text-xs text-muted">A festa não tem pacote definido. Se quiser, escolha um da nova unidade.</p>
                      )}
                      <label className="flex items-start gap-2 cursor-pointer">
                        <input type="radio" name="pkg-modo" className="mt-1" checked={editPkgModo === 'trocar'} onChange={() => setEditPkgModo('trocar')} />
                        <span>Trocar por um pacote de {nomeUnidadeDb(editUnitId)}</span>
                      </label>
                      {editPkgModo === 'trocar' && (
                        pacotesDestino == null ? <p className="text-xs text-muted">Carregando os pacotes...</p>
                          : pacotesDestino.length === 0 ? <p className="text-xs text-danger">Nenhum pacote ativo nesta unidade para a data da festa.</p>
                          : (
                            <select value={editPkgId} onChange={(e) => escolherPacoteDestino(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm bg-surface" aria-label="Pacote da nova unidade">
                              <option value="">Escolha o pacote...</option>
                              {pacotesDestino.map((p) => <option key={p.id} value={p.id}>{p.name} · {brl(packagePriceForDate(p, editData || festa.eventDateIso))}</option>)}
                            </select>
                          )
                      )}
                      {editPkgModo === 'trocar' && editPkgId && (
                        <p className="text-xs text-purple-dark">O valor total e os convidados abaixo já foram ajustados para o pacote novo ({brl(festa.valorTotal)} → {brl(Number(editValorTotal) || 0)}). Confira antes de salvar.</p>
                      )}
                      {stockConsumption.length > 0 && <p className="text-xs text-amber">O consumo de estoque e as vendas no bar já lançados continuam em {festa.unidadeNome}.</p>}
                      <p className="text-xs text-muted">Os custos fixos da festa passam a ser os da nova unidade automaticamente.</p>
                    </div>
                  )}
                </div>
              )}
              <div>
                <label className="block text-xs text-muted mb-1">Data do evento</label>
                <input type="date" value={editData} onChange={(e) => setEditData(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-muted mb-1">Início</label>
                  <input type="time" value={editInicio} onChange={(e) => setEditInicio(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs text-muted mb-1">Fim</label>
                  <input type="time" value={editFim} onChange={(e) => setEditFim(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
                </div>
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Festa cadastrada por (vale para a comissão)</label>
                <select value={editCadastradaPor} onChange={(e) => setEditCadastradaPor(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm">
                  <option value="">Não informado</option>
                  {usuariosAtivos.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                  {cadastradaPor.id && !usuariosAtivos.some((u) => u.id === cadastradaPor.id) && (
                    <option value={cadastradaPor.id}>{cadastradaPor.name ?? 'Usuário'} (inativo)</option>
                  )}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-muted mb-1">Tipo de evento</label>
                  <select value={editTipoEvento} onChange={(e) => setEditTipoEvento(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm">
                    {EVENT_TYPES.map((t) => (
                      <option key={t} value={t}>{t}</option>
                    ))}
                  </select>
                  {editTipoEvento === 'Outro' && (
                    <input
                      type="text"
                      value={editTipoEventoOutro}
                      onChange={(e) => setEditTipoEventoOutro(e.target.value)}
                      placeholder="Qual tipo de evento?"
                      className="w-full border border-line rounded-lg px-3 py-2 text-sm mt-2"
                    />
                  )}
                </div>
                <div>
                  <label className="block text-xs text-muted mb-1">Convidados</label>
                  <input type="number" min={0} value={editConvidados} onChange={(e) => setEditConvidados(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-muted mb-1">Valor total</label>
                  <input type="number" min={0} value={editValorTotal} onChange={(e) => setEditValorTotal(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs text-muted mb-1">Convidados de cortesia</label>
                  <input type="number" min={0} value={editCortesia} onChange={(e) => setEditCortesia(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
                </div>
              </div>
              <div className="grid grid-cols-3 gap-3">
                <div className="col-span-2">
                  <label className="block text-xs text-muted mb-1" htmlFor="edit-child-name">Aniversariante</label>
                  <input id="edit-child-name" value={editChildName} onChange={(e) => setEditChildName(e.target.value)} placeholder="Nome" className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
                </div>
                <div>
                  <label className="block text-xs text-muted mb-1" htmlFor="edit-child-age">Idade que vai fazer</label>
                  <input id="edit-child-age" type="number" min={0} value={editChildAge} onChange={(e) => setEditChildAge(e.target.value)} placeholder="Anos" className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
                </div>
              </div>
              {editKids.map((k, i) => (
                <div key={k.id} className="grid grid-cols-3 gap-3">
                  <div className="col-span-2">
                    <label className="block text-xs text-muted mb-1">Outro aniversariante</label>
                    <input value={k.name} onChange={(e) => setEditKids((prev) => prev.map((x, j) => (j === i ? { ...x, name: e.target.value } : x)))} className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
                  </div>
                  <div>
                    <label className="block text-xs text-muted mb-1">Idade</label>
                    <input type="number" min={0} value={k.age} onChange={(e) => setEditKids((prev) => prev.map((x, j) => (j === i ? { ...x, age: e.target.value } : x)))} className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
                  </div>
                </div>
              ))}
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-muted mb-1">Desconto</label>
                  <select value={editDescontoTipo} onChange={(e) => setEditDescontoTipo(e.target.value as DiscountType | '')} className="w-full border border-line rounded-lg px-3 py-2 text-sm">
                    <option value="">Sem desconto</option>
                    <option value="percentual">Percentual (%)</option>
                    <option value="valor_fixo">Valor fixo (R$)</option>
                  </select>
                </div>
                {editDescontoTipo && (
                  <div>
                    <label className="block text-xs text-muted mb-1">Valor do desconto</label>
                    <input type="number" min={0} value={editDescontoValor} onChange={(e) => setEditDescontoValor(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
                  </div>
                )}
              </div>
              <Button type="submit" className="w-full justify-center mt-2" disabled={savingEditDados}>
                {savingEditDados ? 'Salvando...' : 'Salvar alterações'}
              </Button>
            </form>
          </div>
        </div>
      )}

      {showReviewModal && (
        <SendReviewModal
          reservationId={festa.id}
          clienteNome={festa.cliente}
          phone={festa.clientPhone}
          unitName={festa.unidadeNome}
          googleReviewLink={festa.googleReviewLink}
          onClose={() => setShowReviewModal(false)}
          onSent={() => {
            loadContactHistory(festa.cliente)
            setShowReviewModal(false)
          }}
        />
      )}

      {guestListFullscreen && guestListToken && (
        <div className="fixed inset-0 z-50 bg-surface overflow-y-auto p-4 sm:p-8">
          <div className="max-w-2xl mx-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-display font-semibold">Lista de convidados</h2>
              <button onClick={() => setGuestListFullscreen(false)} className="text-muted hover:text-danger" aria-label="Fechar tela cheia">
                <X className="w-5 h-5" />
              </button>
            </div>
            {renderGuestListBody(true)}
          </div>
        </div>
      )}

      {showNewMember && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setShowNewMember(false)} />
          <div className="relative w-full max-w-sm bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto overscroll-contain">
            <h2 className="text-lg font-display font-semibold mb-4">Cadastrar funcionário</h2>
            <form onSubmit={handleCreateMember} className="space-y-3">
              <div>
                <label className="block text-xs text-muted mb-1">Nome</label>
                <input required value={newMemberName} onChange={(e) => setNewMemberName(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Telefone (opcional)</label>
                <input value={newMemberPhone} onChange={(e) => setNewMemberPhone(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Função mais comum (opcional)</label>
                <input value={newMemberRole} onChange={(e) => setNewMemberRole(e.target.value)} placeholder="Ex: Garçom, Monitora" className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Valor por hora (opcional)</label>
                <input value={newMemberRate} onChange={(e) => setNewMemberRate(e.target.value)} inputMode="decimal" placeholder="Ex: 25,00" className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
                <p className="text-[11px] text-muted mt-1">Quando ele comparecer, o pagamento sugerido é o valor por hora × a duração da festa. Dá para mudar na hora, se ele receber diferente.</p>
              </div>
              <p className="text-xs text-muted">Ele fica salvo para as próximas festas e já vem marcado para esta.</p>
              <div className="flex gap-2 pt-1">
                <Button type="button" variant="secondary" className="flex-1 justify-center" onClick={() => setShowNewMember(false)}>Cancelar</Button>
                <Button type="submit" className="flex-1 justify-center">Cadastrar</Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {payRows && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setPayRows(null)} />
          <div className="relative w-full max-w-md bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto">
            <h2 className="text-lg font-display font-semibold mb-1">Lançar pagamento da equipe?</h2>
            <p className="text-sm text-muted mb-4">
              Os valores marcados entram nos custos desta festa. Ajuste se algum for diferente.
            </p>
            <ul className="space-y-2 mb-4">
              {payRows.map((r, idx) => (
                <li key={r.assignmentId} className="flex items-center gap-3">
                  <input
                    type="checkbox"
                    checked={r.include}
                    onChange={(e) => setPayRows((prev) => prev && prev.map((x, i) => (i === idx ? { ...x, include: e.target.checked } : x)))}
                  />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium truncate">{r.name}</p>
                    <p className="text-xs text-muted">{r.role}</p>
                    <p className="text-[11px] text-muted">{r.conta}</p>
                  </div>
                  <div className="flex items-center gap-1">
                    <span className="text-xs text-muted">R$</span>
                    <input
                      type="text"
                      inputMode="decimal"
                      value={r.amount}
                      disabled={!r.include}
                      onChange={(e) => setPayRows((prev) => prev && prev.map((x, i) => (i === idx ? { ...x, amount: e.target.value } : x)))}
                      className="w-20 border border-line rounded-lg px-2 py-1 text-sm text-right disabled:bg-paper"
                    />
                  </div>
                </li>
              ))}
            </ul>
            <p className="text-sm font-medium mb-4 text-right">
              Total: {currency(payRows.filter((r) => r.include).reduce((sum, r) => sum + parseDecimal(r.amount), 0))}
            </p>
            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1 justify-center" onClick={() => setPayRows(null)}>Não lançar agora</Button>
              <Button className="flex-1 justify-center" disabled={savingPay} onClick={handleConfirmPay}>
                {savingPay ? 'Lançando...' : 'Confirmar'}
              </Button>
            </div>
          </div>
        </div>
      )}

      {undoAttendance && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setUndoAttendance(null)} />
          <div className="relative w-full max-w-sm bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto overscroll-contain">
            <h2 className="text-lg font-display font-semibold mb-1">Desfazer presença de {undoAttendance.name}?</h2>
            <p className="text-sm text-muted mb-4">
              O pagamento de {currency(costs.find((c) => c.id === undoAttendance.paymentCostId)?.amount ?? 0)} que já foi lançado
              nos custos desta festa também será removido.
            </p>
            <div className="flex gap-2">
              <Button variant="secondary" className="flex-1 justify-center" onClick={() => setUndoAttendance(null)}>Cancelar</Button>
              <Button className="flex-1 justify-center" onClick={handleConfirmUndoAttended}>Desfazer e remover pagamento</Button>
            </div>
          </div>
        </div>
      )}

      {substituting && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setSubstituting(null)} />
          <div className="relative w-full max-w-sm bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto overscroll-contain">
            <h2 className="text-lg font-display font-semibold mb-1">Substituir {substituting.name}</h2>
            <p className="text-sm text-muted mb-4">Fica registrado quem substituiu e o motivo.</p>
            <form onSubmit={handleConfirmSubstitute} className="space-y-3">
              <div>
                <label className="block text-xs text-muted mb-1">Substituto</label>
                <select required value={subMemberId} onChange={(e) => setSubMemberId(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm">
                  <option value="" disabled>Escolha...</option>
                  {availableMembers.map((m) => (
                    <option key={m.id} value={m.id}>{m.name}</option>
                  ))}
                  <option value="__novo__">+ Pessoa nova (cadastrar)</option>
                </select>
              </div>
              {subMemberId === '__novo__' && (
                <div>
                  <label className="block text-xs text-muted mb-1">Nome do substituto</label>
                  <input required value={subNewName} onChange={(e) => setSubNewName(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
                </div>
              )}
              <div>
                <label className="block text-xs text-muted mb-1">Função</label>
                <input value={subRole} onChange={(e) => setSubRole(e.target.value)} className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
              </div>
              <div>
                <label className="block text-xs text-muted mb-1">Motivo</label>
                <input required value={subReason} onChange={(e) => setSubReason(e.target.value)} placeholder="Ex: ficou doente, imprevisto" className="w-full border border-line rounded-lg px-3 py-2 text-sm" />
              </div>
              <div className="flex gap-2 pt-1">
                <Button type="button" variant="secondary" className="flex-1 justify-center" onClick={() => setSubstituting(null)}>Cancelar</Button>
                <Button type="submit" className="flex-1 justify-center">Substituir</Button>
              </div>
            </form>
          </div>
        </div>
      )}

      {showNotes && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setShowNotes(false)} />
          <div className="relative w-full max-w-lg bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-display font-semibold">Observações da festa</h2>
              <button onClick={() => setShowNotes(false)} className="text-muted hover:text-danger" aria-label="Fechar">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleAddNote} className="space-y-3 mb-5">
              <textarea
                value={noteBody}
                onChange={(e) => setNoteBody(e.target.value)}
                rows={3}
                placeholder="Escreva uma observação sobre esta festa..."
                className="w-full border border-line rounded-lg px-3 py-2 text-sm"
              />
              <div className="flex items-center justify-between gap-3 flex-wrap">
                <label className="flex items-center gap-2 text-sm cursor-pointer">
                  <input type="checkbox" checked={noteReminderOn} onChange={(e) => setNoteReminderOn(e.target.checked)} />
                  <Bell className="w-3.5 h-3.5 text-purple" /> Ativar lembrete
                </label>
                {noteReminderOn && (
                  <input
                    type="date"
                    value={noteRemindDate}
                    onChange={(e) => setNoteRemindDate(e.target.value)}
                    className="border border-line rounded-lg px-3 py-1.5 text-sm"
                  />
                )}
              </div>
              {noteReminderOn && (
                <p className="text-xs text-muted">
                  A partir dessa data, o lembrete aparece no Painel até alguém marcar como concluído.
                </p>
              )}
              <Button type="submit" disabled={savingNote || !noteBody.trim()} className="w-full justify-center">
                <Plus className="w-4 h-4" /> {savingNote ? 'Salvando...' : 'Adicionar observação'}
              </Button>
            </form>

            <ul className="space-y-3">
              {notes.map((n) => (
                <li key={n.id} className="border border-line rounded-lg p-3">
                  <p className="text-sm whitespace-pre-wrap">{n.body}</p>
                  <div className="flex items-center justify-between gap-2 mt-2 flex-wrap">
                    <p className="text-xs text-muted">
                      {format(parseISO(n.createdAt), 'dd/MM/yyyy HH:mm')}
                      {n.createdByName ? ` · ${n.createdByName}` : ''}
                    </p>
                    <div className="flex items-center gap-3">
                      {editingReminderNoteId === n.id ? (
                        <div className="flex items-center gap-2">
                          <input
                            type="date"
                            value={editingReminderDate}
                            onChange={(e) => setEditingReminderDate(e.target.value)}
                            className="border border-line rounded-lg px-2 py-1 text-xs"
                          />
                          <button
                            onClick={() => editingReminderDate && updateNoteReminder(n.id, editingReminderDate)}
                            disabled={!editingReminderDate}
                            className="text-xs text-purple font-medium disabled:opacity-40"
                          >
                            Salvar
                          </button>
                          <button onClick={() => setEditingReminderNoteId(null)} className="text-xs text-muted">
                            Cancelar
                          </button>
                        </div>
                      ) : n.remindOn ? (
                        <>
                          <span
                            className={`inline-flex items-center gap-1 text-xs font-medium ${
                              n.reminderDone ? 'text-muted line-through' : 'text-purple'
                            }`}
                          >
                            <Bell className="w-3.5 h-3.5" /> {format(parseISO(n.remindOn), 'dd/MM/yyyy')}
                            {n.reminderDone && ' (concluído)'}
                          </span>
                          <button
                            onClick={() => {
                              setEditingReminderNoteId(n.id)
                              setEditingReminderDate(n.remindOn ?? '')
                            }}
                            className="text-muted hover:text-purple"
                            aria-label="Alterar data do lembrete"
                            title="Alterar data do lembrete"
                          >
                            <Pencil className="w-3.5 h-3.5" />
                          </button>
                          <button
                            onClick={() => updateNoteReminder(n.id, null)}
                            className="text-muted hover:text-danger"
                            aria-label="Desativar lembrete"
                            title="Desativar lembrete"
                          >
                            <BellOff className="w-3.5 h-3.5" />
                          </button>
                        </>
                      ) : (
                        <button
                          onClick={() => {
                            setEditingReminderNoteId(n.id)
                            setEditingReminderDate('')
                          }}
                          className="inline-flex items-center gap-1 text-xs text-muted hover:text-purple"
                        >
                          <Bell className="w-3.5 h-3.5" /> Ativar lembrete
                        </button>
                      )}
                      <button onClick={() => handleRemoveNote(n.id)} className="text-muted hover:text-danger" aria-label="Remover observação">
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </li>
              ))}
              {notes.length === 0 && <p className="text-sm text-muted text-center py-2">Nenhuma observação ainda.</p>}
            </ul>
          </div>
        </div>
      )}

      {showClientData && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div className="absolute inset-0 bg-ink/40" onClick={() => setShowClientData(false)} />
          <div className="relative w-full max-w-md bg-surface rounded-card p-6 shadow-xl max-h-[90vh] overflow-y-auto overscroll-contain">
            <div className="flex items-center justify-between mb-4">
              <h2 className="text-lg font-display font-semibold">Dados do contratante</h2>
              <button onClick={() => setShowClientData(false)} className="text-muted hover:text-danger" aria-label="Fechar">
                <X className="w-5 h-5" />
              </button>
            </div>
            {loadingClientData ? (
              <p className="text-sm text-muted py-4 text-center">Carregando...</p>
            ) : !clientData ? (
              <p className="text-sm text-muted py-4 text-center">Não foi possível carregar os dados do cliente.</p>
            ) : (
              <dl className="space-y-2.5 text-sm">
                <div className="flex justify-between gap-3">
                  <dt className="text-muted shrink-0">Nome</dt>
                  <dd className="font-medium text-right">{clientData.name}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted shrink-0">Telefone</dt>
                  <dd className="font-medium text-right">{clientData.phone || '—'}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted shrink-0">Email</dt>
                  <dd className="font-medium text-right">{clientData.email || '—'}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted shrink-0">CPF</dt>
                  <dd className="font-medium text-right">{clientData.cpf || '—'}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted shrink-0">Data de nascimento</dt>
                  <dd className="font-medium text-right">
                    {clientData.birthday ? format(parseISO(clientData.birthday), 'dd/MM/yyyy') : '—'}
                  </dd>
                </div>
                <div className="flex justify-between gap-3 pt-2.5 border-t border-line">
                  <dt className="text-muted shrink-0">Endereço</dt>
                  <dd className="font-medium text-right">
                    {clientData.street
                      ? `${clientData.street}${clientData.addressNumber ? ', ' + clientData.addressNumber : ''}`
                      : '—'}
                    {clientData.neighborhood && <><br />{clientData.neighborhood}</>}
                    {(clientData.city || clientData.state) && (
                      <>
                        <br />
                        {clientData.city}
                        {clientData.city && clientData.state ? ' - ' : ''}
                        {clientData.state}
                      </>
                    )}
                    {clientData.cep && <><br />CEP {clientData.cep}</>}
                  </dd>
                </div>
                <div className="flex justify-between gap-3 pt-2.5 border-t border-line">
                  <dt className="text-muted shrink-0">Aniversariante</dt>
                  <dd className="font-medium text-right">{clientData.childName || '—'}</dd>
                </div>
                <div className="flex justify-between gap-3">
                  <dt className="text-muted shrink-0">Data de nascimento (filho)</dt>
                  <dd className="font-medium text-right">
                    {clientData.childBirthday ? format(parseISO(clientData.childBirthday), 'dd/MM/yyyy') : '—'}
                  </dd>
                </div>
                <div className="flex justify-between gap-3 pt-2.5 border-t border-line">
                  <dt className="text-muted shrink-0">Origem</dt>
                  <dd className="font-medium text-right">{clientData.source || '—'}</dd>
                </div>
                {clientData.notes && (
                  <div className="pt-2.5 border-t border-line">
                    <dt className="text-muted mb-1">Observações</dt>
                    <dd>{clientData.notes}</dd>
                  </div>
                )}
              </dl>
            )}
          </div>
        </div>
      )}
    </div>
  )
}
