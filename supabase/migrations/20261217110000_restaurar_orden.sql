-- Restaurar una orden eliminada desde su copia de respaldo (ordenes_eliminadas).
-- Solo Gerente y Jefe de Producción. Solo si el número está totalmente libre (si
-- otra orden ya usa ese número, primero hay que eliminarla o cambiarle el número).
-- Devuelve la orden con TODO lo que tenía: piezas, presupuesto, tiempos, costos,
-- pedidos, inventario de producto, daños y reprocesos, y vuelve a ligar las
-- compras, remisiones y facturas que se habían desvinculado al eliminar.
-- El stock de los materiales consumidos lo vuelve a descontar la pantalla.

alter table ordenes_eliminadas add column if not exists restaurado_en timestamptz;
alter table ordenes_eliminadas add column if not exists restaurado_por text;

create or replace function restaurar_orden(p_id bigint)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  b ordenes_eliminadas%rowtype;
  v_lbl text;
  v_d jsonb;
  v_n int;
  v_resumen jsonb := '{}'::jsonb;
  v_ocupado text;
  t text;
  k text;
  -- (clave en el respaldo, tabla) en el orden en que se reinsertan
  v_ins text[][] := array[
    ['piezas','opp_piezas'], ['presupuesto','presupuesto_orden'], ['presupuesto_pieza','presupuesto_pieza'],
    ['prioridad_area','prioridad_area'], ['alertas','alertas_faltante_material'], ['produccion','produccion'],
    ['pedidos','pedidos'], ['remision_ordenes','remision_ordenes'], ['inventario_producto','inventario_producto'],
    ['danos_equipos','danos_equipos'], ['reproceso_casos','reproceso_casos'], ['reproceso_evidencias','reproceso_evidencias']];
  i int;
begin
  if coalesce(rol_actual(), '') not in ('gerente', 'jefe_produccion') then
    raise exception 'Solo el Gerente y el Jefe de Producción pueden restaurar una orden';
  end if;

  lock table opp_ordenes in share row exclusive mode;
  select * into b from ordenes_eliminadas where id = p_id for update;
  if not found then raise exception 'No existe esa copia de respaldo'; end if;
  if b.restaurado_en is not null then
    raise exception 'Esta orden ya fue restaurada el %', to_char(b.restaurado_en at time zone 'America/Bogota', 'DD/MM/YYYY HH24:MI');
  end if;
  v_lbl := etiqueta_orden(b.orden);
  v_d := b.datos;
  if v_d -> 'orden' is null or jsonb_typeof(v_d -> 'orden') <> 'object' then
    raise exception 'La copia de respaldo de la orden % no trae los datos de la orden', v_lbl;
  end if;

  -- el número debe estar totalmente libre
  if exists (select 1 from opp_ordenes where orden = b.orden) then
    raise exception 'Ya existe una orden con el número %. Elimínala o cámbiale el número y vuelve a intentar.', v_lbl;
  end if;
  foreach t in array array['opp_piezas','produccion','costos_movimientos','pedidos','presupuesto_orden','presupuesto_pieza',
      'alertas_faltante_material','remision_ordenes','inventario_producto','danos_equipos'] loop
    execute format('select count(*) from %I where orden = $1', t) into v_n using b.orden;
    if v_n > 0 then v_ocupado := concat_ws(', ', v_ocupado, t); end if;
  end loop;
  if exists (select 1 from prioridad_area where orden_prod = b.orden) then v_ocupado := concat_ws(', ', v_ocupado, 'prioridad_area'); end if;
  if exists (select 1 from reproceso_casos where clave = 'o' || b.orden) then v_ocupado := concat_ws(', ', v_ocupado, 'reproceso_casos'); end if;
  if v_ocupado is not null then
    raise exception 'El número % ya tiene información guardada (%). No se restauró nada.', v_lbl, v_ocupado;
  end if;

  -- 1) la orden
  insert into opp_ordenes select * from jsonb_populate_record(null::opp_ordenes, v_d -> 'orden');

  -- 2) lo que se había borrado
  for i in 1 .. array_length(v_ins, 1) loop
    k := v_ins[i][1]; t := v_ins[i][2];
    if v_d -> k is null or jsonb_typeof(v_d -> k) = 'null' then continue; end if;
    execute format('insert into %I overriding system value select * from jsonb_populate_recordset(null::%I, $1)', t, t)
      using case when jsonb_typeof(v_d -> k) = 'object' then jsonb_build_array(v_d -> k) else v_d -> k end;
    get diagnostics v_n = row_count;
    if v_n > 0 and t in ('produccion','opp_piezas','pedidos') then v_resumen := v_resumen || jsonb_build_object(t, v_n); end if;
  end loop;

  -- 3) costos: los desvinculados (de compras) se vuelven a ligar; los borrados se reinsertan
  if jsonb_typeof(v_d -> 'costos_movimientos') = 'array' then
    update costos_movimientos c set orden = x.orden, opp = x.opp, suborden = x.suborden
      from jsonb_populate_recordset(null::costos_movimientos, v_d -> 'costos_movimientos') x
      where c.id = x.id;
    insert into costos_movimientos
      select * from jsonb_populate_recordset(null::costos_movimientos, v_d -> 'costos_movimientos') x
      where not exists (select 1 from costos_movimientos c where c.id = x.id);
    get diagnostics v_n = row_count;
    if v_n > 0 then v_resumen := v_resumen || jsonb_build_object('costos', v_n); end if;
  end if;

  -- 4) documentos que solo se habían desvinculado: se vuelve a poner la orden
  if jsonb_typeof(v_d -> 'recibos_caja_items') = 'array' then
    update recibos_caja_items c set orden = x.orden, suborden = x.suborden
      from jsonb_populate_recordset(null::recibos_caja_items, v_d -> 'recibos_caja_items') x where c.id = x.id;
  end if;
  if jsonb_typeof(v_d -> 'remision_items') = 'array' then
    update remision_items c set orden = x.orden
      from jsonb_populate_recordset(null::remision_items, v_d -> 'remision_items') x where c.id = x.id;
  end if;
  if jsonb_typeof(v_d -> 'facturas_venta_items') = 'array' then
    update facturas_venta_items c set orden = x.orden
      from jsonb_populate_recordset(null::facturas_venta_items, v_d -> 'facturas_venta_items') x where c.id = x.id;
  end if;

  update ordenes_eliminadas set restaurado_en = now(), restaurado_por = auth.jwt() ->> 'email' where id = p_id;
  return v_resumen;
end $$;

revoke all on function restaurar_orden(bigint) from public, anon;
grant execute on function restaurar_orden(bigint) to authenticated;
