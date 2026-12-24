// One money formatter: negatives keep their sign, thousands keep commas, a sub-cent spend isn't zero.
export const formatMoney = (v: number | null | undefined, currency: string): string => {
  const money = new Intl.NumberFormat('en-US', { style: 'currency', currency });
  if (v === null || v === undefined || Number.isNaN(v) || v === 0) return money.format(0);
  if (v > 0 && v < 0.01) return `<${money.format(0.01)}`;
  return money.format(v);
};

export const formatUsd = (v: number | null | undefined): string => formatMoney(v, 'USD');
