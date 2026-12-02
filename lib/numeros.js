// Lê um número digitado do jeito brasileiro: "2,5", "1.234,56" ou "2.5".
// Campo vazio ou texto inválido vira NaN.
export function lerNumero(texto) {
  const t = String(texto ?? "").trim();
  if (!t) return NaN;
  const normalizado = t.includes(",") ? t.replace(/\./g, "").replace(",", ".") : t;
  return /^-?\d*\.?\d+$/.test(normalizado) ? Number(normalizado) : NaN;
}
