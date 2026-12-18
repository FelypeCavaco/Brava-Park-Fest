-- 125 — Despesa fixa com período: toda semana, a cada 15 dias, todo mês,
-- a cada 2, 3 ou 6 meses e todo ano.
-- Rodar nos DOIS bancos (Brava e clientes). Funciona sem a 073.
-- As despesas fixas que já existem ficam "todo mês", exatamente como hoje.

begin;

alter table recurring_expenses add column if not exists periodo text not null default 'mensal';
-- primeiro vencimento escolhido (toda semana e a cada 15 dias contam a partir dele;
-- nos períodos de meses, é o mês de partida)
alter table recurring_expenses add column if not exists start_date date;
alter table recurring_expenses drop constraint if exists recurring_expenses_periodo_check;
alter table recurring_expenses add constraint recurring_expenses_periodo_check
  check (periodo in ('semanal', 'quinzenal', 'mensal', 'bimestral', 'trimestral', 'semestral', 'anual'));
alter table recurring_expenses drop constraint if exists recurring_expenses_inicio_check;
alter table recurring_expenses add constraint recurring_expenses_inicio_check
  check (periodo not in ('semanal', 'quinzenal') or start_date is not null);

-- Datas de vencimento de uma despesa fixa dentro de um mês (p_month = dia 1).
create or replace function recurring_dates_in_month(p_periodo text, p_dia int, p_start date, p_first date, p_created timestamptz, p_month date)
returns setof date
language plpgsql immutable set search_path = public as $$
declare
  v_fim date := (p_month + interval '1 month')::date;
  v_passo int;
  d date;
  v_base date;
  v_meses int;
  v_k int;
  v_dim int;
begin
  if p_periodo in ('semanal', 'quinzenal') then
    v_passo := case p_periodo when 'semanal' then 7 else 15 end;
    if p_start is null or p_start >= v_fim then return; end if;
    d := p_start + greatest(0, ceil((p_month - p_start)::numeric / v_passo))::int * v_passo;
    while d < v_fim loop
      if d >= p_month then return next d; end if;
      d := d + v_passo;
    end loop;
    return;
  end if;
  v_k := case p_periodo when 'mensal' then 1 when 'bimestral' then 2 when 'trimestral' then 3 when 'semestral' then 6 else 12 end;
  v_base := date_trunc('month', coalesce(p_start, p_first, p_created::date, p_month))::date;
  if p_month < v_base then return; end if;
  v_meses := (extract(year from p_month)::int * 12 + extract(month from p_month)::int)
           - (extract(year from v_base)::int * 12 + extract(month from v_base)::int);
  if v_meses % v_k <> 0 then return; end if;
  v_dim := extract(day from (p_month + interval '1 month - 1 day'))::int;
  return next (p_month + (least(greatest(coalesce(p_dia, 1), 1), v_dim) - 1))::date;
end;
$$;
revoke all on function recurring_dates_in_month(text, int, date, date, timestamptz, date) from public, anon;
grant execute on function recurring_dates_in_month(text, int, date, date, timestamptz, date) to authenticated;

-- Gera as contas do mês de cada despesa fixa (agora respeitando o período).
create or replace function ensure_recurring_expenses_current_month() returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  r record;
  d date;
  v_today date := today_brazil();
  v_month_start date := date_trunc('month', today_brazil())::date;
begin
  for r in select * from recurring_expenses where active loop
    if r.first_charge_month is not null and v_month_start < r.first_charge_month then
      continue;
    end if;
    for d in select * from recurring_dates_in_month(r.periodo, r.day_of_month, r.start_date, r.first_charge_month, r.created_at, v_month_start) loop
      if r.periodo in ('semanal', 'quinzenal') then
        -- uma conta por vencimento (com folga de 3 dias, caso a data tenha sido mudada à mão)
        if exists (select 1 from expenses where recurring_expense_id = r.id and due_date between d - 3 and d + 3) then
          continue;
        end if;
      elsif exists (
        select 1 from expenses
        where recurring_expense_id = r.id
          and due_date >= v_month_start
          and due_date < (v_month_start + interval '1 month')
      ) then
        continue;
      end if;
      insert into expenses (unit_id, category, description, amount, due_date, status, recurring_expense_id)
      values (r.unit_id, r.category, r.description, r.amount, d, 'a_vencer', r.id);
    end loop;
  end loop;

  if exists (select 1 from expenses where status = 'a_vencer' and due_date < v_today) then
    perform set_config('app.audit_actor', 'Sistema (conta venceu)', true);
    update expenses set status = 'atrasado' where status = 'a_vencer' and due_date < v_today;
    perform set_config('app.audit_actor', '', true);
  end if;
end;
$$;
revoke all on function ensure_recurring_expenses_current_month() from public, anon;
grant execute on function ensure_recurring_expenses_current_month() to authenticated;

-- Projeção do caixa (Planejamento): as despesas fixas futuras seguem o período.
create or replace function cash_projection(p_unit uuid default null, p_days int default 90)
returns table (dia date, tipo text, descricao text, valor numeric, atrasado boolean)
language plpgsql stable security definer set search_path = public as $$
declare
  v_hoje date := today_brazil();
  v_fim date := today_brazil() + least(greatest(coalesce(p_days, 90), 1), 366);
  r record; p jsonb; v_pago numeric; v_devido numeric;
  rec record; m date; v_venc date; v_dias int;
begin
  if not has_permission(auth.uid(), 'page:financeiro') then raise exception 'Sem permissão'; end if;

  -- parcelas a receber (festas com cronograma)
  for r in select rs.id, c.name cliente from reservations rs join clients c on c.id = rs.client_id
           where rs.status <> 'cancelada' and rs.company_id = current_company_id() and (p_unit is null or rs.unit_id = p_unit)
             and exists (select 1 from reservation_installments i where i.reservation_id = rs.id) loop
    for p in select x from jsonb_array_elements(festa_installments(r.id) -> 'parcelas') x loop
      if (p ->> 'aberto')::numeric > 0 and (p ->> 'vencimento')::date <= v_fim then
        dia := greatest((p ->> 'vencimento')::date, v_hoje);
        tipo := 'receber';
        descricao := r.cliente || ' · ' || coalesce(p ->> 'label', 'parcela');
        valor := (p ->> 'aberto')::numeric;
        atrasado := (p ->> 'vencimento')::date < v_hoje;
        return next;
      end if;
    end loop;
  end loop;

  -- festas sem cronograma: o que falta pagar, na data da festa
  for r in select rs.id, rs.event_date, c.name cliente, rs.child_name from reservations rs join clients c on c.id = rs.client_id
           where rs.status <> 'cancelada' and rs.company_id = current_company_id() and (p_unit is null or rs.unit_id = p_unit)
             and rs.event_date >= v_hoje and rs.event_date <= v_fim
             and not exists (select 1 from reservation_installments i where i.reservation_id = rs.id) loop
    v_devido := festa_total_due(r.id);
    select coalesce(sum(amount), 0) into v_pago from payments where reservation_id = r.id;
    if v_devido - v_pago > 0.009 then
      dia := r.event_date; tipo := 'receber';
      descricao := r.cliente || coalesce(' (festa de ' || r.child_name || ')', '') || ' · saldo da festa';
      valor := round(v_devido - v_pago, 2); atrasado := false;
      return next;
    end if;
  end loop;

  -- contas a pagar lançadas
  for rec in select e.due_date, e.description, e.supplier, e.amount, e.status, e.recurring_expense_id from expenses e
             where e.status in ('a_vencer', 'atrasado') and not e.covers_festa_costs and e.company_id = current_company_id()
               and (p_unit is null or e.unit_id = p_unit) and e.due_date <= v_fim loop
    dia := greatest(rec.due_date, v_hoje);
    tipo := case when rec.recurring_expense_id is not null then 'fixa' else 'conta' end;
    descricao := coalesce(nullif(rec.description, ''), 'Conta') || coalesce(' — ' || nullif(rec.supplier, ''), '');
    valor := -rec.amount; atrasado := rec.due_date < v_hoje;
    return next;
  end loop;

  -- despesas fixas dos próximos meses (o mês atual já virou conta lançada)
  -- (migração 125: respeita o período — toda semana, a cada 15 dias, a cada 3 meses...)
  for rec in select x.id, x.description, x.amount, x.day_of_month, x.first_charge_month, x.periodo, x.start_date, x.created_at from recurring_expenses x
             where x.active and x.company_id = current_company_id() and (p_unit is null or x.unit_id = p_unit) loop
    m := (date_trunc('month', v_hoje) + interval '1 month')::date;
    while m <= v_fim loop
      if rec.first_charge_month is null or m >= rec.first_charge_month then
        for v_venc in select * from recurring_dates_in_month(rec.periodo, rec.day_of_month, rec.start_date, rec.first_charge_month, rec.created_at, m) loop
          if v_venc <= v_fim then
            dia := v_venc; tipo := 'fixa'; descricao := rec.description || ' (despesa fixa)'; valor := -rec.amount; atrasado := false;
            return next;
          end if;
        end loop;
      end if;
      m := (m + interval '1 month')::date;
    end loop;
  end loop;

  -- custos lançados nas festas que ainda vão acontecer
  for rec in select rs.event_date, coalesce(rs.child_name, c.name) quem, sum(rc.amount) total
             from reservations rs join clients c on c.id = rs.client_id join reservation_costs rc on rc.reservation_id = rs.id
             where rs.status <> 'cancelada' and rs.company_id = current_company_id() and (p_unit is null or rs.unit_id = p_unit)
               and rs.event_date > v_hoje and rs.event_date <= v_fim
             group by rs.id, rs.event_date, quem loop
    dia := rec.event_date; tipo := 'festa'; descricao := 'Custos da festa de ' || rec.quem; valor := -rec.total; atrasado := false;
    return next;
  end loop;
end;
$$;
revoke all on function cash_projection(uuid, int) from public, anon;
grant execute on function cash_projection(uuid, int) to authenticated;

select fix_definer_owners();

commit;

notify pgrst, 'reload schema';
