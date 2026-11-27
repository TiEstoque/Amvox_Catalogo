// api/_estoque.js
// Integração com o Estoque TI (estoqueti-tau.vercel.app).
//
// Quando uma venda é concluída, cada item vendido que tem PATRIMÔNIO
// cadastrado recebe baixa como "Vendido" no estoque (status do ativo,
// registro na aba Descartes e contagem "baixado" no inventário aberto).
// O resultado fica gravado no próprio item (items.estoque_baixa_em /
// estoque_baixa_msg) e aparece no Painel.
//
// Endereço e segredo ficam na tabela "integracoes" (RLS ligado, só o
// servidor lê). Falha aqui nunca desfaz a venda — só fica anotada no item.

// Dia (AAAA-MM-DD) no horário de Brasília.
export function diaBR(d) {
  const x = d ? new Date(d) : new Date();
  return Number.isNaN(x.getTime()) ? null : x.toLocaleDateString('sv-SE', { timeZone: 'America/Sao_Paulo' });
}

async function lerConfig(supabase) {
  const { data, error } = await supabase.from('integracoes').select('chave, valor').in('chave', ['estoque_url', 'estoque_token']);
  if (error) throw error;
  const cfg = Object.fromEntries((data || []).map((r) => [r.chave, r.valor]));
  return { url: process.env.ESTOQUE_URL || cfg.estoque_url, token: process.env.ESTOQUE_TOKEN || cfg.estoque_token };
}

// itens: [{ item_id, patrimonio, preco, titulo }]
export async function enviarBaixaEstoque({ supabase, protocolo, comprador, data, itens }) {
  const comPat = (itens || []).filter((it) => it && String(it.patrimonio || '').trim());
  if (!comPat.length) return [];
  const agora = new Date().toISOString();
  let resultados;
  try {
    const { url, token } = await lerConfig(supabase);
    if (!url || !token) throw new Error('Integração com o estoque não configurada (tabela integracoes).');
    const resp = await fetch(`${url.replace(/\/+$/, '')}/api/painel?modulo=venda-catalogo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-catalogo-token': token },
      body: JSON.stringify({
        protocolo,
        comprador,
        data: data || diaBR(),
        itens: comPat.map((it) => ({ patrimonio: String(it.patrimonio).trim(), valor: Number(it.preco) || null, titulo: it.titulo || null })),
      }),
      signal: AbortSignal.timeout(15000),
    });
    const json = await resp.json().catch(() => ({}));
    if (!resp.ok) throw new Error(json.error || `Estoque respondeu ${resp.status}.`);
    resultados = Array.isArray(json.resultados) ? json.resultados : [];
  } catch (err) {
    console.error('Baixa no estoque falhou para', protocolo, err);
    resultados = comPat.map((it) => ({ patrimonio: it.patrimonio, ok: false, mensagem: `Falha ao avisar o estoque: ${err.message}` }));
  }

  // Anota o resultado em cada item (para o Painel mostrar).
  for (const it of comPat) {
    const r = resultados.find((x) => String(x.patrimonio).trim() === String(it.patrimonio).trim()) || { ok: false, mensagem: 'Sem resposta do estoque.' };
    await supabase.from('items').update({
      estoque_baixa_em: r.ok ? agora : null,
      estoque_baixa_msg: `${r.ok ? '✓' : '⚠'} ${r.mensagem || ''}`.trim().slice(0, 300),
    }).eq('id', it.item_id);
  }
  return resultados;
}

// Para um item que já foi vendido antes de ter patrimônio: acha a venda
// concluída mais recente dele e manda a baixa.
export async function baixaDeItemJaVendido({ supabase, itemId }) {
  const { data: item } = await supabase.from('items').select('id, patrimonio, titulo, estoque, estoque_baixa_em').eq('id', itemId).maybeSingle();
  if (!item || !String(item.patrimonio || '').trim() || item.estoque !== null || item.estoque_baixa_em) return null;
  const { data: st } = await supabase.from('item_state').select('status').eq('item_id', itemId).maybeSingle();
  if (!st || st.status !== 'Vendido') return null;
  const { data: linhas } = await supabase.from('chamado_itens').select('chamado_protocolo, preco').eq('item_id', itemId);
  const protocolos = (linhas || []).map((l) => l.chamado_protocolo);
  if (!protocolos.length) return null;
  const { data: chamados } = await supabase.from('chamados').select('protocolo, nome, concluido_em, data_abertura')
    .in('protocolo', protocolos).eq('status', 'Concluído').order('concluido_em', { ascending: false, nullsFirst: false }).limit(1);
  const c = chamados && chamados[0];
  if (!c) return null;
  const preco = (linhas.find((l) => l.chamado_protocolo === c.protocolo) || {}).preco;
  const quando = diaBR(c.concluido_em || c.data_abertura);
  return enviarBaixaEstoque({ supabase, protocolo: c.protocolo, comprador: c.nome, data: quando,
    itens: [{ item_id: item.id, patrimonio: item.patrimonio, preco, titulo: item.titulo }] });
}
