-- =========================================================
-- 120 — Festas: cobrança de convidados a mais
-- =========================================================
-- Ex.: o plano é de 40 pessoas e vieram 45. A casa lança "5 a mais × R$ 35".
--  1) Cada pacote pode ter o "valor por convidado a mais" (sugestão na festa).
--  2) A cobrança fica numa linha só por festa (não tem como duplicar): mudar o
--     número corrige a mesma linha. Entra no total da festa, no saldo, no
--     status de quitada, nas parcelas, no portal e nos relatórios do
--     Financeiro, porque usa o mesmo lugar dos itens extras.
--  3) "Já recebi agora" lança o pagamento na festa, explicado
--     ("5 convidados a mais × R$ 35,00"), e ele aparece nas entradas do Financeiro.
--     Só recebe o que ainda falta: clicar duas vezes não cobra duas vezes.
--  4) Não deixa diminuir a cobrança para menos do que já foi recebido.
-- Nada existente muda.
-- Desfazer: 120_REVERTER_convidados_a_mais.sql
-- =========================================================

begin;

alter table packages add column if not exists extra_guest_price numeric(10,2) check (extra_guest_price is null or extra_guest_price >= 0);

alter table reservation_extra_items add column if not exists tipo text check (tipo is null or tipo = 'convidados');
alter table reservation_extra_items add column if not exists lancado_por text;
alter table reservation_extra_items add column if not exists lancado_em timestamptz;
create unique index if not exists uq_extra_convidados_por_festa on reservation_extra_items (reservation_id) where tipo = 'convidados';

alter table payments add column if not exists extra_row_id uuid;
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'payments_extra_row_fkey') then
    alter table payments add constraint payments_extra_row_fkey foreign key (extra_row_id) references reservation_extra_items(id) on delete set null;
  end if;
end $$;

-- Lança, corrige ou tira a cobrança de convidados a mais de uma festa.
--   p_qtd = 0 tira a cobrança (só se nada foi recebido por ela).
--   p_forma preenchida = recebe agora o que ainda falta dessa cobrança.
create or replace function festa_convidados_a_mais(p_reservation uuid, p_qtd int, p_preco numeric, p_forma text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  r reservations%rowtype; x reservation_extra_items%rowtype;
  v_pago numeric := 0; v_total numeric; v_falta numeric; v_pay uuid;
begin
  if not has_permission(auth.uid(), 'action:festa.itens_extras') then raise exception 'Sem permissão para lançar cobranças na festa.'; end if;
  if coalesce(trim(p_forma), '') <> '' and not has_permission(auth.uid(), 'action:festa.pagamentos') then raise exception 'Sem permissão para registrar pagamentos.'; end if;
  if p_qtd is null or p_qtd < 0 or p_qtd > 2000 then raise exception 'Número de pessoas inválido.'; end if;
  if p_qtd > 0 and (p_preco is null or p_preco < 0 or p_preco > 100000) then raise exception 'Informe o valor por pessoa.'; end if;
  select * into r from reservations where id = p_reservation and company_id = current_company_id() for update;
  if not found then raise exception 'Festa não encontrada.'; end if;
  if r.status = 'cancelada' then raise exception 'Esta festa está cancelada.'; end if;

  select * into x from reservation_extra_items where reservation_id = r.id and tipo = 'convidados' for update;
  if found then select coalesce(sum(amount), 0) into v_pago from payments where extra_row_id = x.id; end if;
  v_total := round(p_qtd * round(coalesce(p_preco, 0), 2), 2);
  if v_total < v_pago - 0.005 then
    raise exception 'Já foi recebido % por esses convidados. Para diminuir, apague esse pagamento antes (aba Financeiro).', 'R$ ' || replace(to_char(v_pago, 'FM999999990.00'), '.', ',');
  end if;

  if p_qtd = 0 then
    if x.id is not null then delete from reservation_extra_items where id = x.id; end if;
    return jsonb_build_object('qtd', 0, 'total', 0, 'recebido', 0);
  end if;

  if x.id is null then
    insert into reservation_extra_items (reservation_id, extra_item_id, quantity, price_snapshot, tipo, lancado_por, lancado_em)
    values (r.id, null, p_qtd, round(p_preco, 2), 'convidados', current_actor_name(), now())
    returning * into x;
  elsif x.quantity <> p_qtd or x.price_snapshot <> round(p_preco, 2) then
    update reservation_extra_items set quantity = p_qtd, price_snapshot = round(p_preco, 2), lancado_por = current_actor_name(), lancado_em = now()
    where id = x.id returning * into x;
  end if;

  v_falta := round(v_total - v_pago, 2);
  if coalesce(trim(p_forma), '') <> '' and v_falta > 0.005 then
    insert into payments (reservation_id, amount, payment_date, payment_method, notes, extra_row_id)
    values (r.id, v_falta, today_brazil(), trim(p_forma),
            left(p_qtd || case when p_qtd = 1 then ' convidado a mais' else ' convidados a mais' end || ' × R$ ' || replace(to_char(round(p_preco, 2), 'FM999999990.00'), '.', ','), 200), x.id)
    returning id into v_pay;
    v_pago := v_pago + v_falta;
  end if;
  return jsonb_build_object('qtd', x.quantity, 'total', v_total, 'recebido', v_pago, 'pagamento', v_pay);
end;
$$;
revoke all on function festa_convidados_a_mais(uuid, int, numeric, text) from public, anon;
grant execute on function festa_convidados_a_mais(uuid, int, numeric, text) to authenticated;

-- Portal do cliente: as pessoas vendidas a mais entram no limite da lista de convidados
-- (dá para vender antes da festa e o cliente já consegue colocar os nomes).
create or replace function portal_get(p_token uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_res uuid := portal_reservation(p_token);
  r record;
  v_limit jsonb;
  v_due numeric;
  v_paid numeric;
begin
  if v_res is null then return null; end if;
  select res.*, c.name cliente, u.name unidade, u.full_address, u.pix_key, u.google_review_link, u.extra_hour_price,
         u.guest_min_age, u.menu_deadline_days, u.guest_deadline_days, u.payment_deadline_days, u.playlist_enabled,
         u.parabens_after_min, u.hot_dish_after_parabens_min, u.cake_after_parabens_min, u.portal_rules,
         u.schedule_enabled, u.schedule_items,
         p.name pacote, p.included_items, g.playlist_url
  into r
  from reservations res
  join clients c on c.id = res.client_id
  join units u on u.id = res.unit_id
  left join packages p on p.id = res.package_id
  join guest_list_pages g on g.token = p_token
  where res.id = v_res;

  v_limit := festa_hot_dish_limit(v_res);
  select coalesce(sum(amount), 0) into v_paid from payments where reservation_id = v_res;
  v_due := coalesce(r.final_value, 0)
    + coalesce((select sum(price_snapshot * quantity) from reservation_extra_items where reservation_id = v_res), 0)
    + coalesce((select sum(quantity * unit_price) from reservation_consumption where reservation_id = v_res), 0);

  return jsonb_build_object('convidados_a_mais', coalesce((select sum(x.quantity) from reservation_extra_items x where x.reservation_id = v_res and x.tipo = 'convidados'), 0))
    || jsonb_build_object('cobranca', (select jsonb_build_object('modo', co.billing_mode, 'multa_pct', case when co.late_fees_enabled then co.late_fee_percent else 0 end, 'juros_pct', case when co.late_fees_enabled then co.late_interest_percent else 0 end, 'tolerancia', co.late_grace_days, 'cronograma', festa_installments(v_res)) from companies co where co.id = r.company_id)) || jsonb_build_object(
    'cliente', split_part(r.cliente, ' ', 1),
    'cliente_nome', r.cliente,
    'crianca', r.child_name, 'idade', r.child_age, 'tema', r.theme,
    'data', r.event_date, 'inicio', to_char(r.start_time, 'HH24:MI'), 'fim', to_char(r.end_time, 'HH24:MI'),
    'status', r.status,
    'unidade', r.unidade, 'vila', r.playlist_enabled, 'playlist_habilitada', r.playlist_enabled, 'endereco', r.full_address,
    'pix', r.pix_key, 'google_review_link', r.google_review_link, 'hora_extra', r.extra_hour_price,
    'pacote', r.pacote, 'itens_inclusos', r.included_items,
    'convidados_limite', coalesce(r.guest_count, 0) + coalesce(r.courtesy_guests, 0)
      + coalesce((select sum(x.quantity) from reservation_extra_items x where x.reservation_id = v_res and x.tipo = 'convidados'), 0),
    'pratos_inclusos', (v_limit ->> 'inclusos')::int, 'pratos_adicionais', (v_limit ->> 'adicionais')::int,
    'pratos', case when coalesce(r.hot_dish_flavors, '') = '' then '[]'::jsonb else to_jsonb(array(select trim(x) from unnest(string_to_array(r.hot_dish_flavors, '/')) x where trim(x) <> '')) end,
    'bolo_sabor', r.cake_flavor, 'bolo_massa', r.cake_dough, 'cardapio_confirmado_em', r.menu_confirmed_at, 'cardapio_apos_prazo', coalesce(r.menu_sent_late, false),
    'musica', r.music_choice, 'playlist', r.playlist_url,
    'prazo_cardapio', r.event_date - r.menu_deadline_days, 'prazo_convidados', r.event_date - r.guest_deadline_days, 'prazo_pagamento', r.event_date - r.payment_deadline_days,
    'idade_minima', r.guest_min_age,
    'roteiro', jsonb_build_object('parabens', r.parabens_after_min, 'pratos', r.hot_dish_after_parabens_min, 'bolo', r.cake_after_parabens_min),
    'regras', coalesce(r.portal_rules, '[]'::jsonb),
    'roteiro_ligado', r.schedule_enabled, 'roteiro_itens', coalesce(r.schedule_items, '[]'::jsonb),
    'cardapio', jsonb_build_object('secoes', festa_menu_sections(v_res), 'escolhas', festa_menu_choices(v_res)),
    'empresa', (select jsonb_build_object('nome', co.name, 'logo_url', co.logo_url, 'whatsapp', co.team_whatsapp, 'tema', co.portal_theme) from companies co where co.id = r.company_id),
    'hoje', today_brazil(),
    'festa_terminou', festa_ended(v_res),
    'valor_total', v_due, 'pago', v_paid, 'saldo', greatest(v_due - v_paid, 0),
    'pagamentos', coalesce((select jsonb_agg(jsonb_build_object('data', payment_date, 'valor', amount, 'forma', payment_method, 'obs', notes) order by payment_date, created_at)
                            from payments where reservation_id = v_res), '[]'::jsonb),
    'comprovantes', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'valor', amount, 'status', status, 'motivo', reject_reason, 'enviado_em', created_at) order by created_at desc)
                              from portal_receipts where reservation_id = v_res), '[]'::jsonb),
    'contrato', (select jsonb_build_object('gerado_em', generated_at, 'texto', terms_text) from contracts where reservation_id = v_res order by generated_at desc nulls last limit 1),
    'mensagens', coalesce((select jsonb_agg(jsonb_build_object('de_cliente', from_client, 'autor', author_name, 'texto', body, 'em', created_at) order by created_at)
                           from portal_messages where reservation_id = v_res), '[]'::jsonb),
    'historico', coalesce((select jsonb_agg(jsonb_build_object('em', created_at, 'texto', description) order by created_at desc)
                           from (select * from portal_events where reservation_id = v_res order by created_at desc limit 100) e), '[]'::jsonb),
    'avaliou', exists (select 1 from party_reviews pr join review_links rl on rl.token = pr.token where rl.reservation_id = v_res),
    'menu', jsonb_build_object(
      'pratos', coalesce((select jsonb_agg(name order by sort, name) from portal_menu_options where kind = 'prato' and active and company_id = r.company_id), '[]'::jsonb),
      'massas', coalesce((select jsonb_agg(name order by sort, name) from portal_menu_options where kind = 'bolo_massa' and active and company_id = r.company_id), '[]'::jsonb),
      'sabores', coalesce((select jsonb_agg(name order by sort, name) from portal_menu_options where kind = 'bolo_sabor' and active and company_id = r.company_id), '[]'::jsonb)
    )
  );
end;
$$;

commit;
