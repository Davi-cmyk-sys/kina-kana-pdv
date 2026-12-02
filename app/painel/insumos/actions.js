"use server";

import { revalidatePath } from "next/cache";
import { createClient } from "@/lib/supabase/server";
import { registrarAuditoria } from "@/lib/auditoria";
import { lerNumero } from "@/lib/numeros";

const formatoMoeda = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

function traduzirErro(error, padrao) {
  const texto = error?.message ?? "";
  if (error?.code === "42501" || texto.includes("sem_permissao")) {
    return "Só o master (ou admin/gerente) pode registrar entrada de insumos.";
  }
  if (texto.includes("entrada_ja_desfeita")) {
    return "Essa entrada já foi desfeita.";
  }
  if (texto.includes("insumo_inexistente")) {
    return "Um dos insumos não existe mais. Atualize a tela.";
  }
  return padrao + (texto ? ` (${texto})` : "");
}

export async function registrarEntradaInsumos({
  data,
  fornecedor,
  numeroNota,
  observacao,
  itens,
}) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(data ?? ""))) {
    return { erro: "Escolha a data da entrada." };
  }
  const linhas = (Array.isArray(itens) ? itens : []).filter(
    (i) => i?.ingredienteId || String(i?.quantidade ?? "").trim()
  );
  if (!linhas.length) {
    return { erro: "Adicione pelo menos um insumo." };
  }

  const itensBanco = [];
  for (const [indice, linha] of linhas.entries()) {
    const posicao = `Linha ${indice + 1}`;
    if (!linha.ingredienteId) return { erro: `${posicao}: escolha o insumo.` };
    const quantidade = lerNumero(linha.quantidade);
    if (!Number.isFinite(quantidade) || quantidade <= 0) {
      return { erro: `${posicao}: digite a quantidade (maior que zero).` };
    }
    let valor = null;
    if (String(linha.valor ?? "").trim()) {
      valor = lerNumero(linha.valor);
      if (!Number.isFinite(valor) || valor < 0) {
        return { erro: `${posicao}: valor pago inválido.` };
      }
      valor = Math.round(valor * 100) / 100;
    }
    itensBanco.push({
      ingrediente_id: Number(linha.ingredienteId),
      quantidade,
      valor_total: valor,
    });
  }

  const repetidos = new Set();
  for (const i of itensBanco) {
    if (repetidos.has(i.ingrediente_id)) {
      return { erro: "O mesmo insumo aparece em duas linhas. Junte numa linha só." };
    }
    repetidos.add(i.ingrediente_id);
  }

  try {
    const supabase = await createClient();
    const { data: entradaId, error } = await supabase.rpc(
      "registrar_entrada_insumos",
      {
        p_data: data,
        p_fornecedor: String(fornecedor ?? "").trim().slice(0, 120) || null,
        p_numero_nota: String(numeroNota ?? "").trim().slice(0, 60) || null,
        p_observacao: String(observacao ?? "").trim().slice(0, 300) || null,
        p_itens: itensBanco,
      }
    );
    if (error) {
      return { erro: traduzirErro(error, "Não foi possível registrar a entrada.") };
    }

    const totalPago = itensBanco.reduce((s, i) => s + (i.valor_total ?? 0), 0);
    await registrarAuditoria(
      "insumos.entrada",
      `Registrou entrada de ${itensBanco.length} ${
        itensBanco.length === 1 ? "insumo" : "insumos"
      }${fornecedor?.trim() ? ` de ${fornecedor.trim()}` : ""}${
        totalPago > 0 ? ` (${formatoMoeda.format(totalPago)})` : ""
      }.`
    );

    revalidatePath("/painel/insumos");
    revalidatePath("/painel/estoque");
    return { sucesso: true, entradaId };
  } catch (err) {
    console.error("Erro na entrada de insumos:", err);
    return {
      erro:
        "Não foi possível registrar agora (verifique a internet) e tente de novo: " +
        (err instanceof Error ? err.message : String(err)),
    };
  }
}

export async function desfazerEntradaInsumos({ entradaId, descricao }) {
  if (!entradaId) return { erro: "Entrada inválida." };
  try {
    const supabase = await createClient();
    const { error } = await supabase.rpc("desfazer_entrada_insumos", {
      p_entrada_id: entradaId,
    });
    if (error) {
      return { erro: traduzirErro(error, "Não foi possível desfazer a entrada.") };
    }
    await registrarAuditoria(
      "insumos.entrada_desfeita",
      `Desfez a entrada de insumos ${descricao ?? `#${entradaId}`}.`
    );
    revalidatePath("/painel/insumos");
    revalidatePath("/painel/estoque");
    return { sucesso: true };
  } catch (err) {
    return {
      erro: "Não foi possível desfazer agora: " + (err instanceof Error ? err.message : String(err)),
    };
  }
}
