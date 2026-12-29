-- The gym's own color on its pages, as #rgb or #rrggbb in lower case. Null: the default. It ends up in a stylesheet, so nothing else fits.
alter table orgs add column brand_color text check (brand_color ~ '^#([0-9a-f]{3}|[0-9a-f]{6})$');
grant update (brand_color) on orgs to openjim_app;
