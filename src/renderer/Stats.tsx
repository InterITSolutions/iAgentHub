import { useEffect, useMemo, useState } from 'react';
import { dayStart, localDay, moveDay } from '../shared/activityDate';
import type { StatsProgress, StatsRow, TokenCounts } from '../shared/types';
import { errorText, hub } from './api';
import { folderName } from './util';
import { AGENT_LABEL } from '../shared/agents';
import './stats.css';

const columns = [
  ['input', 'Input'],
  ['cacheRead', 'Cache read'],
  ['cacheWrite', 'Cache write'],
  ['output', 'Output'],
] as const;
const numberFormat = new Intl.NumberFormat('en-GB');
const compactFormat = new Intl.NumberFormat('en-GB', { notation: 'compact' });
const displayDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short' });
const displayWeekday = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short' });
const agentName = AGENT_LABEL;

function sum(tokens: TokenCounts) {
  return tokens.input + tokens.cacheRead + tokens.cacheWrite + tokens.output;
}

function collect(totals: Map<string, TokenCounts>, key: string, row: TokenCounts) {
  const tokens = totals.get(key) ?? { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  for (const [field] of columns) tokens[field] += row[field];
  totals.set(key, tokens);
}

function statistics(rows: StatsRow[], range: number) {
  const now = new Date();
  const days = new Map<string, TokenCounts>();
  const weeks = new Map<string, TokenCounts>();
  const projects = new Map<string, Map<string, TokenCounts>>();
  const agents = new Map<string, TokenCounts>();
  const zero = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0 };
  for (let i = 1 - range; i <= 0; i++) days.set(localDay(moveDay(now, i)), zero);
  for (const row of rows) {
    if (!days.has(row.day)) continue;
    const date = dayStart(row.day);
    const monday = localDay(moveDay(date, -((date.getDay() + 6) % 7)));
    if (days.get(row.day) === zero) days.delete(row.day);
    collect(days, row.day, row);
    collect(weeks, monday, row);
    collect(agents, agentName[row.agent], row);
    const project = projects.get(row.cwd) ?? new Map();
    collect(project, agentName[row.agent], row);
    projects.set(row.cwd, project);
  }
  return {
    days: [...days].sort(([a], [b]) => a.localeCompare(b)),
    weeks: [...weeks].sort(([a], [b]) => b.localeCompare(a)),
    agents: [...agents].sort(([a], [b]) => a.localeCompare(b)),
    projects: [...projects].sort(([a], [b]) => a.localeCompare(b)),
  };
}

function TokenCells({ tokens }: { tokens: TokenCounts }) {
  return <>{columns.map(([field]) => <td key={field}>{numberFormat.format(tokens[field])}</td>)}</>;
}

function CountTable({ label, rows }: { label: string; rows: [string, TokenCounts][] }) {
  return (
    <div className="stats-table">
      <table>
        <thead><tr><th scope="col">{label}</th>{columns.map(([field, name]) => <th key={field} scope="col">{name}</th>)}</tr></thead>
        <tbody>
          {rows.map(([name, tokens]) => <tr key={name}><th scope="row">{name}</th><TokenCells tokens={tokens} /></tr>)}
        </tbody>
      </table>
    </div>
  );
}

export function StatsPanel() {
  const [range, setRange] = useState(7);
  const [rows, setRows] = useState<StatsRow[] | null>(null);
  const [progress, setProgress] = useState<StatsProgress>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let active = true;
    const stop = hub.onStatisticsProgress((value) => { if (active) setProgress(value); });
    hub.statistics().then((value) => { if (active) setRows(value); })
      .catch((e) => { if (active) setError(errorText(e)); });
    return () => { active = false; stop(); };
  }, [attempt]);

  const data = useMemo(() => statistics(rows ?? [], range), [rows, range]);
  const peak = Math.max(1, ...data.days.map(([, tokens]) => sum(tokens)));

  return (
    <div className="stats-panel">
      <div className="stats-heading">
        <h3>Token usage</h3>
        <label>Period <select value={range} onChange={(e) => setRange(Number(e.target.value))}>
          <option value={7}>Last 7 days</option>
          <option value={30}>Last 30 days</option>
        </select></label>
      </div>
      {error ? (
        <div className="stats-scan">
          <p role="alert">{error}</p>
          <button className="btn small" onClick={() => { setError(''); setProgress(undefined); setAttempt(attempt + 1); }}>Retry</button>
        </div>
      ) : !rows ? (
        <div className="stats-scan" role="status">
          <p>{progress?.total ? `Reading conversations (${progress.scanned} of ${progress.total})…` : 'Looking for conversations…'}</p>
          <progress aria-label="Conversations read" max={progress?.total || 1} value={progress?.total ? progress.scanned : undefined} />
        </div>
      ) : !data.agents.length ? (
        <p className="muted">No token usage in this period.</p>
      ) : (
        <>
          <section aria-label="Daily token usage">
            <div className="stats-chart">
              <div className="stats-axis" aria-hidden="true"><span>{compactFormat.format(peak)}</span><span>0</span></div>
              <div className="stats-bars">
                {data.days.map(([day, tokens]) => {
                  const total = sum(tokens);
                  const title = `${displayWeekday.format(dayStart(day))} · ${numberFormat.format(total)} tokens`;
                  return (
                    <div className="stats-bar-col" key={day} title={title}>
                      {total > 0 && <div className="stats-bar" style={{ height: `${total / peak * 100}%` }} />}
                    </div>
                  );
                })}
              </div>
            </div>
            <div className="stats-dates"><span>{displayDay.format(dayStart(data.days[0][0]))}</span><span>{displayDay.format(dayStart(data.days.at(-1)![0]))}</span></div>
          </section>
          <CountTable label="Week of" rows={data.weeks.map(([day, tokens]) => [displayDay.format(dayStart(day)), tokens])} />
          <CountTable label="Agent" rows={data.agents} />
          <div className="stats-table">
            <table>
              <thead><tr><th scope="col">Project</th><th scope="col">Agent</th>{columns.map(([field, name]) => <th key={field} scope="col">{name}</th>)}</tr></thead>
              <tbody>
                {data.projects.flatMap(([cwd, byAgent]) => [...byAgent].map(([agent, tokens]) => (
                  <tr key={JSON.stringify([cwd, agent])}>
                    <th scope="row" title={cwd}>{folderName(cwd)}</th><td>{agent}</td><TokenCells tokens={tokens} />
                  </tr>
                )))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
}
