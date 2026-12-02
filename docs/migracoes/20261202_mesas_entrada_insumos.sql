-- Migração de 02/12/2026 — Venda de mesa e Entrada de Insumos.
-- Aplicada à mão no SQL Editor do Supabase (projeto wotwmqxgmlwetjzrksrb).
-- Só acrescenta coisas: nenhuma coluna ou dado antigo é apagado.

-- 1) Mesas ---------------------------------------------------------------------
create table if not exists public.mesas (
  numero integer primary key check (numero between 1 and 100),
  ativa boolean not null default true,
  criado_em timestamptz not null default now()
);
alter table public.mesas enable row level security;
drop policy if exists mesas_select_logado on public.mesas;
create policy mesas_select_logado on public.mesas
  for select to authenticated using (true);
-- 10 mesas para começar (o master muda a quantidade na tela Mesas).
insert into public.mesas (numero)
select g from generate_series(1, 10) g
on conflict (numero) do nothing;

-- Pedido de mesa = pedido "aberto" com número da mesa e nome do cliente.
alter table public.pedidos
  add column if not exists mesa_numero integer references public.mesas (numero),
  add column if not exists cliente_nome text
    check (cliente_nome is null or char_length(cliente_nome) <= 60);
-- Uma conta aberta por mesa, no máximo.
create unique index if not exists pedidos_uma_conta_aberta_por_mesa
  on public.pedidos (mesa_numero)
  where status = 'aberto' and mesa_numero is not null;

-- Hora em que cada item foi lançado (ordem dos itens na conta da mesa).
alter table public.itens_pedido
  add column if not exists criado_em timestamptz not null default now();

-- 2) Insumos: custo e entradas -------------------------------------------------
alter table public.ingredientes
  add column if not exists custo_unitario numeric
    check (custo_unitario is null or custo_unitario >= 0);

create table if not exists public.entradas_insumos (
  id bigint generated always as identity primary key,
  data date not null default current_date,
  fornecedor text,
  numero_nota text,
  observacao text,
  valor_total numeric not null default 0 check (valor_total >= 0),
  criado_por uuid references public.perfis (id) on delete set null,
  criado_em timestamptz not null default now(),
  desfeita_em timestamptz,
  desfeita_por uuid references public.perfis (id) on delete set null
);
alter table public.entradas_insumos enable row level security;
drop policy if exists entradas_insumos_select_logado on public.entradas_insumos;
create policy entradas_insumos_select_logado on public.entradas_insumos
  for select to authenticated using (true);

alter table public.movimentacoes_estoque
  add column if not exists entrada_id bigint
    references public.entradas_insumos (id) on delete cascade,
  add column if not exists item_pedido_id bigint
    references public.itens_pedido (id) on delete set null,
  add column if not exists valor_total numeric
    check (valor_total is null or valor_total >= 0),
  add column if not exists custo_anterior numeric;
create index if not exists movimentacoes_estoque_entrada_idx
  on public.movimentacoes_estoque (entrada_id) where entrada_id is not null;
create index if not exists movimentacoes_estoque_item_idx
  on public.movimentacoes_estoque (item_pedido_id) where item_pedido_id is not null;

-- 3) Novo tipo de notificação: "mesa" (item removido / mesa cancelada) ---------
do $$
declare
  v_nome text;
begin
  for v_nome in
    select conname from pg_constraint
    where conrelid = 'public.notificacoes'::regclass
      and contype = 'c'
      and pg_get_constraintdef(oid) like '%tipo%'
  loop
    execute format('alter table public.notificacoes drop constraint %I', v_nome);
  end loop;
end $$;
alter table public.notificacoes add constraint notificacoes_tipo_check check (
  tipo = any (array[
    'desconto', 'caixa_fechado', 'caixa_aprovado', 'caixa_reprovado',
    'compra_solicitada', 'mesa'
  ]::text[])
);

-- 4) Funções -------------------------------------------------------------------
-- Cada função faz tudo de uma vez ou nada. Rodam com permissão do dono, então
-- cada uma confere antes se quem chamou pode fazer aquilo.

-- Devolve ao estoque o que um item vendido tinha baixado (o gatilho do
-- estoque só age em inserções, por isso a devolução é feita aqui).
create or replace function private.devolver_estoque_do_item(p_item_id bigint)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  update public.ingredientes g
     set quantidade_atual = g.quantidade_atual + m.total
    from (
      select ingrediente_id, sum(quantidade) as total
        from public.movimentacoes_estoque
       where item_pedido_id = p_item_id and tipo = 'saida'
       group by ingrediente_id
    ) m
   where g.id = m.ingrediente_id;

  delete from public.movimentacoes_estoque
   where item_pedido_id = p_item_id and tipo = 'saida';
end;
$$;

create or replace function public.mesa_abrir(p_numero integer, p_cliente text)
returns table (pedido_id bigint, numero_senha integer)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_cliente text := btrim(coalesce(p_cliente, ''));
  v_numero integer;
  v_id bigint;
begin
  if not private.pode_vender() then
    raise exception 'sem_permissao' using errcode = '42501';
  end if;
  if not exists (select 1 from public.mesas m where m.numero = p_numero and m.ativa) then
    raise exception 'mesa_inexistente';
  end if;
  if v_cliente = '' then
    raise exception 'cliente_obrigatorio';
  end if;
  if exists (
    select 1 from public.pedidos p
     where p.mesa_numero = p_numero and p.status = 'aberto'
  ) then
    raise exception 'mesa_ocupada';
  end if;

  select count(*) + 1 into v_numero
    from public.pedidos p
   where p.data_referencia = current_date;

  begin
    insert into public.pedidos
      (numero_senha, data_referencia, funcionario_id, status,
       subtotal, desconto, total, mesa_numero, cliente_nome)
    values
      (v_numero, current_date, auth.uid(), 'aberto',
       0, 0, 0, p_numero, left(v_cliente, 60))
    returning id into v_id;
  exception when unique_violation then
    raise exception 'mesa_ocupada';
  end;

  return query select v_id, v_numero;
end;
$$;

create or replace function public.mesa_lancar_itens(p_pedido_id bigint, p_itens jsonb)
returns numeric
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_pedido public.pedidos%rowtype;
  v_item jsonb;
  v_qtd integer;
  v_preco numeric;
  v_adicionais numeric;
  v_produto bigint;
  v_combo bigint;
  v_item_id bigint;
  v_subtotal numeric;
begin
  if not private.pode_vender() then
    raise exception 'sem_permissao' using errcode = '42501';
  end if;

  select * into v_pedido from public.pedidos p where p.id = p_pedido_id for update;
  if not found or v_pedido.status <> 'aberto' or v_pedido.mesa_numero is null then
    raise exception 'mesa_fechada';
  end if;
  if jsonb_typeof(p_itens) is distinct from 'array' or jsonb_array_length(p_itens) = 0 then
    raise exception 'itens_vazios';
  end if;

  for v_item in select value from jsonb_array_elements(p_itens) loop
    v_qtd := (v_item ->> 'quantidade')::integer;
    v_preco := round((v_item ->> 'preco_unitario')::numeric, 2);
    v_produto := nullif(v_item ->> 'produto_id', '')::bigint;
    v_combo := nullif(v_item ->> 'combo_id', '')::bigint;
    if v_qtd is null or v_qtd <= 0 or v_preco is null or v_preco < 0
       or (v_produto is null) = (v_combo is null) then
      raise exception 'item_invalido';
    end if;

    select coalesce(sum(round((a ->> 'preco')::numeric, 2)), 0) into v_adicionais
      from jsonb_array_elements(coalesce(v_item -> 'adicionais', '[]'::jsonb)) a;

    -- Mesma conta da venda rápida: preço × quantidade + adicionais.
    insert into public.itens_pedido
      (pedido_id, produto_id, combo_id, nome_snapshot, quantidade,
       preco_unitario, combo_escolhas, subtotal)
    values
      (p_pedido_id, v_produto, v_combo,
       coalesce(nullif(btrim(v_item ->> 'nome'), ''), 'Item'), v_qtd, v_preco,
       case when jsonb_typeof(v_item -> 'escolhas') = 'array' then v_item -> 'escolhas' end,
       v_preco * v_qtd + v_adicionais)
    returning id into v_item_id;

    insert into public.item_adicionais
      (item_pedido_id, adicional_id, nome_snapshot, quantidade, preco_unitario)
    select v_item_id, nullif(a ->> 'id', '')::bigint,
           coalesce(nullif(btrim(a ->> 'nome'), ''), 'Adicional'), 1,
           round((a ->> 'preco')::numeric, 2)
      from jsonb_array_elements(coalesce(v_item -> 'adicionais', '[]'::jsonb)) a;

    -- Baixa de estoque pela ficha técnica (o gatilho do estoque aplica).
    if v_produto is not null then
      insert into public.movimentacoes_estoque
        (ingrediente_id, tipo, quantidade, motivo, pedido_id, item_pedido_id, criado_por)
      select f.ingrediente_id, 'saida', f.quantidade_por_unidade * v_qtd,
             format('Mesa %s (pedido nº %s)', v_pedido.mesa_numero, v_pedido.numero_senha),
             p_pedido_id, v_item_id, auth.uid()
        from public.produto_ingredientes f
       where f.produto_id = v_produto;
    end if;
  end loop;

  select coalesce(sum(i.subtotal), 0) into v_subtotal
    from public.itens_pedido i where i.pedido_id = p_pedido_id;
  update public.pedidos p
     set subtotal = v_subtotal, total = v_subtotal
   where p.id = p_pedido_id;
  return v_subtotal;
end;
$$;

create or replace function public.mesa_remover_item(p_item_id bigint, p_motivo text default null)
returns table (pedido_id bigint, mesa_numero integer, nome text, quantidade integer, valor numeric)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_pedido_id bigint;
  v_pedido public.pedidos%rowtype;
  v_item public.itens_pedido%rowtype;
  v_subtotal numeric;
begin
  if not private.pode_vender() then
    raise exception 'sem_permissao' using errcode = '42501';
  end if;

  select i.pedido_id into v_pedido_id from public.itens_pedido i where i.id = p_item_id;
  if v_pedido_id is null then
    raise exception 'item_inexistente';
  end if;
  select * into v_pedido from public.pedidos p where p.id = v_pedido_id for update;
  if v_pedido.status <> 'aberto' or v_pedido.mesa_numero is null then
    raise exception 'mesa_fechada';
  end if;

  perform private.devolver_estoque_do_item(p_item_id);
  delete from public.item_adicionais a where a.item_pedido_id = p_item_id;
  delete from public.itens_pedido i where i.id = p_item_id returning * into v_item;
  if v_item.id is null then
    raise exception 'item_inexistente';
  end if;

  select coalesce(sum(i.subtotal), 0) into v_subtotal
    from public.itens_pedido i where i.pedido_id = v_pedido.id;
  update public.pedidos p
     set subtotal = v_subtotal, total = v_subtotal
   where p.id = v_pedido.id;

  return query
    select v_pedido.id, v_pedido.mesa_numero, v_item.nome_snapshot,
           v_item.quantidade, v_item.subtotal;
end;
$$;

create or replace function public.mesa_fechar(
  p_pedido_id bigint,
  p_desconto numeric,
  p_desconto_motivo text,
  p_pagamentos jsonb
)
returns table (numero_senha integer, total numeric)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_pedido public.pedidos%rowtype;
  v_subtotal numeric;
  v_desconto numeric;
  v_total numeric;
  v_pago numeric;
begin
  if not private.pode_vender() then
    raise exception 'sem_permissao' using errcode = '42501';
  end if;

  select * into v_pedido from public.pedidos p where p.id = p_pedido_id for update;
  if not found or v_pedido.status <> 'aberto' or v_pedido.mesa_numero is null then
    raise exception 'mesa_fechada';
  end if;

  -- O total sai do que foi lançado, nunca do valor que veio da tela.
  select coalesce(sum(i.subtotal), 0) into v_subtotal
    from public.itens_pedido i where i.pedido_id = p_pedido_id;
  if v_subtotal <= 0 then
    raise exception 'mesa_vazia';
  end if;
  v_desconto := least(greatest(round(coalesce(p_desconto, 0), 2), 0), v_subtotal);
  v_total := v_subtotal - v_desconto;

  if jsonb_typeof(p_pagamentos) is distinct from 'array' then
    raise exception 'pagamento_nao_bate';
  end if;
  select coalesce(sum(round((x ->> 'valor')::numeric, 2)), 0) into v_pago
    from jsonb_array_elements(p_pagamentos) x;
  if abs(v_pago - v_total) > 0.009 then
    raise exception 'pagamento_nao_bate';
  end if;

  update public.pedidos p
     set subtotal = v_subtotal,
         desconto = v_desconto,
         desconto_motivo = case when v_desconto > 0 then nullif(btrim(p_desconto_motivo), '') end,
         desconto_autorizado_por = case when v_desconto > 0 then auth.uid() end,
         total = v_total,
         status = 'pago',
         pago_em = now()
   where p.id = p_pedido_id;

  insert into public.pagamentos (pedido_id, forma, valor, troco, registrado_por)
  select p_pedido_id, x ->> 'forma', round((x ->> 'valor')::numeric, 2),
         greatest(coalesce(round((x ->> 'troco')::numeric, 2), 0), 0), auth.uid()
    from jsonb_array_elements(p_pagamentos) x
   where round((x ->> 'valor')::numeric, 2) > 0;

  return query select v_pedido.numero_senha, v_total;
end;
$$;

create or replace function public.mesa_cancelar(p_pedido_id bigint, p_motivo text default null)
returns table (mesa_numero integer, subtotal numeric)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
#variable_conflict use_column
declare
  v_pedido public.pedidos%rowtype;
begin
  if not private.pode_vender() then
    raise exception 'sem_permissao' using errcode = '42501';
  end if;

  select * into v_pedido from public.pedidos p where p.id = p_pedido_id for update;
  if not found or v_pedido.status <> 'aberto' or v_pedido.mesa_numero is null then
    raise exception 'mesa_fechada';
  end if;

  perform private.devolver_estoque_do_item(i.id)
     from public.itens_pedido i
    where i.pedido_id = p_pedido_id;

  update public.pedidos p
     set status = 'cancelado',
         observacoes = concat_ws(' | ', nullif(p.observacoes, ''),
           'Mesa cancelada' || coalesce(': ' || nullif(btrim(p_motivo), ''), ''))
   where p.id = p_pedido_id;

  return query select v_pedido.mesa_numero, v_pedido.subtotal;
end;
$$;

create or replace function public.mesas_definir_quantidade(p_quantidade integer)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
begin
  if not private.is_master() then
    raise exception 'sem_permissao' using errcode = '42501';
  end if;
  if p_quantidade is null or p_quantidade < 1 or p_quantidade > 100 then
    raise exception 'quantidade_invalida';
  end if;
  if exists (
    select 1 from public.pedidos p
     where p.status = 'aberto' and p.mesa_numero > p_quantidade
  ) then
    raise exception 'mesas_ocupadas_acima';
  end if;

  insert into public.mesas (numero)
  select g from generate_series(1, p_quantidade) g
  on conflict (numero) do update set ativa = true;
  update public.mesas m set ativa = false where m.numero > p_quantidade;
end;
$$;

create or replace function public.registrar_entrada_insumos(
  p_data date,
  p_fornecedor text,
  p_numero_nota text,
  p_observacao text,
  p_itens jsonb
)
returns bigint
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_id bigint;
  v_item jsonb;
  v_ing public.ingredientes%rowtype;
  v_qtd numeric;
  v_valor numeric;
  v_total numeric := 0;
  v_custo numeric;
begin
  if not private.pode_gerenciar_cardapio() then
    raise exception 'sem_permissao' using errcode = '42501';
  end if;
  if jsonb_typeof(p_itens) is distinct from 'array' or jsonb_array_length(p_itens) = 0 then
    raise exception 'itens_vazios';
  end if;

  insert into public.entradas_insumos (data, fornecedor, numero_nota, observacao, criado_por)
  values (coalesce(p_data, current_date), nullif(btrim(p_fornecedor), ''),
          nullif(btrim(p_numero_nota), ''), nullif(btrim(p_observacao), ''), auth.uid())
  returning id into v_id;

  for v_item in select value from jsonb_array_elements(p_itens) loop
    v_qtd := (v_item ->> 'quantidade')::numeric;
    v_valor := round(nullif(v_item ->> 'valor_total', '')::numeric, 2);
    if v_qtd is null or v_qtd <= 0 or (v_valor is not null and v_valor < 0) then
      raise exception 'item_invalido';
    end if;

    select * into v_ing from public.ingredientes g
     where g.id = (v_item ->> 'ingrediente_id')::bigint
       for update;
    if not found then
      raise exception 'insumo_inexistente';
    end if;

    -- Custo médio: o que já está no estoque pelo custo antigo + o que chegou
    -- pelo valor pago. Sem custo antigo (ou estoque zerado), vale o novo.
    if v_valor is not null then
      v_custo := case
        when v_ing.custo_unitario is not null and v_ing.quantidade_atual > 0 then
          (v_ing.quantidade_atual * v_ing.custo_unitario + v_valor)
            / (v_ing.quantidade_atual + v_qtd)
        else v_valor / v_qtd
      end;
      update public.ingredientes g set custo_unitario = round(v_custo, 4) where g.id = v_ing.id;
      v_total := v_total + v_valor;
    end if;

    insert into public.movimentacoes_estoque
      (ingrediente_id, tipo, quantidade, motivo, criado_por, entrada_id, valor_total, custo_anterior)
    values
      (v_ing.id, 'entrada', v_qtd,
       'Entrada de insumos' || coalesce(' - ' || nullif(btrim(p_fornecedor), ''), ''),
       auth.uid(), v_id, v_valor, v_ing.custo_unitario);
  end loop;

  update public.entradas_insumos e set valor_total = v_total where e.id = v_id;
  return v_id;
end;
$$;

create or replace function public.desfazer_entrada_insumos(p_entrada_id bigint)
returns void
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_entrada public.entradas_insumos%rowtype;
  v_mov public.movimentacoes_estoque%rowtype;
begin
  if not private.pode_gerenciar_cardapio() then
    raise exception 'sem_permissao' using errcode = '42501';
  end if;

  select * into v_entrada from public.entradas_insumos e where e.id = p_entrada_id for update;
  if not found or v_entrada.desfeita_em is not null then
    raise exception 'entrada_ja_desfeita';
  end if;

  for v_mov in
    select * from public.movimentacoes_estoque m
     where m.entrada_id = p_entrada_id and m.tipo = 'entrada'
  loop
    -- Ajuste negativo, ligado à mesma entrada (o gatilho tira do estoque).
    insert into public.movimentacoes_estoque
      (ingrediente_id, tipo, quantidade, motivo, criado_por, entrada_id)
    values
      (v_mov.ingrediente_id, 'ajuste', -v_mov.quantidade, 'Entrada desfeita',
       auth.uid(), p_entrada_id);

    -- O custo volta ao de antes, se não chegou outra entrada desse insumo depois.
    if v_mov.valor_total is not null and not exists (
      select 1
        from public.movimentacoes_estoque x
        join public.entradas_insumos e2 on e2.id = x.entrada_id
       where x.ingrediente_id = v_mov.ingrediente_id
         and x.tipo = 'entrada'
         and x.entrada_id <> p_entrada_id
         and e2.desfeita_em is null
         and x.id > v_mov.id
    ) then
      update public.ingredientes g
         set custo_unitario = v_mov.custo_anterior
       where g.id = v_mov.ingrediente_id;
    end if;
  end loop;

  update public.entradas_insumos e
     set desfeita_em = now(), desfeita_por = auth.uid()
   where e.id = p_entrada_id;
end;
$$;

-- 5) Quem pode chamar as funções -------------------------------------------------
revoke all on function private.devolver_estoque_do_item(bigint) from public, anon, authenticated;

revoke all on function public.mesa_abrir(integer, text) from public, anon;
revoke all on function public.mesa_lancar_itens(bigint, jsonb) from public, anon;
revoke all on function public.mesa_remover_item(bigint, text) from public, anon;
revoke all on function public.mesa_fechar(bigint, numeric, text, jsonb) from public, anon;
revoke all on function public.mesa_cancelar(bigint, text) from public, anon;
revoke all on function public.mesas_definir_quantidade(integer) from public, anon;
revoke all on function public.registrar_entrada_insumos(date, text, text, text, jsonb) from public, anon;
revoke all on function public.desfazer_entrada_insumos(bigint) from public, anon;

grant execute on function public.mesa_abrir(integer, text) to authenticated;
grant execute on function public.mesa_lancar_itens(bigint, jsonb) to authenticated;
grant execute on function public.mesa_remover_item(bigint, text) to authenticated;
grant execute on function public.mesa_fechar(bigint, numeric, text, jsonb) to authenticated;
grant execute on function public.mesa_cancelar(bigint, text) to authenticated;
grant execute on function public.mesas_definir_quantidade(integer) to authenticated;
grant execute on function public.registrar_entrada_insumos(date, text, text, text, jsonb) to authenticated;
grant execute on function public.desfazer_entrada_insumos(bigint) to authenticated;

-- Confirmação: deve mostrar 10 mesas e as 8 funções novas.
select
  (select count(*) from public.mesas) as mesas,
  (select count(*) from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in (
      'mesa_abrir', 'mesa_lancar_itens', 'mesa_remover_item', 'mesa_fechar',
      'mesa_cancelar', 'mesas_definir_quantidade', 'registrar_entrada_insumos',
      'desfazer_entrada_insumos')) as funcoes_novas;
