const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

/** The one HTML page this server serves: asks the owner for the passphrase before connecting a client. */
export function renderConsentPage(v: { req: string; clientName?: string | undefined; redirectUri: string; error?: string | undefined }): string {
  const host = new URL(v.redirectUri).host;
  const name = v.clientName ? esc(v.clientName) : "An application";
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Authorize connection</title>
<style>
body{font:16px/1.5 system-ui,sans-serif;max-width:28rem;margin:12vh auto;padding:0 1rem;color:#1a1a1a}
h1{font-size:1.25rem}code{background:#f0f0f0;padding:.1rem .3rem;border-radius:3px}
input[type=password]{width:100%;padding:.6rem;font-size:1rem;box-sizing:border-box;margin:.5rem 0 1rem}
button{padding:.6rem 1.2rem;font-size:1rem;cursor:pointer}.err{color:#b00020;font-weight:600}
</style></head><body>
<h1>Connect Sheets CRM</h1>
<p><strong>${name}</strong> wants to read and add contacts in this CRM. After approval it will send you back to <code>${esc(host)}</code>.</p>
${v.error ? `<p class="err" role="alert">${esc(v.error)}</p>` : ""}
<form method="post" action="/oauth/consent">
<input type="hidden" name="req" value="${esc(v.req)}">
<label for="p">Owner passphrase</label>
<input id="p" type="password" name="passphrase" autocomplete="current-password" required autofocus>
<button type="submit">Authorize</button>
</form>
<p>Only approve if you started this connection yourself.</p>
</body></html>`;
}
