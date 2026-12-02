// Cardápio que aparece na venda rápida e na mesa: categorias, produtos
// disponíveis, adicionais e combos (cada combo já com os itens dele, pra não
// precisar de outra chamada ao banco no navegador). As consultas saem todas
// ao mesmo tempo (uma ida ao banco em vez de várias seguidas).
export async function carregarCardapio(supabase) {
  const [
    { data: categorias },
    { data: produtos },
    { data: adicionais },
    { data: combosBrutos },
    { data: itensCombo },
  ] = await Promise.all([
    supabase
      .from("categorias")
      .select("id, nome, icone")
      .order("ordem", { ascending: true }),
    supabase
      .from("produtos")
      .select("id, codigo, nome, descricao, preco, imagem, categoria_id, disponivel")
      .eq("disponivel", true)
      .order("codigo", { ascending: true }),
    supabase
      .from("adicionais")
      .select("id, nome, preco, ativo")
      .eq("ativo", true)
      .order("nome", { ascending: true }),
    supabase
      .from("combos")
      .select("id, nome, preco, imagem, ativo")
      .eq("ativo", true)
      .order("nome", { ascending: true }),
    supabase
      .from("combo_itens")
      .select(
        "id, combo_id, quantidade, rotulo, produto_id, produtos(nome), categoria_id, categorias(nome, icone)"
      ),
  ]);

  const combos = (combosBrutos ?? []).map((combo) => ({
    id: combo.id,
    nome: combo.nome,
    preco: combo.preco,
    imagem: combo.imagem,
    itens: (itensCombo ?? [])
      .filter((item) => item.combo_id === combo.id)
      .map((item) => ({
        id: item.id,
        quantidade: item.quantidade,
        rotulo: item.rotulo,
        produtoId: item.produto_id,
        produtoNome: item.produtos?.nome ?? null,
        categoriaId: item.categoria_id,
        categoriaNome: item.categorias?.nome ?? null,
        categoriaIcone: item.categorias?.icone ?? null,
      })),
  }));

  return {
    categorias: categorias ?? [],
    produtos: produtos ?? [],
    adicionais: adicionais ?? [],
    combos,
  };
}
