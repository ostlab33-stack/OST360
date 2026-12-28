import assert from 'node:assert/strict';
import test from 'node:test';
import {
  addIsoDays,
  buildContractAlertPlans,
  contractAlertSeverity,
  isFixedTermExceptionEligible,
} from '../shared/contractRules.ts';

test('gera alertas de termo, aviso, probatório e documento com datas Maputo próximas', () => {
  const plans = buildContractAlertPlans({
    contract_type: 'prazo_certo',
    start_date: '2025-01-01',
    end_date: '2025-04-15',
    probation_end_date: '2025-01-16',
    probation_duration_value: 15,
    probation_duration_unit: 'dias',
    status: 'active',
    has_document: false,
  });

  const datesFor = (type: string) => plans
    .filter((plan) => plan.type === type)
    .map((plan) => plan.dueDate)
    .sort();

  assert.deepEqual(datesFor('fim_contrato'), ['2025-02-14', '2025-03-16', '2025-03-31']);
  assert.deepEqual(datesFor('aviso_nao_renovacao'), ['2025-03-16', '2025-03-24', '2025-03-31']);
  assert.deepEqual(datesFor('fim_probatorio'), ['2025-01-09', '2025-01-12']);
  assert.deepEqual(datesFor('documento_em_falta'), ['2025-01-08']);
  assert.equal(contractAlertSeverity('2025-01-08', '2025-01-08'), 'urgente');
  assert.equal(contractAlertSeverity(addIsoDays('2025-01-08', 7), '2025-01-08'), 'urgente');
  assert.equal(contractAlertSeverity(addIsoDays('2025-01-08', 15), '2025-01-08'), 'atencao');
  assert.equal(contractAlertSeverity(addIsoDays('2025-01-08', 16), '2025-01-08'), 'informativo');
});

test('não cria alertas para contratos inactivos e distingue o prazo de aviso', () => {
  const inactive = buildContractAlertPlans({
    contract_type: 'prazo_certo',
    start_date: '2025-01-01',
    end_date: '2025-04-15',
    probation_end_date: null,
    probation_duration_value: null,
    probation_duration_unit: null,
    status: 'terminated',
    has_document: false,
  });
  assert.deepEqual(inactive, []);

  const longContractInput = {
    contract_type: 'prazo_certo',
    start_date: '2025-01-01',
    end_date: '2026-03-01',
    probation_end_date: null,
    probation_duration_value: null,
    probation_duration_unit: null,
    status: 'active',
    has_document: true,
  };
  const longContract = buildContractAlertPlans(longContractInput);
  assert.deepEqual(
    longContract.filter((plan) => plan.type === 'aviso_nao_renovacao').map((plan) => plan.dueDate).sort(),
    ['2026-01-15', '2026-01-23', '2026-01-30']
  );
  assert.deepEqual(buildContractAlertPlans({ ...longContractInput, alerts_enabled: false }), []);
});

test('aplica a excepção de PME só até 100 trabalhadores e durante os primeiros oito anos', () => {
  const input = {
    employeeCount: 100,
    incorporationDate: '2020-06-15',
    contractStartDate: '2028-06-14',
  };
  assert.equal(isFixedTermExceptionEligible(input), true);
  assert.equal(isFixedTermExceptionEligible({ ...input, employeeCount: 101 }), false);
  assert.equal(isFixedTermExceptionEligible({ ...input, contractStartDate: '2028-06-15' }), false);
  assert.equal(isFixedTermExceptionEligible({ ...input, incorporationDate: null }), false);
});
