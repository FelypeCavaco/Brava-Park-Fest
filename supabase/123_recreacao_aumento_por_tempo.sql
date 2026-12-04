-- =========================================================
-- 123 — Recreação: valor que aumenta "a cada Y min, mais X reais" depois das faixas
-- =========================================================
-- Na última faixa de um plano (a "sem limite") dá para marcar que o valor continua
-- aumentando: ela vale o valor dela nos primeiros Y min e soma X a cada Y min seguintes.
-- Serve para o plano fixo (uma faixa só: "R$ 8 a cada 15 min") e para misturar
-- (faixas personalizadas e, depois, "a cada Y min aumenta X"). Vale na saída e no excedente.
-- Os planos que já existem não mudam (só têm essa regra se você marcar).
-- Desfazer: 123_REVERTER_recreacao_aumento_por_tempo.sql
-- =========================================================

begin;

-- Quantos "passos" a última faixa já aumentou para s segundos. A última faixa vale o valor dela
-- durante os primeiros "cada" minutos depois do fim da faixa anterior; a cada "cada" minutos
-- seguintes soma "mais". Conta desde o fim da faixa anterior (não desde a tolerância).
create or replace function rec_passos(fx jsonb, i int, s numeric) returns int language plpgsql immutable as $$
declare f jsonb := fx->i; fim numeric; c numeric := coalesce((f->>'cada')::numeric, 0);
begin
  if f is null or f->>'ate' is not null or c <= 0 then return 0; end if;
  fim := case when i > 0 then coalesce((fx->(i-1)->>'ate')::numeric, 0) * 60 else 0 end;
  return greatest(0, ceil((s - fim) / (c * 60))::int - 1);
end;
$$;

-- Pontos críticos dos passos da última faixa (início de cada passo), para o teste dos limites.
create or replace function rec_pontos_passos(fx jsonb, base numeric) returns jsonb language plpgsql immutable as $$
declare n int := coalesce(jsonb_array_length(fx), 0); u jsonb; fim numeric; c numeric; r jsonb := '[]';
begin
  if n = 0 then return r; end if;
  u := fx->(n-1);
  c := coalesce((u->>'cada')::numeric, 0);
  if u->>'ate' is not null or c <= 0 then return r; end if;
  fim := base + case when n > 1 then coalesce((fx->(n-2)->>'ate')::numeric, 0) else 0 end;
  r := r || rec_pontos_de('Fim do 1º passo de ' || rec_n(c) || ' min', fim + c, 0);
  r := r || rec_pontos_de('Fim do 2º passo de ' || rec_n(c) || ' min', fim + 2 * c, 0);
  return r;
end;
$$;

create or replace function rec_normalizar(p jsonb) returns jsonb language plpgsql immutable as $$
declare
  num_ text[] := array['valor', 'tolIncl', 'V0', 'M0', 'tol', 'Vb', 'B', 'tolCada', 'teto', 'limite'];
  k text; r jsonb;
  fx_norm text := $q$
    select coalesce(jsonb_agg(jsonb_build_object(
      'ate', case when f->>'ate' is null or f->>'ate' = '' then null else round((f->>'ate')::numeric, 2) end,
      'valor', round(coalesce(nullif(f->>'valor', '')::numeric, 0), 2),
      'tol', round(coalesce(nullif(f->>'tol', '')::numeric, 0), 2),
      'depois', case when f->>'depois' = 'trava' then 'trava' else 'avanca' end,
      'cada', case when f->>'ate' is null and nullif(f->>'cada', '') is not null then round((f->>'cada')::numeric, 2) end,
      'mais', case when f->>'ate' is null and nullif(f->>'cada', '') is not null then round(coalesce(nullif(f->>'mais', '')::numeric, 0), 2) end) order by ord), '[]'::jsonb)
    from jsonb_array_elements(coalesce($1, '[]'::jsonb)) with ordinality as t(f, ord) $q$;
  fx jsonb; efx jsonb;
begin
  r := jsonb_build_object(
    'nome', left(trim(coalesce(p->>'nome', '')), 60),
    'cobranca', case when p->>'cobranca' = 'entrada' then 'entrada' else 'saida' end,
    'modelo', case when p->>'modelo' = 'blocos' then 'blocos' else 'faixas' end,
    'arred', case when p->>'arred' in ('seg', 'min_comp') then p->>'arred' else 'min_ini' end,
    'pausa', coalesce((p->>'pausa')::boolean, true),
    'limiteAcao', case when p->>'limiteAcao' in ('bloquear', 'autorizacao') then p->>'limiteAcao' else 'alertar' end,
    'depois', case when p->>'depois' = 'trava' then 'trava' else 'excedente' end,
    'incl', case when p->>'incl' is null or p->>'incl' = '' then null else round((p->>'incl')::numeric, 2) end);
  foreach k in array num_ loop
    r := r || jsonb_build_object(k, round(coalesce(nullif(p->>k, '')::numeric, 0), 2));
  end loop;
  execute fx_norm into fx using p->'faixas';
  execute fx_norm into efx using p->'exc'->'faixas';
  r := r || jsonb_build_object('faixas', fx, 'exc', jsonb_build_object(
    'modelo', case when p->'exc'->>'modelo' = 'blocos' then 'blocos' else 'faixas' end,
    'faixas', efx,
    'B', round(coalesce(nullif(p->'exc'->>'B', '')::numeric, 15), 2),
    'Vb', round(coalesce(nullif(p->'exc'->>'Vb', '')::numeric, 0), 2),
    'tolCada', round(coalesce(nullif(p->'exc'->>'tolCada', '')::numeric, 0), 2),
    'teto', round(coalesce(nullif(p->'exc'->>'teto', '')::numeric, 0), 2)));
  return r;
end;
$$;

create or replace function rec_calcular(p jsonb, p_seg numeric) returns jsonb language plpgsql immutable as $$
declare
  sb numeric := greatest(0, floor(coalesce(p_seg, 0)));
  s numeric := rec_arred(p, greatest(0, floor(coalesce(p_seg, 0))));
  l jsonb := '[]'; e jsonb := '[]';
  nome text := coalesce(nullif(trim(p->>'nome'), ''), 'Plano');
  incl numeric := (p->>'incl')::numeric;
  tol_i numeric := coalesce((p->>'tolIncl')::numeric, 0);
  valor numeric := coalesce((p->>'valor')::numeric, 0);
  ex jsonb := coalesce(p->'exc', '{}');
  fx jsonb; r record; n int; v numeric; sub numeric; exc_seg numeric; teto numeric;
begin
  if coalesce(p->>'arred', 'min_ini') <> 'seg' and s <> sb then
    e := e || to_jsonb('Tempo cobrado ' || rec_relogio(sb) || ' conta como ' || rec_relogio(s)
      || case when p->>'arred' = 'min_comp' then ' (conta só minutos completos).' else ' (arredonda para o minuto começado).' end);
  end if;

  if coalesce(p->>'cobranca', 'saida') = 'entrada' then
    l := l || jsonb_build_array(jsonb_build_object('d', nome || ' (pago na entrada)', 'v', valor));
    if incl is null then
      e := e || to_jsonb('Plano sem limite de tempo: nada a mais.'::text);
    elsif s <= incl * 60 then
      e := e || to_jsonb('Dentro do tempo incluído (' || rec_fmtmin(incl) || ').');
    elsif s <= (incl + tol_i) * 60 then
      e := e || to_jsonb('Passou de ' || rec_fmtmin(incl) || ', mas está na tolerância de ' || rec_n(tol_i) || ' min: nada a mais.');
    elsif coalesce(p->>'depois', 'excedente') = 'trava' then
      e := e || to_jsonb('Passou do tempo incluído, mas este plano não cobra a mais.'::text);
    else
      exc_seg := s - incl * 60;
      e := e || to_jsonb('Passou da tolerância (' || rec_n(incl + tol_i) || ' min). O excedente conta desde ' || rec_fmtmin(incl) || ': ' || rec_relogio(exc_seg) || '.');
      if coalesce(ex->>'modelo', 'faixas') = 'faixas' then
        fx := coalesce(ex->'faixas', '[]');
        select * into r from rec_faixa(fx, exc_seg);
        n := rec_passos(fx, r.i, exc_seg);
        e := e || to_jsonb(rec_explica_faixa(fx, r.i, r.como, 'Excedente') || ' O valor da faixa substitui o anterior.');
        if coalesce((fx->r.i->>'cada')::numeric, 0) > 0 then
          e := e || to_jsonb('Nesta faixa o valor aumenta ' || rec_brl(coalesce((fx->r.i->>'mais')::numeric, 0)) || ' a cada ' || rec_n((fx->r.i->>'cada')::numeric) || ' min'
            || case when n > 0 then ': já aumentou ' || n || ' vez' || case when n > 1 then 'es' else '' end || '.' else ' (ainda no primeiro passo).' end);
        end if;
        l := l || jsonb_build_array(jsonb_build_object('d', 'Excedente (' || rec_rotulo(fx, r.i) || ')' || case when n > 0 then ' + ' || n || ' × ' || rec_brl(coalesce((fx->r.i->>'mais')::numeric, 0)) || ' a cada ' || rec_n((fx->r.i->>'cada')::numeric) || ' min' else '' end,
          'v', coalesce((fx->r.i->>'valor')::numeric, 0) + n * coalesce((fx->r.i->>'mais')::numeric, 0)));
      else
        n := rec_nblocos(s, incl, tol_i, (ex->>'B')::numeric, (ex->>'tolCada')::numeric);
        v := n * coalesce((ex->>'Vb')::numeric, 0);
        e := e || to_jsonb(n || ' bloco' || case when n > 1 then 's' else '' end || ' de ' || rec_n((ex->>'B')::numeric) || ' min a ' || rec_brl(coalesce((ex->>'Vb')::numeric, 0)) || '.');
        l := l || jsonb_build_array(jsonb_build_object('d', 'Excedente: ' || n || ' × ' || rec_n((ex->>'B')::numeric) || ' min', 'v', v));
        teto := coalesce((ex->>'teto')::numeric, 0);
        if teto > 0 and v > teto then
          l := l || jsonb_build_array(jsonb_build_object('d', 'Limitado ao teto do excedente', 'v', teto - v));
          e := e || to_jsonb('Excedente limitado a ' || rec_brl(teto) || '.');
        end if;
      end if;
    end if;
  elsif coalesce(p->>'modelo', 'faixas') = 'faixas' then
    fx := coalesce(p->'faixas', '[]');
    select * into r from rec_faixa(fx, s);
    n := rec_passos(fx, r.i, s);
    l := l || jsonb_build_array(jsonb_build_object('d', 'Faixa ' || rec_rotulo(fx, r.i) || case when n > 0 then ' + ' || n || ' × ' || rec_brl(coalesce((fx->r.i->>'mais')::numeric, 0)) || ' a cada ' || rec_n((fx->r.i->>'cada')::numeric) || ' min' else '' end,
      'v', coalesce((fx->r.i->>'valor')::numeric, 0) + n * coalesce((fx->r.i->>'mais')::numeric, 0)));
    e := e || to_jsonb(rec_explica_faixa(fx, r.i, r.como, 'Ficou') || ' O valor da faixa é o total.');
    if coalesce((fx->r.i->>'cada')::numeric, 0) > 0 then
      e := e || to_jsonb('Nesta faixa o valor aumenta ' || rec_brl(coalesce((fx->r.i->>'mais')::numeric, 0)) || ' a cada ' || rec_n((fx->r.i->>'cada')::numeric) || ' min'
        || case when n > 0 then ': já aumentou ' || n || ' vez' || case when n > 1 then 'es' else '' end || '.' else ' (ainda no primeiro passo).' end);
    end if;
  else
    l := l || jsonb_build_array(jsonb_build_object('d', 'Primeiros ' || rec_n((p->>'M0')::numeric) || ' min', 'v', coalesce((p->>'V0')::numeric, 0)));
    n := rec_nblocos(s, (p->>'M0')::numeric, (p->>'tol')::numeric, (p->>'B')::numeric, (p->>'tolCada')::numeric);
    if n > 0 then
      l := l || jsonb_build_array(jsonb_build_object('d', n || ' × ' || rec_n((p->>'B')::numeric) || ' min a mais', 'v', n * coalesce((p->>'Vb')::numeric, 0)));
      e := e || to_jsonb('Passou de ' || rec_n((p->>'M0')::numeric + coalesce((p->>'tol')::numeric, 0)) || ' min: ' || n || ' bloco' || case when n > 1 then 's' else '' end
        || ' de ' || rec_n((p->>'B')::numeric) || ' min, contados desde ' || rec_n((p->>'M0')::numeric) || ' min.');
    elsif s <= (p->>'M0')::numeric * 60 then
      e := e || to_jsonb('Dentro dos primeiros ' || rec_n((p->>'M0')::numeric) || ' min.');
    else
      e := e || to_jsonb('Na tolerância de ' || rec_n(coalesce((p->>'tol')::numeric, 0)) || ' min: nada a mais.');
    end if;
    select coalesce(sum((x->>'v')::numeric), 0) into sub from jsonb_array_elements(l) x;
    teto := coalesce((p->>'teto')::numeric, 0);
    if teto > 0 and sub > teto then
      l := l || jsonb_build_array(jsonb_build_object('d', 'Limitado ao teto', 'v', teto - sub));
      e := e || to_jsonb('Chegou ao teto de ' || rec_brl(teto) || ': não passa disso.');
    end if;
  end if;
  return jsonb_build_object('s', s, 'linhas', l, 'expl', e,
    'total', (select coalesce(sum((x->>'v')::numeric), 0) from jsonb_array_elements(l) x));
end;
$$;

create or replace function rec_frase_faixas(fx jsonb) returns text language sql immutable as $$
  select string_agg(rec_rotulo(fx, (ord - 1)::int) || ': ' || rec_brl(coalesce((f->>'valor')::numeric, 0))
    || case when f->>'ate' is null and coalesce((f->>'cada')::numeric, 0) > 0 then ' e depois aumenta ' || rec_brl(coalesce((f->>'mais')::numeric, 0)) || ' a cada ' || rec_n((f->>'cada')::numeric) || ' min' else '' end
    || case when f->>'ate' is not null and coalesce((f->>'tol')::numeric, 0) > 0 then ' (tolerância ' || rec_n((f->>'tol')::numeric) || ' min)' else '' end
    || case when f->>'ate' is not null and f->>'depois' = 'trava' then ' e trava aí' else '' end, '; ' order by ord)
  from jsonb_array_elements(coalesce(fx, '[]')) with ordinality as t(f, ord);
$$;

create or replace function rec_validar_faixas(fx jsonb, g text, inout erros text[], inout avisos text[]) language plpgsql immutable as $$
declare n int := coalesce(jsonb_array_length(fx), 0); f jsonb; ant jsonb; prox jsonb; u jsonb;
begin
  if n = 0 then erros := erros || (g || ': cadastre pelo menos uma faixa.'); return; end if;
  for k in 0 .. n - 1 loop
    f := fx->k; ant := case when k > 0 then fx->(k-1) end; prox := case when k < n - 1 then fx->(k+1) end;
    if coalesce((f->>'valor')::numeric, 0) < 0 then erros := erros || (g || ', faixa ' || (k+1) || ': o valor não pode ser negativo.'); end if;
    if coalesce((f->>'tol')::numeric, 0) < 0 then erros := erros || (g || ', faixa ' || (k+1) || ': a tolerância não pode ser negativa.'); end if;
    if f->>'ate' is null and k < n - 1 then
      erros := erros || (g || ', faixa ' || (k+1) || ': está "sem limite", então precisa ser a última. Mova para o fim ou apague as de baixo.');
    end if;
    if f->>'ate' is not null then
      if (f->>'ate')::numeric <= 0 then erros := erros || (g || ', faixa ' || (k+1) || ': informe até quantos minutos ela vai.'); end if;
      if ant is not null and ant->>'ate' is not null and (f->>'ate')::numeric <= (ant->>'ate')::numeric then
        erros := erros || (g || ', faixa ' || (k+1) || ': termina em ' || rec_n((f->>'ate')::numeric) || ' min, mas precisa terminar depois da faixa ' || k || ' (' || rec_n((ant->>'ate')::numeric) || ' min).');
      end if;
      if f->>'depois' = 'trava' and k < n - 1 then
        erros := erros || (g || ', faixa ' || (k+1) || ': trava o preço, então as faixas de baixo nunca seriam usadas. Apague-as ou troque para "passa para a próxima".');
      elsif prox is not null and prox->>'ate' is not null and (f->>'ate')::numeric + coalesce((f->>'tol')::numeric, 0) >= (prox->>'ate')::numeric then
        erros := erros || (g || ', faixa ' || (k+1) || ': a tolerância (' || rec_n(coalesce((f->>'tol')::numeric, 0)) || ' min) chega ao fim da faixa ' || (k+2) || ', então a faixa ' || (k+2) || ' nunca seria usada.');
      end if;
    end if;
    if ant is not null and coalesce((f->>'valor')::numeric, 0) < coalesce((ant->>'valor')::numeric, 0) then
      avisos := avisos || (g || ', faixa ' || (k+1) || ': é mais barata que a anterior. Confira se é isso mesmo.');
    end if;
  end loop;
  u := fx->(n-1);
  if u->>'ate' is null and u->>'cada' is not null then
    if coalesce((u->>'cada')::numeric, 0) <= 0 then erros := erros || (g || ', faixa ' || n || ': informe de quantos em quantos minutos o valor aumenta.'); end if;
    if coalesce((u->>'mais')::numeric, 0) < 0 then erros := erros || (g || ', faixa ' || n || ': o aumento não pode ser negativo.'); end if;
  end if;
  if u->>'ate' is not null and coalesce(u->>'depois', 'avanca') <> 'trava' then
    erros := erros || (g || ': falta dizer o que acontece depois de ' || rec_n((u->>'ate')::numeric) || ' min. Marque a última faixa como "sem limite" ou "trava o preço".');
  end if;
end;
$$;

create or replace function rec_pontos(p jsonb) returns jsonb language plpgsql immutable as $$
declare
  pts jsonb := '[]'; ex jsonb := coalesce(p->'exc', '{}'); incl numeric := (p->>'incl')::numeric;
  f jsonb; ord bigint;
begin
  if p->>'cobranca' = 'entrada' then
    if incl is not null then
      pts := pts || rec_pontos_de('Fim de ' || rec_fmtmin(incl), incl, coalesce((p->>'tolIncl')::numeric, 0));
      if coalesce(p->>'depois', 'excedente') = 'excedente' then
        if coalesce(ex->>'modelo', 'faixas') = 'faixas' then
          for f in select x from jsonb_array_elements(coalesce(ex->'faixas', '[]')) x loop
            if f->>'ate' is not null then
              pts := pts || rec_pontos_de('Excedente de ' || rec_n((f->>'ate')::numeric) || ' min', incl + (f->>'ate')::numeric,
                                          case when f->>'depois' = 'trava' then 0 else coalesce((f->>'tol')::numeric, 0) end);
            end if;
          end loop;
        else
          pts := pts || rec_pontos_de('Fim do 1º bloco', incl + coalesce((ex->>'B')::numeric, 0), coalesce((ex->>'tolCada')::numeric, 0));
          pts := pts || rec_pontos_de('Fim do 2º bloco', incl + 2 * coalesce((ex->>'B')::numeric, 0), coalesce((ex->>'tolCada')::numeric, 0));
        end if;
      end if;
    end if;
  elsif coalesce(p->>'modelo', 'faixas') = 'faixas' then
    for f, ord in select x, o from jsonb_array_elements(coalesce(p->'faixas', '[]')) with ordinality as t(x, o) loop
      if f->>'ate' is not null then
        pts := pts || rec_pontos_de('Fim da faixa ' || ord, (f->>'ate')::numeric, case when f->>'depois' = 'trava' then 0 else coalesce((f->>'tol')::numeric, 0) end);
      end if;
    end loop;
  else
    pts := pts || rec_pontos_de('Fim dos ' || rec_n((p->>'M0')::numeric) || ' min', (p->>'M0')::numeric, coalesce((p->>'tol')::numeric, 0));
    pts := pts || rec_pontos_de('Fim do 1º bloco', (p->>'M0')::numeric + (p->>'B')::numeric, coalesce((p->>'tolCada')::numeric, 0));
    pts := pts || rec_pontos_de('Fim do 2º bloco', (p->>'M0')::numeric + 2 * (p->>'B')::numeric, coalesce((p->>'tolCada')::numeric, 0));
  end if;
  if p->>'cobranca' = 'entrada' then
    if incl is not null and coalesce(p->>'depois', 'excedente') = 'excedente' and coalesce(ex->>'modelo', 'faixas') = 'faixas' then
      pts := pts || rec_pontos_passos(ex->'faixas', incl);
    end if;
  elsif coalesce(p->>'modelo', 'faixas') = 'faixas' then
    pts := pts || rec_pontos_passos(p->'faixas', 0);
  end if;
  -- sem repetidos, em ordem de tempo
  return coalesce((select jsonb_agg(x order by (x->>'s')::numeric) from (
    select distinct on ((x->>'s')::numeric) x from jsonb_array_elements(pts) x where (x->>'s')::numeric >= 0 order by (x->>'s')::numeric, x->>'nome') d), '[]');
end;
$$;

do $$
declare fn text;
begin
  foreach fn in array array['rec_passos(jsonb,integer,numeric)', 'rec_pontos_passos(jsonb,numeric)'] loop
    execute format('revoke all on function %s from public, anon', fn);
    execute format('grant execute on function %s to authenticated', fn);
  end loop;
end $$;

commit;
