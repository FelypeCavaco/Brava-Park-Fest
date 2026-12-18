-- 126 — Extrato do banco: ligar uma SAÍDA a uma festa (ex.: chopp que não foi lançado).
-- O valor entra nos custos da festa (e no lucro dela) e o pagamento fica no Financeiro
-- só para controle, para não contar duas vezes. Desfazer apaga os dois.
-- Rodar nos DOIS bancos (Brava e clientes), depois da 122. Funciona sem a 073.
begin;

create or replace function bank_resolve(p_line uuid, p_action text, p_data jsonb default '{}'::jsonb) returns void
language plpgsql security definer set search_path = public as $$
declare
  ln bank_statement_lines%rowtype;
  v_amt numeric;
  v_id uuid;
  v_label text;
  v_cat text;
  v_match text;
  ex expenses%rowtype;
  v_pay uuid;
  v_lembrar boolean := coalesce((p_data->>'lembrar')::boolean, false);
  v_ids uuid[];
  v_valor numeric;
  v_inc uuid[];
  v_fixa jsonb := case when jsonb_typeof(p_data->'fixa') = 'object' then p_data->'fixa' end;
  v_rec uuid;
  v_dia int;
  v_desc text;
  -- despesa paga pelo banco que é custo de uma festa (ex.: chopp não lançado)
  v_festa uuid := nullif(p_data->>'reservation_id', '')::uuid;
  v_cost uuid;
  v_flabel text;
begin
  if not has_permission(auth.uid(), 'page:financeiro') then raise exception 'Sem permissão para o Financeiro.'; end if;
  select * into ln from bank_statement_lines where id = p_line for update;
  if not found then raise exception 'Movimento não encontrado.'; end if;
  if ln.status not in ('a_classificar', 'possivel_duplicado', 'cartao') then raise exception 'Este movimento já foi resolvido. Desfaça antes de mudar.'; end if;
  v_amt := abs(ln.amount);

  if p_action = 'cartao_lancado' then
    -- o depósito é de venda(s) no cartão que já estão lançadas nas festas: só confere
    if ln.amount < 0 then raise exception 'Saída não pode ser venda no cartão.'; end if;
    select coalesce(array_agg(value::uuid), '{}') into v_ids from jsonb_array_elements_text(coalesce(p_data->'payment_ids', '[]'::jsonb));
    select coalesce(array_agg(value::uuid), '{}') into v_inc from jsonb_array_elements_text(coalesce(p_data->'income_ids', '[]'::jsonb));
    if exists (select 1 from unnest(v_inc) i where not exists (
      select 1 from other_incomes o where o.id = i and o.unit_id = ln.unit_id and o.kind = 'bar' and o.payment_method in ('cartao_credito', 'cartao_debito'))) then
      raise exception 'Escolha vendas do bar no cartão desta unidade.';
    end if;
    if exists (select 1 from unnest(v_ids) i where not exists (
      select 1 from payments p join reservations r on r.id = p.reservation_id where p.id = i and r.unit_id = ln.unit_id)) then
      raise exception 'Escolha vendas desta unidade.';
    end if;
    select 'Festa de ' || to_char(r.event_date, 'DD/MM') || coalesce(' · ' || nullif(trim(r.child_name), ''), '') || ' (' || c.name || ')'
      into v_label from payments p join reservations r on r.id = p.reservation_id join clients c on c.id = r.client_id where p.id = v_ids[1];
    update bank_statement_lines set status = 'conciliado', auto = false, created_record = false,
      payment_id = v_ids[1], linked_payment_ids = v_ids, linked_income_ids = v_inc,
      reservation_id = (select reservation_id from payments where id = v_ids[1]),
      how = case when cardinality(v_ids) + cardinality(v_inc) = 0 then 'Venda no cartão já lançada'
                 when cardinality(v_ids) = 1 and cardinality(v_inc) = 0 then 'Venda no cartão já lançada · ' || v_label
                 when cardinality(v_ids) = 0 then 'Vendas no bar já lançadas (' || cardinality(v_inc) || ')'
                 else (cardinality(v_ids) + cardinality(v_inc)) || ' vendas no cartão já lançadas' end,
      decided_by_name = current_actor_name(), decided_at = now() where id = ln.id;
    return;
  elsif p_action = 'mesmo' then
    if ln.status <> 'possivel_duplicado' then raise exception 'Este movimento não está marcado como possível duplicado.'; end if;
    if ln.dup_line_id is not null then
      update bank_statement_lines set status = 'ignorado', auto = false, how = 'Repetido: já veio em outro extrato',
        decided_by_name = current_actor_name(), decided_at = now() where id = ln.id;
      return;
    end if;
    update bank_statement_lines set status = 'conciliado', auto = false, payment_id = dup_payment_id, expense_id = dup_expense_id,
      income_id = dup_income_id, cost_id = dup_cost_id, created_record = false,
      how = case when dup_cost_id is not null then 'É o custo que já estava lançado na festa' else 'É o mesmo lançamento que já existia' end,
      reservation_id = (select reservation_id from payments where id = ln.dup_payment_id),
      decided_by_name = current_actor_name(), decided_at = now() where id = ln.id;
    return;
  elsif p_action = 'diferente' then
    if ln.status <> 'possivel_duplicado' then raise exception 'Este movimento não está marcado como possível duplicado.'; end if;
    update bank_statement_lines set status = 'a_classificar', dup_payment_id = null, dup_expense_id = null, dup_income_id = null, dup_line_id = null, dup_cost_id = null,
      decided_by_name = current_actor_name(), decided_at = now() where id = ln.id;
    perform bank_classify(ln.id, true);
    return;
  end if;

  -- custo de uma festa não vira regra: a próxima saída parecida não é da mesma festa
  if p_action in ('despesa', 'receita', 'ignorar') and v_lembrar and not (p_action = 'despesa' and v_festa is not null) then
    v_match := bank_counterpart(ln.description);
    if length(v_match) < 3 then v_match := bank_norm(ln.description); end if;
    v_match := left(v_match, 120);
  end if;

  if p_action = 'festa' then
    if ln.amount < 0 then raise exception 'Saída não pode ser pagamento de festa.'; end if;
    v_id := (p_data->>'reservation_id')::uuid;
    if not exists (select 1 from reservations where id = v_id and unit_id = ln.unit_id) then raise exception 'Escolha uma festa desta unidade.'; end if;
    -- venda no cartão: a pessoa pode informar o valor da venda (o depósito vem sem a taxa)
    v_valor := coalesce(nullif(p_data->>'valor', '')::numeric, v_amt);
    if v_valor <= 0 then raise exception 'Informe o valor.'; end if;
    insert into payments (reservation_id, amount, payment_date, payment_method, notes)
    values (v_id, round(v_valor, 2), ln.posted_date, bank_payment_method(ln.description),
            case when round(v_valor, 2) <> v_amt then 'Lançado pelo extrato do banco (caiu na conta ' || fmt_brl(v_amt) || ')' else 'Lançado pelo extrato do banco' end)
    returning id into v_pay;
    select 'Festa de ' || to_char(r.event_date, 'DD/MM') || coalesce(' · ' || nullif(trim(r.child_name), ''), '') || ' (' || c.name || ')'
      into v_label from reservations r join clients c on c.id = r.client_id where r.id = v_id;
    update bank_statement_lines set status = 'lancado', auto = false, created_record = true, payment_id = v_pay, reservation_id = v_id,
      how = v_label, decided_by_name = current_actor_name(), decided_at = now(),
      dup_payment_id = null, dup_income_id = null, dup_line_id = null where id = ln.id;

  elsif p_action = 'conta' then
    if ln.amount > 0 then raise exception 'Entrada não pode pagar conta.'; end if;
    select * into ex from expenses where id = (p_data->>'expense_id')::uuid and unit_id = ln.unit_id for update;
    if not found then raise exception 'Escolha uma conta desta unidade.'; end if;
    if ex.status not in ('a_vencer', 'atrasado') then raise exception 'Esta conta já está paga ou cancelada.'; end if;
    update expenses set status = 'pago', paid_date = ln.posted_date, payment_method = coalesce(payment_method, bank_payment_method(ln.description)) where id = ex.id;
    update bank_statement_lines set status = 'conciliado', auto = false, expense_id = ex.id,
      expense_prev = jsonb_build_object('status', ex.status, 'paid_date', ex.paid_date, 'payment_method', ex.payment_method),
      how = 'Conta a pagar baixada · ' || ex.category || coalesce(' · ' || nullif(coalesce(ex.supplier, ex.description), ''), ''),
      decided_by_name = current_actor_name(), decided_at = now(), dup_expense_id = null, dup_line_id = null where id = ln.id;

  elsif p_action = 'despesa' then
    if ln.amount > 0 then raise exception 'Entrada não pode ser despesa.'; end if;
    v_cat := nullif(trim(p_data->>'category'), '');
    if v_cat is null then raise exception 'Escolha a categoria.'; end if;
    v_desc := coalesce(nullif(trim(p_data->>'description'), ''), left(ln.description, 200));
    if v_festa is not null then
      if v_fixa is not null then raise exception 'Custo de uma festa não vira despesa fixa.'; end if;
      select 'festa de ' || to_char(r.event_date, 'DD/MM') || coalesce(' · ' || nullif(trim(r.child_name), ''), '') || ' (' || c.name || ')'
        into v_flabel from reservations r join clients c on c.id = r.client_id where r.id = v_festa and r.unit_id = ln.unit_id;
      if v_flabel is null then raise exception 'Escolha uma festa desta unidade.'; end if;
      -- entra nos custos da festa (lucro da festa) ...
      insert into reservation_costs (reservation_id, description, amount)
      values (v_festa, coalesce(nullif(trim(p_data->>'description'), ''), v_cat || coalesce(' · ' || nullif(trim(p_data->>'supplier'), ''), '')), v_amt)
      returning id into v_cost;
    end if;
    -- ... e o pagamento fica só para controle, para o gasto não contar duas vezes
    insert into expenses (unit_id, category, description, supplier, amount, due_date, paid_date, status, payment_method, covers_festa_costs)
    values (ln.unit_id, v_cat, v_desc, nullif(trim(p_data->>'supplier'), ''),
            v_amt, ln.posted_date, ln.posted_date, 'pago', bank_payment_method(ln.description),
            v_festa is not null or (v_fixa is null and coalesce((p_data->>'cobre')::boolean, false)))
    returning id into v_id;
    -- virar despesa fixa: este pagamento fica como o do mês dele; o sistema gera as próximas sozinho
    if v_fixa is not null then
      if not has_permission(auth.uid(), 'action:financeiro.despesas_fixas') then raise exception 'Sem permissão para criar despesa fixa.'; end if;
      v_dia := greatest(1, least(28, coalesce(nullif(v_fixa->>'dia', '')::int, extract(day from ln.posted_date)::int)));
      insert into recurring_expenses (unit_id, category, description, amount, day_of_month, active, first_charge_month)
      values (ln.unit_id, v_cat, v_desc, v_amt, v_dia, true, date_trunc('month', ln.posted_date)::date)
      returning id into v_rec;
      update expenses set recurring_expense_id = v_rec where id = v_id;
    end if;
    update bank_statement_lines set status = 'lancado', auto = false, created_record = true, expense_id = v_id, recurring_created = v_rec,
      cost_id = v_cost, reservation_id = coalesce(v_festa, reservation_id),
      how = case when v_festa is not null then 'Custo da ' || v_flabel || ' · ' else '' end || 'Despesa · ' || v_cat || coalesce(' · ' || nullif(trim(p_data->>'supplier'), ''), '')
            || case when v_rec is not null then ' · virou conta fixa (todo dia ' || v_dia || ')' when v_festa is null and v_fixa is null and coalesce((p_data->>'cobre')::boolean, false) then ' · só controle (já está nos custos das festas)' else '' end,
      decided_by_name = current_actor_name(), decided_at = now(), dup_expense_id = null, dup_line_id = null where id = ln.id;
    if v_match is not null then
      insert into bank_rules (unit_id, direction, match_text, action, category, supplier, description, created_by_name)
      values (ln.unit_id, 'saida', v_match, 'despesa', v_cat, nullif(trim(p_data->>'supplier'), ''), nullif(trim(p_data->>'description'), ''), current_actor_name())
      on conflict do nothing;
      -- a regra passa a dar baixa na conta fixa do mês, em vez de criar outra despesa
      if v_rec is not null then
        update bank_rules set recurring_expense_id = v_rec, category = v_cat
        where company_id = current_company_id() and unit_id is not distinct from ln.unit_id and direction = 'saida' and match_text = v_match;
      end if;
    end if;

  elsif p_action = 'receita' then
    if ln.amount < 0 then raise exception 'Saída não pode ser receita.'; end if;
    v_cat := nullif(trim(p_data->>'category'), '');
    insert into other_incomes (unit_id, kind, category, description, amount, received_date, payment_method)
    values (ln.unit_id, 'extrato', v_cat, coalesce(nullif(trim(p_data->>'description'), ''), left(ln.description, 200)), v_amt, ln.posted_date, bank_payment_method(ln.description))
    returning id into v_id;
    update bank_statement_lines set status = 'lancado', auto = false, created_record = true, income_id = v_id,
      how = coalesce(v_cat, 'Outra receita') || ' · ' || coalesce(nullif(trim(p_data->>'description'), ''), left(ln.description, 80)),
      decided_by_name = current_actor_name(), decided_at = now(), dup_payment_id = null, dup_income_id = null, dup_line_id = null where id = ln.id;
    if v_match is not null then
      insert into bank_rules (unit_id, direction, match_text, action, category, description, created_by_name)
      values (ln.unit_id, 'entrada', v_match, 'receita', v_cat, nullif(trim(p_data->>'description'), ''), current_actor_name())
      on conflict do nothing;
    end if;

  elsif p_action = 'ignorar' then
    update bank_statement_lines set status = 'ignorado', auto = false, how = 'Ignorado (não entra no financeiro)', suggestions = '[]'::jsonb,
      decided_by_name = current_actor_name(), decided_at = now(), dup_payment_id = null, dup_expense_id = null, dup_income_id = null, dup_line_id = null where id = ln.id;
    if v_match is not null then
      insert into bank_rules (unit_id, direction, match_text, action, created_by_name)
      values (ln.unit_id, case when ln.amount > 0 then 'entrada' else 'saida' end, v_match, 'ignorar', current_actor_name())
      on conflict do nothing;
    end if;
  else
    raise exception 'Ação desconhecida.';
  end if;
  update bank_statement_lines set dup_cost_id = null where id = ln.id and dup_cost_id is not null;
end;
$$;

create or replace function bank_undo(p_line uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  ln bank_statement_lines%rowtype;
begin
  if not has_permission(auth.uid(), 'page:financeiro') then raise exception 'Sem permissão para o Financeiro.'; end if;
  select * into ln from bank_statement_lines where id = p_line for update;
  if not found then raise exception 'Movimento não encontrado.'; end if;
  if ln.status not in ('lancado', 'conciliado', 'ignorado') then raise exception 'Não há nada para desfazer.'; end if;

  if ln.receipt_id is not null then
    -- comprovante volta a esperar análise
    delete from reservation_documents where receipt_id = ln.receipt_id;
    update portal_receipts set status = 'em_analise', payment_id = null, decided_by_name = null, decided_at = null where id = ln.receipt_id;
  end if;
  if ln.created_record then
    if ln.payment_id is not null then delete from payments where id = ln.payment_id; end if;
    if ln.expense_id is not null then delete from expenses where id = ln.expense_id; end if;
    -- custo que o extrato criou na festa
    if ln.cost_id is not null then delete from reservation_costs where id = ln.cost_id; end if;
    if ln.income_id is not null then delete from other_incomes where id = ln.income_id; end if;
  elsif ln.expense_id is not null and ln.expense_prev is not null then
    update expenses set status = ln.expense_prev->>'status', paid_date = (ln.expense_prev->>'paid_date')::date,
      payment_method = ln.expense_prev->>'payment_method', amount = coalesce((ln.expense_prev->>'amount')::numeric, amount) where id = ln.expense_id;
  end if;
  if ln.recurring_created is not null and not exists (select 1 from expenses where recurring_expense_id = ln.recurring_created) then
    update bank_rules set recurring_expense_id = null where recurring_expense_id = ln.recurring_created;
    delete from recurring_expenses where id = ln.recurring_created;
  end if;

  update bank_statement_lines set status = 'a_classificar', auto = false, how = null, reservation_id = null, payment_id = null,
    expense_id = null, income_id = null, receipt_id = null, created_record = false, expense_prev = null, recurring_created = null, cost_id = null, dup_cost_id = null, linked_payment_ids = '{}', linked_income_ids = '{}',
    dup_payment_id = null, dup_expense_id = null, dup_income_id = null, dup_line_id = null,
    decided_by_name = current_actor_name(), decided_at = now()
  where id = ln.id;
  if ln.amount > 0 and bank_is_card(ln.description) then perform bank_classify(ln.id, true); end if;
end;
$$;

select fix_definer_owners();

commit;

notify pgrst, 'reload schema';
