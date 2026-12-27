-- Invoice creation must work on projects with no default sequence grants.
grant usage on sequence public.app_venue_invoice_number to service_role;
