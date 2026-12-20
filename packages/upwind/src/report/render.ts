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
 <td><details><summary>Evidence</summary>${h(detail)}</details></td></tr>`;
}

const styles = `
*{box-sizing:border-box}body{margin:0;background:#f7f7f2;color:#162e38;font:15px/1.5 system-ui,sans-serif}
main{max-width:1220px;margin:auto;padding:36px 4vw 80px}header,nav,footer{display:flex;align-items:center;justify-content:space-between;gap:14px;flex-wrap:wrap}
header{border-bottom:1px solid #cbd5d1;padding-bottom:18px}header strong{font-size:21px;letter-spacing:-1px}header svg{vertical-align:middle;margin-right:9px}
h1{font-size:clamp(32px,5vw,56px);letter-spacing:-.05em;line-height:1.1;margin:44px 0 12px}
p,footer,small{color:#51636b}p{overflow-wrap:anywhere}p,small{font:13px/1.6 ui-monospace,monospace}
.stats{display:grid;grid-template-columns:repeat(4,1fr);gap:12px;margin:30px 0}
.stats div{background:white;padding:18px 20px;border-radius:10px;border:1px solid #d9dfdb}
.stats b{display:block;font:600 32px/1.35 system-ui;letter-spacing:-.04em}
label{font-size:14px;font-weight:600}select,input{border:1px solid #aebeba;background:white;color:inherit;padding:9px 12px;border-radius:6px;font:inherit;max-width:100%}
nav{justify-content:start;margin:30px 0 14px}output{margin-left:auto;color:#52656d}
table{border-collapse:collapse;width:100%;text-align:left;background:white;border-radius:10px;overflow:hidden;table-layout:fixed}
th,td{padding:15px 12px;vertical-align:top;overflow-wrap:anywhere;border-bottom:1px solid #e4e8e4}td:first-child,th:first-child{width:20%;padding-left:20px}th:last-child{width:23%}
th{background:#173b43;color:#fff;font-size:13px}small,strong{display:block}
.tag{border-radius:5px;background:#ecf0f3;color:#485966;font-size:13px;font-weight:600;display:inline-block;padding:3px 9px}
.changed{background:#e1eafb;color:#214678}.ok{background:#dcf2e9;color:#15624f}.failed{background:#ffe7df;color:#9a3422}.review{background:#fff1d9;color:#85451e}
summary{cursor:pointer;color:#096c60;font-weight:600}details[open] summary{margin-bottom:8px}details{font-size:14px}footer{margin-top:18px;font-size:13px}
[hidden]{display:none!important}
@media(max-width:780px){.stats{grid-template-columns:1fr 1fr}table,tbody,tr,td{display:block}thead{display:none}tr{padding:12px 15px;border-bottom:2px solid #d9dfdb}td,td:first-child{width:100%;padding:6px 0;border:0}td:nth-child(3):before{content:"Before  ";color:#51636b}td:nth-child(4):before{content:"Current  ";color:#51636b}input{width:100%}nav{gap:8px}}
@media print{nav{display:none}details::details-content{content-visibility:visible}}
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
<header><strong><svg width="28" height="28" viewBox="0 0 28 28" aria-hidden="true"><path fill="#087766" d="M1 23 16 2l-2 14 12-7-8 16z"/></svg>Upwind</strong><small>LOCAL EVIDENCE</small></header>
<h1>Deployment report</h1><p>${h(heading(report))}</p>
<section class="stats">${counts.map(([label, count]) => `<div>${label}<b>${count}</b></div>`).join('')}</section>
<nav><input type="search" aria-label="Filter evidence" placeholder="Search routes or evidence">
<select aria-label="Area"><option value="">All areas</option>${options(areas)}</select>
<select aria-label="Result"><option value="">All results</option>${options(states)}</select>
<button type="button">Show evidence</button><output aria-live="polite">${rows.length} shown</output></nav>
<table aria-label="Observations"><thead><tr><th>Subject</th><th>Check</th><th>Before</th><th>Current</th><th>Result</th><th>Details</th></tr></thead>
<tbody>${rows.map((item) => entry(item)).join('')}</tbody></table>
${historyHtml(report.history ?? [])}
<footer>Next.js cache hits and edge delivery decisions are separate observations. A dash means no matching baseline.</footer>
</main><script>
const search=document.querySelector('input'),[area,result]=document.querySelectorAll('select');
const rows=Array.from(document.querySelectorAll('tbody tr[data-state]'));
document.querySelector('nav').oninput=()=>{
let count=0;
for(const row of rows){
 row.hidden=!!((area.value && area.value!==row.dataset.area)||(result.value && result.value!==row.dataset.state)||!row.textContent.toLowerCase().includes(search.value.toLowerCase()));
 if(!row.hidden)count++;
}
document.querySelector('output').textContent=count+' shown';
};
document.querySelector('button').onclick=function(){
const show=this.textContent==='Show evidence';
for(const item of document.querySelectorAll('td details'))item.open=show;
this.textContent=show?'Hide evidence':'Show evidence';
};
</script></body></html>`;
}
