import Link from "next/link";
import { redirect } from "next/navigation";
import { obterSessao } from "@/lib/sessao";
import { temAcesso } from "@/lib/permissoes";
import { carregarCardapio } from "@/lib/cardapio";
import NovoPedido from "./NovoPedido";

export default async function PedidoPage() {
  const { supabase, user, perfil: meuPerfil } = await obterSessao();

  if (!user) {
    redirect("/login");
  }

  const podeVender = temAcesso("/painel/pedido", {
    papel: meuPerfil?.papel,
    master: meuPerfil?.master,
    secoesBloqueadas: meuPerfil?.secoes_bloqueadas,
  });

  if (!podeVender) {
    redirect("/painel");
  }

  const { categorias, produtos, adicionais, combos } =
    await carregarCardapio(supabase);

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="text-2xl font-bold text-[#1c2a1f]">Venda rápida</h1>
      <p className="mt-1 text-sm text-[#5b6b5c]">
        Venda de balcão, paga na hora. Para cliente que vai sentar e pedir aos
        poucos, use{" "}
        <Link href="/painel/mesas" className="font-semibold text-[#1f6f3e] underline">
          Mesas
        </Link>
        .
      </p>

      <NovoPedido
        categorias={categorias}
        produtos={produtos}
        combos={combos}
        adicionais={adicionais}
      />
    </div>
  );
}
