-- 124 — Montar a casa: peças que cada casa usa ou não usa.
-- Rodar nos DOIS bancos (Brava e clientes). Funciona sem a 073.
-- Tudo começa ligado (lista vazia): nenhuma casa muda até o administrador
-- do Festou desligar alguma peça em Plataforma → Casas → Montar a casa.

begin;

alter table companies add column if not exists pecas_off text[] not null default '{}';

-- Painel do Festou: ler e salvar as peças de uma casa.
create or replace function platform_get_pecas(p_company uuid) returns text[]
language plpgsql stable security definer set search_path = public as $$
begin
  if not is_platform_admin(auth.uid()) then raise exception 'Só o administrador geral.'; end if;
  return coalesce((select pecas_off from companies where id = p_company), '{}');
end;
$$;
revoke all on function platform_get_pecas(uuid) from public, anon;
grant execute on function platform_get_pecas(uuid) to authenticated;

create or replace function platform_set_pecas(p_company uuid, p_pecas_off text[]) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_platform_admin(auth.uid()) then raise exception 'Só o administrador geral.'; end if;
  if not exists (select 1 from companies where id = p_company) then raise exception 'Empresa não encontrada.'; end if;
  if exists (select 1 from unnest(coalesce(p_pecas_off, '{}')) x where x !~ '^[a-z_]{2,40}$') then raise exception 'Peça inválida.'; end if;
  update companies
     set pecas_off = coalesce((select array_agg(distinct x order by x) from unnest(p_pecas_off) x), '{}')
   where id = p_company;
end;
$$;
revoke all on function platform_set_pecas(uuid, text[]) from public, anon;
grant execute on function platform_set_pecas(uuid, text[]) to authenticated;

-- Sistema da casa: as peças desligadas da empresa de quem entrou.
create or replace function company_pecas() returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce((select pecas_off from companies where id = current_company_id()), '{}');
$$;
revoke all on function company_pecas() from public, anon;
grant execute on function company_pecas() to authenticated;

-- Portal da família: as peças desligadas da casa dona da festa.
create or replace function portal_pecas(p_token uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select coalesce((select c.pecas_off from reservations r join companies c on c.id = r.company_id
                    where r.id = portal_reservation(p_token)), '{}');
$$;
revoke all on function portal_pecas(uuid) from public;
grant execute on function portal_pecas(uuid) to anon, authenticated;

select fix_definer_owners();

commit;

notify pgrst, 'reload schema';
