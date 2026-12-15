// Two-sided pooled two-proportion z-test. The normal approximation needs
// sufficient expected counts for conversions and non-conversions in both arms.
export function compare(control, treatment) {
  const p =
    (control.converted + treatment.converted) /
    (control.exposed + treatment.exposed);
  if (
    !Number.isFinite(p) ||
    [control, treatment].some(
      (arm) => arm.exposed * p < 5 || arm.exposed * (1 - p) < 5,
    )
  )
    return { pValue: null, significant: null };
  const difference =
    treatment.converted / treatment.exposed -
    control.converted / control.exposed;
  if (difference === 0) return { pValue: 1, significant: false };
  const standardError = Math.sqrt(
    p * (1 - p) * (1 / control.exposed + 1 / treatment.exposed),
  );
  const z = Math.abs(difference / standardError);
  // Abramowitz and Stegun normal tail approximation (absolute error < 8e-8).
  const t = 1 / (1 + 0.2316419 * z);
  const tail =
    (Math.exp((-z * z) / 2) / Math.sqrt(2 * Math.PI)) *
    t *
    (0.31938153 +
      t *
        (-0.356563782 +
          t * (1.781477937 + t * (-1.821255978 + t * 1.330274429))));
  const pValue = Math.min(1, 2 * tail);
  return { pValue, significant: pValue < 0.05 };
}
