-- =========================================================
-- 122 — Extrato do banco: acha mais saídas que já estão lançadas
-- =========================================================
--  1) Despesa já paga com o mesmo valor: procura em 10 dias (antes eram 3), pela data
--     do pagamento ou da compra (compra de estoque lançada no dia e paga depois).
--  2) Custo já lançado numa festa (salgados, docinhos, DJ, despesas fixas das festas)
--     com o mesmo valor, de festa até 20 dias antes ou depois: vira "possível duplicado".
--     "É o mesmo" só confere, não lança de novo.
--  3) Conta a pagar em aberto com o mesmo valor, mais longe da data: aparece como
--     sugestão ("é alguma destas?") e a regra aprendida não cria despesa repetida.
-- Precisa da 121 já rodada. Não muda nada que já foi lançado.
-- Desfazer: 122_REVERTER_extrato_mais_repetidos.sql
-- =========================================================

begin;

alter table bank_statement_lines add column if not exists dup_cost_id uuid references reservation_costs(id) on delete set null;
alter table bank_statement_lines add column if not exists cost_id uuid references reservation_costs(id) on delete set null;

create or replace function bank_dup_text(l bank_statement_lines) returns text
language sql stable set search_path = public as $$
  select case
    when l.dup_line_id is not null then (
      select 'Movimento “' || b.description || '” do extrato “' || coalesce(i.file_name, '—') || '” enviado em '
             || coalesce(to_char(i.created_at at time zone 'America/Sao_Paulo', 'DD/MM/YYYY'), '—')
      from bank_statement_lines b left join bank_statement_imports i on i.id = b.import_id where b.id = l.dup_line_id)
    when l.dup_payment_id is not null then (
      select 'Pagamento de ' || fmt_brl(p.amount) || ' em ' || to_char(p.payment_date, 'DD/MM/YYYY') || ' na festa de '
             || to_char(r.event_date, 'DD/MM') || coalesce(' · ' || nullif(trim(r.child_name), ''), '') || ' (' || c.name || ')'
      from payments p join reservations r on r.id = p.reservation_id join clients c on c.id = r.client_id where p.id = l.dup_payment_id)
    when l.dup_expense_id is not null then (
      select 'Despesa paga de ' || fmt_brl(e.amount) || ' em ' || to_char(coalesce(e.paid_date, e.due_date), 'DD/MM/YYYY') || ' · ' || e.category
             || coalesce(' · ' || nullif(coalesce(e.supplier, e.description), ''), '')
      from expenses e where e.id = l.dup_expense_id)
    when l.dup_cost_id is not null then (
      select 'Custo "' || rc.description || '" de ' || fmt_brl(rc.amount) || ' já lançado na festa de '
             || to_char(r.event_date, 'DD/MM') || coalesce(' · ' || nullif(trim(r.child_name), ''), '') || ' (' || c.name || ')'
      from reservation_costs rc join reservations r on r.id = rc.reservation_id join clients c on c.id = r.client_id where rc.id = l.dup_cost_id)
    when l.dup_income_id is not null then (
      select 'Receita de ' || fmt_brl(o.amount) || ' em ' || to_char(o.received_date, 'DD/MM/YYYY') || ' · ' || o.description
      from other_incomes o where o.id = l.dup_income_id)
  end;
$$;
revoke all on function bank_dup_text(bank_statement_lines) from public, anon, authenticated;

create or replace function bank_classify(p_line uuid, p_skip_dup boolean default false) returns void
language plpgsql security definer set search_path = public as $$
declare
  ln bank_statement_lines%rowtype;
  v_amt numeric;
  v_norm text;
  v_flat text;
  v_id uuid;
  v_id2 uuid;
  v_n int;
  v_res uuid;
  v_label text;
  v_pay uuid;
  rc portal_receipts%rowtype;
  ex expenses%rowtype;
  ru bank_rules%rowtype;
  v_sug jsonb;
begin
  select * into ln from bank_statement_lines where id = p_line for update;
  if not found or ln.status not in ('a_classificar', 'possivel_duplicado', 'cartao') then return; end if;
  v_amt := abs(ln.amount);
  v_norm := ' ' || bank_norm(ln.description) || ' ';
  v_flat := replace(v_norm, ' ', '');

  -- 0) o mesmo movimento já veio em outro extrato (ex.: a mesma semana enviada em OFX e em planilha)
  if not p_skip_dup then
    select b.id into v_id from bank_statement_lines b
    where b.unit_id = ln.unit_id and b.id <> ln.id and b.posted_date = ln.posted_date and b.amount = ln.amount
      and b.import_id is distinct from ln.import_id and b.dup_line_id is null
      and not exists (select 1 from bank_statement_lines c where c.dup_line_id = b.id and c.id <> ln.id)
    order by b.created_at limit 1;
    if v_id is not null then
      update bank_statement_lines set status = 'possivel_duplicado', dup_line_id = v_id,
        how = 'Pode ser um movimento de outro extrato já enviado' where id = ln.id;
      return;
    end if;
  end if;

  -- 0b) entrada que parece venda no cartão: pode ser de festa e já ter sido lançada
  -- (a maquininha deposita sem a taxa, às vezes parcelado). Nunca lança sozinho:
  -- mostra as vendas no cartão das festas que podem ser este depósito.
  if ln.amount > 0 and bank_is_card(ln.description) then
    select coalesce(jsonb_agg(c.obj order by c.bate desc, c.ligados, c.payment_date desc), '[]'::jsonb) into v_sug
    from (
      select jsonb_build_object('payment_id', p.id, 'reservation_id', r.id, 'bate', x.k is not null,
               'label', 'Festa de ' || to_char(r.event_date, 'DD/MM') || coalesce(' · ' || nullif(trim(r.child_name), ''), '') || ' (' || cl.name || ') · '
                 || case p.payment_method when 'cartao_debito' then 'débito' else 'crédito' end || ' de ' || fmt_brl(p.amount) || ' em ' || to_char(p.payment_date, 'DD/MM')
                 || ' · cai na conta ≈ ' || fmt_brl(round(p.amount * (1 - coalesce(f.fee_percent, 0) / 100), 2))
                 || case when x.k > 1 then ' (parcela de ' || x.k || 'x ≈ ' || fmt_brl(round(p.amount * (1 - coalesce(f.fee_percent, 0) / 100) / x.k, 2)) || ')' else '' end
                 || case when n.ligados > 0 then ' · já conferida em ' || n.ligados || ' depósito(s)' else '' end) as obj,
             x.k is not null as bate, n.ligados, p.payment_date
      from payments p join reservations r on r.id = p.reservation_id join clients cl on cl.id = r.client_id
      left join payment_method_fees f on f.payment_method = p.payment_method and f.company_id = current_company_id()
      cross join lateral (select count(*) as ligados from bank_statement_lines b
                          where b.id <> ln.id and (b.payment_id = p.id or p.id = any(b.linked_payment_ids))) n
      left join lateral (select k from generate_series(1, 12) k
                         where abs(p.amount * (1 - coalesce(f.fee_percent, 0) / 100) / k - v_amt) <= greatest(1, v_amt * 0.02)
                            or (k = 1 and abs(p.amount - v_amt) < 0.01)
                         order by k limit 1) x on true
      where r.unit_id = ln.unit_id and p.payment_method in ('cartao_credito', 'cartao_debito')
        and p.payment_date between ln.posted_date - 400 and ln.posted_date
        and (x.k is not null or p.payment_date >= ln.posted_date - 45)
      order by (x.k is not null) desc, n.ligados, p.payment_date desc
      limit 15
    ) c;
    -- vendas no bar (cartão) do mesmo período: a maquininha deposita o total do dia, com ou sem a taxa,
    -- e o crédito pode cair até 30 dias depois. Agrupa por dia e forma para a pessoa conferir.
    v_sug := coalesce(v_sug, '[]'::jsonb) || coalesce((
      select jsonb_agg(g.obj order by g.bate desc, g.dia desc)
      from (
        select jsonb_build_object('kind', 'bar', 'income_ids', to_jsonb(x.ids), 'bate', x.bate,
                 'label', 'Vendas no bar de ' || to_char(x.dia, 'DD/MM') || ' · ' || case x.forma when 'cartao_debito' then 'débito' else 'crédito' end
                   || ' · ' || x.n || ' venda' || case when x.n > 1 then 's' else '' end || ' somando ' || fmt_brl(x.total)
                   || ' · cai na conta ≈ ' || fmt_brl(x.liq) || case when x.k > 1 then ' (parcela de ' || x.k || 'x ≈ ' || fmt_brl(round(x.liq / x.k, 2)) || ')' else '' end) as obj,
               x.bate, x.dia
        from (
          select t.*, coalesce(m.k, 1) as k, m.k is not null as bate
          from (
            select o.received_date as dia, o.payment_method as forma, array_agg(o.id order by o.created_at) as ids, count(*) as n, sum(o.amount) as total,
                   round(sum(o.amount) * (1 - coalesce(f.fee_percent, 0) / 100), 2) as liq
            from other_incomes o left join payment_method_fees f on f.payment_method = o.payment_method and f.company_id = current_company_id()
            where o.kind = 'bar' and o.unit_id = ln.unit_id and o.payment_method in ('cartao_credito', 'cartao_debito')
              and o.received_date between ln.posted_date - 35 and ln.posted_date
              and not exists (select 1 from bank_statement_lines b where b.id <> ln.id and o.id = any(b.linked_income_ids))
            group by o.received_date, o.payment_method, f.fee_percent
          ) t
          left join lateral (select k from generate_series(1, 12) k
                             where abs(t.liq / k - v_amt) <= greatest(1, v_amt * 0.02)
                                or (k = 1 and abs(t.total - v_amt) < 0.01)
                             order by k limit 1) m on true
        ) x
        where x.bate or x.dia >= ln.posted_date - 5
        order by x.bate desc, x.dia desc
        limit 10
      ) g
    ), '[]'::jsonb);
    update bank_statement_lines set status = 'cartao', suggestions = v_sug,
      how = 'Parece venda no cartão: pode ser de festa e já ter sido lançada',
      dup_payment_id = null, dup_income_id = null, dup_line_id = null where id = ln.id;
    return;
  end if;

  if ln.amount > 0 then
    -- 1) possível duplicado: pagamento de festa ou receita já lançados
    if not p_skip_dup then
      select p.id into v_id from payments p join reservations r on r.id = p.reservation_id
      where r.unit_id = ln.unit_id and p.amount = v_amt and p.payment_date between ln.posted_date - 3 and ln.posted_date + 3
        and not exists (select 1 from bank_statement_lines b where b.payment_id = p.id or p.id = any(b.linked_payment_ids) or (b.dup_payment_id = p.id and b.id <> ln.id))
      order by abs(p.payment_date - ln.posted_date), p.created_at limit 1;
      if v_id is null then
        select o.id into v_id2 from other_incomes o
        where o.unit_id = ln.unit_id and o.amount = v_amt and o.received_date between ln.posted_date - 3 and ln.posted_date + 3
          and not exists (select 1 from bank_statement_lines b where b.income_id = o.id or (b.dup_income_id = o.id and b.id <> ln.id))
        order by abs(o.received_date - ln.posted_date) limit 1;
      end if;
      if v_id is not null or v_id2 is not null then
        update bank_statement_lines set status = 'possivel_duplicado', dup_payment_id = v_id, dup_income_id = v_id2,
          how = 'Pode ser um lançamento que já existe' where id = ln.id;
        return;
      end if;
    end if;

    -- 2) comprovante do portal esperando com o mesmo valor (um só)
    select count(*), (array_agg(rc2.id))[1] into v_n, v_id from portal_receipts rc2 join reservations r on r.id = rc2.reservation_id
    where r.unit_id = ln.unit_id and rc2.status = 'em_analise' and rc2.amount = v_amt
      and (rc2.created_at at time zone 'America/Sao_Paulo')::date between ln.posted_date - 5 and ln.posted_date + 2;
    if v_n = 1 then
      select * into rc from portal_receipts where id = v_id for update;
      insert into payments (reservation_id, amount, payment_date, payment_method, notes)
      values (rc.reservation_id, v_amt, ln.posted_date, bank_payment_method(ln.description), 'Comprovante do portal confirmado pelo extrato do banco')
      returning id into v_pay;
      update portal_receipts set status = 'lancado', payment_id = v_pay, decided_by_name = 'Extrato do banco', decided_at = now() where id = rc.id;
      update portal_events set seen_at = now(), seen_by_name = 'Extrato do banco' where ref_id = rc.id and seen_at is null;
      insert into reservation_documents (reservation_id, file_name, storage_path, bucket, receipt_id)
      values (rc.reservation_id, receipt_document_name(v_amt, ln.posted_date, rc.storage_path), rc.storage_path, 'portal-comprovantes', rc.id)
      on conflict do nothing;
      select 'Festa de ' || to_char(r.event_date, 'DD/MM') || coalesce(' · ' || nullif(trim(r.child_name), ''), '') || ' (' || c.name || ')'
        into v_label from reservations r join clients c on c.id = r.client_id where r.id = rc.reservation_id;
      update bank_statement_lines set status = 'lancado', auto = true, created_record = true, payment_id = v_pay, receipt_id = rc.id,
        reservation_id = rc.reservation_id, how = 'Comprovante do portal confirmado · ' || v_label,
        dup_payment_id = null, dup_income_id = null, dup_line_id = null where id = ln.id;
      return;
    end if;

    -- 3) festa pelo nome do cliente ou pelo código do Pix do portal
    with cand as (
      select r.id, r.event_date, c.name as cliente, coalesce(nullif(trim(r.child_name), ''), g.child_name) as crianca,
             festa_total_due(r.id) - coalesce((select sum(amount) from payments p where p.reservation_id = r.id), 0) as saldo,
             split_part(bank_norm(c.name), ' ', 1) as n1,
             regexp_replace(bank_norm(c.name), '^.* ', '') as n2
      from reservations r join clients c on c.id = r.client_id
      left join lateral (select child_name from guest_list_pages where reservation_id = r.id limit 1) g on true
      where r.unit_id = ln.unit_id and r.status <> 'cancelada' and r.event_date >= ln.posted_date - 120
    ), ok as (
      select * from cand
      where saldo > 0.005 and v_amt <= saldo + 0.01
        and ((length(n1) >= 2 and length(n2) >= 2 and n1 <> n2 and v_norm like '% ' || n1 || ' %' and v_norm like '% ' || n2 || ' %')
          or (crianca is not null and length(bank_norm(crianca)) >= 2
              and v_flat like '%' || replace(bank_norm(crianca), ' ', '') || to_char(event_date, 'DDMM') || '%'))
    )
    select count(*), (array_agg(id))[1],
           coalesce(jsonb_agg(jsonb_build_object('reservation_id', id, 'label',
             'Festa de ' || to_char(event_date, 'DD/MM') || coalesce(' · ' || crianca, '') || ' (' || cliente || ') · falta ' || fmt_brl(saldo))
             order by event_date), '[]'::jsonb)
      into v_n, v_res, v_sug from ok;
    if v_n = 1 then
      insert into payments (reservation_id, amount, payment_date, payment_method, notes)
      values (v_res, v_amt, ln.posted_date, bank_payment_method(ln.description), 'Lançado pelo extrato do banco')
      returning id into v_pay;
      update bank_statement_lines set status = 'lancado', auto = true, created_record = true, payment_id = v_pay, reservation_id = v_res,
        how = regexp_replace(v_sug -> 0 ->> 'label', ' · falta .*$', ''), dup_payment_id = null, dup_income_id = null, dup_line_id = null, suggestions = '[]'::jsonb where id = ln.id;
      return;
    end if;
    if v_n = 0 then
      -- sem nome: sugere as festas com esse valor exato em aberto (a pessoa escolhe)
      select coalesce(jsonb_agg(jsonb_build_object('reservation_id', r.id, 'label',
               'Festa de ' || to_char(r.event_date, 'DD/MM') || coalesce(' · ' || nullif(trim(r.child_name), ''), '') || ' (' || c.name || ')' || ' · falta ' || fmt_brl(x.saldo))
               order by r.event_date), '[]'::jsonb)
        into v_sug
      from reservations r join clients c on c.id = r.client_id
      cross join lateral (select festa_total_due(r.id) - coalesce((select sum(amount) from payments p where p.reservation_id = r.id), 0) as saldo) x
      where r.unit_id = ln.unit_id and r.status <> 'cancelada' and r.event_date >= ln.posted_date - 120
        and (abs(x.saldo - v_amt) < 0.01
          or exists (select 1 from reservation_installments i where i.reservation_id = r.id and abs(i.amount - v_amt) < 0.01));
    end if;
  else
    -- 1) possível duplicado: despesa já paga (compra de estoque, conta fixa paga à mão, lançamento manual).
    --    Janela de 10 dias: a compra costuma ser lançada no dia da compra e o Pix sai depois.
    if not p_skip_dup then
      select e.id into v_id from expenses e
      where e.unit_id = ln.unit_id and e.status = 'pago' and e.amount = v_amt
        and (coalesce(e.paid_date, e.due_date) between ln.posted_date - 10 and ln.posted_date + 10
             or (e.purchase_date is not null and e.purchase_date between ln.posted_date - 10 and ln.posted_date + 10))
        and not exists (select 1 from bank_statement_lines b where b.expense_id = e.id or (b.dup_expense_id = e.id and b.id <> ln.id))
      order by abs(coalesce(e.paid_date, e.due_date) - ln.posted_date) limit 1;
      if v_id is not null then
        update bank_statement_lines set status = 'possivel_duplicado', dup_expense_id = v_id,
          how = 'Pode ser um lançamento que já existe' where id = ln.id;
        return;
      end if;
      -- 1b) custo já lançado numa festa (salgados, docinhos, DJ, despesas fixas das festas) com o mesmo valor
      select fc.id into v_id2 from reservation_costs fc join reservations r on r.id = fc.reservation_id
      where r.unit_id = ln.unit_id and r.status <> 'cancelada' and fc.amount = v_amt
        and r.event_date between ln.posted_date - 20 and ln.posted_date + 20
        and not exists (select 1 from bank_statement_lines b where b.cost_id = fc.id or (b.dup_cost_id = fc.id and b.id <> ln.id))
      order by abs(r.event_date - ln.posted_date) limit 1;
      if v_id2 is not null then
        update bank_statement_lines set status = 'possivel_duplicado', dup_cost_id = v_id2,
          how = 'Pode ser um custo de festa que já está lançado' where id = ln.id;
        return;
      end if;
    end if;

    -- 2) uma só conta a pagar em aberto com esse valor
    select count(*), (array_agg(e.id))[1] into v_n, v_id from expenses e
    where e.unit_id = ln.unit_id and e.status in ('a_vencer', 'atrasado') and e.amount = v_amt
      and e.due_date between ln.posted_date - 10 and ln.posted_date + 10
      and not exists (select 1 from bank_statement_lines b where b.expense_id = e.id);
    if v_n = 1 then
      select * into ex from expenses where id = v_id for update;
      update expenses set status = 'pago', paid_date = ln.posted_date, payment_method = coalesce(payment_method, bank_payment_method(ln.description))
      where id = ex.id;
      update bank_statement_lines set status = 'conciliado', auto = true, expense_id = ex.id,
        expense_prev = jsonb_build_object('status', ex.status, 'paid_date', ex.paid_date, 'payment_method', ex.payment_method),
        how = 'Conta a pagar baixada · ' || ex.category || coalesce(' · ' || nullif(coalesce(ex.supplier, ex.description), ''), ''),
        dup_expense_id = null, dup_line_id = null where id = ln.id;
      return;
    end if;
    if v_n = 0 then
      select coalesce(jsonb_agg(jsonb_build_object('expense_id', e.id, 'label',
               e.category || coalesce(' · ' || nullif(coalesce(e.supplier, e.description), ''), '') || ' · vence ' || to_char(e.due_date, 'DD/MM'))
               order by abs(e.due_date - ln.posted_date)), '[]'::jsonb)
        into v_sug from expenses e
      where e.unit_id = ln.unit_id and e.status in ('a_vencer', 'atrasado') and e.amount = v_amt
        and (e.due_date between ln.posted_date - 45 and ln.posted_date + 45
             or (e.purchase_date is not null and e.purchase_date between ln.posted_date - 45 and ln.posted_date + 10))
        and not exists (select 1 from bank_statement_lines b where b.expense_id = e.id);
      if v_sug = '[]'::jsonb then v_sug := null; end if;
    end if;
    if v_n > 1 then
      select coalesce(jsonb_agg(jsonb_build_object('expense_id', e.id, 'label',
               e.category || coalesce(' · ' || nullif(coalesce(e.supplier, e.description), ''), '') || ' · vence ' || to_char(e.due_date, 'DD/MM'))
               order by e.due_date), '[]'::jsonb)
        into v_sug from expenses e
      where e.unit_id = ln.unit_id and e.status in ('a_vencer', 'atrasado') and e.amount = v_amt
        and e.due_date between ln.posted_date - 10 and ln.posted_date + 10
        and not exists (select 1 from bank_statement_lines b where b.expense_id = e.id);
    end if;
  end if;

  -- 4) regra aprendida (a mais específica: da unidade antes da geral, texto maior antes).
  --    Saída com conta em aberto do mesmo valor fica para a pessoa escolher (não cria despesa repetida).
  if ln.amount < 0 and coalesce(jsonb_array_length(v_sug), 0) > 0 then
    update bank_statement_lines set status = 'a_classificar', how = null, suggestions = v_sug,
      dup_payment_id = null, dup_expense_id = null, dup_income_id = null, dup_line_id = null, dup_cost_id = null where id = ln.id;
    return;
  end if;
  select * into ru from bank_rules
  where direction = case when ln.amount > 0 then 'entrada' else 'saida' end
    and (unit_id is null or unit_id = ln.unit_id) and bank_matches(ln.description, match_text)
  order by (unit_id is null), length(match_text) desc limit 1;
  if found then
    if ru.action = 'ignorar' then
      update bank_statement_lines set status = 'ignorado', auto = true, how = 'Ignorado pela regra "' || ru.match_text || '"',
        dup_payment_id = null, dup_expense_id = null, dup_income_id = null, dup_line_id = null where id = ln.id;
      return;
    elsif ru.action = 'despesa' and ln.amount < 0 then
      if ru.recurring_expense_id is not null then
        -- conta fixa: dá baixa na conta do mês (mesmo se o valor mudou) em vez de criar outra
        select * into ex from expenses e
        where e.recurring_expense_id = ru.recurring_expense_id and e.unit_id = ln.unit_id and e.status in ('a_vencer', 'atrasado')
          and e.due_date between ln.posted_date - 20 and ln.posted_date + 20
          and not exists (select 1 from bank_statement_lines b where b.expense_id = e.id)
        order by abs(e.due_date - ln.posted_date) limit 1 for update;
        if found then
          update expenses set status = 'pago', paid_date = ln.posted_date, amount = v_amt,
            payment_method = coalesce(payment_method, bank_payment_method(ln.description)) where id = ex.id;
          update bank_statement_lines set status = 'conciliado', auto = true, expense_id = ex.id,
            expense_prev = jsonb_build_object('status', ex.status, 'paid_date', ex.paid_date, 'payment_method', ex.payment_method, 'amount', ex.amount),
            how = 'Conta fixa baixada · ' || ex.category || coalesce(' · ' || nullif(coalesce(ex.supplier, ex.description), ''), '')
                  || case when ex.amount <> v_amt then ' (valor acertado de ' || fmt_brl(ex.amount) || ')' else '' end,
            dup_expense_id = null, dup_line_id = null where id = ln.id;
          return;
        end if;
      end if;
      insert into expenses (unit_id, category, description, supplier, amount, due_date, paid_date, status, payment_method, recurring_expense_id)
      values (ln.unit_id, coalesce(ru.category, 'Outros'), coalesce(nullif(ru.description, ''), left(ln.description, 200)), ru.supplier,
              v_amt, ln.posted_date, ln.posted_date, 'pago', bank_payment_method(ln.description), ru.recurring_expense_id)
      returning id into v_id;
      update bank_statement_lines set status = 'lancado', auto = true, created_record = true, expense_id = v_id,
        how = 'Despesa · ' || coalesce(ru.category, 'Outros') || coalesce(' · ' || ru.supplier, ''), dup_expense_id = null, dup_line_id = null where id = ln.id;
      return;
    elsif ru.action = 'receita' and ln.amount > 0 then
      insert into other_incomes (unit_id, kind, category, description, amount, received_date, payment_method)
      values (ln.unit_id, 'extrato', ru.category, coalesce(nullif(ru.description, ''), left(ln.description, 200)), v_amt, ln.posted_date, bank_payment_method(ln.description))
      returning id into v_id;
      update bank_statement_lines set status = 'lancado', auto = true, created_record = true, income_id = v_id,
        how = 'Outra receita · ' || coalesce(nullif(ru.description, ''), ru.match_text), dup_payment_id = null, dup_income_id = null, dup_line_id = null where id = ln.id;
      return;
    end if;
  end if;

  update bank_statement_lines set status = 'a_classificar', how = null, suggestions = coalesce(v_sug, '[]'::jsonb),
    dup_payment_id = null, dup_expense_id = null, dup_income_id = null, dup_line_id = null, dup_cost_id = null where id = ln.id;
end;
$$;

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

  if p_action in ('despesa', 'receita', 'ignorar') and v_lembrar then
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
    insert into expenses (unit_id, category, description, supplier, amount, due_date, paid_date, status, payment_method, covers_festa_costs)
    values (ln.unit_id, v_cat, v_desc, nullif(trim(p_data->>'supplier'), ''),
            v_amt, ln.posted_date, ln.posted_date, 'pago', bank_payment_method(ln.description),
            v_fixa is null and coalesce((p_data->>'cobre')::boolean, false))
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
      how = 'Despesa · ' || v_cat || coalesce(' · ' || nullif(trim(p_data->>'supplier'), ''), '')
            || case when v_rec is not null then ' · virou conta fixa (todo dia ' || v_dia || ')' when v_fixa is null and coalesce((p_data->>'cobre')::boolean, false) then ' · só controle (já está nos custos das festas)' else '' end,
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
