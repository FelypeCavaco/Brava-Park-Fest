// Peças da casa: o que cada casa usa ou não usa, montado pelo administrador do
// Festou (Plataforma → Casas → Montar a casa). Diferente das funções do plano:
// desligar uma peça não muda a mensalidade, é só a casa não trabalhar com ela.
// Tudo começa ligado — a Brava e as casas atuais ficam exatamente como estão.
// A lista desligada fica em companies.pecas_off.

export type GrupoPeca = 'portal' | 'festa' | 'telas'

export interface Peca {
  id: string
  label: string
  descricao: string
  grupo: GrupoPeca
  // onde a peça aparece (o que some quando desliga)
  onde: string[]
}

export const GRUPOS_PECA: { id: GrupoPeca; titulo: string; ajuda: string }[] = [
  { id: 'portal', titulo: 'Portal da família', ajuda: 'O que a família vê e faz pelo link da festa.' },
  { id: 'festa', titulo: 'Central da festa', ajuda: 'Os quadros e abas dentro de cada festa.' },
  { id: 'telas', titulo: 'Telas do sistema', ajuda: 'Itens do menu. As funções do plano aparecem com o cadeado quando o plano não inclui.' },
]

export const PECAS: Peca[] = [
  // ---- portal da família ----
  { id: 'cardapio', grupo: 'portal', label: 'Cardápio', descricao: 'A família escolhe o cardápio pelo portal, com prazo.', onde: ['Portal', 'Central da festa', 'Pacotes', 'Pendências'] },
  { id: 'convidados', grupo: 'portal', label: 'Lista de convidados', descricao: 'A família envia os nomes e a recepção confere na entrada.', onde: ['Portal', 'Central da festa', 'Pendências'] },
  { id: 'pagamento_portal', grupo: 'portal', label: 'Pagamento pelo portal', descricao: 'Pix com QR code e o botão "Já paguei". Desligado, o portal só mostra o saldo.', onde: ['Portal'] },
  { id: 'musica', grupo: 'portal', label: 'Música da festa', descricao: 'A família envia a playlist ou deixa a equipe escolher.', onde: ['Portal', 'Central da festa', 'Unidades'] },
  { id: 'contrato', grupo: 'portal', label: 'Contrato', descricao: 'Contrato gerado pelo sistema, no portal e na tela Contratos.', onde: ['Portal', 'Central da festa', 'Menu'] },
  { id: 'programacao', grupo: 'portal', label: 'Programação da festa', descricao: 'O roteiro sugerido com os horários (parabéns, pratos, bolo).', onde: ['Portal', 'Unidades'] },
  { id: 'regras', grupo: 'portal', label: 'Regras da casa', descricao: 'As regras cadastradas na unidade.', onde: ['Portal', 'Unidades'] },
  { id: 'chegar', grupo: 'portal', label: 'Como chegar', descricao: 'Endereço e rota até a casa.', onde: ['Portal'] },
  { id: 'falar_equipe', grupo: 'portal', label: 'Falar com a equipe', descricao: 'Botão para chamar a casa no WhatsApp.', onde: ['Portal'] },
  { id: 'avaliacao', grupo: 'portal', label: 'Avaliar a festa', descricao: 'A família dá notas depois da festa.', onde: ['Portal'] },
  { id: 'historico_portal', grupo: 'portal', label: 'Histórico de alterações', descricao: 'Tudo o que foi feito no portal, com data.', onde: ['Portal'] },
  // ---- central da festa ----
  { id: 'convidados_a_mais', grupo: 'festa', label: 'Convidados a mais', descricao: 'Vender pessoas além do pacote, antes ou no dia.', onde: ['Central da festa', 'Pacotes'] },
  { id: 'itens_extras', grupo: 'festa', label: 'Itens extras', descricao: 'Itens vendidos à parte do pacote (cabine, pula-pula...).', onde: ['Central da festa', 'Pacotes', 'Nova reserva'] },
  { id: 'bar', grupo: 'festa', label: 'Vendas no bar e consumo do dia', descricao: 'O que a família consumiu ou comprou durante a festa.', onde: ['Central da festa'] },
  { id: 'equipe_festa', grupo: 'festa', label: 'Equipe da festa', descricao: 'Quem trabalha em cada festa, presença e pagamento.', onde: ['Central da festa'] },
  { id: 'checklist', grupo: 'festa', label: 'Checklist pós-festa', descricao: 'Conferência do que foi consumido depois da festa.', onde: ['Central da festa'] },
  { id: 'custos_festa', grupo: 'festa', label: 'Custos e lucro da festa', descricao: 'Custos de cada festa e o lucro estimado.', onde: ['Central da festa'] },
  { id: 'nota_fiscal', grupo: 'festa', label: 'Nota fiscal', descricao: 'Controle da nota fiscal de cada festa.', onde: ['Central da festa'] },
  { id: 'confirmar_fornecedores', grupo: 'festa', label: 'Confirmar com fornecedores', descricao: 'Mensagem pronta para confirmar a festa com os fornecedores.', onde: ['Central da festa'] },
  { id: 'documentos', grupo: 'festa', label: 'Documentos da festa', descricao: 'Arquivos guardados em cada festa.', onde: ['Central da festa'] },
  // ---- telas sem função de plano ----
  { id: 'lembretes', grupo: 'telas', label: 'Lembretes diários', descricao: 'A lista do que fazer em cada dia.', onde: ['Menu', 'Painel'] },
  { id: 'pagamentos', grupo: 'telas', label: 'Pagamentos', descricao: 'Todos os pagamentos de festas num lugar só.', onde: ['Menu'] },
  { id: 'extrato', grupo: 'telas', label: 'Extrato do banco', descricao: 'Enviar o extrato e o sistema lançar sozinho.', onde: ['Menu'] },
  { id: 'despesa_fixa_festas', grupo: 'telas', label: 'Despesa fixa das festas', descricao: 'Custos que entram em toda festa (docinhos, monitores...).', onde: ['Menu', 'Central da festa'] },
  { id: 'fornecedores', grupo: 'telas', label: 'Fornecedores', descricao: 'Cadastro dos fornecedores.', onde: ['Menu'] },
  { id: 'consumo_convidado', grupo: 'telas', label: 'Consumo por convidado', descricao: 'Quanto cada convidado consome, em média.', onde: ['Menu'] },
  { id: 'aniversariantes', grupo: 'telas', label: 'Relatório de aniversariantes', descricao: 'Lista das festas para a cozinha e fornecedores.', onde: ['Menu'] },
]

// Funções do plano que também podem ser desligadas como peça (a casa não usa).
// O cadeado aparece quando o plano não inclui.
export const MODULOS_COMO_PECA = ['agenda', 'propostas', 'comissoes', 'escalas', 'estoque', 'acertos', 'marketing', 'reativacao', 'satisfacao', 'lucro', 'fin_avancado', 'relatorio']

// Telas do menu que são peças (a rota some quando a peça está desligada).
export const PECA_DA_ROTA: Record<string, string> = {
  '/lembretes': 'lembretes', '/pagamentos': 'pagamentos', '/extrato-banco': 'extrato', '/despesas-fixas-festas': 'despesa_fixa_festas',
  '/fornecedores': 'fornecedores', '/consumo-por-convidado': 'consumo_convidado', '/relatorio-aniversariantes': 'aniversariantes', '/contratos': 'contrato',
}

export function pecaLigada(id: string, off: string[] | null | undefined): boolean {
  return !(off ?? []).includes(id)
}
