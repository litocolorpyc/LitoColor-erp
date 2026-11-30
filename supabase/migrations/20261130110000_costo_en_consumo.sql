-- Líneas de compra de materiales de inventario: la compra solo entra a bodega
-- y el costo llega a la orden cuando el material se consume.
--   true  = línea con la regla nueva, su costo se cuenta al consumir
--   false = línea con la regla nueva, su costo se cargó desde la compra
--   null  = línea registrada antes de este cambio
alter table public.recibos_caja_items add column if not exists costo_en_consumo boolean;
