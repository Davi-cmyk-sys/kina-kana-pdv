import Link from "next/link";
import { redirect } from "next/navigation";
import { obterSessao } from "@/lib/sessao";
import { temAcesso } from "@/lib/permissoes";
import EntradaInsumos from "./EntradaInsumos";

export default async function InsumosPage() {
  const { supabase, user, perfil } = await obterSessao();
  if (!user) redirect("/login");
  if (
    !temAcesso("/painel/insumos", {
      master: perfil?.master,
      secoesBloqueadas: perfil?.secoes_bloqueadas,
    })
  ) {
    redirect("/painel");
  }

  const [{ data: ingredientes }, { data: entradas, error: erroEntradas }] =
    await Promise.all([
      supabase
        .from("ingredientes")
        .select("id, nome, unidade, quantidade_atual, custo_unitario")
        .order("nome", { ascending: true }),
      supabase
        .from("entradas_insumos")
        .select(
          "id, data, fornecedor, numero_nota, observacao, valor_total, criado_em, desfeita_em, perfis:criado_por(nome), movimentacoes_estoque(id, tipo, quantidade, valor_total, ingredientes(nome, unidade))"
        )
        .order("criado_em", { ascending: false })
        .limit(30),
    ]);

  const fornecedores = [
    ...new Set(
      (entradas ?? [])
        .map((e) => e.fornecedor?.trim())
        .filter(Boolean)
    ),
  ].sort((a, b) => a.localeCompare(b, "pt-BR"));

  const historico = (entradas ?? []).map((e) => ({
    id: e.id,
    data: e.data,
    fornecedor: e.fornecedor,
    numeroNota: e.numero_nota,
    observacao: e.observacao,
    valorTotal: Number(e.valor_total ?? 0),
    criadoEm: e.criado_em,
    desfeita: Boolean(e.desfeita_em),
    quem: e.perfis?.nome ?? null,
    itens: (e.movimentacoes_estoque ?? [])
      .filter((m) => m.tipo === "entrada")
      .map((m) => ({
      id: m.id,
      nome: m.ingredientes?.nome ?? "Insumo",
      unidade: m.ingredientes?.unidade ?? "",
      quantidade: Number(m.quantidade ?? 0),
      valor: m.valor_total === null ? null : Number(m.valor_total),
    })),
  }));

  return (
    <div className="mx-auto max-w-4xl">
      <h1 className="text-2xl font-bold text-[#1c2a1f]">Entrada de Insumos</h1>
      <p className="mt-1 text-sm text-[#5b6b5c]">
        Lance aqui o que chegou de compra: o estoque de cada insumo sobe na
        hora e o valor pago vira o custo do insumo, que entra no cálculo do
        lucro. Para cadastrar um insumo novo, use{" "}
        <Link href="/painel/estoque" className="font-semibold text-[#1f6f3e] underline">
          Estoque
        </Link>
        .
      </p>

      <EntradaInsumos
        ingredientes={(ingredientes ?? []).map((i) => ({
          id: i.id,
          nome: i.nome,
          unidade: i.unidade,
          quantidadeAtual: Number(i.quantidade_atual ?? 0),
          custoUnitario:
            i.custo_unitario === null || i.custo_unitario === undefined
              ? null
              : Number(i.custo_unitario),
        }))}
        fornecedores={fornecedores}
        historico={historico}
        erroHistorico={
          erroEntradas ? "Não foi possível carregar as últimas entradas." : null
        }
      />
    </div>
  );
}
