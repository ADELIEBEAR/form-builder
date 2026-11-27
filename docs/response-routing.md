# New-response routing

The public form, URL, completion screen, Netlify endpoint and browser payload stay
unchanged. `response_routing_schema.sql` adds an internal INSERT-only trigger and a
private, non-API configuration table. `response_routing_activation.sql` enables
one route: `form-baiyw` to `form-6ex31`, every third eligible successful insert.

The database locks the source route's counter row for the insert transaction.
Concurrent inserts are serialized; an insert failure (including RLS rejection)
rolls back its counter increment. This uses the endpoint's existing plain INSERT
contract, not UPSERT / ON CONFLICT DO NOTHING. Direct target submissions and other
forms do not consume a sequence number. No existing response is updated/deleted.

Routing only applies to published, non-archived forms with the same owner. The
activation validates the three required question types and matching choices,
then snapshots the question definitions. If either definition changes, the
original response is saved on the source form until the mapping is reviewed.
This includes adding consent: consent is never manufactured. Missing or unknown
answer fields also keep the complete original submission on the source form.

Only answer keys are mapped. Entered strings, timestamp and IP remain intact.
The source `_formTitle` metadata is omitted from routed rows; it is not replaced
with a fabricated target title. No new per-response attribution is added.
The existing browser-side sheet backup still receives the original submission.

## Apply And Verify

1. Record counts and a checksum of existing response rows, with a cutoff time.
2. Apply `response_routing_schema.sql` through the Supabase migration API.
3. Run `tests/response-routing.sql`. Its synthetic forms/responses and counter
   changes all run inside one transaction ending in ROLLBACK.
4. Apply `response_routing_activation.sql` once tests pass. Rerunning it never
   resets a counter and fails if existing route settings differ.
5. Verify the enabled route, privileges, unchanged RLS and pre-cutoff checksum.
   Run security advisors. Run the app tests and publish the reviewed Git commit.

To stop future routing, set this private route's `enabled` to false using an
administrator connection. This does not move or rewrite any response.

References: [Postgres trigger transactions](https://www.postgresql.org/docs/17/trigger-definition.html),
[RLS checks after BEFORE triggers](https://www.postgresql.org/docs/17/sql-createpolicy.html),
[Supabase function permissions](https://supabase.com/docs/guides/database/functions).
