-- Un registro de producción puede consumir más de una materia prima o insumo.
-- El primero sigue en materia_prima / consumo_mp; los demás van aquí:
-- [{ "materia_prima": "...", "consumo_mp": "..." }]
alter table public.produccion add column if not exists consumos_adicionales jsonb;
