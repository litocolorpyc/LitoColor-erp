-- Eliminar una orden EN SU TOTALIDAD (pedido de Diana, 17dic26): se borra con todo
-- lo que tiene (tiempos, costos, pedidos, inventario de producto, reprocesos...)
-- y su número queda libre para crear otra orden desde ceros con el mismo número.
-- Reemplaza la versión anterior, que se negaba si la orden tenía actividad.
--
-- Qué se BORRA: orden, piezas, presupuesto, registros de producción, costos de
--   la orden (consumos automáticos, manuales...), pedidos, inventario de producto,
--   daños de equipos, reprocesos, alertas y prioridad por área.
-- Qué se DESVINCULA (el documento sigue existiendo, solo pierde el N° de orden):
--   compras/recibos y sus costos (es plata realmente gastada), líneas de remisión
--   y de factura de venta. Los vínculos remisión↔orden sí se borran.
-- Todo queda guardado primero en ordenes_eliminadas (copia de respaldo completa).
-- El stock de materiales consumidos lo devuelve la pantalla (necesita leer el
-- texto de cada consumo) justo después de que esta función termina bien.
-- Solo Gerente y Jefe de Producción.

drop function if exists eliminar_orden(int);

create function eliminar_orden(p_orden int)
returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_lbl text := etiqueta_orden(p_orden);
  v_clave text := 'o' || p_orden;
  v_datos jsonb;
  v_resumen jsonb := '{}'::jsonb;
  v_n int;
begin
  if coalesce(rol_actual(), '') not in ('gerente', 'jefe_produccion') then
    raise exception 'Solo el Gerente y el Jefe de Producción pueden eliminar una orden';
  end if;

  lock table opp_ordenes in share row exclusive mode;
  perform 1 from opp_ordenes where orden = p_orden for update;
  if not found then
    raise exception 'No existe la orden %', v_lbl;
  end if;

  -- 1) copia de respaldo completa
  select jsonb_build_object(
    'orden', (select to_jsonb(o) from opp_ordenes o where orden = p_orden),
    'piezas', (select jsonb_agg(to_jsonb(p)) from opp_piezas p where orden = p_orden),
    'presupuesto', (select to_jsonb(p) from presupuesto_orden p where orden = p_orden),
    'presupuesto_pieza', (select jsonb_agg(to_jsonb(p)) from presupuesto_pieza p where orden = p_orden),
    'prioridad_area', (select jsonb_agg(to_jsonb(p)) from prioridad_area p where orden_prod = p_orden),
    'alertas', (select jsonb_agg(to_jsonb(a)) from alertas_faltante_material a where orden = p_orden),
    'produccion', (select jsonb_agg(to_jsonb(p)) from produccion p where orden = p_orden),
    'costos_movimientos', (select jsonb_agg(to_jsonb(c)) from costos_movimientos c where orden = p_orden),
    'recibos_caja_items', (select jsonb_agg(to_jsonb(c)) from recibos_caja_items c where orden = p_orden),
    'pedidos', (select jsonb_agg(to_jsonb(c)) from pedidos c where orden = p_orden),
    'remision_ordenes', (select jsonb_agg(to_jsonb(c)) from remision_ordenes c where orden = p_orden),
    'remision_items', (select jsonb_agg(to_jsonb(c)) from remision_items c where orden = p_orden),
    'facturas_venta_items', (select jsonb_agg(to_jsonb(c)) from facturas_venta_items c where orden = p_orden),
    'inventario_producto', (select jsonb_agg(to_jsonb(c)) from inventario_producto c where orden = p_orden),
    'danos_equipos', (select jsonb_agg(to_jsonb(c)) from danos_equipos c where orden = p_orden),
    'reproceso_casos', (select jsonb_agg(to_jsonb(c)) from reproceso_casos c where clave = v_clave or clave like v_clave || '-%'),
    'reproceso_evidencias', (select jsonb_agg(to_jsonb(c)) from reproceso_evidencias c where clave = v_clave or clave like v_clave || '-%')
  ) into v_datos;
  insert into ordenes_eliminadas (orden, datos, usuario)
  values (p_orden, v_datos, auth.jwt() ->> 'email');

  -- 2) lo que solo se desvincula (el documento o el gasto sigue existiendo)
  update costos_movimientos set orden = null, opp = null, suborden = null
    where orden = p_orden and recibo_id is not null;
  get diagnostics v_n = row_count;
  if v_n > 0 then v_resumen := v_resumen || jsonb_build_object('costos de compras desvinculados', v_n); end if;
  update recibos_caja_items set orden = null, suborden = null where orden = p_orden;
  update remision_items set orden = null where orden = p_orden;
  update facturas_venta_items set orden = null where orden = p_orden;

  -- 3) lo que se borra
  delete from costos_movimientos where orden = p_orden;
  get diagnostics v_n = row_count;
  if v_n > 0 then v_resumen := v_resumen || jsonb_build_object('costos', v_n); end if;
  delete from produccion where orden = p_orden;
  get diagnostics v_n = row_count;
  if v_n > 0 then v_resumen := v_resumen || jsonb_build_object('registros de producción', v_n); end if;
  delete from pedidos where orden = p_orden;
  delete from remision_ordenes where orden = p_orden;
  delete from inventario_producto where orden = p_orden or caso_clave = v_clave;
  delete from danos_equipos where orden = p_orden;
  delete from reproceso_evidencias where clave = v_clave or clave like v_clave || '-%';
  delete from reproceso_casos where clave = v_clave or clave like v_clave || '-%';
  delete from alertas_faltante_material where orden = p_orden;
  delete from prioridad_area where orden_prod = p_orden;
  delete from presupuesto_pieza where orden = p_orden;
  delete from presupuesto_orden where orden = p_orden;
  delete from opp_piezas where orden = p_orden;
  delete from opp_ordenes where orden = p_orden;

  return v_resumen;
end $$;

revoke all on function eliminar_orden(int) from public, anon;
grant execute on function eliminar_orden(int) to authenticated;
