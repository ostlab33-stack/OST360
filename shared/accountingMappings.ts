export const ACCOUNTING_MAPPING_DEFINITIONS = [
  {
    key: 'clientes',
    label: 'Clientes (Contas a receber)',
    description: 'Debitada na emissão de facturas e creditada nos recebimentos.',
    expectedClass: 'ativo',
    group: 'Comercial e Vendas',
  },
  {
    key: 'vendas_mercadorias',
    label: 'Vendas / Prestação de serviços',
    description: 'Creditada pela base líquida nas facturas, POS e notas de débito.',
    expectedClass: 'rendimento',
    group: 'Comercial e Vendas',
  },
  {
    key: 'iva_liquidado',
    label: 'IVA liquidado (a entregar ao Estado)',
    description: 'Creditada pelo IVA das vendas (Regime Geral).',
    expectedClass: 'passivo',
    group: 'Comercial e Vendas',
  },
  {
    key: 'fornecedores',
    label: 'Fornecedores (Contas a pagar)',
    description: 'Creditada na aprovação de compras e debitada no pagamento.',
    expectedClass: 'passivo',
    group: 'Compras e Despesas',
  },
  {
    key: 'compras_gastos',
    label: 'Compras / Gastos operacionais',
    description: 'Debitada pela base líquida (+ IVA não dedutível) nas compras aprovadas.',
    expectedClass: 'gasto',
    group: 'Compras e Despesas',
  },
  {
    key: 'iva_dedutivel',
    label: 'IVA dedutível',
    description: 'Debitada pelo IVA dedutível das facturas de compra.',
    expectedClass: 'ativo',
    group: 'Compras e Despesas',
  },
  {
    key: 'retencoes_pagar',
    label: 'Retenções na fonte a pagar (IRPC/ISPC)',
    description: 'Creditada pelas retenções efectuadas em compras a fornecedores.',
    expectedClass: 'passivo',
    group: 'Compras e Despesas',
  },
  {
    key: 'caixa_bancos',
    label: 'Caixa / Bancos (Liquidação)',
    description: 'Conta de contrapartida para recebimentos, pagamentos e POS.',
    expectedClass: 'ativo',
    group: 'Tesouraria',
  },
  {
    key: 'salarios_gasto',
    label: 'Custos com o pessoal (Remunerações)',
    description: 'Debitada pelo salário bruto no fecho da folha salarial.',
    expectedClass: 'gasto',
    group: 'Salários e Encargos',
  },
  {
    key: 'inss_gasto_empresa',
    label: 'Encargos patronais (INSS 4%)',
    description: 'Debitada pela contribuição da empresa ao INSS no fecho salarial.',
    expectedClass: 'gasto',
    group: 'Salários e Encargos',
  },
  {
    key: 'salarios_pagar',
    label: 'Remunerações a pagar (Líquido)',
    description: 'Creditada no fecho da folha e debitada quando a folha é marcada como paga.',
    expectedClass: 'passivo',
    group: 'Salários e Encargos',
  },
  {
    key: 'inss_pagar',
    label: 'INSS a pagar (3% + 4%)',
    description: 'Creditada pelas contribuições totais de INSS no fecho salarial.',
    expectedClass: 'passivo',
    group: 'Salários e Encargos',
  },
  {
    key: 'irps_pagar',
    label: 'IRPS retido a pagar',
    description: 'Creditada pelo IRPS retido aos trabalhadores no fecho salarial.',
    expectedClass: 'passivo',
    group: 'Salários e Encargos',
  },
  {
    key: 'amortizacoes_gasto',
    label: 'Amortizações do exercício',
    description: 'Debitada ao processar amortizações mensais dos activos fixos.',
    expectedClass: 'gasto',
    group: 'Activos Fixos',
  },
  {
    key: 'amortizacoes_acumuladas',
    label: 'Amortizações acumuladas',
    description: 'Creditada ao processar amortizações mensais dos activos fixos.',
    expectedClass: 'ativo',
    group: 'Activos Fixos',
  },
  {
    key: 'cmv_gasto',
    label: 'CMV — Custo das mercadorias vendidas',
    description: 'Debitada automaticamente na saída de stock de vendas e POS ao custo médio ponderado.',
    expectedClass: 'gasto',
    group: 'Stock e Custos (CMV)',
  },
  {
    key: 'mercadorias_stock',
    label: 'Mercadorias / Existências em armazém',
    description: 'Creditada na baixa automática de CMV e debitada em devoluções/ajustes.',
    expectedClass: 'ativo',
    group: 'Stock e Custos (CMV)',
  },
  {
    key: 'iva_apuramento',
    label: 'IVA apuramento (a pagar / recuperar)',
    description: 'Conta de encontro para zerar IVA liquidado e IVA dedutível no fecho mensal.',
    expectedClass: 'passivo',
    group: 'Apuramentos e Encerramento',
  },
  {
    key: 'apuramento_resultados',
    label: 'Apuramento de resultados do exercício',
    description: 'Conta transitória para saldar proveitos e custos no encerramento anual.',
    expectedClass: 'capital_proprio',
    group: 'Apuramentos e Encerramento',
  },
  {
    key: 'resultados_transitados',
    label: 'Resultados transitados / acumulados',
    description: 'Recebe o resultado líquido transferido no encerramento anual do exercício.',
    expectedClass: 'capital_proprio',
    group: 'Apuramentos e Encerramento',
  },
] as const;

export type AccountingMappingKey = (typeof ACCOUNTING_MAPPING_DEFINITIONS)[number]['key'];

export const ACCOUNTING_MAPPING_KEYS: AccountingMappingKey[] = ACCOUNTING_MAPPING_DEFINITIONS.map((d) => d.key);

/**
 * Avança uma data YYYY-MM-DD segundo a frequência de facturação recorrente.
 */
export function advanceRecurringDate(dateIso: string, frequency: 'monthly' | 'quarterly' | 'annual'): string {
  const [yStr, mStr, dStr] = dateIso.slice(0, 10).split('-');
  const year = Number(yStr);
  const month = Number(mStr) - 1;
  const day = Number(dStr);
  const addMonths = frequency === 'annual' ? 12 : frequency === 'quarterly' ? 3 : 1;

  const targetMonthIndex = month + addMonths;
  const targetYear = year + Math.floor(targetMonthIndex / 12);
  const targetMonth = ((targetMonthIndex % 12) + 12) % 12;
  const maxDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, maxDay);

  return `${targetYear}-${String(targetMonth + 1).padStart(2, '0')}-${String(clampedDay).padStart(2, '0')}`;
}
