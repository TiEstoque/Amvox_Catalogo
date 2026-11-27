// api/catalog/[id].js
// PATCH  /api/catalog/:id   -> edita um item (Painel Administrativo — exige login)
// DELETE /api/catalog/:id   -> remove um item (Painel Administrativo — exige login; soft delete)

import { getSupabase } from '../_supabase.js';
import { requireAdmin } from '../_admin.js';
import { baixaDeItemJaVendido } from '../_estoque.js';

export default async function handler(req, res) {
  try {
    if (!requireAdmin(req, res)) return;

    const supabase = getSupabase();
    const { id } = req.query;
    if (!id) return res.status(400).json({ error: 'Parâmetro "id" ausente.' });

    if (req.method === 'PATCH') {
      const body = parseBody(req);
      const { categoria, numero, titulo, descricao, preco, condicao, fotoUrl } = body;
      if (!categoria || !numero || !titulo || !preco || Number(preco) <= 0) {
        return res.status(400).json({ error: 'Preencha categoria, número, título e preço.' });
      }
      const updatePayload = { categoria, numero: String(numero), titulo, descricao: descricao || '—', condicao: condicao || null, preco };
      if (fotoUrl !== undefined) updatePayload.foto_url = fotoUrl || null;
      let patrimonioMudou = false;
      if (body.patrimonio !== undefined) {
        const patrimonio = String(body.patrimonio || '').trim() || null;
        if (patrimonio && !/^\d+$/.test(patrimonio)) {
          return res.status(400).json({ error: 'Patrimônio deve ter só números (o da etiqueta do estoque TI).' });
        }
        const { data: atual } = await supabase.from('items').select('patrimonio').eq('id', id).maybeSingle();
        patrimonioMudou = (atual?.patrimonio || null) !== patrimonio;
        updatePayload.patrimonio = patrimonio;
        if (patrimonioMudou) { updatePayload.estoque_baixa_em = null; updatePayload.estoque_baixa_msg = null; }
      }

      // Estoque (quantidade) — só para itens que JÁ têm quantidade (estoque != null).
      // Trava: a quantidade nova não pode ser menor que vendidos + reservados,
      // senão a disponibilidade do catálogo fica inconsistente.
      if (body.estoque !== undefined && body.estoque !== null && String(body.estoque).trim() !== '') {
        const novo = parseInt(body.estoque, 10);
        if (!Number.isInteger(novo) || novo < 0) {
          return res.status(400).json({ error: 'Quantidade de estoque inválida (use um número inteiro maior ou igual a 0).' });
        }
        const { data: itemAtual, error: itErr } = await supabase.from('items').select('estoque').eq('id', id).maybeSingle();
        if (itErr) throw itErr;
        if (!itemAtual) return res.status(404).json({ error: 'Item não encontrado.' });
        if (itemAtual.estoque === null || itemAtual.estoque === undefined) {
          return res.status(400).json({ error: 'Esse item é único (sem quantidade). Só itens de estoque têm quantidade editável.' });
        }
        const { data: st, error: stErr } = await supabase.from('item_state').select('reserved_qty, sold_qty').eq('item_id', id).maybeSingle();
        if (stErr) throw stErr;
        const minimo = (st?.reserved_qty || 0) + (st?.sold_qty || 0);
        if (novo < minimo) {
          return res.status(400).json({ error: `A quantidade não pode ser menor que ${minimo} (já vendidos + reservados).` });
        }
        updatePayload.estoque = novo;
      }

      const { error } = await supabase
        .from('items')
        .update(updatePayload)
        .eq('id', id);
      if (error) throw error;
      // Item já vendido que acabou de ganhar patrimônio: manda a baixa agora.
      let estoque = null;
      if (patrimonioMudou && updatePayload.patrimonio) {
        try { estoque = await baixaDeItemJaVendido({ supabase, itemId: id }); } catch (e) { console.error('Baixa no estoque', id, e); }
      }
      return res.status(200).json({ id, estoque });
    }

    if (req.method === 'DELETE') {
      const { error } = await supabase.from('items').update({ ativo: false }).eq('id', id);
      if (error) throw error;
      return res.status(200).json({ id, removed: true });
    }

    res.setHeader('Allow', 'PATCH, DELETE');
    return res.status(405).json({ error: 'Método não permitido.' });
  } catch (err) {
    console.error('Erro em /api/catalog/[id]:', err);
    return res.status(500).json({ error: 'Erro interno.', message: err.message });
  }
}

function parseBody(req) {
  if (typeof req.body === 'string') {
    try {
      return JSON.parse(req.body || '{}');
    } catch {
      return {};
    }
  }
  return req.body || {};
}
