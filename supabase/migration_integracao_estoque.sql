-- Integração com o Estoque TI: quando a venda é concluída, os itens com
-- patrimônio recebem baixa como "Vendido" no estoque (api/_estoque.js).
alter table items add column if not exists patrimonio text;
alter table items add column if not exists estoque_baixa_em timestamptz;
alter table items add column if not exists estoque_baixa_msg text;

-- Endereço e segredo da integração. Só o servidor (service_role) lê;
-- com RLS ligado e sem política, a chave pública não enxerga nada.
create table if not exists integracoes (
  chave text primary key,
  valor text not null,
  atualizado_em timestamptz not null default now()
);
alter table integracoes enable row level security;
-- Os valores são gravados à parte (não ficam no Git):
--   insert into integracoes (chave, valor) values
--     ('estoque_url', 'https://estoqueti-tau.vercel.app'),
--     ('estoque_token', '<segredo>');
