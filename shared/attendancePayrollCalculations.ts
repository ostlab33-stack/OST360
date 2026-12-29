export interface EffectiveSalaryChange {
  effectiveDate: string;
  monthlySalary: number;
}

export interface DatedHours {
  date: string;
  hours: number;
}

export interface MonthlyCompensation {
  currentBaseSalary: number;
  proratedBase: number;
  absenceDeduction: number;
  overtime50Amount: number;
  overtime100Amount: number;
  nightShiftAmount: number;
}

function daysInMonth(periodMonth: string): number {
  const [year, month] = periodMonth.split('-').map(Number);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function salaryOnDate(
  initialSalary: number,
  changes: EffectiveSalaryChange[],
  date: string
): number {
  let salary = initialSalary;
  for (const change of changes) {
    if (change.effectiveDate > date) break;
    salary = change.monthlySalary;
  }
  return salary;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function addOneDay(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 86_400_000).toISOString().slice(0, 10);
}

export function calculateMonthlyCompensation(input: {
  periodMonth: string;
  hireDate: string;
  initialSalary: number;
  salaryChanges: EffectiveSalaryChange[];
  unjustifiedAbsenceDates: string[];
  overtime50: DatedHours[];
  overtime100: DatedHours[];
  nightHours: DatedHours[];
}): MonthlyCompensation {
  const monthStart = `${input.periodMonth}-01`;
  const monthEnd = `${input.periodMonth}-${String(daysInMonth(input.periodMonth)).padStart(2, '0')}`;
  const employmentStart = input.hireDate > monthStart ? input.hireDate : monthStart;
  const workedCalendarDays = employmentStart > monthEnd
    ? 0
    : Number(monthEnd.slice(8, 10)) - Number(employmentStart.slice(8, 10)) + 1;
  const workedDays = input.hireDate.slice(0, 7) < input.periodMonth
    ? 30
    : Math.min(30, workedCalendarDays);

  const changes = input.salaryChanges
    .filter((change) => change.effectiveDate <= monthEnd)
    .sort((a, b) => a.effectiveDate.localeCompare(b.effectiveDate));
  const currentBaseSalary = salaryOnDate(input.initialSalary, changes, monthEnd);

  let proratedBase = 0;
  if (workedDays > 0) {
    const applicableDates = [employmentStart, ...changes
      .map((change) => change.effectiveDate)
      .filter((date) => date > employmentStart && date <= monthEnd), addOneDay(monthEnd)];
    for (let index = 0; index < applicableDates.length - 1; index += 1) {
      const segmentStart = applicableDates[index];
      const segmentEnd = applicableDates[index + 1];
      const segmentDays = Math.max(
        0,
        Math.round((Date.parse(`${segmentEnd}T00:00:00Z`) - Date.parse(`${segmentStart}T00:00:00Z`)) / 86_400_000)
      );
      const salary = salaryOnDate(input.initialSalary, changes, segmentStart);
      proratedBase += (salary / 30) * (segmentDays * workedDays / workedCalendarDays);
    }
  }

  const absenceDeduction = input.unjustifiedAbsenceDates
    .filter((date) => date >= employmentStart && date <= monthEnd)
    .reduce((total, date) => total + salaryOnDate(input.initialSalary, changes, date) / 30, 0);
  const hourlyRate = (date: string) => salaryOnDate(input.initialSalary, changes, date) / 208;
  const overtime50Amount = input.overtime50.reduce((total, entry) => total + entry.hours * hourlyRate(entry.date) * 1.5, 0);
  const overtime100Amount = input.overtime100.reduce((total, entry) => total + entry.hours * hourlyRate(entry.date) * 2, 0);
  const nightShiftAmount = input.nightHours.reduce((total, entry) => total + entry.hours * hourlyRate(entry.date) * 0.25, 0);

  return {
    currentBaseSalary: round2(currentBaseSalary),
    proratedBase: round2(proratedBase),
    absenceDeduction: round2(absenceDeduction),
    overtime50Amount: round2(overtime50Amount),
    overtime100Amount: round2(overtime100Amount),
    nightShiftAmount: round2(nightShiftAmount),
  };
}
