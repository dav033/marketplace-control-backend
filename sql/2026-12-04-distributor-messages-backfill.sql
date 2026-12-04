-- Copia a `whatsapp_messages` lo hablado con distribuidores antes de que ese flujo lo anotara ahí.
-- Idempotente: no repite un mensaje que ya esté con el mismo número, sentido y texto.
INSERT INTO marketplace.whatsapp_messages (message_id, wa_id, direction, body, occurred_at)
SELECT COALESCE(e.entry->>'id', 'out:lead:' || l.lead_id || ':' || e.position),
       l.wa_id,
       CASE WHEN e.entry->>'from' = 'them' THEN 'in' ELSE 'out' END,
       left(e.entry->>'text', 4000),
       (e.entry->>'at')::timestamptz
FROM marketplace.distributor_leads l
CROSS JOIN LATERAL jsonb_array_elements(l.transcript) WITH ORDINALITY AS e(entry, position)
WHERE l.wa_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM marketplace.whatsapp_messages m
    WHERE m.wa_id = l.wa_id AND m.body = left(e.entry->>'text', 4000)
      AND m.direction = CASE WHEN e.entry->>'from' = 'them' THEN 'in' ELSE 'out' END)
ON CONFLICT (message_id) DO NOTHING;
