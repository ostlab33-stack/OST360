import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { calculateEmployeeMonthlyPayroll } from '../shared/mozambiquePayrollEngine.ts';
import { contractAmendmentSchema, employeeCreateSchema } from '../shared/hrSchemas.ts';
import { calculateMonthlyCompensation } from '../shared/attendancePayrollCalculations.ts';
import { attendancePayrollEntrySchema } from '../shared/payrollSchemas.ts';

test('Fase 3 — perfil completo de colaborador valida pagamento móvel e contactos', () => {
  const base = {
    employee_code: 'COL-001',
    full_name: 'Ana Mussa',
    id_doc_number: '123456789',
    hire_date: '2026-01-01',
    base_salary: 45000,
  };
  const valid = employeeCreateSchema.parse({
    ...base,
    phone: '841234567',
    payment_method: 'mpesa',
    mobile_money_number: '841234567',
    emergency_contacts: [{ full_name: 'João Mussa', relationship: 'Pai', phone: '841234567' }],
    dependents: [{ full_name: 'Maria Mussa', relationship: 'Filha', birth_date: '2015-01-01' }],
  });
  assert.equal(valid.payment_method, 'mpesa');
  assert.equal(valid.emergency_contacts.length, 1);
  assert.equal(valid.dependents.length, 1);

  assert.throws(
    () => employeeCreateSchema.parse({ ...base, payment_method: 'mpesa' }),
    /Número móvel obrigatório/
  );
  assert.throws(
    () => employeeCreateSchema.parse({ ...base, phone: '123' }),
    /Telefone moçambicano/
  );
});

function baseInput(overrides: Partial<Parameters<typeof calculateEmployeeMonthlyPayroll>[0]> = {}) {
  return {
    employeeId: 'emp-1',
    employeeName: 'Ana Mussa',
    hireDateIso: '2024-01-10',
    periodMonth: '2026-04',
    baseSalary: 45000,
    dependentsCount: 0,
    unjustifiedAbsencesDays: 0,
    overtime50Hours: 0,
    overtime100Hours: 0,
    nightHours: 0,
    extras: [],
    minWageAmount: 10845,
    previousNetSalary: null,
    hasNuit: true,
    hasInss: true,
    hasBankAccount: true,
    ...overrides,
  };
}

test('Fase 3 — Casos de aceitação IRPS 2026 (Lei 11/2025) no motor salarial', () => {
  const r20800 = calculateEmployeeMonthlyPayroll(baseInput({ baseSalary: 20800, dependentsCount: 0 }));
  assert.equal(r20800.irpsAmount, 55);

  const r45000 = calculateEmployeeMonthlyPayroll(baseInput({ baseSalary: 45000, dependentsCount: 0 }));
  assert.equal(r45000.irpsAmount, 4225);
  assert.equal(r45000.inssEmployee, 1350);
  assert.equal(r45000.inssEmployer, 1800);
  assert.equal(r45000.netTotal, 39425);

  const r200000 = calculateEmployeeMonthlyPayroll(baseInput({ baseSalary: 200000, dependentsCount: 0 }));
  assert.equal(r200000.irpsAmount, 46055);
});

test('Fase 3 — Proporcional de admissão a meio do mês e faltas injustificadas', () => {
  // Abril tem 30 dias; admitido dia 16 -> 15 dias trabalhados -> metade do salário base
  const prorated = calculateEmployeeMonthlyPayroll(
    baseInput({ baseSalary: 30000, hireDateIso: '2026-04-16', periodMonth: '2026-04' })
  );
  assert.equal(prorated.workedDays, 15);
  assert.equal(prorated.proratedBase, 15000);
  assert.equal(prorated.grossTotal, 15000);
  assert.equal(prorated.irpsAmount, 0); // abaixo de 20.250 MT -> isento

  // 3 faltas injustificadas em 30.000 MT -> desconto de 3.000 MT
  const abs = calculateEmployeeMonthlyPayroll(
    baseInput({ baseSalary: 30000, unjustifiedAbsencesDays: 3 })
  );
  assert.equal(abs.absenceDeduction, 3000);
  assert.equal(abs.grossTotal, 27000);
});

test('Fase 3 — alteração salarial a meio do mês é rateada e usada nos descontos por data', () => {
  const compensation = calculateMonthlyCompensation({
    periodMonth: '2026-04',
    hireDate: '2024-01-10',
    initialSalary: 30000,
    salaryChanges: [{ effectiveDate: '2026-04-16', monthlySalary: 60000 }],
    unjustifiedAbsenceDates: ['2026-04-15', '2026-04-16'],
    overtime50: [
      { date: '2026-04-15', hours: 1 },
      { date: '2026-04-16', hours: 1 },
    ],
    overtime100: [],
    nightHours: [],
  });

  assert.equal(compensation.currentBaseSalary, 60000);
  assert.equal(compensation.proratedBase, 45000);
  assert.equal(compensation.absenceDeduction, 3000);
  assert.equal(compensation.overtime50Amount, 649.04);
});

test('Fase 3 — sem alteração salarial mantém a base mensal integral', () => {
  const compensation = calculateMonthlyCompensation({
    periodMonth: '2026-02',
    hireDate: '2024-01-10',
    initialSalary: 45000,
    salaryChanges: [],
    unjustifiedAbsenceDates: [],
    overtime50: [],
    overtime100: [],
    nightHours: [],
  });

  assert.equal(compensation.currentBaseSalary, 45000);
  assert.equal(compensation.proratedBase, 45000);
});

test('Fase 3 — alterações salariais e rubricas entram pela Assiduidade', () => {
  assert.equal(attendancePayrollEntrySchema.parse({
    employee_id: '00000000-0000-4000-8000-000000000001',
    work_date: '2026-04-16',
    entry_type: 'base_salary',
    amount: 60000,
    notes: 'Promoção aprovada',
  }).entry_type, 'base_salary');

  assert.throws(() => attendancePayrollEntrySchema.parse({
    employee_id: '00000000-0000-4000-8000-000000000001',
    work_date: '2026-04-16',
    entry_type: 'rubric',
    amount: 1200,
    notes: 'Prémio mensal',
  }), /Seleccione uma rubrica salarial/);

  assert.throws(() => contractAmendmentSchema.parse({
    amendment_type: 'ajuste_salarial',
    effective_date: '2026-04-16',
    new_base_salary: 60000,
    summary: 'Promoção aprovada',
  }), /Invalid option|alterações salariais/);
});

test('Fase 3 — migração liga os lançamentos à folha e protege períodos fechados', () => {
  const migration = fs.readFileSync(path.resolve('migrations/015_attendance_payroll_entries.sql'), 'utf8');
  const hrRoutes = fs.readFileSync(path.resolve('server/routes/hr.ts'), 'utf8');
  const payrollRoutes = fs.readFileSync(path.resolve('server/routes/payroll.ts'), 'utf8');
  assert.match(migration, /FORCE ROW LEVEL SECURITY/);
  assert.match(migration, /trg_overtime_closed_guard/);
  assert.match(migration, /trg_prevent_employee_salary_profile_update/);
  assert.match(hrRoutes, /calculatePayrollRunInTransaction/);
  assert.match(payrollRoutes, /As folhas regulares são criadas automaticamente ao fechar a Assiduidade/);
});

test('Fase 3 — Horas extra (+50%/+100%) e trabalho nocturno (+25%)', () => {
  // Salario base 20.800 -> valor/hora = 20800 / 208 = 100 MT/h
  const res = calculateEmployeeMonthlyPayroll(
    baseInput({
      baseSalary: 20800,
      overtime50Hours: 4, // 4 * 100 * 1.5 = 600
      overtime100Hours: 2, // 2 * 100 * 2.0 = 400
      nightHours: 8, // 8 * 100 * 0.25 = 200
    })
  );
  assert.equal(res.overtime50Amount, 600);
  assert.equal(res.overtime100Amount, 400);
  assert.equal(res.nightShiftAmount, 200);
  assert.equal(res.grossTotal, 22000);
});

test('Fase 3 — Rubrica isenta de INSS mas sujeita a IRPS', () => {
  const res = calculateEmployeeMonthlyPayroll(
    baseInput({
      baseSalary: 30000,
      extras: [
        {
          label: 'Subsídio de alimentação',
          kind: 'earning',
          amount: 5000,
          subjectToIrps: true,
          subjectToInss: false,
          isRegular: true,
        },
        {
          label: 'Adiantamento salarial',
          kind: 'deduction',
          amount: 2000,
          subjectToIrps: false,
          subjectToInss: false,
          isRegular: false,
        },
      ],
    })
  );
  assert.equal(res.grossTotal, 35000);
  assert.equal(res.irpsTaxableBase, 35000);
  assert.equal(res.inssTaxableBase, 30000);
  assert.equal(res.inssEmployee, 900);
  assert.equal(res.otherDeductions, 2000);
});

test('Fase 3 — Alertas automáticos (mínimo, líquido negativo, dados em falta e variação > 20%)', () => {
  const res = calculateEmployeeMonthlyPayroll(
    baseInput({
      baseSalary: 8000,
      minWageAmount: 10845,
      hasNuit: false,
      hasInss: false,
      hasBankAccount: false,
      previousNetSalary: 20000,
      extras: [
        {
          label: 'Desconto extraordinário',
          kind: 'deduction',
          amount: 10000,
          subjectToIrps: false,
          subjectToInss: false,
          isRegular: false,
        },
      ],
    })
  );
  assert.ok(res.netTotal < 0);
  assert.ok(res.alerts.some((a) => a.includes('abaixo do mínimo')));
  assert.ok(res.alerts.some((a) => a.includes('Líquido negativo')));
  assert.ok(res.alerts.some((a) => a.includes('NUIT')));
  assert.ok(res.alerts.some((a) => a.includes('INSS')));
  assert.ok(res.alerts.some((a) => a.includes('conta bancária')));
  assert.ok(res.alerts.some((a) => a.includes('Variação anormal')));
});

test('Fase 3 — Migração 004 impõe FORCE ROW LEVEL SECURITY e imutabilidade no fecho', () => {
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), 'migrations/004_phase3_payroll_schema.sql'),
    'utf8'
  );
  for (const tbl of ['payroll_items', 'payroll_runs', 'payroll_adjustments', 'payroll_lines']) {
    assert.ok(sql.includes(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY;`), `ENABLE RLS em falta: ${tbl}`);
    assert.ok(sql.includes(`ALTER TABLE ${tbl} FORCE ROW LEVEL SECURITY;`), `FORCE RLS em falta: ${tbl}`);
  }
  assert.ok(sql.includes('trg_protect_closed_payroll_runs'));
  assert.ok(sql.includes('trg_protect_closed_payroll_lines'));
});
