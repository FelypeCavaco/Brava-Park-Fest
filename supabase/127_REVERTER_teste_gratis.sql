-- Desfaz a 127 (teste grátis). SÓ banco dos clientes.
-- As casas voltam a funcionar sem teste: ninguém fica bloqueado por teste.
-- As funções desligadas ficam como estão; para voltar ao plano de cada casa,
-- reaplica os planos no fim.

begin;

do $$
begin
  perform cron.unschedule('festou-fim-do-teste');
exception when others then
  raise notice 'agendamento não encontrado: %', sqlerrm;
end $$;

drop trigger if exists trg_trial_assinatura on platform_billing;
drop function if exists platform_trial_assinatura();
drop function if exists platform_trial_close();
drop function if exists platform_company_trial_status();
drop function if exists platform_trials_list();
drop function if exists platform_trial(uuid, text, int);

-- is_active_user como na 079
create or replace function is_active_user(check_id uuid) returns boolean
language sql security definer set search_path = public stable as $$
  select is_platform_admin(check_id) or coalesce((
    select up.active and coalesce(c.active, true) and not coalesce(c.billing_blocked, false)
    from user_profiles up left join companies c on c.id = up.company_id
    where up.id = check_id
  ), false);
$$;
revoke all on function is_active_user(uuid) from public, anon;
grant execute on function is_active_user(uuid) to authenticated;

-- platform_apply_plan como na 094
create or replace function platform_apply_plan(p_company uuid) returns void
language plpgsql security definer set search_path = public as $$
declare v_mod text[]; v_extras text[];
begin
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
drop function if exists platform_trial_modules(uuid);

alter table companies drop column if exists teste_assinou;
alter table companies drop column if exists teste_ate;

-- casas que estavam em teste voltam às funções do plano delas
select platform_apply_plan(company_id) from platform_billing where plano_id is not null;

select fix_definer_owners();

commit;

notify pgrst, 'reload schema';
