'use strict';

/**
 * Simplified Fabrication kiosk English / Spanish strings.
 * Extends the shared FactoryI18n dictionary (same language selector + preference).
 */
(function initFabKioskI18n(root) {
  const EN = {
    'fk.exitKiosk': 'Exit Kiosk',
    'fk.scan.title': 'Fabrication — Scan Tank',
    'fk.scan.sub': 'Scan or enter a tank number. No team barcode required.',
    'fk.scan.label': 'Manual entry / scan',
    'fk.scan.btn': 'Scan',
    'fk.scan.ph.tank': 'Scan or enter tank number',
    'fk.scan.ph.piece': 'Scan piece barcode or select below',
    'fk.scan.ph.controls': 'Scan action barcode or use card buttons',
    'fk.tank': 'Tank',
    'fk.piece.select': 'Select Piece',
    'fk.piece.option': 'Piece {n}',
    'fk.piece.optionDone': 'Piece {n} (completed)',
    'fk.piece.selectPh': 'Select piece…',
    'fk.employee.select': 'Select Employees',
    'fk.employee.addPh': 'Add employee…',
    'fk.employee.add': 'Add',
    'fk.employee.none': 'No eligible Fabrication employees. Ask a manager to assign shop Fabrication.',
    'fk.btn.confirm': 'CONFIRM EMPLOYEES',
    'fk.hint.noLabor': 'Confirm does not start labor. Press START on the production card when ready.',
    'fk.cards.empty': 'No Fabrication production yet. Scan a tank to begin.',
    'fk.step.scanTank': 'Fabrication — Scan Tank',
    'fk.step.selectPiece': 'Fabrication — Select Piece',
    'fk.step.selectEmployees': 'Fabrication — Select Employees',
    'fk.step.production': 'Fabrication — Production',
    'fk.step.subTank': 'Scan or enter a tank number. No team barcode required.',
    'fk.step.subPiece': 'Tank {tank} selected. Choose a piece to continue.',
    'fk.step.subEmployees': 'Tank {tank} · Piece {piece}: add employees, then Confirm. Labor starts only on START.',
    'fk.step.subProduction': 'Press START on the card to begin production and labor. Use card controls for Lunch, Downtime, QA/QC, and Piece Complete.',
    'fk.msg.pieceCompleted': 'Piece {n} completed successfully.',
    'fk.btn.start': 'START',
    'fk.btn.lunch': 'Lunch',
    'fk.btn.downtime': 'Downtime',
    'fk.btn.resume': 'Resume',
    'fk.btn.qaqc': 'QA/QC',
    'fk.btn.resolveQa': 'Resolve QA/QC',
    'fk.btn.correction': 'Correction',
    'fk.btn.pieceComplete': 'Piece Complete',
    'fk.btn.tankComplete': 'Tank Complete',
    'fk.btn.endShift': 'End Shift',
    'fk.btn.addEmployee': 'Add Employee',
    'fk.btn.employeeOut': 'Employee Out',
    'fk.btn.notes': 'Notes',
    'fk.btn.domeInstall': 'Dome Install',
    'fk.card.employees': 'Employees',
    'fk.card.production': 'Production',
    'fk.card.labor': 'Labor',
    'fk.card.piece': 'Piece {n}',
    'fk.status.notStarted': 'NOT STARTED',
    'fk.status.readyTankComplete': 'Ready for Tank Complete',
    'fk.status.running': 'Working',
    'fk.status.confirmed': 'NOT STARTED',
    'fk.status.lunch': 'Lunch',
    'fk.status.downtime': 'Downtime',
    'fk.status.qa_qc': 'QA/QC',
    'fk.status.paused': 'Paused',
    'fk.status.idle': 'Idle',
    'fk.status.ready_for_tank_complete': 'Ready for Tank Complete',
    'fk.msg.enterTank': 'Enter or scan a tank number first.',
    'fk.msg.selectPiece': 'Select a piece before confirming employees.',
    'fk.msg.selectEmployees': 'Select at least one employee before confirming.',
    'fk.msg.addEmployeeFirst': 'Select tank and piece before adding employees.',
    'fk.msg.couldNotAdd': 'Could not add employee.',
    'fk.msg.manageHint': 'Add an employee, then tap Add. On a running card, Add applies immediately.',
    'fk.empOut.title': 'Employee Out',
    'fk.empOut.confirm': 'Confirm Employee Out — {name}?',
    'fk.empOut.empty': 'No employees on this card.',
    'fk.empOut.hint': 'Select an active employee. Production continues for the rest of the team.',
    'fk.empOut.hintFab': 'Select an active employee. Production continues for the remaining employees.',
    'fk.empOut.needTeam': 'Scan a Team barcode first. Employee Out needs a team assigned to this machine.',
    'fk.empOut.markedOut': '{name} marked out.',
    'fk.empOut.emptyActive': 'No active employees available.',
    'fk.empOut.loading': 'Loading…',
    'fk.notes.title': 'Notes',
    'fk.notes.correction': 'Correction Notes',
    'fk.tankCompletePrompt.title': 'Tank Complete',
    'fk.tankCompletePrompt.message':
      'All {done} of {total} pieces for Tank {tank} are completed. Would you like to complete this tank and send it to the next department?',
    'fk.tankCompletePrompt.notNow': 'Not Now',
    'fk.tankCompletePrompt.confirm': 'Complete Tank',
  };

  const ES = {
    'fk.exitKiosk': 'Salir del Kiosco',
    'fk.scan.title': 'Fabricación — Escanear Tanque',
    'fk.scan.sub': 'Escanee o escriba el número de tanque. No se requiere código de equipo.',
    'fk.scan.label': 'Entrada manual / escaneo',
    'fk.scan.btn': 'Escanear',
    'fk.scan.ph.tank': 'Escanee o escriba el número de tanque',
    'fk.scan.ph.piece': 'Escanee la pieza o selecciónela abajo',
    'fk.scan.ph.controls': 'Escanee una acción o use los botones de la tarjeta',
    'fk.tank': 'Tanque',
    'fk.piece.select': 'Seleccionar Pieza',
    'fk.piece.option': 'Pieza {n}',
    'fk.piece.optionDone': 'Pieza {n} (completada)',
    'fk.piece.selectPh': 'Seleccionar pieza…',
    'fk.employee.select': 'Seleccionar Empleados',
    'fk.employee.addPh': 'Agregar empleado…',
    'fk.employee.add': 'Agregar',
    'fk.employee.none': 'No hay empleados elegibles de Fabricación. Pida a un gerente asignar el taller Fabricación.',
    'fk.btn.confirm': 'CONFIRMAR EMPLEADOS',
    'fk.hint.noLabor': 'Confirmar no inicia la mano de obra. Presione INICIAR en la tarjeta de producción cuando esté listo.',
    'fk.cards.empty': 'Aún no hay producción de Fabricación. Escanee un tanque para comenzar.',
    'fk.step.scanTank': 'Fabricación — Escanear Tanque',
    'fk.step.selectPiece': 'Fabricación — Seleccionar Pieza',
    'fk.step.selectEmployees': 'Fabricación — Seleccionar Empleados',
    'fk.step.production': 'Fabricación — Producción',
    'fk.step.subTank': 'Escanee o escriba el número de tanque. No se requiere código de equipo.',
    'fk.step.subPiece': 'Tanque {tank} seleccionado. Elija una pieza para continuar.',
    'fk.step.subEmployees': 'Tanque {tank} · Pieza {piece}: agregue empleados y Confirme. La mano de obra inicia solo con INICIAR.',
    'fk.step.subProduction': 'Presione INICIAR en la tarjeta para comenzar producción y mano de obra. Use los controles para Almuerzo, Tiempo muerto, QA/QC y Pieza Completa.',
    'fk.msg.pieceCompleted': 'Pieza {n} completada correctamente.',
    'fk.btn.start': 'INICIAR',
    'fk.btn.lunch': 'Almuerzo',
    'fk.btn.downtime': 'Tiempo muerto',
    'fk.btn.resume': 'Reanudar',
    'fk.btn.qaqc': 'QA/QC',
    'fk.btn.resolveQa': 'Resolver QA/QC',
    'fk.btn.correction': 'Corrección',
    'fk.btn.pieceComplete': 'Pieza Completa',
    'fk.btn.tankComplete': 'Tanque Completo',
    'fk.btn.endShift': 'Fin de Turno',
    'fk.btn.addEmployee': 'Agregar Empleado',
    'fk.btn.employeeOut': 'Salida de Empleado',
    'fk.btn.notes': 'Notas',
    'fk.btn.domeInstall': 'Instalar Domo',
    'fk.card.employees': 'Empleados',
    'fk.card.production': 'Producción',
    'fk.card.labor': 'Mano de obra',
    'fk.card.piece': 'Pieza {n}',
    'fk.status.notStarted': 'NO INICIADO',
    'fk.status.readyTankComplete': 'Listo para Tanque Completo',
    'fk.status.running': 'Trabajando',
    'fk.status.confirmed': 'NO INICIADO',
    'fk.status.lunch': 'Almuerzo',
    'fk.status.downtime': 'Tiempo muerto',
    'fk.status.qa_qc': 'QA/QC',
    'fk.status.paused': 'Pausado',
    'fk.status.idle': 'Inactivo',
    'fk.status.ready_for_tank_complete': 'Listo para Tanque Completo',
    'fk.msg.enterTank': 'Primero escanee o escriba un número de tanque.',
    'fk.msg.selectPiece': 'Seleccione una pieza antes de confirmar empleados.',
    'fk.msg.selectEmployees': 'Seleccione al menos un empleado antes de confirmar.',
    'fk.msg.addEmployeeFirst': 'Seleccione tanque y pieza antes de agregar empleados.',
    'fk.msg.couldNotAdd': 'No se pudo agregar el empleado.',
    'fk.msg.manageHint': 'Agregue un empleado y toque Agregar. En una tarjeta en marcha, Agregar se aplica de inmediato.',
    'fk.empOut.title': 'Salida de Empleado',
    'fk.empOut.confirm': '¿Confirmar Salida de Empleado — {name}?',
    'fk.empOut.empty': 'No hay empleados en esta tarjeta.',
    'fk.empOut.hint': 'Seleccione un empleado activo. La producción continúa para el resto del equipo.',
    'fk.empOut.hintFab': 'Seleccione un empleado activo. La producción continúa para los empleados restantes.',
    'fk.empOut.needTeam': 'Primero escanee un código de equipo. Salida de Empleado requiere un equipo asignado.',
    'fk.empOut.markedOut': '{name} marcado como fuera.',
    'fk.empOut.emptyActive': 'No hay empleados activos disponibles.',
    'fk.empOut.loading': 'Cargando…',
    'fk.notes.title': 'Notas',
    'fk.notes.correction': 'Notas de Corrección',
    'fk.tankCompletePrompt.title': 'Tanque Completo',
    'fk.tankCompletePrompt.message':
      'Las {done} de {total} piezas del Tanque {tank} están completas. ¿Desea completar este tanque y enviarlo al siguiente departamento?',
    'fk.tankCompletePrompt.notNow': 'Ahora No',
    'fk.tankCompletePrompt.confirm': 'Completar Tanque',
  };

  const SERVER_ES = [
    [/^Enter or scan a tank number first\.$/, () => ES['fk.msg.enterTank']],
    [/^Select a piece before confirming employees\.$/, () => ES['fk.msg.selectPiece']],
    [/^Select at least one employee before confirming\.$/, () => ES['fk.msg.selectEmployees']],
    [/^Select tank and piece before adding employees\.$/, () => ES['fk.msg.addEmployeeFirst']],
    [/^Could not add employee\.$/, () => ES['fk.msg.couldNotAdd']],
    [
      /^Piece (\d+) is already completed\. Select another piece.*$/,
      (m) => `La Pieza ${m[1]} ya está completada. Seleccione otra pieza, o escanee Tanque Completo si todas las piezas están listas.`,
    ],
    [
      /^Complete all pieces before Tank Complete\. Still needed: Piece (.+)\.$/,
      (m) => `Complete todas las piezas antes de Tanque Completo. Aún faltan: Pieza ${m[1]}.`,
    ],
    [
      /^All pieces are complete\. Status is Ready to Complete — scan Tank Complete to release the tank to Assembly\.$/,
      () => 'Todas las piezas están completas. Escanee Tanque Completo para liberar el tanque a Ensamble.',
    ],
    [
      /^Piece (\d+) complete — all pieces done\. Scan Tank Complete to release to Assembly\.$/,
      (m) => `Pieza ${m[1]} completa — todas las piezas listas. Escanee Tanque Completo para liberar a Ensamble.`,
    ],
    [
      /^Piece (\d+) completed successfully\.$/,
      (m) => `Pieza ${m[1]} completada correctamente.`,
    ],
    [
      /^Piece complete\. Continue with Piece (\d+), then scan a phase\.$/,
      (m) => `Pieza completa. Continúe con la Pieza ${m[1]} y luego escanee una fase.`,
    ],
    [/^Tank has completed FAB and is not assigned for rework\.$/, () => 'El tanque ya completó FAB y no está asignado a retrabajo.'],
    [/^Tank is completed\. Restore before use\.$/, () => 'El tanque está completado. Restáurelo antes de usarlo.'],
    [/^This tank is completed\. Restore it in Tank Management before use\.$/, () => 'Este tanque está completado. Restáurelo en Gestión de Tanques antes de usarlo.'],
    [
      /^(.+) is already working on (.+) \(tank (.+) piece (\d+)\)\.$/,
      (m) => `${m[1]} ya está trabajando en ${m[2]} (tanque ${m[3]} pieza ${m[4]}).`,
    ],
    [
      /^(.+) is working with team (.+) on (.+)\. End Shift there first\.$/,
      (m) => `${m[1]} está trabajando con el equipo ${m[2]} en ${m[3]}. Primero use Fin de Turno allí.`,
    ],
    [/^(.+) is already assigned to this piece\.$/, (m) => `${m[1]} ya está asignado a esta pieza.`],
    [/^Tank already completed FAB\. No changes made\.$/, () => 'El tanque ya completó FAB. No se hicieron cambios.'],
    [/^Tank (.+) already released from FAB\.$/, (m) => `Tanque ${m[1]} ya liberado de FAB.`],
    [/^No active session\. Scan the tank first, then Tank Complete\.$/, () => 'No hay sesión activa. Escanee el tanque primero y luego Tanque Completo.'],
    [/^Employees confirmed\. Press START on the card to begin labor\.$/, () => 'Empleados confirmados. Presione INICIAR en la tarjeta para comenzar la mano de obra.'],
    [/^Production started\.$/, () => 'Producción iniciada.'],
    [/^Employee is not on this piece\.$/, () => 'El empleado no está en esta pieza.'],
    [/^(.+) marked out\.$/, (m) => `${m[1]} marcado como fuera.`],
    [
      /^Cannot remove the last employee\. Add another employee first, or End Shift \/ complete the piece\.$/,
      () =>
        'No se puede quitar el último empleado. Agregue otro primero, o use Fin de Turno / complete la pieza.',
    ],
    [/^Could not mark employee out\.$/, () => 'No se pudo marcar la salida del empleado.'],
    [/^Could not load active employees\.$/, () => 'No se pudieron cargar los empleados activos.'],
    [/^No active employees available\.$/, () => 'No hay empleados activos disponibles.'],
    [/^Loading…$/, () => 'Cargando…'],
  ];

  function i18n() {
    return root.FactoryI18n || null;
  }
  function lang() {
    const fi = i18n();
    return fi && typeof fi.getLang === 'function' ? fi.getLang() : 'en';
  }
  function fill(template, vars) {
    return String(template).replace(/\{(\w+)\}/g, (_m, k) => (vars && vars[k] != null ? String(vars[k]) : ''));
  }
  function tr(key, vars) {
    const dict = lang() === 'es' ? ES : EN;
    const template = dict[key] != null ? dict[key] : EN[key] != null ? EN[key] : null;
    if (template == null) return vars && vars.fallback != null ? vars.fallback : key;
    return fill(template, vars);
  }
  function trServer(message) {
    const text = String(message == null ? '' : message);
    if (!text || lang() !== 'es') return text;
    const trimmed = text.trim();
    for (const [re, build] of SERVER_ES) {
      const m = trimmed.match(re);
      if (m) return build(m);
    }
    return text;
  }

  const fi = i18n();
  if (fi && fi.DICTS) {
    Object.assign(fi.DICTS.en, EN);
    Object.assign(fi.DICTS.es, ES);
  }
  root.FabI18n = { tr, trServer, lang };
})(window);
