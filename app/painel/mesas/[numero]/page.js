import Link from "next/link";
import { redirect } from "next/navigation";
import { obterSessao } from "@/lib/sessao";
import { temAcesso } from "@/lib/permissoes";
import { carregarCardapio } from "@/lib/cardapio";
import NovoPedido from "../../pedido/NovoPedido";

const formatoHora = new Intl.DateTimeFormat("pt-BR", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "America/Fortaleza",
});

export default async function MesaPage({ params }) {
  const { supabase, user, perfil } = await obterSessao();
  if (!user) redirect("/login");

  if (
    !temAcesso("/painel/mesas", {
      master: perfil?.master,
      secoesBloqueadas: perfil?.secoes_bloqueadas,
    })
  ) {
    redirect("/painel");
  }

  const { numero: numeroTexto } = await params;
  const numero = Number(numeroTexto);
  if (!Number.isInteger(numero) || numero <= 0) redirect("/painel/mesas");

  const [{ data: pedido, error: erroPedido }, cardapio] = await Promise.all([
    supabase
      .from("pedidos")
      .select(
        "id, numero_senha, cliente_nome, subtotal, criado_em, itens_pedido(id, nome_snapshot, quantidade, preco_unitario, subtotal, combo_escolhas, criado_em)"
      )
      .eq("status", "aberto")
      .eq("mesa_numero", numero)
      .maybeSingle(),
    carregarCardapio(supabase),
  ]);

  if (erroPedido) {
    return (
      <div className="mx-auto max-w-5xl">
        <Link href="/painel/mesas" className="text-sm font-semibold text-[#1f6f3e] hover:underline">
          ← Todas as mesas
        </Link>
        <p role="alert" className="mt-4 rounded-xl bg-[#fbeae6] p-4 text-sm text-[#8a3320]">
          Não foi possível carregar a Mesa {numero}. Atualize a página.
        </p>
      </div>
    );
  }

  // Mesa livre: volta para a grade já com a janela de abrir aberta.
  if (!pedido) redirect(`/painel/mesas?abrir=${numero}`);

  const idsItens = (pedido.itens_pedido ?? []).map((i) => i.id);
  const { data: adicionaisDosItens } = idsItens.length
    ? await supabase
        .from("item_adicionais")
        .select("item_pedido_id, nome_snapshot, preco_unitario, quantidade")
        .in("item_pedido_id", idsItens)
    : { data: [] };

  const itens = [...(pedido.itens_pedido ?? [])]
    .sort((a, b) => new Date(a.criado_em) - new Date(b.criado_em) || a.id - b.id)
    .map((item) => ({
      id: item.id,
      nome: item.nome_snapshot,
      quantidade: item.quantidade,
      precoUnitario: Number(item.preco_unitario ?? 0),
      subtotal: Number(item.subtotal ?? 0),
      escolhas: Array.isArray(item.combo_escolhas)
        ? item.combo_escolhas.map((e) => e?.produtoNome).filter(Boolean)
        : [],
      adicionais: (adicionaisDosItens ?? [])
        .filter((a) => a.item_pedido_id === item.id)
        .map((a) => ({
        nome: a.nome_snapshot,
        preco: Number(a.preco_unitario ?? 0) * (a.quantidade ?? 1),
      })),
      lancadoEm: item.criado_em,
    }));

  const mesa = {
    pedidoId: pedido.id,
    numero,
    cliente: pedido.cliente_nome,
    numeroSenha: pedido.numero_senha,
    abertoEm: pedido.criado_em,
    itens,
    subtotal: Number(pedido.subtotal ?? 0),
  };

  return (
    <div className="mx-auto max-w-5xl">
      <Link
        href="/painel/mesas"
        className="text-sm font-semibold text-[#1f6f3e] hover:underline"
      >
        ← Todas as mesas
      </Link>
      <h1 className="mt-1 text-2xl font-bold text-[#1c2a1f]">
        Mesa {numero}
        <span className="font-semibold text-[#7a5b16]"> · {pedido.cliente_nome}</span>
      </h1>
      <p className="mt-1 text-sm text-[#5b6b5c]">
        Aberta às {formatoHora.format(new Date(pedido.criado_em))} · pedido nº{" "}
        {pedido.numero_senha}. Toque nos produtos e em “Lançar na mesa”; quando
        o cliente for pagar, toque em “Fechar conta”.
      </p>

      <NovoPedido
        key={pedido.id}
        categorias={cardapio.categorias}
        produtos={cardapio.produtos}
        combos={cardapio.combos}
        adicionais={cardapio.adicionais}
        mesa={mesa}
      />
    </div>
  );
}
