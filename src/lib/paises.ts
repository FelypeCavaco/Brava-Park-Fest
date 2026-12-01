// Telefone com país. Como é guardado:
//   Brasil: só os números com DDD (como sempre foi), ex.: 47999998888
//   outro país: com "+" e o código, ex.: +5491122223333
// Nenhum código desta lista é começo de outro, então dá para saber o país pelo número.
export const PAISES: [string, string][] = [
  // vizinhos e os que mais aparecem
  ['54', 'Argentina'], ['595', 'Paraguai'], ['598', 'Uruguai'], ['56', 'Chile'], ['591', 'Bolívia'], ['51', 'Peru'], ['57', 'Colômbia'],
  ['1', 'EUA / Canadá'], ['351', 'Portugal'], ['34', 'Espanha'], ['39', 'Itália'], ['33', 'França'], ['49', 'Alemanha'], ['44', 'Reino Unido'],
  // demais, em ordem alfabética
  ['27', 'África do Sul'], ['355', 'Albânia'], ['376', 'Andorra'], ['244', 'Angola'], ['966', 'Arábia Saudita'], ['213', 'Argélia'], ['374', 'Armênia'], ['61', 'Austrália'], ['43', 'Áustria'],
  ['880', 'Bangladesh'], ['32', 'Bélgica'], ['501', 'Belize'], ['375', 'Bielorrússia'], ['387', 'Bósnia'], ['359', 'Bulgária'], ['238', 'Cabo Verde'], ['237', 'Camarões'], ['855', 'Camboja'], ['974', 'Catar'], ['7', 'Rússia / Cazaquistão'], ['86', 'China'], ['357', 'Chipre'],
  ['82', 'Coreia do Sul'], ['225', 'Costa do Marfim'], ['506', 'Costa Rica'], ['385', 'Croácia'], ['53', 'Cuba'], ['45', 'Dinamarca'], ['20', 'Egito'], ['503', 'El Salvador'], ['971', 'Emirados Árabes'], ['593', 'Equador'], ['421', 'Eslováquia'], ['386', 'Eslovênia'], ['372', 'Estônia'],
  ['251', 'Etiópia'], ['63', 'Filipinas'], ['358', 'Finlândia'], ['233', 'Gana'], ['995', 'Geórgia'], ['30', 'Grécia'], ['502', 'Guatemala'], ['592', 'Guiana'], ['594', 'Guiana Francesa'], ['245', 'Guiné-Bissau'], ['240', 'Guiné Equatorial'], ['509', 'Haiti'], ['31', 'Holanda'], ['504', 'Honduras'], ['852', 'Hong Kong'], ['36', 'Hungria'],
  ['91', 'Índia'], ['62', 'Indonésia'], ['98', 'Irã'], ['964', 'Iraque'], ['353', 'Irlanda'], ['354', 'Islândia'], ['972', 'Israel'], ['81', 'Japão'], ['962', 'Jordânia'], ['254', 'Quênia'], ['965', 'Kuwait'],
  ['371', 'Letônia'], ['961', 'Líbano'], ['370', 'Lituânia'], ['352', 'Luxemburgo'], ['853', 'Macau'], ['389', 'Macedônia do Norte'], ['60', 'Malásia'], ['356', 'Malta'], ['212', 'Marrocos'], ['52', 'México'], ['258', 'Moçambique'], ['373', 'Moldávia'], ['377', 'Mônaco'], ['382', 'Montenegro'],
  ['264', 'Namíbia'], ['977', 'Nepal'], ['505', 'Nicarágua'], ['234', 'Nigéria'], ['47', 'Noruega'], ['64', 'Nova Zelândia'], ['968', 'Omã'], ['507', 'Panamá'], ['92', 'Paquistão'], ['48', 'Polônia'], ['243', 'RD Congo'], ['420', 'República Tcheca'], ['40', 'Romênia'],
  ['239', 'São Tomé e Príncipe'], ['221', 'Senegal'], ['381', 'Sérvia'], ['65', 'Singapura'], ['963', 'Síria'], ['94', 'Sri Lanka'], ['46', 'Suécia'], ['41', 'Suíça'], ['597', 'Suriname'], ['66', 'Tailândia'], ['886', 'Taiwan'], ['255', 'Tanzânia'], ['670', 'Timor-Leste'], ['216', 'Tunísia'], ['90', 'Turquia'],
  ['380', 'Ucrânia'], ['256', 'Uganda'], ['58', 'Venezuela'], ['84', 'Vietnã'],
]

/** Código do país de um número guardado: '55' (Brasil), o código da lista, ou '' se não está na lista. */
export function ddiDe(valor: string | null | undefined) {
  const v = (valor ?? '').trim()
  if (!v.startsWith('+')) return '55'
  const d = v.replace(/\D/g, '')
  return PAISES.find(([c]) => d.startsWith(c))?.[0] ?? ''
}

/** O que foi digitado ou colado, no formato de guardar. `ddi` é o país escolhido na lista. */
export function montarTelefone(ddi: string, digitado: string) {
  const d = digitado.replace(/\D/g, '')
  // colou ou digitou com "+": o próprio número diz o país
  if (digitado.trim().startsWith('+')) return d.startsWith('55') && d.length > 11 ? d.slice(2, 13) : '+' + d.slice(0, 15)
  if (ddi === '55') return (d.length > 11 && d.startsWith('55') ? d.slice(2) : d).slice(0, 11)
  return '+' + ddi + d.slice(0, 15 - ddi.length)
}

/** Tem números suficientes para ser um telefone? */
export function telefoneCompleto(valor: string) {
  const n = valor.replace(/\D/g, '').length
  return valor.startsWith('+') ? n >= 8 : n >= 10
}
