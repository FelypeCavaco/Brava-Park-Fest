-- =========================================================
-- 119 — Recreação: WhatsApp de outro país
-- =========================================================
-- Brasil continua guardado como antes (só números, com DDD).
-- Outro país é guardado com "+" e o código, ex.: +5491122223333.
-- Precisa da 118 já rodada. Não altera nenhum cadastro existente.
-- Desfazer: 119_REVERTER_recreacao_telefone_outro_pais.sql
-- =========================================================

begin;

create or replace function rec_tel(p text) returns text language sql immutable as $$
  select case
    when rec_digitos(p) is null then null
    when ltrim(p) not like '+%' then rec_digitos(p)
    when rec_digitos(p) like '55%' and length(rec_digitos(p)) between 12 and 13 then substr(rec_digitos(p), 3)
    else '+' || rec_digitos(p)
  end
$$;
revoke all on function rec_tel(text) from public, anon;
grant execute on function rec_tel(text) to authenticated;

alter table rec_familias drop constraint if exists rec_familias_telefone_check;
alter table rec_familias add constraint rec_familias_telefone_check check (telefone ~ '^([0-9]{10,13}|\+[0-9]{8,15})$');

create or replace function rec_familia_salvar(p_id uuid, p_dados jsonb) returns uuid
language plpgsql security definer set search_path = public as $$
declare
  v_id uuid := p_id; f rec_familias%rowtype;
  v_nome text := left(regexp_replace(trim(coalesce(p_dados->>'responsavel', '')), '\s+', ' ', 'g'), 120);
  v_cpf text := rec_digitos(p_dados->>'cpf'); v_tel text := rec_tel(p_dados->>'telefone');
  v_email text := nullif(lower(trim(coalesce(p_dados->>'email', ''))), '');
  v_termo boolean := coalesce((p_dados->>'termo_aceito')::boolean, false);
  v_outra text; x jsonb; n_ativas int; v_cid uuid; v_nasc date;
begin
  if not rec_pode('action:recreacao.familias_editar') then raise exception 'Sem permissão para cadastrar famílias.'; end if;
  if length(v_nome) < 2 then raise exception 'Escreva o nome do responsável.'; end if;
  if v_cpf is not null and not rec_cpf_valido(v_cpf) then raise exception 'CPF inválido: confira os números.'; end if;
  -- CPF obrigatório (opção da casa): vale para cadastro novo e não deixa apagar o que já existe.
  -- Quem já estava sem CPF continua podendo ser editado.
  if v_cpf is null and coalesce((rec_cfg()->>'cpfObrig')::boolean, false)
     and (p_id is null or exists (select 1 from rec_familias where id = p_id and company_id = current_company_id() and cpf is not null)) then
    raise exception 'Informe o CPF do responsável.';
  end if;
  if v_tel is null or v_tel !~ '^([0-9]{10,13}|\+[0-9]{8,15})$' then raise exception 'Confira o WhatsApp: no Brasil, com DDD; de outro país, escolha o país na lista.'; end if;
  if v_email is not null and v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then raise exception 'E-mail inválido.'; end if;
  if v_cpf is not null then
    select responsavel into v_outra from rec_familias where company_id = current_company_id() and ativo and cpf = v_cpf and id is distinct from p_id;
    if found then raise exception 'Já existe uma família com este CPF: %.', v_outra; end if;
  end if;

  -- crianças: pelo menos uma ativa, nome e data certos
  select count(*) into n_ativas from jsonb_array_elements(coalesce(p_dados->'criancas', '[]')) k where coalesce((k->>'ativo')::boolean, true);
  if n_ativas = 0 then raise exception 'Cadastre pelo menos uma criança.'; end if;
  if n_ativas > 15 then raise exception 'Muitas crianças num cadastro só.'; end if;
  for x in select y from jsonb_array_elements(p_dados->'criancas') y loop
    if length(trim(coalesce(x->>'nome', ''))) < 2 then raise exception 'Escreva o nome de cada criança.'; end if;
    v_nasc := nullif(x->>'nascimento', '')::date;
    if v_nasc is null then raise exception 'Informe a data de nascimento de %.', trim(x->>'nome'); end if;
    if v_nasc > today_brazil() or v_nasc < today_brazil() - interval '18 years' then raise exception 'Confira a data de nascimento de %.', trim(x->>'nome'); end if;
  end loop;
  for x in select y from jsonb_array_elements(coalesce(p_dados->'autorizados', '[]')) y loop
    if coalesce((x->>'ativo')::boolean, true) and length(trim(coalesce(x->>'nome', ''))) < 2 then raise exception 'Escreva o nome de quem pode buscar.'; end if;
  end loop;

  if v_id is null then
    if not v_termo then raise exception 'O responsável precisa aceitar o termo de responsabilidade.'; end if;
    insert into rec_familias (responsavel, cpf, telefone, email, imagem_autorizada, termo_aceito_em, termo_texto, termo_registrado_por, observacoes, criado_por, atualizado_por)
    values (v_nome, v_cpf, v_tel, v_email, coalesce((p_dados->>'imagem_autorizada')::boolean, false), now(),
            (select coalesce(termo, '') from rec_config where company_id = current_company_id()), current_actor_name(),
            nullif(left(trim(coalesce(p_dados->>'observacoes', '')), 1000), ''), current_actor_name(), current_actor_name())
    returning id into v_id;
  else
    select * into f from rec_familias where id = v_id and company_id = current_company_id() and ativo for update;
    if not found then raise exception 'Família não encontrada.'; end if;
    update rec_familias set responsavel = v_nome, cpf = v_cpf, telefone = v_tel, email = v_email,
      imagem_autorizada = coalesce((p_dados->>'imagem_autorizada')::boolean, imagem_autorizada),
      termo_aceito_em = case when termo_aceito_em is null and v_termo then now() else termo_aceito_em end,
      termo_texto = case when termo_aceito_em is null and v_termo then (select termo from rec_config where company_id = current_company_id()) else termo_texto end,
      termo_registrado_por = case when termo_aceito_em is null and v_termo then current_actor_name() else termo_registrado_por end,
      observacoes = nullif(left(trim(coalesce(p_dados->>'observacoes', '')), 1000), ''),
      atualizado_em = now(), atualizado_por = current_actor_name()
    where id = v_id;
  end if;

  for x in select y from jsonb_array_elements(p_dados->'criancas') y loop
    v_cid := nullif(x->>'id', '')::uuid;
    if v_cid is not null and exists (select 1 from rec_criancas where id = v_cid and familia_id = v_id) then
      update rec_criancas set nome = left(trim(x->>'nome'), 120), nascimento = (x->>'nascimento')::date,
        cuidados = nullif(left(trim(coalesce(x->>'cuidados', '')), 500), ''), ativo = coalesce((x->>'ativo')::boolean, true),
        atualizado_em = now(), atualizado_por = current_actor_name()
      where id = v_cid;
    elsif coalesce((x->>'ativo')::boolean, true) then
      insert into rec_criancas (familia_id, nome, nascimento, cuidados, criado_por, atualizado_por)
      values (v_id, left(trim(x->>'nome'), 120), (x->>'nascimento')::date, nullif(left(trim(coalesce(x->>'cuidados', '')), 500), ''), current_actor_name(), current_actor_name());
    end if;
  end loop;
  for x in select y from jsonb_array_elements(coalesce(p_dados->'autorizados', '[]')) y loop
    v_cid := nullif(x->>'id', '')::uuid;
    if v_cid is not null and exists (select 1 from rec_autorizados where id = v_cid and familia_id = v_id) then
      update rec_autorizados set nome = left(trim(x->>'nome'), 120), documento = nullif(left(trim(coalesce(x->>'documento', '')), 40), ''),
        parentesco = nullif(left(trim(coalesce(x->>'parentesco', '')), 40), ''), ativo = coalesce((x->>'ativo')::boolean, true)
      where id = v_cid;
    elsif coalesce((x->>'ativo')::boolean, true) then
      insert into rec_autorizados (familia_id, nome, documento, parentesco, criado_por)
      values (v_id, left(trim(x->>'nome'), 120), nullif(left(trim(coalesce(x->>'documento', '')), 40), ''), nullif(left(trim(coalesce(x->>'parentesco', '')), 40), ''), current_actor_name());
    end if;
  end loop;
  return v_id;
end;
$$;

create or replace function rec_familia_parecidas(p_ignorar uuid, p_cpf text, p_telefone text, p_responsavel text, p_criancas jsonb default '[]')
returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_cpf text := rec_digitos(p_cpf); v_tel text := rec_tel(p_telefone); v_nome text := rec_norm(p_responsavel);
  v_nascs date[]; f record; c jsonb; achada record; motivos text[]; out jsonb := '[]'; bloq boolean;
begin
  if not (rec_pode('page:recreacao_familias') or rec_pode('page:recreacao')) then raise exception 'Sem permissão para ver as famílias.'; end if;
  select coalesce(array_agg((x->>'nascimento')::date), '{}') into v_nascs
  from jsonb_array_elements(coalesce(p_criancas, '[]')) x where nullif(x->>'nascimento', '') is not null;
  for f in
    select * from rec_familias fa
    where fa.company_id = current_company_id() and fa.ativo and fa.id is distinct from p_ignorar
      and ((v_cpf is not null and fa.cpf = v_cpf)
        or (v_tel is not null and length(v_tel) >= 9 and fa.telefone = v_tel)
        or (length(v_nome) > 4 and split_part(rec_norm(fa.responsavel), ' ', 1) = split_part(v_nome, ' ', 1))
        or exists (select 1 from rec_criancas cc where cc.familia_id = fa.id and cc.ativo and cc.nascimento = any(v_nascs)))
    limit 300
  loop
    motivos := '{}'; bloq := false;
    if v_cpf is not null and f.cpf = v_cpf then motivos := motivos || 'mesmo CPF'::text; bloq := true; end if;
    if v_tel is not null and f.telefone = v_tel then motivos := motivos || 'mesmo WhatsApp'::text; end if;
    if length(v_nome) > 4 and rec_lev(rec_norm(f.responsavel), v_nome, 2) <= 2 then
      motivos := motivos || case when rec_norm(f.responsavel) = v_nome then 'mesmo nome do responsável' else 'nome do responsável quase igual' end;
    end if;
    for c in select x from jsonb_array_elements(coalesce(p_criancas, '[]')) x loop
      if nullif(c->>'nascimento', '') is null or length(rec_norm(c->>'nome')) < 3 then continue; end if;
      select cc.nome into achada from rec_criancas cc
      where cc.familia_id = f.id and cc.ativo and cc.nascimento = (c->>'nascimento')::date and rec_lev(rec_norm(cc.nome), rec_norm(c->>'nome'), 2) <= 2
      limit 1;
      if found then motivos := motivos || ('criança parecida com ' || achada.nome || ', mesma data de nascimento'); end if;
    end loop;
    if array_length(motivos, 1) > 0 then
      out := out || jsonb_build_array(jsonb_build_object('id', f.id, 'responsavel', f.responsavel, 'cpf', rec_cpf_fmt(f.cpf), 'telefone', f.telefone,
        'criancas', (select coalesce(jsonb_agg(cc.nome order by cc.nascimento), '[]') from rec_criancas cc where cc.familia_id = f.id and cc.ativo),
        'motivos', to_jsonb(motivos), 'bloqueia', bloq));
    end if;
  end loop;
  return out;
end;
$$;

create or replace function rec_autocad_enviar(p_token text, p_dados jsonb, p_hp text default '', p_ms int default 0) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  cfg record; v_emp uuid; v_ip text; v_hash text; x jsonb; n int;
  v_nome text; v_cpf text; v_tel text; v_email text; v_nasc date; v_krs jsonb := '[]'; v_aut jsonb := '[]'; v_termo text;
begin
  if p_token is null or length(p_token) < 20 then raise exception 'Link inválido. Peça o QR na recepção.'; end if;
  select * into cfg from rec_config where autocad_token = p_token;
  if not found then raise exception 'Link inválido. Peça o QR na recepção.'; end if;
  v_emp := cfg.company_id;
  if not coalesce(((rec_funcoes_padrao() || coalesce(cfg.funcoes, '{}'))->>'autocadastro')::boolean, false) then raise exception 'O cadastro pelo celular não está disponível. Procure a recepção.'; end if;
  if exists (select 1 from companies where id = v_emp and 'recreacao' = any(disabled_modules)) then raise exception 'O cadastro pelo celular não está disponível. Procure a recepção.'; end if;
  -- robô: campo-isca preenchido ou formulário "preenchido" em menos de 4 segundos: finge que deu certo
  if length(coalesce(p_hp, '')) > 0 or coalesce(p_ms, 0) < 4000 then return jsonb_build_object('ok', true); end if;
  if pg_column_size(p_dados) > 12000 then raise exception 'Dados demais. Revise o formulário.'; end if;

  -- limites por origem e por casa
  begin
    v_ip := split_part(coalesce((current_setting('request.headers', true))::json->>'x-forwarded-for', ''), ',', 1);
  exception when others then v_ip := ''; end;
  v_hash := md5(coalesce(nullif(trim(v_ip), ''), 'sem-ip') || v_emp::text);
  if (select count(*) from rec_pre_cadastros where company_id = v_emp and origem_hash = v_hash and criado_em > now() - interval '1 hour') >= 5 then
    raise exception 'Muitas tentativas. Procure a recepção.'; end if;
  if (select count(*) from rec_pre_cadastros where company_id = v_emp and criado_em > now() - interval '1 hour') >= 40 then
    raise exception 'Muitos cadastros agora. Procure a recepção.'; end if;
  if (select count(*) from rec_pre_cadastros where company_id = v_emp and status = 'pendente') >= 200 then
    raise exception 'Cadastro indisponível no momento. Procure a recepção.'; end if;

  -- validação
  v_nome := left(regexp_replace(trim(coalesce(p_dados->>'responsavel', '')), '\s+', ' ', 'g'), 120);
  v_cpf := rec_digitos(p_dados->>'cpf'); v_tel := rec_tel(p_dados->>'telefone');
  v_email := nullif(lower(trim(coalesce(p_dados->>'email', ''))), '');
  if length(v_nome) < 3 or v_nome !~ '\s' then raise exception 'Escreva seu nome completo.'; end if;
  if v_cpf is null and coalesce(((rec_funcoes_padrao() || coalesce(cfg.funcoes, '{}'))->>'cpfObrig')::boolean, false) then raise exception 'Informe seu CPF.'; end if;
  if v_cpf is not null and not rec_cpf_valido(v_cpf) then raise exception 'CPF inválido: confira os números.'; end if;
  if v_tel is null or v_tel !~ '^([0-9]{10,13}|\+[0-9]{8,15})$' then raise exception 'Confira o WhatsApp: no Brasil, com DDD; de outro país, escolha o país na lista.'; end if;
  if v_email is not null and (length(v_email) > 120 or v_email !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$') then raise exception 'E-mail inválido.'; end if;
  if not coalesce((p_dados->>'termo_aceito')::boolean, false) then raise exception 'É preciso aceitar o termo de responsabilidade.'; end if;
  if jsonb_typeof(p_dados->'criancas') <> 'array' or jsonb_array_length(p_dados->'criancas') not between 1 and 6 then raise exception 'Cadastre de 1 a 6 crianças.'; end if;
  for x in select y from jsonb_array_elements(p_dados->'criancas') y loop
    if length(trim(coalesce(x->>'nome', ''))) < 2 then raise exception 'Escreva o nome de cada criança.'; end if;
    begin v_nasc := nullif(x->>'nascimento', '')::date; exception when others then v_nasc := null; end;
    if v_nasc is null or v_nasc > today_brazil() or v_nasc < today_brazil() - interval '18 years' then raise exception 'Confira a data de nascimento de %.', left(trim(coalesce(x->>'nome', '')), 40); end if;
    v_krs := v_krs || jsonb_build_array(jsonb_build_object('nome', left(regexp_replace(trim(x->>'nome'), '\s+', ' ', 'g'), 120), 'nascimento', v_nasc,
      'cuidados', nullif(left(trim(coalesce(x->>'cuidados', '')), 300), '')));
  end loop;
  if jsonb_typeof(coalesce(p_dados->'autorizados', '[]')) = 'array' then
    for x in select y from jsonb_array_elements(coalesce(p_dados->'autorizados', '[]')) y loop
      if length(trim(coalesce(x->>'nome', ''))) >= 2 and jsonb_array_length(v_aut) < 4 then
        v_aut := v_aut || jsonb_build_array(jsonb_build_object('nome', left(trim(x->>'nome'), 120), 'parentesco', nullif(left(trim(coalesce(x->>'parentesco', '')), 40), '')));
      end if;
    end loop;
  end if;

  -- já aguardando conferência com o mesmo CPF ou WhatsApp: não duplica (e não conta como erro)
  if exists (select 1 from rec_pre_cadastros where company_id = v_emp and status = 'pendente' and (cpf = v_cpf or telefone = v_tel)) then
    return jsonb_build_object('ok', true, 'repetido', true);
  end if;

  v_termo := coalesce(cfg.termo, 'Declaro que sou responsável pela criança cadastrada, que informei alergias e cuidados necessários e que a criança só será entregue a mim ou às pessoas autorizadas mediante o código de retirada.');
  insert into rec_pre_cadastros (company_id, responsavel, cpf, telefone, dados, termo_texto, origem_hash)
  values (v_emp, v_nome, v_cpf, v_tel,
          jsonb_build_object('responsavel', v_nome, 'cpf', v_cpf, 'telefone', v_tel, 'email', v_email,
            'imagem_autorizada', coalesce((p_dados->>'imagem_autorizada')::boolean, false), 'criancas', v_krs, 'autorizados', v_aut),
          v_termo, v_hash);
  return jsonb_build_object('ok', true);
end;
$$;

commit;
