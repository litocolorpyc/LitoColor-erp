// Módulo del reloj checador. Lo usan TANTO index.html como registro.html,
// así que cualquier corrección aquí aplica a las dos pantallas a la vez.
import { sb } from './supabase-client.js';
import { DB, normProd } from './store.js';
import { toast, fmtNum, fechaHoyLocal, normNombreMaterial, etiquetaOrden, requerimientosMaterialPieza, consumosDeRegistro, costosAutoDeConsumo } from './helpers.js';
import { getOrdenesSeleccionables, subprocesosDeArea, estadoOrden } from './ordenes.js';

const timerIntervals = new Map();
const sessionRates = new Map();
let onChangeCallback = null; // lo define quien inicialice este módulo

function renderRecentReg(){
  const tbody = document.querySelector('#tbl-reg-recent tbody');
  if(!tbody) return;
  const nombre = document.getElementById('r-operario').value;
  const hint = document.getElementById('reg-recent-hint');
  if(!nombre){
    tbody.innerHTML = '<tr><td colspan="5" style="text-align:center;color:var(--ink-faint)">Elige tu nombre arriba para ver tu historial</td></tr>';
    if(hint) hint.textContent = 'elige tu nombre arriba';
    return;
  }
  if(hint) hint.textContent = 'de ' + nombre;
  const recent = DB.produccion.filter(r => r.operario === nombre).slice(0,12);
  tbody.innerHTML = recent.map(r=>{
    // Ojo: horaFin queda seteada TANTO al finalizar de verdad como al
    // pausar (ver finishActivity) — el que distingue una cosa de la otra
    // es procesoCompleto. Antes esto solo miraba horaFin, así que una
    // actividad pausada aparecía acá como "✓ Completo".
    let estado;
    if(!r.horaIni) estado = '<span class="estado-chip pending">📌 Asignada</span>';
    else if(!r.horaFin) estado = '<span class="estado-chip estado-chip-warn">⏱ En curso</span>';
    else if(r.procesoCompleto === false) estado = `<span class="estado-chip estado-chip-warn">⏸ Pausada${r.motivoPausa ? ' — ' + r.motivoPausa : ''}</span>`;
    else estado = '<span class="estado-chip done">✓ Completo</span>';
    const pieza = r.op ? r.op : (r.orden ? '<span style="color:var(--ink-faint)">sin pieza</span>' : '—');
    return `<tr><td>${(r.fecha||'').slice(0,10)}</td><td>${r.actividad||'—'}</td><td>${r.orden!=null ? etiquetaOrden(r.orden) : '—'}</td><td>${pieza}</td><td>${estado}</td></tr>`;
  }).join('') || '<tr><td colspan="5" style="text-align:center;color:var(--ink-faint)">Sin registros todavía</td></tr>';
}

function populateOrdenSelect(){
  const sel = document.getElementById('r-orden');
  const valorPrevio = sel.value;
  const activas = getOrdenesSeleccionables();
  sel.innerHTML = '<option value="">Selecciona una orden…</option>' +
    activas.map(o => `<option value="${o.orden}">${etiquetaOrden(o.orden)} — ${o.cliente || ''}${o.producto ? ' · ' + o.producto : ''}</option>`).join('');
  if(activas.some(o => String(o.orden) === valorPrevio)) sel.value = valorPrevio;
}

// Opciones de Actividad/Máquina para un área — se reutilizan tanto en el
// formulario de "Iniciar actividad" como en la tarjeta de una actividad
// ASIGNADA que el operario todavía no empezó (ver runningCardPendienteHTML).
function actividadOptionsHTML(area){
  const acts = DB.actividades.filter(a=>a.area===area && a.activo!==false);
  return acts.map(a=>`<option value="${a.etiqueta}">${a.etiqueta}</option>`).join('') || '<option value="">Sin actividades para esta área</option>';
}
function maquinaOptionsHTML(area){
  const maqs = DB.maquinas.filter(m=>m.area===area && m.activo!==false);
  return '<option value="">Trabajo manual (sin máquina)</option>' +
    maqs.map(m=>`<option value="${m.nombre}">${m.nombre}</option>`).join('');
}
// Motivos de pausa (Desayuno, Almuerzo, Cambio de actividad, Daño de
// máquina, …) — catálogo en Maestros. Se piden al "Pausar" una actividad.
function motivoPausaOptionsHTML(){
  const motivos = DB.motivos_pausa.filter(m=>m.activo!==false);
  return '<option value="">— elige un motivo —</option>' +
    motivos.map(m=>`<option value="${m.nombre}">${m.nombre}</option>`).join('');
}
// Motivos de reproceso (Error de impresión, Daño de máquina, …) — catálogo
// en Maestros. Se piden cuando "¿Reproceso?" = Sí, sea al finalizar una
// actividad espontáneamente marcada como reproceso, o al crearla ya
// planeada desde el módulo Reprocesos.
function motivoReprocesoOptionsHTML(seleccionado){
  const motivos = DB.motivos_reproceso.filter(m=>m.activo!==false);
  return '<option value="">— elige un motivo —</option>' +
    motivos.map(m=>`<option value="${m.nombre}"${m.nombre===seleccionado?' selected':''}>${m.nombre}</option>`).join('');
}
// Pasos internos de un área (catálogo "Subprocesos" en Maestros, ej.
// Terminado → Doblar pestañas/Engomado/Cerrar) — solo si el área tiene
// alguno definido. Mientras no estén TODOS registrados como terminados,
// el área no cuenta como completa (ver areasCompletadasPorPieza).
function subprocesoOptionsHTML(area){
  const subs = subprocesosDeArea(area);
  return '<option value="">— elige el subproceso —</option>' +
    subs.map(s=>`<option value="${s.nombre}">${s.nombre}</option>`).join('');
}
function populateActividadReg(){
  document.getElementById('r-actividad').innerHTML = actividadOptionsHTML(document.getElementById('r-area').value);
}
function populateMaquinaReg(){
  document.getElementById('r-maquina').innerHTML = maquinaOptionsHTML(document.getElementById('r-area').value);
}
function populateSubprocesoReg(){
  const area = document.getElementById('r-area').value;
  const subs = subprocesosDeArea(area);
  const wrap = document.getElementById('r-subproceso-wrap');
  if(!wrap) return;
  wrap.style.display = subs.length ? '' : 'none';
  document.getElementById('r-subproceso').innerHTML = subprocesoOptionsHTML(area);
}
function populatePiezaReg(){
  const orden = parseInt(document.getElementById('r-orden').value, 10);
  const sel = document.getElementById('r-pieza');
  const piezas = DB.opp_piezas.filter(p => p.orden === orden);
  sel.innerHTML = '<option value="">— Sin OPP / general —</option>' +
    piezas.map(p => `<option value="${p.op}" data-suborden="${p.suborden}">${p.suborden}. ${p.pieza || 'Pieza'}</option>`).join('');
  const hint = document.getElementById('r-pieza-hint');
  if(hint) hint.textContent = piezas.length ? '⚠️ elígela, o el avance de la orden no se va a actualizar' : '';
  sel.onchange = () => { if(hint) hint.textContent = (sel.value && piezas.length) ? '' : (piezas.length ? '⚠️ elígela, o el avance de la orden no se va a actualizar' : ''); };
}
function toggleSinOrden(){
  const sinOrden = document.getElementById('r-sin-orden').checked;
  document.getElementById('r-concepto-wrap').style.display = sinOrden ? '' : 'none';
  document.getElementById('r-orden').closest('.field').style.display = sinOrden ? 'none' : '';
  document.getElementById('r-pieza').closest('.field').style.display = sinOrden ? 'none' : '';
  if(sinOrden){
    document.getElementById('r-orden').value = '';
    document.getElementById('r-pieza').innerHTML = '<option value="">— Sin OPP / general —</option>';
    document.getElementById('r-orden').classList.remove('campo-requerido-error');
  } else {
    document.getElementById('r-concepto').value = '';
  }
}

function limpiarErrorCampo(el){ el.classList.remove('campo-requerido-error'); }

// Fuente de verdad: el maestro "Áreas" (con su orden por defecto). Se le
// suman las áreas de Máquinas/Actividades que todavía no estén cargadas
// ahí, para no perder ninguna que ya esté en uso — quedan al final,
// ordenadas alfabéticamente, hasta que alguien las agregue al maestro.
export function listaAreasDisponibles(){
  const nombres = Array.from(new Set([
    ...DB.areas.filter(a=>a.activo!==false).map(a=>a.nombre),
    ...DB.maquinas.map(m=>m.area),
    ...DB.actividades.filter(a=>a.activo!==false).map(a=>a.area)
  ])).filter(Boolean);
  const ordenMap = new Map(DB.areas.map(a => [a.nombre, a.orden ?? 999]));
  return nombres.sort((a,b) => (ordenMap.get(a) ?? 999) - (ordenMap.get(b) ?? 999) || a.localeCompare(b));
}

export function populateReg(){
  const opSel = document.getElementById('r-operario');
  opSel.innerHTML = '<option value="">Selecciona tu nombre…</option>' +
    DB.personal.filter(p=>p.activo).map(p=>`<option value="${p.nombre}" data-rate="${p.valor_hora||0}">${p.nombre} — ${p.cargo}</option>`).join('');

  const areas = listaAreasDisponibles();
  const areaSel = document.getElementById('r-area');
  const areaPrevia = areaSel.value;
  areaSel.innerHTML = areas.map(a=>`<option value="${a}">${a}</option>`).join('');
  if(areas.includes(areaPrevia)) areaSel.value = areaPrevia;
  populateActividadReg();
  populateMaquinaReg();
  populateSubprocesoReg();
  populateOrdenSelect();

  const dlResp = document.getElementById('reg-responsables-datalist');
  if(dlResp) dlResp.innerHTML = DB.personal.filter(p=>p.activo).map(p=>`<option value="${p.nombre}">`).join('');
}

// Arma el <select> de insumos disponibles para el área de esta actividad,
// con una opción "Otro" para cuando el insumo no está en el maestro todavía.
// El desplegable de "Insumo consumido" junta TRES fuentes, en este orden:
//   1) los materiales de la ORDEN — el papel de cualquiera de sus piezas
//      (materialesOrden), sin importar el área que se esté trabajando: si
//      estás en Plastificado o Terminado también puede hacer falta anotar
//      el papel de la orden, no solo en Guillotina/Corte inicial como era
//      antes.
//   2) las materias primas vinculadas a esta área desde Maestros >
//      Materias primas > "Áreas que consumen" (una materia prima puede
//      quedar disponible en varias áreas a la vez).
//   3) los insumos por defecto de esta área (Maestros > Materiales por
//      área — planchas, tinta, colbón, grapas, etc.).
// Las dos primeras SIEMPRE son "Materia prima" (lo que consume la orden);
// la tercera es "Insumo" (lo que consume el proceso/la máquina) — se
// agrupan en <optgroup> separados para que el operario vea de un vistazo
// cuál es cuál, y un insumo "Indirecto" (Maestros > Materiales por área)
// queda marcado porque su consumo NO se le carga a ninguna orden (ver
// descontarInventarioYCargarCosto).
export function materialSelectOptionsHTML(area, valorActual, materialesOrden){
  const opcionesInsumo = DB.insumos_area.filter(m => m.area === area && m.activo !== false)
    .map(m => ({ nombre: m.nombre, unidad: m.unidad, indirecto: m.tipo_consumo === 'Indirecto' }));
  const codigosVinculados = new Set(DB.materias_primas_areas.filter(x => x.area === area).map(x => x.materia_prima_codigo));
  const nombresYaListados = new Set(opcionesInsumo.map(m => m.nombre));
  const opcionesMPArea = DB.materias_primas.filter(m => codigosVinculados.has(m.codigo) && !nombresYaListados.has(m.nombre))
    .map(m => ({ nombre: m.nombre, unidad: m.unidad || 'pliegos' }));
  opcionesMPArea.forEach(m => nombresYaListados.add(m.nombre));
  // Comparación también NORMALIZADA (coma/punto decimal, mayúsculas, espacios)
  // — evita mostrar como si fueran dos insumos distintos el mismo material
  // ya listado arriba solo porque el texto de la orden se tipeó distinto
  // (ver normNombreMaterial y el mismo respaldo en buscarMaterialPorNombre).
  // Antes esto pasaba con "Carton Industrial 1,5 mm" (catálogo) vs
  // "Carton Industrial 1.5 mm" (de la orden): salían dos opciones casi
  // idénticas y el operario no tenía forma de saber cuál sí calculaba costo.
  const nombresNormYaListados = new Set(Array.from(nombresYaListados, normNombreMaterial));

  const opcionesOrden = (materialesOrden || [])
    .filter(nombre => nombre && !nombresYaListados.has(nombre) && !nombresNormYaListados.has(normNombreMaterial(nombre)))
    .map(nombre => {
      const mat = DB.materias_primas.find(m => m.nombre === nombre);
      return { nombre, unidad: (mat && mat.unidad) || 'pliegos', deOrden: true };
    });

  const opcionesMateriaPrima = [...opcionesOrden, ...opcionesMPArea];
  const coincide = [...opcionesMateriaPrima, ...opcionesInsumo].some(m => m.nombre === valorActual);
  const otroSeleccionado = !!valorActual && !coincide;
  const opcionHTML = m => `<option value="${m.nombre}"${m.nombre===valorActual?' selected':''}>${m.nombre}${m.deOrden ? ' (de esta orden)' : (m.unidad?' ('+m.unidad+')':'')}${m.indirecto ? ' — indirecto, no se carga a la orden' : ''}</option>`;

  const opts = ['<option value="">— Sin insumo registrado —</option>'];
  if(opcionesMateriaPrima.length) opts.push(`<optgroup label="Materia prima">${opcionesMateriaPrima.map(opcionHTML).join('')}</optgroup>`);
  if(opcionesInsumo.length) opts.push(`<optgroup label="Insumo">${opcionesInsumo.map(opcionHTML).join('')}</optgroup>`);
  opts.push(`<option value="__otro__"${otroSeleccionado?' selected':''}>Otro / no está en la lista…</option>`);
  return opts.join('');
}

export function parseCantidadConsumo(consumoMp){
  if(!consumoMp) return '';
  const m = String(consumoMp).match(/^([\d.,]+)/);
  return m ? m[1].replace(',', '.') : '';
}

// Unidad para pedir el consumo como NÚMERO (en vez de texto libre) — se
// necesita un número limpio para poder descontar del inventario (punto 13
// de AjustesERP). Mismo criterio de siempre para insumos_area (solo si
// tiene "unidad" configurada); se agrega el papel de "Materias primas"
// como fuente nueva, siempre con unidad (pliegos por defecto), porque ahí
// sí queremos llevar inventario sin depender de que alguien lo configure.
// Usa el mismo buscarMaterialPorNombre que el descuento — así el campo de
// cantidad numérica aparece exactamente cuando ese consumo SÍ va a mover
// inventario (antes un insumo retirado con el mismo nombre podía decidir la
// unidad, o un nombre con coma/punto distinto dejaba el campo en texto libre).
export function unidadNumericaDelMaterial(area, nombre){
  const encontrado = buscarMaterialPorNombre(area, nombre);
  if(!encontrado) return null;
  if(encontrado.tabla === 'insumos_area') return encontrado.mat.unidad || null;
  return encontrado.mat.unidad || 'pliegos';
}

// Tarjeta de una actividad ASIGNADA por un jefe/gerente (ver "Prioridad de
// producción" en js/ordenes.js) que el operario todavía no empezó — no
// tiene hora_ini. Se ve de inmediato en "Tus actividades en curso" apenas
// se asigna, aunque no haya tiempos registrados todavía; el operario elige
// la actividad/máquina puntual y le da "Empezar" para que arranque el reloj.
function runningCardPendienteHTML(row){
  return `<div class="reg-running-card reg-running-pendiente" data-id="${row.id}" data-area="${row.area || ''}">
    <div class="reg-running-row"><span>SubOrden</span><b>${row.orden ? etiquetaOrden(row.orden) : '—'}${row.op ? ' / ' + row.op : ''}</b></div>
    <div class="reg-running-row"><span>Área asignada</span><b>${row.area || '—'}</b></div>
    ${row.asignado_por ? `<div class="reg-running-row"><span>Asignada por</span><b>${row.asignado_por}</b></div>` : ''}
    <span class="estado-chip pending">📌 asignada, sin iniciar</span>
    ${row.reproceso === 'Si' ? `<div class="reg-running-row"><span>↺ Reproceso</span><b>${row.motivo_reproceso || 'sin motivo'}${row.responsable_reproceso ? ' — ' + row.responsable_reproceso : ''}</b></div>` : ''}
    <div class="form-row">
      <div class="field"><label>Actividad</label><select class="rc-actividad-select">${actividadOptionsHTML(row.area)}</select></div>
      <div class="field"><label>Máquina</label><select class="rc-maquina-select">${maquinaOptionsHTML(row.area)}</select></div>
    </div>
    ${subprocesosDeArea(row.area).length ? `<div class="form-row">
      <div class="field full"><label>Subproceso <span class="card-hint">(este proceso tiene varios pasos — elige cuál vas a hacer)</span></label><select class="rc-subproceso-select">${subprocesoOptionsHTML(row.area)}</select></div>
    </div>` : ''}
    <button type="button" class="btn-primary btn-clock rc-empezar">▶ Empezar esta actividad</button>
  </div>`;
}

function runningCardHTML(row){
  if(!row.hora_ini) return runningCardPendienteHTML(row);
  return `<div class="reg-running-card" data-id="${row.id}" data-area="${row.area || ''}">
    <div class="reg-running-row"><span>SubOrden</span><b>${row.orden ? etiquetaOrden(row.orden) : '—'}${row.op ? ' / ' + row.op : ''}</b></div>
    <div class="reg-running-row"><span>Actividad</span><b>${row.actividad || '—'}</b></div>
    <div class="reg-running-row"><span>Máquina</span><b>${row.maquina || 'Trabajo manual'}</b></div>
    <div class="reg-running-row"><span>Hora inicio</span><b>${row.hora_ini || '—'}</b></div>
    <div class="reg-timer" data-timer="${row.id}">00:00:00</div>
    <div class="form-row">
      <div class="field"><label>Cantidad producida</label><input type="number" class="rc-cantidad" min="0" value="${row.cantidad ?? ''}"></div>
      <div class="field"><label>¿Reproceso?</label><select class="rc-reproceso"><option value="No"${row.reproceso!=='Si'?' selected':''}>No</option><option value="Si"${row.reproceso==='Si'?' selected':''}>Sí</option></select></div>
    </div>
    <div class="form-row rc-reproceso-wrap" style="display:none">
      <div class="field"><label>Motivo del reproceso</label><select class="rc-motivo-reproceso">${motivoReprocesoOptionsHTML(row.motivo_reproceso)}</select></div>
      <div class="field"><label>Responsable</label><input type="text" class="rc-responsable-reproceso" list="reg-responsables-datalist" placeholder="quién/qué lo causó" value="${row.responsable_reproceso || ''}"></div>
      <div class="field"><label>Costo adicional <span class="card-hint">(opcional)</span></label><input type="number" class="rc-costo-adicional-reproceso" min="0" value="${row.costo_adicional_reproceso ?? ''}"></div>
    </div>
    <div class="form-row">
      <div class="field full">
        <label>¿Quedó terminado ${row.subproceso ? `este subproceso (${row.subproceso})` : `este proceso (${row.area || '—'})`}?</label>
        <select class="rc-proceso-completo">
          <option value="No">No, continuaré después</option>
          <option value="Si" selected>Sí, terminé este proceso</option>
        </select>
        <span class="card-hint">Si eliges "No", esta orden NO va a contar este proceso como terminado hasta que lo finalices de verdad. Un operario no puede tener dos actividades corriendo a la vez — pausa esta para poder iniciar otra.</span>
      </div>
    </div>
    <div class="form-row rc-motivo-pausa-wrap" style="display:none">
      <div class="field full"><label>Motivo de la pausa</label><select class="rc-motivo-pausa">${motivoPausaOptionsHTML()}</select></div>
    </div>
    <div class="reg-running-row"><span>Materiales consumidos</span><b class="card-hint">del área ${row.area || '—'}</b></div>
    <div class="consumos-editor"></div>
    ${row.actividad === 'Remisión y Despacho' ? `<div class="form-row">
      <div class="field full"><label>Número de remisión <span class="card-hint">(al terminar esta actividad, la orden queda Cerrada)</span></label><input type="text" class="rc-numero-remision" placeholder="ej. REM-00123" value="${row.numero_remision || ''}"></div>
    </div>` : ''}
    <div class="field full"><label>Comentario</label><textarea class="rc-comentario" rows="2">${row.comentario || ''}</textarea></div>
    <button type="button" class="btn-primary btn-clock rc-finish">⏹ Finalizar esta actividad</button>
  </div>`;
}

// Muestra/oculta el motivo de pausa y cambia el texto del botón según lo
// que el operario elija en "¿Quedó terminado este proceso?".
function wirePausaToggle(card){
  const sel = card.querySelector('.rc-proceso-completo');
  const actualizar = () => {
    const esPausa = sel.value === 'No';
    card.querySelector('.rc-motivo-pausa-wrap').style.display = esPausa ? '' : 'none';
    card.querySelector('.rc-finish').textContent = esPausa ? '⏸ Pausar esta actividad' : '⏹ Finalizar esta actividad';
  };
  sel.addEventListener('change', actualizar);
  actualizar();
}

// Muestra/oculta Motivo/Responsable/Costo adicional según "¿Reproceso?" —
// mismo patrón que wirePausaToggle. Si la tarjeta nació ya marcada como
// reproceso (creada desde el módulo Reprocesos o el botón "↺" de la
// orden), arranca abierta de una.
function wireReprocesoToggle(card){
  const sel = card.querySelector('.rc-reproceso');
  const wrap = card.querySelector('.rc-reproceso-wrap');
  if(!sel || !wrap) return;
  const actualizar = () => { wrap.style.display = sel.value === 'Si' ? '' : 'none'; };
  sel.addEventListener('change', actualizar);
  actualizar();
}

// Todos los papeles usados en CUALQUIER pieza de la orden, para que estén
// disponibles como material sin importar qué área se esté trabajando.
export function materialesDeOrden(orden){
  return orden != null
    ? [...new Set(DB.opp_piezas.filter(p => p.orden === orden).map(p => p.papel).filter(Boolean))]
    : [];
}

// ---------- editor de materiales consumidos (varios por registro) ----------
// Lo usan la tarjeta de la actividad en curso (Registrar / pantalla de
// operario) y "Corregir registro". Siempre muestra al menos dos filas.
const MINIMO_FILAS_CONSUMO = 2;

export function montarEditorConsumos(cont, { area, materialesOrden, items = [] }){
  cont.innerHTML = '<div class="consumos-filas"></div><button type="button" class="btn-secondary consumo-agregar" style="margin:0 0 12px">+ Agregar otro material</button>';
  const filas = cont.querySelector('.consumos-filas');
  const renumerar = () => Array.from(filas.children).forEach((fila, i) => {
    fila.querySelector('.consumo-n').textContent = i + 1;
    fila.querySelector('.consumo-quitar').style.display = i < MINIMO_FILAS_CONSUMO ? 'none' : '';
  });
  const agregar = (item = {}) => {
    const fila = document.createElement('div');
    fila.className = 'form-row consumo-fila';
    fila.innerHTML = `<div class="field">
        <label>Materia prima / insumo <span class="consumo-n"></span></label>
        <select class="rc-materia-select">${materialSelectOptionsHTML(area, item.materia, materialesOrden)}</select>
        <input type="text" class="rc-materia-otro" placeholder="especifica el insumo" style="display:none;margin-top:5px">
      </div>
      <div class="field">
        <label class="rc-consumo-label">Consumo</label>
        <input type="number" class="rc-consumo-num" min="0" step="0.01" placeholder="cantidad">
        <input type="text" class="rc-consumo" placeholder="ej. 2 planchas, 150 g">
        <button type="button" class="row-btn row-btn-danger consumo-quitar" style="margin-top:5px;align-self:flex-start">Quitar</button>
      </div>`;
    const sel = fila.querySelector('.rc-materia-select');
    const otro = fila.querySelector('.rc-materia-otro');
    const num = fila.querySelector('.rc-consumo-num');
    const txt = fila.querySelector('.rc-consumo');
    const ajustar = nombre => {
      const unidad = nombre && nombre !== '__otro__' ? unidadNumericaDelMaterial(area, nombre) : null;
      num.dataset.unidad = unidad || '';
      num.style.display = unidad ? 'block' : 'none';
      txt.style.display = unidad ? 'none' : 'block';
      fila.querySelector('.rc-consumo-label').textContent = 'Consumo' + (unidad ? ' (' + unidad + ')' : '');
    };
    if(sel.value === '__otro__'){ otro.style.display = 'block'; otro.value = item.materia || ''; }
    ajustar(item.materia);
    if(num.style.display === 'none') txt.value = item.consumo || '';
    else num.value = parseCantidadConsumo(item.consumo);
    sel.addEventListener('change', () => {
      otro.style.display = sel.value === '__otro__' ? 'block' : 'none';
      if(sel.value === '__otro__') otro.focus();
      ajustar(sel.value);
    });
    fila.querySelector('.consumo-quitar').addEventListener('click', () => { fila.remove(); renumerar(); });
    filas.appendChild(fila);
    renumerar();
  };
  for(let i = 0; i < Math.max(MINIMO_FILAS_CONSUMO, items.length); i++) agregar(items[i]);
  cont.querySelector('.consumo-agregar').addEventListener('click', () => agregar());
}

// Filas con algo escrito: { materia, consumo (texto que se guarda), cantidad (número que descuenta inventario, o null) }
export function leerEditorConsumos(cont){
  return Array.from(cont.querySelectorAll('.consumo-fila')).map(fila => {
    const sel = fila.querySelector('.rc-materia-select').value;
    const materia = sel === '__otro__' ? (fila.querySelector('.rc-materia-otro').value.trim() || null) : (sel || null);
    const num = fila.querySelector('.rc-consumo-num');
    const numerico = num.style.display !== 'none';
    const consumo = numerico
      ? (num.value ? num.value + (num.dataset.unidad ? ' ' + num.dataset.unidad : '') : null)
      : (fila.querySelector('.rc-consumo').value.trim() || null);
    const cantidad = numerico && parseFloat(num.value) > 0 ? parseFloat(num.value) : null;
    return { materia, consumo, cantidad };
  }).filter(c => c.materia || c.consumo);
}

export function errorEnConsumos(lista){
  if(lista.length > 1 && lista.some(c => !c.materia)) return 'Hay un consumo sin material: elige a qué material corresponde';
  const vistos = new Set();
  for(const c of lista){
    if(!c.materia) continue;
    const clave = normNombreMaterial(c.materia);
    if(vistos.has(clave)) return `"${c.materia}" está repetido: déjalo en una sola fila con la cantidad total`;
    vistos.add(clave);
  }
  return null;
}

// Columnas de la base para guardar una lista de consumos.
export function columnasDeConsumos(lista){
  const [primero, ...resto] = lista;
  return {
    materia_prima: primero ? primero.materia : null,
    consumo_mp: primero ? primero.consumo : null,
    consumos_adicionales: resto.length ? resto.map(c => ({ materia_prima: c.materia, consumo_mp: c.consumo })) : null
  };
}

// Descuenta inventario y carga el costo de cada consumo numérico. Devuelve los avisos.
export async function aplicarConsumos(lista, { area, orden, suborden, fecha, produccionId }){
  let avisos = '';
  for(const c of lista){
    if(!c.materia || !c.cantidad) continue;
    const resultado = await descontarInventarioYCargarCosto({ nombre: c.materia, area, cantidad: c.cantidad, orden, suborden, fecha, produccionId });
    avisos += avisoConsumoNoReflejado(resultado, c.materia);
  }
  return avisos;
}

// Devuelve al inventario todo lo que un registro había descontado y borra sus costos automáticos.
export async function revertirConsumosDeRegistro(r){
  for(const c of consumosDeRegistro(r)){
    if(!c.materia || !unidadNumericaDelMaterial(r.area, c.materia)) continue;
    const cantidad = parseFloat(parseCantidadConsumo(c.consumo));
    if(cantidad > 0) await revertirConsumoDeRegistro(c.materia, r.area, cantidad, r.id);
  }
}

// Lo contrario de revertirConsumosDeRegistro: vuelve a descontar del inventario
// lo que un registro había consumido (se usa al restaurar una orden eliminada;
// sus costos automáticos ya vuelven con la restauración, por eso no se tocan).
export async function reaplicarConsumosDeRegistro(r){
  let fallidos = 0;
  for(const c of consumosDeRegistro(r)){
    if(!c.materia || !unidadNumericaDelMaterial(r.area, c.materia)) continue;
    const cantidad = parseFloat(parseCantidadConsumo(c.consumo));
    if(!(cantidad > 0)) continue;
    const encontrado = buscarMaterialPorNombre(r.area, c.materia);
    if(!encontrado){ fallidos++; continue; }
    try{
      await moverStockMaterial(encontrado.tabla, encontrado.mat[encontrado.key], -cantidad);
    }catch(err){
      console.error('No se pudo volver a descontar el consumo:', err);
      fallidos++;
    }
  }
  return fallidos;
}

function startCardTimer(id, fecha, horaIni){
  const horaIniDate = new Date(fecha + 'T' + horaIni);
  const tick = () => {
    const el = document.querySelector(`[data-timer="${id}"]`);
    if(!el) return;
    const ms = Date.now() - horaIniDate.getTime();
    const totalSec = Math.max(0, Math.floor(ms / 1000));
    const h = String(Math.floor(totalSec/3600)).padStart(2,'0');
    const m = String(Math.floor((totalSec%3600)/60)).padStart(2,'0');
    const s = String(totalSec%60).padStart(2,'0');
    el.textContent = `${h}:${m}:${s}`;
  };
  tick();
  timerIntervals.set(id, setInterval(tick, 1000));
}

async function refreshRunningSessions(){
  timerIntervals.forEach(id => clearInterval(id));
  timerIntervals.clear();

  const nombre = document.getElementById('r-operario').value;
  const cont = document.getElementById('reg-running-list');
  if(!nombre){
    cont.innerHTML = '<p style="color:var(--ink-faint);font-size:13px">Selecciona tu nombre arriba para ver tus actividades en curso.</p>';
    document.getElementById('reg-hint').textContent = 'elige tu nombre';
    return;
  }
  const hoy = fechaHoyLocal();
  // Incluye tanto lo realmente en curso HOY (hora_ini seteada) como
  // cualquier actividad ASIGNADA que todavía no se ha empezado (hora_ini
  // null) sin importar qué día se asignó — así el operario la sigue
  // viendo hasta que la empiece, no solo el día que se la repartieron.
  const { data, error } = await sb.from('produccion').select('*')
    .eq('operario', nombre).is('hora_fin', null)
    .or(`fecha.eq.${hoy},hora_ini.is.null`)
    .order('id', { ascending: true });
  if(error){ console.error(error); toast('No se pudo consultar tus actividades en curso'); return; }

  const rate = parseFloat(document.getElementById('r-operario').selectedOptions[0]?.dataset.rate || 0);
  (data || []).forEach(row => sessionRates.set(row.id, rate));

  const enCurso = (data || []).filter(r => r.hora_ini).length;
  const asignadas = (data || []).length - enCurso;
  const partesHint = [];
  if(enCurso) partesHint.push(`${enCurso} en curso`);
  if(asignadas) partesHint.push(`${asignadas} asignada(s) sin iniciar`);
  document.getElementById('reg-hint').textContent = partesHint.length ? partesHint.join(' · ') : 'sin actividades en curso ahora';

  if(!data || !data.length){
    cont.innerHTML = '<p style="color:var(--ink-faint);font-size:13px">No tienes actividades en curso. Inicia una arriba.</p>';
    return;
  }
  cont.innerHTML = data.map(row => runningCardHTML(row)).join('');
  data.forEach(row => {
    const card = cont.querySelector(`[data-id="${row.id}"]`);
    if(row.hora_ini){
      card.querySelector('.rc-finish').addEventListener('click', () => finishActivity(row.id, row.hora_ini, row.fecha));
      montarEditorConsumos(card.querySelector('.consumos-editor'), { area: row.area, materialesOrden: materialesDeOrden(row.orden), items: consumosDeRegistro(normProd(row)) });
      wirePausaToggle(card);
      wireReprocesoToggle(card);
      startCardTimer(row.id, row.fecha, row.hora_ini);
    } else {
      card.querySelector('.rc-empezar').addEventListener('click', () => empezarActividadAsignada(row.id));
    }
  });
}

// Un operario no puede tener tiempo corriendo en dos actividades a la vez
// — puede pausar la que tiene (ver rc-proceso-completo/rc-motivo-pausa) e
// ir a hacer otra, pero no las dos al mismo tiempo. Se consulta Supabase
// en vivo (no la memoria local) para cubrir el caso de que haya iniciado
// algo desde otro dispositivo/pestaña.
async function actividadEnCursoDelOperario(nombre){
  const { data, error } = await sb.from('produccion').select('id,actividad,area,orden,fecha,hora_ini')
    .eq('operario', nombre).is('hora_fin', null).not('hora_ini', 'is', null)
    .limit(1);
  if(error){ console.error(error); return null; } // no bloquear por un error de red, solo no se pudo verificar
  return (data && data[0]) || null;
}

// Mensaje de bloqueo con fecha/orden de la sesión que quedó abierta — para
// que se note de una si es de HOY (una actividad real que hay que pausar)
// o una sesión vieja olvidada (hay que pedirle a Jefe/Gerencia/Admin que
// la cierre desde "Corregir registro", en Operario).
function mensajeActividadEnCurso(enCurso){
  const cuando = enCurso.fecha === fechaHoyLocal() ? `hoy ${enCurso.hora_ini || ''}` : `el ${enCurso.fecha || '—'}`;
  return `Ya tienes "${enCurso.actividad || enCurso.area || 'una actividad'}" en curso desde ${cuando}${enCurso.orden ? ' (orden ' + etiquetaOrden(enCurso.orden) + ')' : ''} — finalízala o pausala antes de iniciar otra. Si es una sesión vieja que quedó olvidada, pídele a tu Jefe/Gerencia/Admin que la cierre desde "Corregir registro".`;
}

async function startActivity(){
  const nombre = document.getElementById('r-operario').value;
  if(!nombre){ toast('Selecciona tu nombre primero'); return; }

  const sinOrden = document.getElementById('r-sin-orden').checked;
  const ordenSel = document.getElementById('r-orden');
  const piezaSel = document.getElementById('r-pieza');
  limpiarErrorCampo(ordenSel);

  let concepto = null;
  if(sinOrden){
    concepto = document.getElementById('r-concepto').value.trim();
    if(!concepto){
      toast('Escribe el cliente o concepto del trabajo antes de iniciar');
      document.getElementById('r-concepto').focus();
      return;
    }
  } else {
    if(!ordenSel.value){
      toast('Selecciona una orden antes de iniciar — o marca "Trabajo sin orden asignada" si no aplica');
      ordenSel.classList.add('campo-requerido-error');
      ordenSel.focus();
      return;
    }
    const piezasDeEstaOrden = DB.opp_piezas.filter(p => p.orden === Number(ordenSel.value));
    if(piezasDeEstaOrden.length && !piezaSel.value){
      toast('Esta orden tiene piezas registradas — elige cuál estás trabajando');
      piezaSel.classList.add('campo-requerido-error');
      piezaSel.focus();
      return;
    }
  }

  const areaElegida = document.getElementById('r-area').value;
  const subprocesoSel = document.getElementById('r-subproceso');
  if(subprocesosDeArea(areaElegida).length && !subprocesoSel.value){
    toast('Este proceso tiene varios pasos — elige cuál subproceso vas a hacer');
    subprocesoSel.focus();
    return;
  }

  const btn = document.getElementById('r-start');
  btn.disabled = true; btn.textContent = 'Iniciando…';
  try{
    const enCurso = await actividadEnCursoDelOperario(nombre);
    if(enCurso){
      toast(mensajeActividadEnCurso(enCurso));
      document.getElementById('reg-running-list').scrollIntoView({ behavior:'smooth' });
      return;
    }
    const now = new Date();
    const fecha = fechaHoyLocal(now);
    const horaIni = now.toTimeString().slice(0,5);
    const ordenRaw = sinOrden ? '' : ordenSel.value;
    const orden = ordenRaw ? (isNaN(Number(ordenRaw)) ? null : Number(ordenRaw)) : null;
    const piezaOpt = piezaSel.selectedOptions[0];
    const opValue = sinOrden ? null : (piezaSel.value || null);
    const subordenSel = (!sinOrden && piezaOpt && piezaOpt.dataset.suborden) ? parseInt(piezaOpt.dataset.suborden, 10) : null;
    const ordenInfo = DB.opp_ordenes.find(o => o.orden === orden);

    const row = {
      fecha, operario: nombre, hora_ini: horaIni, hora_fin: null,
      actividad: document.getElementById('r-actividad').value,
      area: areaElegida,
      subproceso: subprocesoSel.value || null,
      maquina: document.getElementById('r-maquina').value || null,
      orden, suborden: subordenSel, op: opValue,
      cliente: sinOrden ? concepto : (ordenInfo ? ordenInfo.cliente : null),
      trabajo: sinOrden ? concepto : (piezaOpt && piezaOpt.value ? piezaOpt.textContent.replace(/^\d+\.\s*/, '') : null),
      opp: sinOrden ? null : (ordenRaw || null)
    };
    const { data, error } = await sb.from('produccion').insert([row]).select();
    if(error) throw error;
    if(!data || !data.length) throw new Error('Supabase no devolvió el registro creado');

    DB.produccion.unshift(normProd(data[0]));
    toast('Actividad iniciada · ' + horaIni);
    document.getElementById('r-sin-orden').checked = false;
    toggleSinOrden();
    document.getElementById('r-orden').value = '';
    document.getElementById('r-pieza').innerHTML = '<option value="">— Sin OPP / general —</option>';
    await refreshRunningSessions();
    renderRecentReg();
    if(onChangeCallback) onChangeCallback();
  }catch(err){
    console.error(err);
    toast('Error al iniciar — revisa la consola');
  }finally{
    btn.disabled = false; btn.textContent = '▶ Iniciar actividad';
  }
}

// El operario confirma/empieza una actividad que un jefe/gerente le asignó
// desde "Prioridad de producción" (ver js/ordenes.js) — el registro ya
// existía (hora_ini null), acá recién arranca el reloj. Elige la actividad
// y máquina puntuales porque quien asigna solo definió la orden/área.
async function empezarActividadAsignada(id){
  const card = document.querySelector(`.reg-running-card[data-id="${id}"]`);
  if(!card) return;
  const nombre = document.getElementById('r-operario').value;
  const actividadSel = card.querySelector('.rc-actividad-select');
  const maquinaSel = card.querySelector('.rc-maquina-select');
  const subprocesoSel = card.querySelector('.rc-subproceso-select');
  if(!actividadSel.value){
    toast('Elige qué actividad vas a hacer antes de empezar');
    actividadSel.focus();
    return;
  }
  if(subprocesoSel && !subprocesoSel.value){
    toast('Este proceso tiene varios pasos — elige cuál subproceso vas a hacer');
    subprocesoSel.focus();
    return;
  }

  const btn = card.querySelector('.rc-empezar');
  btn.disabled = true; btn.textContent = 'Empezando…';
  try{
    const enCurso = await actividadEnCursoDelOperario(nombre);
    if(enCurso){
      toast(mensajeActividadEnCurso(enCurso));
      return;
    }
    const now = new Date();
    const updates = {
      fecha: fechaHoyLocal(now),
      hora_ini: now.toTimeString().slice(0,5),
      actividad: actividadSel.value,
      maquina: maquinaSel.value || null,
      subproceso: subprocesoSel ? (subprocesoSel.value || null) : null
    };
    const { data, error } = await sb.from('produccion').update(updates).eq('id', id).select();
    if(error) throw error;
    if(!data || !data.length) throw new Error('Supabase no devolvió el registro actualizado');

    const idx = DB.produccion.findIndex(r => r.id === id);
    if(idx >= 0) DB.produccion[idx] = normProd(data[0]);
    toast('Actividad iniciada · ' + updates.hora_ini);
    await refreshRunningSessions();
    renderRecentReg();
    if(onChangeCallback) onChangeCallback();
  }catch(err){
    console.error(err);
    toast('Error al empezar — revisa la consola');
  }finally{
    btn.disabled = false; btn.textContent = '▶ Empezar esta actividad';
  }
}

// Encuentra en qué catálogo vive un material por nombre — insumos_area
// primero (más específico, por área), materias_primas después. Se usa
// tanto para descontar como para revertir (y para el Kardex, ver
// inventario.js), así todos quedan consistentes.
//
// Se buscan PRIMERO los materiales activos: antes un insumo retirado
// (activo=false) con el mismo nombre que una materia prima seguía
// "ganando" y se llevaba el consumo — caso real: los papeles duplicados
// como Insumo que se retiraron el 08sep26 (ej. "Cartulina Natural 0,45"
// en Corte inicial) seguían recibiendo los descuentos, mientras la materia
// prima real (la que sale en Inventario) nunca bajaba. Solo si no hay
// ningún activo que coincida se cae a uno retirado, como último recurso.
export function buscarMaterialPorNombre(area, nombre){
  if(!nombre) return null;
  // Respaldo normalizado: mismo material pero con el separador decimal o
  // los espacios escritos distinto (catálogo en coma "1,5 mm", pieza de la
  // orden en punto "1.5 mm" — caso real: orden 5999, "Carton Industrial").
  // Sin esto, el consumo quedaba "sin_catalogo" — no se descontaba del
  // inventario NI se cargaba el costo — aunque el material sí existiera.
  const norm = normNombreMaterial(nombre);
  const buscar = soloActivos => {
    const ok = m => !soloActivos || m.activo !== false;
    const insumo = DB.insumos_area.find(m => ok(m) && m.area === area && m.nombre === nombre);
    if(insumo) return { tabla: 'insumos_area', mat: insumo, key: 'id' };
    const mp = DB.materias_primas.find(m => ok(m) && m.nombre === nombre);
    if(mp) return { tabla: 'materias_primas', mat: mp, key: 'codigo' };
    const insumoNorm = DB.insumos_area.find(m => ok(m) && m.area === area && normNombreMaterial(m.nombre) === norm);
    if(insumoNorm) return { tabla: 'insumos_area', mat: insumoNorm, key: 'id' };
    const mpNorm = DB.materias_primas.find(m => ok(m) && normNombreMaterial(m.nombre) === norm);
    if(mpNorm) return { tabla: 'materias_primas', mat: mpNorm, key: 'codigo' };
    return null;
  };
  return buscar(true) || buscar(false);
}

// ---------- "Órdenes esperando este material" ----------
// Al crear/editar una orden, si el papel no alcanzaba queda una fila en
// alertas_faltante_material (ver alertarStockPapelInsuficiente en
// ordenes.js). Antes esa fila solo se "resolvía" al subir el stock desde
// Maestros, y comparando contra el faltante guardado — así quedaban
// colgadas órdenes que ya habían cortado su papel, o que ya tenían el stock
// cubierto por una compra importada (caso real 25sep26: OP 6018 seguía
// "esperando" 12.828 pliegos de Bond 75 60x90 con 13.597 en bodega).
//
// Ahora el estado se CALCULA en el momento, con datos vivos, y lo usan
// igual Inventario, Alertas y la limpieza automática. Una alerta sigue
// vigente solo si:
//   - la orden sigue abierta (no Cancelada, Cerrada ni Completada), y
//   - lo que le falta consumir de ese papel (lo que piden sus piezas menos
//     lo que ya se registró como consumo de ese material en esa orden)
//     es MÁS que el stock que hay hoy.
// Devuelve null si ya no aplica, o { ...alerta, necesita, consumido,
// stock, falta } con el faltante de HOY (no el de cuando se creó la orden).
export function faltanteVigente(a){
  const o = DB.opp_ordenes.find(x => x.orden === a.orden);
  if(!o) return null;
  const estado = estadoOrden(o).label;
  if(estado === 'Cancelada' || estado === 'Cerrada' || estado === 'Completada') return null;
  const mat = DB.materias_primas.find(m => m.codigo === a.materia_prima_codigo);
  if(!mat) return null;
  const nombreNorm = normNombreMaterial(mat.nombre);
  const necesitaPiezas = DB.opp_piezas
    .filter(p => p.orden === a.orden)
    .reduce((s, p) => s + requerimientosMaterialPieza(p)
      .filter(r => r.tabla === 'materias_primas' && normNombreMaterial(r.nombre) === nombreNorm)
      .reduce((t, r) => t + r.cantidad, 0), 0);
  const consumido = DB.produccion
    .filter(r => r.orden === a.orden)
    .reduce((s, r) => s + consumosDeRegistro(r).reduce((t, x) => {
      const enc = buscarMaterialPorNombre(r.area, x.materia);
      if(!enc || enc.tabla !== 'materias_primas' || enc.mat.codigo !== mat.codigo) return t;
      const c = parseFloat(parseCantidadConsumo(x.consumo));
      return t + (c > 0 ? c : 0);
    }, 0), 0);
  // Si la orden ya no pide ese papel en sus piezas (se editó), no hay
  // contra qué comparar: se usa lo que había quedado guardado como faltante.
  const necesita = necesitaPiezas || (Number(a.cantidad_faltante) || 0);
  const restante = necesita - consumido;
  const stock = Number(mat.stock_actual) || 0;
  const falta = restante - stock;
  if(restante <= 0 || falta <= 0) return null;
  return { ...a, necesita, consumido, stock, falta };
}

// Marca como resueltas (en la base) las alertas que ya no aplican según
// faltanteVigente. Se llama al arrancar la app, cuando entra stock (compra,
// Ajustar, material nuevo) y cuando se registra un consumo. Desde
// registro.html (operario sin sesión) la base no deja marcarlas — no pasa
// nada: Inventario y Alertas igual las filtran en vivo, y la próxima vez que
// alguien con sesión abra la app quedan resueltas.
export async function resolverAlertasFaltanteMateriaPrima({ silencioso = false } = {}){
  const yaNoAplican = DB.alertas_faltante_material.filter(a => !faltanteVigente(a));
  if(!yaNoAplican.length) return;
  try{
    const { data, error } = await sb.from('alertas_faltante_material')
      .update({ resuelta: true, resuelta_en: new Date().toISOString() })
      .in('id', yaNoAplican.map(a => a.id)).select('id');
    if(error) throw error;
    const resueltas = new Set((data || []).map(x => x.id));
    if(!resueltas.size) return; // sin sesión: la base no dejó (ver arriba)
    const ordenes = [...new Set(yaNoAplican.filter(a => resueltas.has(a.id)).map(a => etiquetaOrden(a.orden)))];
    DB.alertas_faltante_material = DB.alertas_faltante_material.filter(a => !resueltas.has(a.id));
    if(!silencioso) toast(`Ya no hay material faltante para la(s) orden(es) ${ordenes.join(', ')}`);
  }catch(err){
    console.error('No se pudieron marcar como resueltas las alertas de material faltante:', err);
  }
}

// Suma (delta > 0) o resta (delta < 0) stock DIRECTO en la base, en una
// sola operación (función mover_stock_material, migración
// 20260924120000_mover_stock_atomico.sql) y deja la copia en memoria igual
// a lo que quedó guardado. Reemplaza el viejo "leer stock_actual en la
// página → sumar → escribir el número final", que tenía dos problemas
// reales (reportados 24sep26):
//   1) desde registro.html (operario, sin sesión) el UPDATE lo bloqueaba
//      la seguridad de la base SIN dar error — el stock nunca bajaba;
//   2) si la copia en memoria estaba vieja, el número final pisaba las
//      compras/consumos registrados en el medio desde otro equipo.
// Lanza error si no se pudo — nunca "finge" que se movió.
export async function moverStockMaterial(tabla, key, delta){
  const { data, error } = await sb.rpc('mover_stock_material', { p_tabla: tabla, p_key: String(key), p_delta: delta });
  if(error) throw error;
  if(!data) throw new Error('La base no devolvió el material actualizado');
  const lista = tabla === 'materias_primas' ? DB.materias_primas : DB.insumos_area;
  const campo = tabla === 'materias_primas' ? 'codigo' : 'id';
  const mat = lista.find(m => String(m[campo]) === String(key));
  if(mat) Object.assign(mat, data);
  if(delta > 0 && tabla === 'materias_primas') resolverAlertasFaltanteMateriaPrima();
  return data;
}

// Punto 13 de AjustesERP: cuando el consumo se capturó como número (papel
// de "Materias primas" o un insumo de "Materiales por área" con unidad
// configurada), se descuenta del inventario y se carga automáticamente
// como costo de la orden — así Rentabilidad por Orden refleja el costo
// real de material, no solo mano de obra (mismo mecanismo de orden/
// suborden asociada del punto 10). Si el material no tiene costo_unitario
// cargado, igual se descuenta el stock, solo no se genera el costo.
//
// produccionId queda guardado en el costos_movimientos que se genera —
// así, si Jefe de Producción/Gerencia corrige después ese registro
// (Operario > "Corregir registro"), se puede encontrar y revertir el
// costo exacto que había generado (ver revertirConsumoDeRegistro más
// abajo) en vez de dejarlo huérfano o duplicado.
//
// Devuelve un estado ({ descontado, costeado, motivo }) en vez de
// tragarse el resultado — antes, si el nombre escrito no coincidía EXACTO
// con ningún material del catálogo (típico al usar "Otro / no está en la
// lista…" y escribir el nombre distinto al real), no se descontaba nada Y
// nadie se enteraba; quien registró el consumo veía "Actividad finalizada"
// como si todo hubiera quedado bien. Los llamadores (finishActivity acá
// abajo, y guardarEdicionRegistro en dashboard.js) avisan con un toast
// cuando algo no se pudo reflejar.
export async function descontarInventarioYCargarCosto({ nombre, area, cantidad, orden, suborden, fecha, produccionId }){
  if(!nombre || !cantidad || cantidad <= 0) return { descontado:false, costeado:false, motivo:null };
  const encontrado = buscarMaterialPorNombre(area, nombre);
  if(!encontrado) return { descontado:false, costeado:false, motivo:'sin_catalogo' }; // "Otro" escrito a mano que no calza con ningún material real
  const { tabla, mat, key } = encontrado;

  // Causa raíz real de "se descuenta el consumo pero no aparece el costo,
  // y solo se arregla si vuelvo a corregir el registro" (reportado
  // 13sep26): DB.materias_primas/insumos_area se cargan UNA sola vez al
  // abrir la página (ver loadCatalogos en store.js) y nunca se refrescan
  // solos. Si alguien le carga el costo_unitario a este material en
  // Maestros DESPUÉS de que esta pestaña quedó abierta (típico: un
  // operario deja registro.html abierto todo el día en un equipo de
  // planta), esta copia en memoria seguía viendo costo_unitario = null y
  // el consumo se guardaba SIN costo — aunque el costo YA existiera en la
  // base. El único "arreglo" que existía era corregir el mismo registro
  // desde otra sesión con datos frescos (Corregir registro → revierte y
  // vuelve a aplicar, ver dashboard.js), lo cual sí volvía a consultar acá
  // pero con la MISMA copia en memoria de ESA sesión — si esa sesión se
  // había abierto/recargado después de cargar el costo, funcionaba, dando
  // la falsa impresión de que "reescribir la cantidad" era lo que lo
  // arreglaba. Ahora, antes de decidir si hay costo, se refresca este
  // material puntual directo desde Supabase (una sola fila, no toda la
  // tabla) — así siempre se usa el costo_unitario real del momento, sin
  // importar hace cuánto se cargó la página.
  try{
    const { data: fresco, error: errFresco } = await sb.from(tabla).select('*').eq(key, mat[key]).single();
    if(errFresco) throw errFresco;
    if(fresco) Object.assign(mat, fresco);
  }catch(err){
    console.error('No se pudo refrescar el material antes de costear (se sigue con el dato en memoria, puede estar desactualizado):', err);
  }

  try{
    await moverStockMaterial(tabla, mat[key], -cantidad);
  }catch(err){
    console.error('No se pudo descontar del inventario:', err);
    return { descontado:false, costeado:false, motivo:'error_guardando' };
  }
  // Si esta orden estaba "esperando" este papel y ya lo cortó, deja de estarlo.
  resolverAlertasFaltanteMateriaPrima({ silencioso: true });

  if(!mat.costo_unitario) return { descontado:true, costeado:false, motivo:'sin_costo_unitario' };
  const concepto = DB.costos_conceptos.find(c => c.nombre === 'Consumo de materia prima (automático)');
  if(!concepto) return { descontado:true, costeado:false, motivo:'sin_concepto' }; // migración no aplicada todavía — no bloquea el resto
  // Un insumo marcado "Indirecto" (Maestros > Materiales por área) sigue
  // descontando stock igual, pero su costo NO se le carga a la orden que
  // el operario tenía activa — queda como gasto de planta suelto, igual
  // que cualquier otro costo sin orden asociada (se reparte proporcional
  // en Rentabilidad por Orden). La materia prima (tabla materias_primas)
  // no tiene este campo: por definición siempre es "Directo".
  const esIndirecto = tabla === 'insumos_area' && mat.tipo_consumo === 'Indirecto';
  try{
    const row = {
      concepto_id: concepto.id, tipo: 'Variable', fecha: fecha || fechaHoyLocal(),
      valor: cantidad * mat.costo_unitario, proveedor: null,
      comentario: `Consumo automático — ${nombre} (${fmtNum(cantidad,2)})`,
      orden: esIndirecto ? null : (orden ?? null), suborden: esIndirecto ? null : (suborden ?? null), produccion_id: produccionId ?? null
    };
    const { data, error } = await sb.from('costos_movimientos').insert([row]).select();
    if(error) throw error;
    DB.costos_movimientos.unshift(data[0]);
  }catch(err){
    console.error('No se pudo cargar el costo del material consumido:', err);
    return { descontado:true, costeado:false, motivo:'error_guardando' };
  }
  return { descontado:true, costeado:true, motivo:null };
}

// Texto para avisarle a quien registró el consumo que algo no quedó
// reflejado — se agrega al toast de "Actividad finalizada"/"Registro
// corregido" en vez de perderse en la consola.
export function avisoConsumoNoReflejado(resultado, nombre){
  if(!resultado || !resultado.motivo) return '';
  if(resultado.motivo === 'sin_catalogo') return ` ⚠️ "${nombre}" no coincide exacto con ningún material del maestro — no se descontó del inventario. Corrígelo desde "Ajustar" en el Historial de la orden.`;
  if(resultado.motivo === 'sin_costo_unitario') return ` ⚠️ Se descontó del inventario, pero "${nombre}" no tiene costo por unidad configurado — este consumo no se refleja en los costos de la orden. Cárgale un costo en Maestros.`;
  if(resultado.motivo === 'error_guardando') return ` ⚠️ Hubo un error guardando el consumo de "${nombre}" — revisa la consola.`;
  return '';
}

// ---------- costear consumos que quedaron pendientes ----------
// Causa real más común de "el consumo se registró pero nunca le apareció
// costo" (reportado de nuevo 16sep26): en el momento en que se registró el
// consumo, el material todavía NO tenía costo_unitario cargado (motivo
// 'sin_costo_unitario' arriba) — típico cuando el material es nuevo o su
// costo recién se carga después, al importar una compra o corregirlo en
// Ajustar/Inventario físico/Maestros. El stock YA se descontó bien en su
// momento; lo único que falta es el costos_movimiento — así que este
// backfill nunca vuelve a tocar el stock, solo llena el costo que faltó.
//
// `filtroNombreMaterial` (opcional) acota la búsqueda a un solo material —
// se usa para el "re-costeo automático" que se dispara justo después de
// cargarle costo a ESE material (ver recibos.js/inventario.js), sin tener
// que revisar toda la producción cada vez. Sin filtro, revisa todo
// DB.produccion — lo usa el botón manual "Buscar consumos sin costo".
export function buscarConsumosSinCostear(filtroNombreMaterial){
  // Solo cuenta como "ya costeado" el costo automático de ese consumo — no
  // el costo adicional de un reproceso ni los consumos extra agregados desde
  // Reprocesos, que también llevan produccion_id.
  const porRegistro = new Map();
  DB.costos_movimientos.forEach(m => {
    if(m.produccion_id == null) return;
    if(!porRegistro.has(m.produccion_id)) porRegistro.set(m.produccion_id, []);
    porRegistro.get(m.produccion_id).push(m);
  });

  const paraCostear = [];
  DB.produccion.forEach(r => {
    consumosDeRegistro(r).forEach(c => {
      if(!c.materia || !c.consumo || !/^\s*[\d.,]/.test(c.consumo)) return;
      if(filtroNombreMaterial && c.materia !== filtroNombreMaterial) return;
      if(costosAutoDeConsumo(porRegistro.get(r.id) || [], r, c.materia).length) return;
      const cantidad = parseFloat(parseCantidadConsumo(c.consumo));
      if(!cantidad || cantidad <= 0) return;
      const encontrado = buscarMaterialPorNombre(r.area, c.materia);
      if(!encontrado || !encontrado.mat.costo_unitario) return; // sigue sin costo configurado — nada que hacer todavía
      const esIndirecto = encontrado.tabla === 'insumos_area' && encontrado.mat.tipo_consumo === 'Indirecto';
      paraCostear.push({ registro: r, nombre: c.materia, mat: encontrado.mat, cantidad, esIndirecto });
    });
  });
  return paraCostear;
}

// Crea el costos_movimiento que le faltaba a cada candidato de
// buscarConsumosSinCostear — mismo criterio de armado que
// descontarInventarioYCargarCosto (concepto "Consumo de materia prima
// (automático)", orden/suborden solo si el material es Directo), pero acá
// SIN tocar stock.
export async function aplicarCosteoConsumosPendientes(paraCostear){
  const concepto = DB.costos_conceptos.find(c => c.nombre === 'Consumo de materia prima (automático)');
  if(!concepto) return { creados: 0, errores: paraCostear.length, sinConcepto: true };
  let creados = 0; const errores = [];
  for(const { registro, nombre, mat, cantidad, esIndirecto } of paraCostear){
    try{
      const row = {
        concepto_id: concepto.id, tipo: 'Variable', fecha: registro.fecha,
        valor: cantidad * mat.costo_unitario, proveedor: null,
        comentario: `Consumo automático (recalculado) — ${nombre} (${fmtNum(cantidad,2)})`,
        orden: esIndirecto ? null : (registro.orden ?? null),
        suborden: esIndirecto ? null : (registro.suborden ?? null),
        produccion_id: registro.id
      };
      const { data, error } = await sb.from('costos_movimientos').insert([row]).select();
      if(error) throw error;
      DB.costos_movimientos.unshift(data[0]);
      creados++;
    }catch(err){
      console.error('No se pudo costear el consumo pendiente del registro', registro.id, err);
      errores.push(registro.id);
    }
  }
  return { creados, errores };
}

// Se llama justo después de cargarle costo_unitario a un material (compra
// importada, Ajustar/Inventario físico) para que sus consumos ya
// registrados y pendientes se costeen SOLOS, sin tener que ir uno por uno a
// "Corregir registro". Es silencioso si no había nada pendiente; si costeó
// algo, avisa con un toast (nunca deja pasar dinero sin que quede visible).
export async function recostearConsumosDeMaterial(nombreMaterial){
  if(!nombreMaterial) return;
  const paraCostear = buscarConsumosSinCostear(nombreMaterial);
  if(!paraCostear.length) return;
  const { creados } = await aplicarCosteoConsumosPendientes(paraCostear);
  if(creados) toast(`Se costearon ${creados} consumo(s) de "${nombreMaterial}" que estaban pendientes (ya tenían el stock descontado, les faltaba el costo)`, 6000);
  if(onChangeCallback) onChangeCallback();
}

// Contrario de descontarInventarioYCargarCosto: le devuelve la cantidad al
// stock del material y borra el costo automático que había generado ese
// registro puntual — se usa al CORREGIR el consumo de un registro ya
// guardado (Jefe de Producción/Gerencia/Admin), para no dejar el
// inventario ni los costos desfasados con lo que el registro dice ahora.
export async function revertirConsumoDeRegistro(nombre, area, cantidad, produccionId){
  if(!nombre || !cantidad || cantidad <= 0) return;
  const encontrado = buscarMaterialPorNombre(area, nombre);
  if(encontrado){
    try{
      const { tabla, mat, key } = encontrado;
      await moverStockMaterial(tabla, mat[key], cantidad);
    }catch(err){
      console.error('No se pudo devolver el consumo anterior al inventario:', err);
    }
  }
  if(produccionId == null) return;
  try{
    const { error } = await sb.from('costos_movimientos').delete()
      .eq('produccion_id', produccionId).ilike('comentario', 'Consumo automático%');
    if(error) throw error;
    let idx;
    while((idx = DB.costos_movimientos.findIndex(m => m.produccion_id === produccionId && (m.comentario||'').startsWith('Consumo automático'))) >= 0){
      DB.costos_movimientos.splice(idx, 1);
    }
  }catch(err){
    console.error('No se pudo borrar el costo automático anterior:', err);
  }
}

// Deja el costo adicional de un reproceso en exactamente `valor`: borra el
// movimiento anterior de ESTE registro (si había) y, si `valor` > 0, crea
// uno nuevo — así sirve tanto para la primera vez (finishActivity) como
// para una corrección posterior (Corregir registro, dashboard.js) sin
// necesitar dos funciones distintas. Sigue el mismo patrón que
// descontarInventarioYCargarCosto/revertirConsumoDeRegistro, pero sin
// tocar inventario (esto no es consumo de material).
export async function actualizarCostoAdicionalReproceso({ produccionId, orden, suborden, fecha, valor }){
  if(produccionId == null) return;
  try{
    const { error } = await sb.from('costos_movimientos').delete()
      .eq('produccion_id', produccionId).eq('comentario', 'Reproceso — costo adicional');
    if(error) throw error;
    let idx;
    while((idx = DB.costos_movimientos.findIndex(m => m.produccion_id === produccionId && m.comentario === 'Reproceso — costo adicional')) >= 0){
      DB.costos_movimientos.splice(idx, 1);
    }
  }catch(err){
    console.error('No se pudo borrar el costo adicional anterior del reproceso:', err);
  }

  if(!valor || valor <= 0) return;
  const concepto = DB.costos_conceptos.find(c => c.nombre === 'Reproceso (costo adicional)');
  if(!concepto) return; // migración no aplicada todavía — no bloquea el resto
  try{
    const row = {
      concepto_id: concepto.id, tipo: 'Variable', fecha: fecha || fechaHoyLocal(),
      valor, proveedor: null, comentario: 'Reproceso — costo adicional',
      orden: orden ?? null, suborden: suborden ?? null, produccion_id: produccionId
    };
    const { data, error } = await sb.from('costos_movimientos').insert([row]).select();
    if(error) throw error;
    DB.costos_movimientos.unshift(data[0]);
  }catch(err){
    console.error('No se pudo cargar el costo adicional del reproceso:', err);
  }
}

async function finishActivity(id, horaIni, fecha){
  const card = document.querySelector(`.reg-running-card[data-id="${id}"]`);
  const btn = card.querySelector('.rc-finish');
  const esPausa = card.querySelector('.rc-proceso-completo').value === 'No';
  const motivoPausa = esPausa ? card.querySelector('.rc-motivo-pausa').value : '';
  if(esPausa && !motivoPausa){
    toast('Elige el motivo de la pausa antes de guardar');
    card.querySelector('.rc-motivo-pausa').focus();
    return;
  }

  // "Remisión y Despacho" cierra la orden — se pide el número de remisión
  // acá mismo (por ahora manual; la generación automática de la remisión
  // completa queda pendiente para más adelante).
  const rowActual = DB.produccion.find(r => r.id === id);
  const esRemisionYDespacho = !!rowActual && rowActual.actividad === 'Remisión y Despacho';
  const remisionInput = card.querySelector('.rc-numero-remision');
  if(esRemisionYDespacho && !esPausa && (!remisionInput || !remisionInput.value.trim())){
    toast('Escribe el número de remisión antes de finalizar — esto cierra la orden');
    if(remisionInput) remisionInput.focus();
    return;
  }

  const consumos = leerEditorConsumos(card.querySelector('.consumos-editor'));
  const errorConsumos = errorEnConsumos(consumos);
  if(errorConsumos){ toast(errorConsumos, 6000); return; }

  btn.disabled = true; btn.textContent = esPausa ? 'Pausando…' : 'Finalizando…';
  try{
    const now = new Date();
    const horaIniDate = new Date(fecha + 'T' + horaIni);
    const horaFin = now.toTimeString().slice(0,5);
    const hrs = Math.max(0, (now.getTime() - horaIniDate.getTime()) / 3600000);
    const rate = sessionRates.get(id) || 0;
    const numeroRemision = esRemisionYDespacho ? (remisionInput.value.trim() || null) : null;
    const esReproceso = card.querySelector('.rc-reproceso').value === 'Si';
    const motivoReproceso = esReproceso ? (card.querySelector('.rc-motivo-reproceso').value || null) : null;
    const responsableReproceso = esReproceso ? (card.querySelector('.rc-responsable-reproceso').value.trim() || null) : null;
    const costoAdicionalReproceso = esReproceso ? (parseFloat(card.querySelector('.rc-costo-adicional-reproceso').value) || 0) : 0;
    const updates = {
      hora_fin: horaFin,
      cantidad: parseFloat(card.querySelector('.rc-cantidad').value || 0),
      ...columnasDeConsumos(consumos),
      comentario: card.querySelector('.rc-comentario').value || null,
      reproceso: card.querySelector('.rc-reproceso').value,
      motivo_reproceso: motivoReproceso,
      responsable_reproceso: responsableReproceso,
      costo_adicional_reproceso: costoAdicionalReproceso || null,
      proceso_completo: !esPausa,
      motivo_pausa: esPausa ? motivoPausa : null,
      numero_remision: numeroRemision,
      tiempo_hr: hrs,
      valor_actividad: hrs * rate
    };
    // Si la OP ya tiene un reproceso con área que lo generó (y motivo), este
    // registro hereda esos datos — toda la OP es UN reproceso (ver
    // js/reprocesos.js, 23sep26).
    if(esReproceso){
      const propio = DB.produccion.find(r => r.id === id);
      const previo = propio && propio.orden != null
        ? DB.produccion.find(r => r.orden === propio.orden && r.id !== id && r.reproceso === 'Si' && r.areaOrigenReproceso)
        : null;
      if(previo){
        updates.area_origen_reproceso = previo.areaOrigenReproceso;
        if(!updates.motivo_reproceso) updates.motivo_reproceso = previo.motivoReproceso || null;
      }
    }
    const { data, error } = await sb.from('produccion').update(updates).eq('id', id).select();
    if(error) throw error;
    if(!data || !data.length) throw new Error('Supabase no devolvió el registro actualizado (revisa permisos RLS de UPDATE en produccion)');

    const idx = DB.produccion.findIndex(r => r.id === id);
    if(idx >= 0) DB.produccion[idx] = normProd(data[0]);

    const avisoConsumo = await aplicarConsumos(consumos, {
      area: card.dataset.area, orden: data[0].orden, suborden: data[0].suborden, fecha: data[0].fecha, produccionId: data[0].id
    });

    if(esReproceso){
      await actualizarCostoAdicionalReproceso({
        produccionId: data[0].id, orden: data[0].orden, suborden: data[0].suborden,
        fecha: data[0].fecha, valor: costoAdicionalReproceso
      });
    }

    let avisoCierre = '';
    if(esRemisionYDespacho && !esPausa && numeroRemision && data[0].orden != null){
      try{
        const { error: errOrden } = await sb.from('opp_ordenes')
          .update({ estado: 'Cerrada', numero_remision: numeroRemision }).eq('orden', data[0].orden);
        if(errOrden) throw errOrden;
        const o = DB.opp_ordenes.find(x => x.orden === data[0].orden);
        if(o){ o.estado = 'Cerrada'; o.numero_remision = numeroRemision; }
        avisoCierre = ` · Orden ${etiquetaOrden(data[0].orden)} CERRADA (remisión ${numeroRemision})`;
      }catch(err){
        console.error('No se pudo cerrar la orden:', err);
        avisoCierre = ' · ⚠️ No se pudo cerrar la orden — revisa la consola';
      }
    }

    const avisoExtra = avisoConsumo + avisoCierre;
    toast((esPausa ? `Actividad pausada (${motivoPausa}) · ${fmtNum(hrs,2)} h registradas` : 'Actividad finalizada · ' + fmtNum(hrs,2) + ' h registradas') + avisoExtra, avisoExtra ? 7000 : undefined);

    clearInterval(timerIntervals.get(id));
    timerIntervals.delete(id);
    sessionRates.delete(id);
    card.remove();
    if(!document.querySelectorAll('.reg-running-card').length){
      document.getElementById('reg-running-list').innerHTML = '<p style="color:var(--ink-faint);font-size:13px">No tienes actividades en curso. Inicia una arriba.</p>';
      document.getElementById('reg-hint').textContent = 'sin actividades en curso ahora';
    }
    renderRecentReg();
    const note = document.getElementById('data-note');
    if(note) note.textContent = 'Conectado · ' + DB.produccion.length + ' registros';
    if(onChangeCallback) onChangeCallback();
  }catch(err){
    console.error(err);
    toast('Error al finalizar — revisa la consola');
  }finally{
    btn.disabled = false; btn.textContent = esPausa ? '⏸ Pausar esta actividad' : '⏹ Finalizar esta actividad';
  }
}

// onChange: función que la página llama después de iniciar/finalizar una
// actividad, para refrescar lo que sea propio de esa pantalla (tableros
// gerenciales en index.html, o solo la lista de órdenes vivas en registro.html).
export function initRegistrar(onChange){
  onChangeCallback = onChange || null;
  populateReg();
  document.getElementById('r-area').addEventListener('change', () => { populateActividadReg(); populateMaquinaReg(); populateSubprocesoReg(); });
  document.getElementById('r-orden').addEventListener('change', () => { populatePiezaReg(); limpiarErrorCampo(document.getElementById('r-orden')); });
  document.getElementById('r-pieza').addEventListener('change', () => limpiarErrorCampo(document.getElementById('r-pieza')));
  document.getElementById('r-sin-orden').addEventListener('change', toggleSinOrden);
  document.getElementById('r-operario').addEventListener('change', () => { refreshRunningSessions(); renderRecentReg(); });
  document.getElementById('r-start').addEventListener('click', startActivity);
  renderRecentReg();
}
