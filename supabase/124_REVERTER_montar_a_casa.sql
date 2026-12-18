-- Desfaz a 124 (Montar a casa). As peças desligadas voltam todas a aparecer.
begin;
drop function if exists portal_pecas(uuid);
drop function if exists company_pecas();
drop function if exists platform_set_pecas(uuid, text[]);
drop function if exists platform_get_pecas(uuid);
alter table companies drop column if exists pecas_off;
commit;
notify pgrst, 'reload schema';
