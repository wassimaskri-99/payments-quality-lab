export const STYLE = `
:root { color-scheme: light dark; --page:#f9f9f9; --card:#fff; --ink:#191919; --quiet:#5f5f5f; --line:#e7e7e7;
  --ok:#0aac23; --ok-ink:#006c10; --ok-soft:#e6f6e8; --ko:#dc3c3d; --ko-ink:#a81f20; --ko-soft:#fdecec; --link:#1b64ba; }
@media (prefers-color-scheme: dark) { :root { --page:#0b0b0b; --card:#191919; --ink:#efefef; --quiet:#a6a6a6; --line:#303030;
  --ok-ink:#53c556; --ok-soft:#12301a; --ko-ink:#ff8f8f; --ko-soft:#3a1718; --link:#7db5f5; } }
* { box-sizing: border-box; }
[hidden] { display: none !important; }
body { margin: 0; background: var(--page); color: var(--ink); font: 1rem/1.5 system-ui, sans-serif; }
main { max-width: 72rem; margin: 0 auto; padding: 2rem 1rem 4rem; display: grid; gap: 2.5rem; }
main > * { min-width: 0; }
h1, h2, h3, p, figure { margin: 0; }
h1 { font-size: 2rem; line-height: 1.2; } h2 { font-size: 1.25rem; } h3 { font-size: 1rem; }
section { display: grid; gap: 0.75rem; } section > * { min-width: 0; }
code { font: 0.875em ui-monospace, monospace; overflow-wrap: anywhere; }
a { color: var(--link); }
.quiet { color: var(--quiet); font-size: 0.875rem; }
.eyebrow { color: var(--quiet); font-size: 0.875rem; }
.verdict { display: grid; gap: 0.5rem; padding: 1.5rem; border-radius: 0.75rem; background: var(--card); border: 1px solid var(--line); }
.verdict.ok { background: var(--ok-soft); border-color: transparent; } .verdict.ok h1 { color: var(--ok-ink); }
.verdict.ko { background: var(--ko-soft); border-color: transparent; } .verdict.ko h1 { color: var(--ko-ink); }
.modes { grid-template-columns: repeat(auto-fit, minmax(12rem, 1fr)); gap: 1rem; }
.card, .failures li, details { background: var(--card); border: 1px solid var(--line); border-radius: 0.75rem; }
.card { padding: 1rem; display: grid; gap: 0.25rem; align-content: start; }
.card code { font-size: 0.75rem; }
.figure { font-size: 2rem; font-weight: 650; line-height: 1.3; } .figure small { font-size: 1rem; font-weight: 400; color: var(--quiet); }
.badge { white-space: nowrap; font-size: 0.8125rem; padding: 0.125rem 0.5rem; border-radius: 1rem; background: var(--line); }
.badge.ok { background: var(--ok-soft); color: var(--ok-ink); } .badge.ko { background: var(--ko-soft); color: var(--ko-ink); }
.failures { list-style: none; margin: 0; padding: 0; display: grid; gap: 0.75rem; }
.failures li { padding: 1rem; display: grid; gap: 0.375rem; border-left: 4px solid var(--ko); min-width: 0; }
pre { margin: 0; padding: 0.75rem; background: var(--page); border-radius: 0.5rem; white-space: pre-wrap; overflow-wrap: anywhere; font: 0.8125rem/1.5 ui-monospace, monospace; max-height: 16rem; overflow: auto; }
.meter { height: 0.5rem; border-radius: 0.25rem; background: var(--line); overflow: hidden; } .meter span { display: block; height: 100%; background: var(--ok); }
.legend { font-size: 0.875rem; color: var(--quiet); }
.code { display: inline-block; font: 0.8125rem/1.5 ui-monospace, monospace; padding: 0 0.375rem; border-radius: 0.25rem; border: 1px dashed var(--quiet); color: var(--quiet); margin: 0.125rem 0; }
.code.seen { border: 1px solid transparent; background: var(--ok-soft); color: var(--ok-ink); }
.scroll { overflow-x: auto; background: var(--card); border: 1px solid var(--line); border-radius: 0.75rem; }
table { border-collapse: collapse; width: 100%; font-size: 0.9375rem; }
th, td { text-align: left; padding: 0.5rem 1rem; border-top: 1px solid var(--line); font-weight: 400; vertical-align: top; }
thead th { border-top: 0; color: var(--quiet); font-size: 0.8125rem; }
tbody th { white-space: nowrap; } .method { display: inline-block; min-width: 4rem; font-size: 0.8125rem; }
.number { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
.charts { display: grid; grid-template-columns: repeat(auto-fit, minmax(15rem, 1fr)); gap: 1.5rem; }
figcaption { font-weight: 600; margin-bottom: 0.5rem; } figcaption .quiet { display: block; font-weight: 400; }
.bars { list-style: none; margin: 0; padding: 0; height: 7rem; display: flex; align-items: stretch; gap: 2px; border-bottom: 1px solid var(--line); }
.bars li { position: relative; flex: 1; max-width: 1.5rem; display: flex; flex-direction: column; justify-content: flex-end; gap: 2px; }
.bars i { display: block; } .bars i:first-child { border-radius: 4px 4px 0 0; } .bars .ok, .key.ok { background: var(--ok); } .bars .ko, .key.ko { background: var(--ko); }
.bars li:is(:hover, :focus)::after { content: attr(data-tip); position: absolute; bottom: calc(100% + 0.25rem); left: 0; z-index: 1; width: 13rem; padding: 0.5rem; border-radius: 0.375rem; background: var(--ink); color: var(--card); font-size: 0.8125rem; line-height: 1.4; }
.bars li:nth-last-child(-n + 8):is(:hover, :focus)::after { left: auto; right: 0; }
.key { display: inline-block; width: 0.75rem; height: 0.75rem; border-radius: 2px; margin-left: 0.5rem; } .key:first-child { margin-left: 0; }
.filters { display: flex; flex-wrap: wrap; gap: 1rem; align-items: end; } .filters label { display: grid; gap: 0.25rem; font-size: 0.875rem; }
.filters .check { display: flex; align-items: center; min-height: 2.5rem; } .filters input[type=search], select { font: inherit; min-height: 2.5rem; padding: 0 0.625rem; border: 1px solid var(--quiet); border-radius: 0.375rem; background: var(--card); color: inherit; max-width: 100%; }
.filters input[type=search] { width: 18rem; }
details { padding: 0 1rem; } summary { cursor: pointer; padding: 0.75rem 0; } summary .name { font-weight: 600; margin-right: 0.5rem; }
details ol { list-style: none; margin: 0.5rem 0 1rem; padding: 0; } details li { display: grid; grid-template-columns: 1.25rem 1fr auto; gap: 0.5rem; padding: 0.375rem 0; border-top: 1px solid var(--line); font-size: 0.9375rem; }
li b.ok { color: var(--ok-ink); } li b.ko { color: var(--ko-ink); }
`;
