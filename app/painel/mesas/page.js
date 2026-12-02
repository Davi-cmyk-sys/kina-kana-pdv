import { redirect } from "next/navigation";
import { obterSessao } from "@/lib/sessao";
import { temAcesso } from "@/lib/permissoes";
import GradeMesas from "./GradeMesas";

export default async function MesasPage({ searchParams }) {
  const { supabase, user, perfil } = await obterSessao();
  if (!user) redirect("/login");

  const acesso = {
    master: perfil?.master,
    secoesBloqueadas: perfil?.secoes_bloqueadas,
  };
  if (!temAcesso("/painel/mesas", acesso)) redirect("/painel");

  const params = await searchParams;
  const erro = typeof params?.erro === "string" ? params.erro : null;
  const sucesso = typeof params?.sucesso === "string" ? params.sucesso : null;
  const abrir = Number(params?.abrir) || null;

  const [{ data: mesas, error: erroMesas }, { data: abertas }] =
    await Promise.all([
      supabase
        .from("mesas")
        .select("numero")
        .eq("ativa", true)
        .order("numero", { ascending: true }),
      supabase
        .from("pedidos")
        .select("id, mesa_numero, cliente_nome, subtotal, criado_em, numero_senha, itens_pedido(count)")
        .eq("status", "aberto")
        .not("mesa_numero", "is", null),
    ]);

  const porMesa = new Map(
    (abertas ?? []).map((p) => [
      p.mesa_numero,
      {
        id: p.id,
        cliente: p.cliente_nome,
        subtotal: Number(p.subtotal ?? 0),
        abertoEm: p.criado_em,
        numeroSenha: p.numero_senha,
        quantidadeItens: p.itens_pedido?.[0]?.count ?? 0,
      },
    ])
  );

  // Uma mesa aberta que saiu da lista (quantidade diminuída) continua
  // aparecendo até ser fechada.
  const numeros = new Set((mesas ?? []).map((m) => m.numero));
  for (const n of porMesa.keys()) numeros.add(n);

  const lista = [...numeros]
    .sort((a, b) => a - b)
    .map((numero) => ({ numero, pedido: porMesa.get(numero) ?? null }));

  return (
    <div className="mx-auto max-w-5xl">
      <h1 className="text-2xl font-bold text-[#1c2a1f]">Mesas</h1>
      <p className="mt-1 text-sm text-[#5b6b5c]">
        Toque numa mesa livre para abrir com o nome do cliente. Toque numa
        mesa ocupada para lançar mais itens ou fechar a conta.
      </p>

      <GradeMesas
        mesas={lista}
        quantidadeAtual={(mesas ?? []).length}
        souMaster={perfil?.master === true}
        abrirInicial={abrir}
        erroInicial={
          erro ??
          (erroMesas
            ? "Não foi possível carregar as mesas. Atualize a página."
            : null)
        }
        sucessoInicial={sucesso}
      />
    </div>
  );
}
