import { escapeHtml as h, escapeMarkdown as md } from './escape.ts';
import { historyHtml, historyMarkdown, SHORT_COMMIT as SHORT_SHA } from './history.ts';
import type { Row, Snapshot } from './model.ts';
import { displayRows } from './sizes.ts';

function heading(report: Snapshot): string {
  const revision = report.commit?.slice(0, SHORT_SHA) ?? 'Unrecorded revision';
  return [
    report.baseCommit === undefined
      ? revision
      : `${report.baseCommit?.slice(0, SHORT_SHA) ?? 'Baseline'} → ${revision}`,
    report.createdAt,
    report.deploymentId,
  ]
    .filter((value) => value !== undefined)
    .join(' · ');
}

function observations(report: Snapshot): Row[] {
  return [...report.rows, ...(report.removedSizes ?? [])];
}

function tally(rows: readonly Row[], state: Row['state']): number {
  return rows.filter((item) => item.state === state).length;
}

function summary(rows: readonly Row[]): string {
  return `${tally(rows, 'failed')} failed · ${tally(rows, 'review')} to review · ${tally(rows, 'changed')} changed · ${tally(rows, 'unknown')} unknown`;
}

export function markdown(report: Snapshot): string {
  const rows = displayRows(report);
  const lines = [
    '## Upwind deployment report',
    '',
    md(heading(report)),
    '',
    summary(observations(report)),
    '',
    '| Area | Subject | Check | Before | Current | Result | Evidence |',
    '| --- | --- | --- | --- | --- | --- | --- |',
  ];
  for (const item of rows) {
    lines.push(
      `| ${[item.area, item.name, item.check, item.before ?? '—', item.value, item.state, item.detail].map((cell) => md(cell)).join(' | ')} |`,
    );
  }
  const trends = historyMarkdown(report.history ?? []);
  if (trends !== '') lines.push('', trends);
  return lines.join('\n');
}

function entry(row: Row): string {
  const { area, name, check, value, before = '—', state, detail } = row;
  return `<tr data-state="${state}" data-area="${h(area)}">
 <td><small>${h(area)}</small><strong>${h(name)}</strong></td>
 <td>${h(check)}</td><td>${h(before)}</td><td><b>${h(value)}</b></td>
 <td><span class="tag ${state}">${state}</span></td>
 <td><details><summary aria-label="Evidence for ${h(area)} · ${h(name)} · ${h(check)}">Evidence</summary>${h(detail)}</details></td></tr>`;
}

const styles = `
*{box-sizing:border-box}
body{margin:0;background:white;color:#191919;font:14px/1.5 system-ui,sans-serif;font-variant-numeric:tabular-nums}
main{margin:auto;max-width:1200px;padding:0 clamp(16px,4vw,48px) 64px}
header,nav{display:flex;align-items:center;gap:10px}
header{padding:18px 0;border-bottom:1px solid #dedede;justify-content:space-between}
header strong,td strong,p{font-family:ui-monospace,monospace}
header strong{font-size:16px;letter-spacing:-.03em}
h1{font-size:clamp(26px,4vw,36px);line-height:1.2;letter-spacing:-.035em;margin:32px 0 6px}
p,small,footer,output,th,td:nth-child(3){color:#606060}
p,small,footer,output,th{font-size:13px}
p{margin:0;overflow-wrap:anywhere;text-wrap:pretty}
.stats{display:flex;gap:12px 32px;flex-wrap:wrap;margin:22px 0 32px}
.stats div{display:flex;flex-direction:row-reverse;align-items:baseline;gap:8px;color:#555}
.stats b{font-size:21px;letter-spacing:-.035em;color:#191919}
nav{margin-bottom:14px;flex-wrap:wrap}
input,select,button{background:white;border:1px solid #aaa;border-radius:7px;color:inherit;font:inherit;padding:0 12px;height:38px;min-width:0}
input{width:clamp(210px,25vw,320px)}
button,summary,select{cursor:pointer}
button{font-weight:550;background:#1b1b1b;color:white;border-color:transparent}
output{margin-left:auto}
:focus-visible{outline:2px solid #333;outline-offset:3px}
table{width:100%;border-spacing:0;text-align:left;table-layout:fixed}
th,td{padding:12px;overflow-wrap:anywhere;border-bottom:1px solid #e8e8e8}
th{background:#f7f7f7;padding-block:9px;font-weight:500}
th:first-child{border-radius:7px 0 0 0;width:19%}
th:nth-child(2){width:21%}
th:nth-child(5){width:12%}
th:last-child{border-radius:0 7px 0 0;width:17%}
td small,td strong{display:block}
td strong{font-size:13px;margin-top:2px}
td b,td strong{font-weight:600}
.tag{display:inline-block;padding:2px 9px;border-radius:20px;background:#f1f1f1;color:#505050;font-size:12px;font-weight:550;text-transform:capitalize;white-space:nowrap}
.changed{background:#262626;color:white}
.ok{background:#e6f6ec;color:#126936;text-transform:uppercase}
.failed{background:#ffeded;color:#aa2626}
.review{background:#fff2d8;color:#824500}
summary{font-weight:550;padding-block:5px}
details[open] summary{margin-bottom:6px}
details{font-size:13px}
aside:not([hidden])+table{display:none}
aside{text-align:center;padding:36px 0}
aside button{display:block;margin:12px auto}
footer{margin-top:20px}
[hidden]{display:none!important}
@media(hover:hover) and (pointer:fine){
 button:hover{background:#383838}tbody tr:hover{background:#fafafa}summary:hover{text-decoration:underline}
}
@media(prefers-reduced-motion:no-preference){
 button:not(:focus-visible){transition:transform 130ms cubic-bezier(.23,1,.32,1)}
 button:active:not(:focus-visible){transform:scale(.97)}
}
@media(max-width:800px){
 .stats{display:grid;grid-template-columns:1fr 1fr;gap:6px 12px;margin:16px 0 22px;font-size:13px}
 .stats div{justify-content:flex-end}.stats b{font-size:18px}
 nav{display:grid;grid-template-columns:1fr 1fr;gap:8px}
 input,select,button{width:100%;height:44px}input,select{font-size:16px}input{grid-column:1/-1}
 thead{position:absolute;clip-path:inset(50%);width:1px;height:1px;overflow:hidden}
 table,tbody{display:block}
 tbody tr{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px 12px;border-top:1px solid #dedede;padding:16px 0}
 td{border:0;padding:0}
 td:nth-child(2),td:last-child{grid-column:1/-1}
 td:nth-child(5){grid-area:1/2;justify-self:end;align-self:center}
 td:nth-child(3)::before,td:nth-child(4)::before{display:block;color:#606060;font-size:12px;margin-bottom:3px}
 td:nth-child(3)::before{content:"Before"}td:nth-child(4)::before{content:"Current"}
 summary{padding-block:10px}
}
@media print{nav>:not(output),aside button{display:none}output{margin:0}output::after{content:" of " attr(data-total) " rows"}.changed{background:none;color:inherit}details::details-content{content-visibility:visible}tr{break-inside:avoid}}
`;

export function html(report: Snapshot): string {
  const rows = displayRows(report);
  const areas = [...new Set(rows.map((item) => item.area))];
  const states = [...new Set(rows.map((item) => item.state))];
  const all = observations(report);
  const counts = [
    ['Observations', all.length],
    ['Changed', tally(all, 'changed')],
    ['Review or unknown', tally(all, 'review') + tally(all, 'unknown')],
    ['Failed', tally(all, 'failed')],
  ] as const;
  const options = (items: readonly string[]) =>
    items.map((item) => `<option>${h(item)}</option>`).join('');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<title>Upwind · Deployment report</title><style>${styles}</style></head><body><main>
<header><strong>Upwind</strong><small>Local report</small></header>
<h1>Deployment report</h1><p>${h(heading(report))}</p>
<section class="stats">${counts.map(([label, count]) => `<div>${label}<b>${count}</b></div>`).join('')}</section>
<nav><input type="search" aria-label="Search observations" placeholder="Search observations">
<select aria-label="Area"><option value="">All areas</option>${options(areas)}</select>
<select aria-label="Result"><option value="">All results</option>${options(states)}</select>
<button type="button">Show evidence</button><output aria-live="polite" data-total="${rows.length}">${rows.length} shown</output></nav>
<aside hidden>No matching observations<button type="button">Clear filters</button></aside>
<table aria-label="Observations"><thead><tr><th>Subject</th><th>Check</th><th>Before</th><th>Current</th><th>Result</th><th>Details</th></tr></thead>
<tbody>${rows.map((item) => entry(item)).join('')}</tbody></table>
${historyHtml(report.history ?? [])}
<footer>Next.js cache hits and edge delivery decisions are separate observations. A dash means no matching baseline.</footer>
</main><script>
const search=document.querySelector('input'),[area,result]=document.querySelectorAll('select');
const rows=Array.from(document.querySelectorAll('tbody tr[data-state]'));
const empty=document.querySelector('aside');
const toggle=document.querySelector('nav button');
const visibleDetails=()=>document.querySelectorAll('tr[data-state]:not([hidden]) details');
function updateToggle(){
 const details=visibleDetails();
 toggle.disabled=details.length===0;
 toggle.textContent=details.length && [...details].every(item=>item.open)?'Hide evidence':'Show evidence';
}
document.querySelector('tbody').addEventListener('toggle',updateToggle,true);
function filter(){
let count=0;
for(const row of rows){
 row.hidden=!!((area.value && area.value!==row.dataset.area)||(result.value && result.value!==row.dataset.state)||!row.textContent.toLowerCase().includes(search.value.toLowerCase()));
 if(!row.hidden)count++;
}
document.querySelector('output').textContent=count+' shown';
empty.hidden=count!==0;
updateToggle();
}
search.oninput=area.onchange=result.onchange=filter;
empty.querySelector('button').onclick=()=>{
 search.value=area.value=result.value='';
 filter();
 search.focus();
};
toggle.onclick=()=>{
 const show=toggle.textContent==='Show evidence';
 for(const item of visibleDetails())item.open=show;
 updateToggle();
};
</script></body></html>`;
}
