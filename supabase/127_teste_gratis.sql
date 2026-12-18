-- =========================================================
-- 127 · TESTE GRÁTIS DAS CASAS DO FESTOU
--
-- SÓ PARA O BANCO DOS CLIENTES (Festou). NÃO rode na Brava.
--
-- 1) companies.teste_ate: último dia do teste grátis (null = não está em
--    teste). companies.teste_assinou: a casa já assinou (assinatura ligada
--    no Asaas) e não deve ser bloqueada quando o teste acabar.
-- 2) Durante o teste tudo fica liberado (todas as funções, menos a
--    recreação, que continua como estava).
-- 3) Teste acabou sem assinar: ninguém da casa entra (tela "Seu teste grátis
--    terminou"). Nada é apagado. Sai do bloqueio com "Virou cliente" ou
--    "Dar mais dias" no painel, ou ligando a assinatura no Asaas.
-- 4) Quem já assinou: a cada hora, as casas com teste vencido passam a
--    seguir o plano delas (sai do "tudo liberado").
--
-- Para desfazer: 127_REVERTER_teste_gratis.sql
-- =========================================================

begin;

alter table companies add column if not exists teste_ate date;
alter table companies add column if not exists teste_assinou boolean not null default false;

-- Usuário de casa com teste vencido (e sem assinatura) não passa nas regras
-- do banco. Igual à 079, mais a linha do teste.
create or replace function is_active_user(check_id uuid) returns boolean
language sql security definer set search_path = public stable as $$
  select is_platform_admin(check_id) or coalesce((
    select up.active and coalesce(c.active, true) and not coalesce(c.billing_blocked, false)
           and not coalesce(c.teste_ate < today_brazil() and not c.teste_assinou, false)
    from user_profiles up left join companies c on c.id = up.company_id
    where up.id = check_id
  ), false);
$$;
revoke all on function is_active_user(uuid) from public, anon;
grant execute on function is_active_user(uuid) to authenticated;

-- Tudo liberado no teste: tira todas as funções desligadas, menos a recreação
-- (ela só é ligada pelo administrador geral, à parte).
create or replace function platform_trial_modules(p_company uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update companies set disabled_modules = coalesce(array(
    select m from unnest(disabled_modules) m where m = 'recreacao'
  ), '{}')
  where id = p_company;
end;
$$;
revoke all on function platform_trial_modules(uuid) from public, anon, authenticated;

-- Igual à 094, mas casa em teste fica com tudo liberado (mesmo trocando o plano).
create or replace function platform_apply_plan(p_company uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_mod text[]; v_extras text[];
begin
  if exists (select 1 from companies where id = p_company and teste_ate >= today_brazil()) then
    perform platform_trial_modules(p_company);
    return;
  end if;
  select pl.modulos, b.modulos_extras into v_mod, v_extras
  from platform_billing b join platform_plans pl on pl.id = b.plano_id
  where b.company_id = p_company;
  if not found then return; end if;
  update companies set disabled_modules = coalesce(array(
    select m from unnest(platform_all_modules()) m
    where not (m = any(coalesce(v_mod, '{}') || coalesce(v_extras, '{}')))
  ), '{}')
  where id = p_company;
end;
$$;
revoke all on function platform_apply_plan(uuid) from public, anon, authenticated;

-- Painel: começar, dar mais dias, virou cliente, encerrar agora.
create or replace function platform_trial(p_company uuid, p_acao text, p_dias int default null) returns void
language plpgsql security definer set search_path = public as $$
declare v_ate date; v_assinou boolean;
begin
  if not is_platform_admin(auth.uid()) then raise exception 'Só o administrador geral.'; end if;
  select teste_ate, teste_assinou into v_ate, v_assinou from companies where id = p_company;
  if not found then raise exception 'Casa não encontrada.'; end if;
  if p_acao in ('comecar', 'mais_dias') and (p_dias is null or p_dias < 1 or p_dias > 90) then
    raise exception 'Escolha de 1 a 90 dias de teste.';
  end if;

  if p_acao = 'comecar' then
    update companies set teste_ate = today_brazil() + p_dias - 1,
      teste_assinou = coalesce((select b.asaas_subscription_id is not null from platform_billing b where b.company_id = p_company), false)
    where id = p_company;
    perform platform_trial_modules(p_company);
  elsif p_acao = 'mais_dias' then
    if v_ate is null then raise exception 'Esta casa não está em teste. Use "Começar teste".'; end if;
    -- teste já vencido: os dias contam a partir de hoje
    update companies set teste_ate = greatest(v_ate, today_brazil() - 1) + p_dias where id = p_company;
    perform platform_trial_modules(p_company);
  elsif p_acao = 'virou_cliente' or (p_acao = 'encerrar' and v_assinou) then
    update companies set teste_ate = null, teste_assinou = false where id = p_company;
    perform platform_apply_plan(p_company);
  elsif p_acao = 'encerrar' then
    if v_ate is null then raise exception 'Esta casa não está em teste.'; end if;
    update companies set teste_ate = today_brazil() - 1 where id = p_company;
  else
    raise exception 'Ação inválida.';
  end if;
end;
$$;
revoke all on function platform_trial(uuid, text, int) from public, anon;
grant execute on function platform_trial(uuid, text, int) to authenticated;

-- Painel: casas em teste (ou com teste vencido).
create or replace function platform_trials_list()
returns table (company_id uuid, teste_ate date, teste_assinou boolean)
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_platform_admin(auth.uid()) then raise exception 'Só o administrador geral.'; end if;
  return query select c.id, c.teste_ate, c.teste_assinou from companies c where c.teste_ate is not null;
end;
$$;
revoke all on function platform_trials_list() from public, anon;
grant execute on function platform_trials_list() to authenticated;

-- A casa de quem está logado: faixa do teste e tela de "teste terminou".
-- Funciona mesmo com a casa bloqueada (não depende das regras de acesso).
create or replace function platform_company_trial_status() returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare v_company uuid := current_company_id(); v_ate date; v_assinou boolean;
begin
  if v_company is null then return null; end if;
  select teste_ate, teste_assinou into v_ate, v_assinou from companies where id = v_company;
  if v_ate is null then return null; end if;
  return jsonb_build_object(
    'ate', v_ate,
    'dias', v_ate - today_brazil(),            -- 0 = último dia; negativo = acabou
    'encerrado', v_ate < today_brazil() and not v_assinou,
    'assinou', v_assinou,
    'whatsapp', (select s.contratada_whatsapp from platform_settings s limit 1),
    'planos', coalesce((select jsonb_agg(jsonb_build_object('id', p.id, 'nome', p.nome, 'preco', p.preco, 'destaque', p.destaque) order by p.ordem, p.preco)
                        from platform_plans p where p.ativo), '[]'::jsonb)
  );
end;
$$;
revoke all on function platform_company_trial_status() from public, anon;
grant execute on function platform_company_trial_status() to authenticated;

-- Ligou (ou cancelou) a assinatura no Asaas durante o teste: marca "já assinou".
create or replace function platform_trial_assinatura() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  update companies set teste_assinou = (new.asaas_subscription_id is not null)
  where id = new.company_id and teste_ate is not null
    and teste_assinou is distinct from (new.asaas_subscription_id is not null);
  return new;
end;
$$;
revoke all on function platform_trial_assinatura() from public, anon, authenticated;
drop trigger if exists trg_trial_assinatura on platform_billing;
create trigger trg_trial_assinatura after insert or update of asaas_subscription_id on platform_billing
for each row execute function platform_trial_assinatura();

-- Quem já assinou e o teste venceu: sai do teste e passa a seguir o plano.
create or replace function platform_trial_close() returns int
language plpgsql security definer set search_path = public as $$
declare c record; n int := 0;
begin
  for c in select id from companies where teste_ate < today_brazil() and teste_assinou loop
    update companies set teste_ate = null, teste_assinou = false where id = c.id;
    perform platform_apply_plan(c.id);
    n := n + 1;
  end loop;
  return n;
end;
$$;
revoke all on function platform_trial_close() from public, anon, authenticated;

do $$
begin
  perform cron.schedule('festou-fim-do-teste', '12 * * * *', 'select public.platform_trial_close()');
exception when others then
  raise notice 'pg_cron indisponível: %', sqlerrm;
end $$;

select fix_definer_owners();

commit;

notify pgrst, 'reload schema';
