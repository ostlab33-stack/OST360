ALTER TABLE attendance_records
  DROP CONSTRAINT IF EXISTS attendance_records_status_check;

ALTER TABLE attendance_records
  ADD CONSTRAINT attendance_records_status_check
  CHECK (status IN (
    'presente',
    'falta_justificada',
    'falta_injustificada',
    'atraso',
    'ferias',
    'licenca',
    'feriado',
    'folga',
    'incompleto',
    'trabalho_externo',
    'descanso_semanal'
  ));
