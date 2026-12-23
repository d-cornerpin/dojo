import type { AgentDetail } from '@dojo/shared';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// Lifetime totals from real history. Shown only when the owner looks; nothing here moves on its own.
export const SoFarCard = ({ agent }: { agent: AgentDetail }) => {
  const { answered, tasks, runs } = agent.lifetime ?? { answered: 0, tasks: 0, runs: 0 };
  if (answered === 0 && tasks === 0 && runs === 0) return null;
  return (
    <div className="card">
      <div className="t-title mb-1.5">So far</div>
      <div className="t-desc mb-3.5">
        {count(answered, 'request', 'requests')} answered, {count(tasks, 'task', 'tasks')} finished,{' '}
        {count(runs, 'scheduled run', 'scheduled runs')} done
      </div>
    </div>
  );
};
