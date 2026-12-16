// Retired: only form-maker-sheet-sync may sync a verified, stored submission.
Deno.serve(() => new Response(null, {
  status: 410,
  headers: { 'Cache-Control': 'no-store' },
}))
