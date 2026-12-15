/** Estilos dentro do shadow root (não vazam para o site do cliente nem recebem os dele). */
export const CHAT_CSS = `
:host{all:initial}
*{box-sizing:border-box}
.bb-chat{--bb-accent:#2563eb;display:flex;flex-direction:column;height:100%;background:#fff;color:#111827;
font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.bb-head{background:var(--bb-accent);color:#fff;padding:14px 16px}
.bb-title{margin:0;font-size:16px;font-weight:600}
.bb-list{flex:1;overflow-y:auto;margin:0;padding:12px;list-style:none;display:flex;flex-direction:column;gap:8px}
.bb-msg{max-width:85%;padding:8px 12px;border-radius:14px;white-space:pre-wrap;overflow-wrap:anywhere}
.bb-in{align-self:flex-end;background:var(--bb-accent);color:#fff;border-bottom-right-radius:4px}
.bb-out{align-self:flex-start;background:#f3f4f6;border-bottom-left-radius:4px}
.bb-status{margin:0;padding:0 12px;min-height:18px;font-size:13px;color:#b45309}
.bb-form{display:flex;gap:8px;padding:10px 12px;border-top:1px solid #e5e7eb}
.bb-form textarea{flex:1;resize:none;border:1px solid #d1d5db;border-radius:10px;padding:8px 10px;font:inherit;min-height:40px;max-height:120px}
.bb-form button{border:0;border-radius:10px;padding:0 14px;background:var(--bb-accent);color:#fff;font:inherit;cursor:pointer}
.bb-form button:disabled{opacity:.6;cursor:default}
.bb-trap{position:absolute;left:-10000px;top:auto;width:1px;height:1px;overflow:hidden}
.bb-launcher{position:fixed;bottom:20px;right:20px;z-index:2147483000;font:15px system-ui,sans-serif}
:host([data-position="left"]) .bb-launcher{right:auto;left:20px}
.bb-toggle{width:56px;height:56px;border-radius:50%;border:0;background:var(--bb-accent,#2563eb);color:#fff;
cursor:pointer;box-shadow:0 6px 20px rgba(0,0,0,.2);font-size:24px}
.bb-panel{position:absolute;bottom:68px;right:0;width:min(370px,calc(100vw - 40px));height:min(560px,calc(100vh - 120px));
border-radius:16px;overflow:hidden;box-shadow:0 12px 40px rgba(0,0,0,.25)}
:host([data-position="left"]) .bb-panel{right:auto;left:0}
.bb-panel[hidden]{display:none}
:host([data-botbot-page]){display:block;height:100%}
.bb-page{height:100%}
.bb-page .bb-chat{max-width:760px;margin:0 auto;border-left:1px solid #e5e7eb;border-right:1px solid #e5e7eb}
`;
