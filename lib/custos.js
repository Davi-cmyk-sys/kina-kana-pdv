// Custo de cada produto para o cálculo do lucro.
//
// Vale o custo cadastrado no Cardápio. Quando ele está vazio (ou zero), o
// custo sai da ficha técnica: quanto o produto usa de cada insumo × custo do
// insumo, que vem do valor pago nas entradas de insumos.
export async function carregarFichaComCustos(supabase) {
  const [{ data: fichas }, { data: insumos }] = await Promise.all([
    supabase
      .from("produto_ingredientes")
      .select("produto_id, ingrediente_id, quantidade_por_unidade"),
    supabase.from("ingredientes").select("id, custo_unitario"),
  ]);
  const custoInsumo = new Map(
    (insumos ?? []).map((i) => [i.id, Number(i.custo_unitario) || 0])
  );
  const custoPelaFicha = new Map();
  for (const f of fichas ?? []) {
    const parcela =
      (Number(f.quantidade_por_unidade) || 0) * (custoInsumo.get(f.ingrediente_id) ?? 0);
    custoPelaFicha.set(f.produto_id, (custoPelaFicha.get(f.produto_id) ?? 0) + parcela);
  }
  return custoPelaFicha;
}

// Devolve os produtos com "custo" já preenchido pela ficha quando faltava.
export function aplicarCustoDaFicha(produtos, custoPelaFicha) {
  return (produtos ?? []).map((p) => {
    if (Number(p.custo) > 0) return p;
    const daFicha = custoPelaFicha.get(p.id) ?? 0;
    return daFicha > 0
      ? { ...p, custo: Math.round(daFicha * 10000) / 10000, custoDaFicha: true }
      : p;
  });
}
