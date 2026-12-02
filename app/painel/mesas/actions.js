"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { createClient } from "@/lib/supabase/server";
import { registrarAuditoria } from "@/lib/auditoria";
import { notificarMaster } from "@/lib/notificacoes";
import {
  montarPartesPagamento,
  calcularTroco,
  centavos,
} from "@/lib/pagamentoPartes";

const formatoMoeda = new Intl.NumberFormat("pt-BR", {
  style: "currency",
  currency: "BRL",
});

// Toda a regra das mesas fica em funções do banco (mesa_abrir,
// mesa_lancar_itens, ...): cada uma faz tudo de uma vez ou nada, e duas
// pessoas não conseguem abrir a mesma mesa nem fechar a mesma conta duas
// vezes. Aqui só arrumamos os dados e traduzimos os erros.
function traduzirErro(error, padrao) {
  const texto = error?.message ?? "";
  if (error?.code === "42501" || texto.includes("sem_permissao")) {
    return "Você não tem permissão para isso.";
  }
  if (texto.includes("mesa_ocupada") || error?.code === "23505") {
    return "Essa mesa já está aberta. Atualize a tela.";
  }
  if (texto.includes("mesa_inexistente")) {
    return "Essa mesa não existe mais. Atualize a tela.";
  }
  if (texto.includes("mesa_fechada")) {
    return "Essa mesa já foi fechada ou cancelada. Atualize a tela.";
  }
  if (texto.includes("mesa_vazia")) {
    return "Não há nenhum item na mesa para cobrar.";
  }
  if (texto.includes("pagamento_nao_bate")) {
    return "O valor pago não bate com o total da mesa. Atualize a tela e tente de novo.";
  }
  if (texto.includes("mesas_ocupadas_acima")) {
    return "Há mesas abertas acima dessa quantidade. Feche essas mesas antes de diminuir.";
  }
  return padrao + (texto ? ` (${texto})` : "");
}

function erroInesperado(err) {
  console.error("Erro nas mesas:", err);
  return {
    erro:
      "Não foi possível concluir agora (verifique a internet) e tente de novo: " +
      (err instanceof Error ? err.message : String(err)),
  };
}

export async function abrirMesa({ numero, cliente }) {
  const numeroMesa = Number(numero);
  const nomeCliente = String(cliente ?? "").trim();
  if (!Number.isInteger(numeroMesa) || numeroMesa <= 0) {
    return { erro: "Mesa inválida." };
  }
  if (!nomeCliente) {
    return { erro: "Digite o nome do cliente." };
  }
  if (nomeCliente.length > 60) {
    return { erro: "O nome do cliente pode ter no máximo 60 letras." };
  }

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("mesa_abrir", {
      p_numero: numeroMesa,
      p_cliente: nomeCliente,
    });
    if (error) {
      return { erro: traduzirErro(error, "Não foi possível abrir a mesa.") };
    }
    // Sem revalidatePath: a tela navega para a mesa logo em seguida, e as
    // telas de mesas são sempre montadas na hora (dados frescos).
    const linha = Array.isArray(data) ? data[0] : data;
    return { sucesso: true, pedidoId: linha?.pedido_id ?? null };
  } catch (err) {
    return erroInesperado(err);
  }
}

// Itens do carrinho -> formato que a função do banco espera.
function itensParaOBanco(itens) {
  return itens.map((item) => ({
    tipo: item.tipo === "combo" ? "combo" : "produto",
    produto_id: item.tipo === "produto" ? item.produtoId : null,
    combo_id: item.tipo === "combo" ? item.comboId : null,
    nome: String(item.nome ?? "").slice(0, 120),
    quantidade: Number(item.quantidade),
    preco_unitario: Number(item.preco),
    escolhas: item.escolhas?.length ? item.escolhas : null,
    adicionais: (item.adicionaisSelecionados ?? []).map((a) => ({
      id: a.id,
      nome: a.nome,
      preco: Number(a.preco),
    })),
  }));
}

export async function lancarItensMesa({ pedidoId, numeroMesa, itens }) {
  if (!pedidoId) return { erro: "Mesa inválida." };
  if (!Array.isArray(itens) || itens.length === 0) {
    return { erro: "Escolha pelo menos um item para lançar." };
  }
  const invalido = itens.some(
    (i) =>
      !Number.isInteger(Number(i.quantidade)) ||
      Number(i.quantidade) <= 0 ||
      !Number.isFinite(Number(i.preco)) ||
      Number(i.preco) < 0
  );
  if (invalido) return { erro: "Há um item com quantidade ou preço inválido." };

  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("mesa_lancar_itens", {
      p_pedido_id: pedidoId,
      p_itens: itensParaOBanco(itens),
    });
    if (error) {
      return { erro: traduzirErro(error, "Não foi possível lançar os itens.") };
    }
    // Atualiza a própria tela da mesa na resposta (sem ida extra ao banco).
    if (numeroMesa) revalidatePath(`/painel/mesas/${numeroMesa}`);
    return { sucesso: true, subtotal: Number(data ?? 0) };
  } catch (err) {
    return erroInesperado(err);
  }
}

export async function removerItemMesa({ itemId, numeroMesa, motivo }) {
  if (!itemId) return { erro: "Item inválido." };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("mesa_remover_item", {
      p_item_id: itemId,
      p_motivo: motivo?.trim() || null,
    });
    if (error) {
      return { erro: traduzirErro(error, "Não foi possível remover o item.") };
    }
    const info = Array.isArray(data) ? data[0] : data;
    const texto = `Item removido da mesa ${numeroMesa ?? info?.mesa_numero ?? ""}: ${
      info?.quantidade ?? ""
    }x ${info?.nome ?? "item"} (${formatoMoeda.format(
      Number(info?.valor ?? 0)
    )})${motivo?.trim() ? ` — motivo: ${motivo.trim()}` : ""}.`;
    await registrarAuditoria("mesa.remover_item", texto);
    await notificarMaster({
      tipo: "mesa",
      titulo: "Item removido de uma mesa",
      mensagem: texto,
      relacionadoTipo: "pedido",
      relacionadoId: info?.pedido_id ?? null,
    });
    if (numeroMesa) revalidatePath(`/painel/mesas/${numeroMesa}`);
    return { sucesso: true };
  } catch (err) {
    return erroInesperado(err);
  }
}

export async function fecharMesa({ pedidoId, desconto, pagamento }) {
  if (!pedidoId) return { erro: "Mesa inválida." };

  try {
    const supabase = await createClient();

    // O total sai do banco (soma do que foi lançado), nunca da tela.
    const { data: pedido, error: erroLeitura } = await supabase
      .from("pedidos")
      .select("id, status, subtotal, numero_senha, mesa_numero")
      .eq("id", pedidoId)
      .maybeSingle();
    if (erroLeitura) {
      return { erro: traduzirErro(erroLeitura, "Não foi possível ler a mesa.") };
    }
    if (!pedido || pedido.status !== "aberto") {
      return { erro: "Essa mesa já foi fechada ou cancelada. Atualize a tela." };
    }

    const subtotal = centavos(pedido.subtotal);
    if (subtotal <= 0) {
      return { erro: "Não há nenhum item na mesa para cobrar." };
    }
    const valorDesconto =
      Number(desconto?.valor) > 0
        ? Math.min(centavos(desconto.valor), subtotal)
        : 0;
    const total = centavos(Math.max(subtotal - valorDesconto, 0));

    const { partes, erro } = montarPartesPagamento(pagamento, total);
    if (erro) return { erro };
    const troco = calcularTroco(partes, pagamento?.recebido);

    const linhasPagamento = partes
      .filter((p) => p.valor > 0)
      .map((p) => ({
        forma: p.forma,
        valor: p.valor,
        troco: p.forma === "dinheiro" ? troco : 0,
      }));

    const { error } = await supabase.rpc("mesa_fechar", {
      p_pedido_id: pedidoId,
      p_desconto: valorDesconto,
      p_desconto_motivo: valorDesconto > 0 ? desconto?.motivo || null : null,
      p_pagamentos: linhasPagamento,
    });
    if (error) {
      return { erro: traduzirErro(error, "Não foi possível fechar a mesa.") };
    }

    if (valorDesconto > 0) {
      const textoDesconto = `Desconto de ${formatoMoeda.format(
        valorDesconto
      )} na mesa ${pedido.mesa_numero} (pedido nº ${pedido.numero_senha})${
        desconto?.motivo ? ` (motivo: ${desconto.motivo})` : ""
      }.`;
      await registrarAuditoria("desconto.aplicar", textoDesconto);
      await notificarMaster({
        tipo: "desconto",
        titulo: "Mesa fechada com desconto",
        mensagem: textoDesconto,
        relacionadoTipo: "pedido",
        relacionadoId: pedido.id,
      });
    }

    // Sem revalidatePath aqui: recarregar a tela da mesa (já paga) levaria
    // de volta à grade e sumiria a confirmação com o troco.
    return {
      sucesso: true,
      numeroSenha: pedido.numero_senha,
      subtotal,
      desconto: valorDesconto,
      total,
      troco,
      pagamentos: partes,
    };
  } catch (err) {
    return erroInesperado(err);
  }
}

export async function cancelarMesa({ pedidoId, numeroMesa, motivo }) {
  if (!pedidoId) return { erro: "Mesa inválida." };
  try {
    const supabase = await createClient();
    const { data, error } = await supabase.rpc("mesa_cancelar", {
      p_pedido_id: pedidoId,
      p_motivo: motivo?.trim() || null,
    });
    if (error) {
      return { erro: traduzirErro(error, "Não foi possível cancelar a mesa.") };
    }
    const info = Array.isArray(data) ? data[0] : data;
    const valor = Number(info?.subtotal ?? 0);
    const texto = `Mesa ${numeroMesa ?? info?.mesa_numero ?? ""} cancelada${
      valor > 0 ? ` com ${formatoMoeda.format(valor)} em itens lançados` : " sem itens"
    }${motivo?.trim() ? ` — motivo: ${motivo.trim()}` : ""}.`;
    await registrarAuditoria("mesa.cancelar", texto);
    if (valor > 0) {
      await notificarMaster({
        tipo: "mesa",
        titulo: "Mesa cancelada",
        mensagem: texto,
        relacionadoTipo: "pedido",
        relacionadoId: pedidoId,
      });
    }
    return { sucesso: true };
  } catch (err) {
    return erroInesperado(err);
  }
}

export async function definirQuantidadeMesas(formData) {
  const quantidade = Number(formData.get("quantidade"));
  if (!Number.isInteger(quantidade) || quantidade < 1 || quantidade > 100) {
    redirect(
      "/painel/mesas?erro=" +
        encodeURIComponent("Digite uma quantidade de mesas entre 1 e 100.")
    );
  }

  const supabase = await createClient();
  const { error } = await supabase.rpc("mesas_definir_quantidade", {
    p_quantidade: quantidade,
  });
  if (error) {
    redirect(
      "/painel/mesas?erro=" +
        encodeURIComponent(traduzirErro(error, "Não foi possível salvar."))
    );
  }
  await registrarAuditoria(
    "mesas.quantidade",
    `Definiu a quantidade de mesas para ${quantidade}.`
  );
  revalidatePath("/painel/mesas");
  redirect(
    "/painel/mesas?sucesso=" +
      encodeURIComponent(`Agora são ${quantidade} mesas.`)
  );
}
