import type { AgentDetail } from '@dojo/shared';

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// Lifetime totals from real history. Shown only when the owner looks; nothing here moves on its own.
export const SoFarCard = ({ agent }: { agent: AgentDetail }) => {
  const { answered, tasks, runs } = agent.lifetime ?? { answered: 0, tasks: 0, runs: 0 };
  if (answered === 0 && tasks === 0 && runs === 0) return null;
  return (
    <div className="tile">
      <div className="scard__title">So far</div>
      <div className="scard__desc">
        {count(answered, 'request', 'requests')} answered, {count(tasks, 'task', 'tasks')} finished,{' '}
        {count(runs, 'scheduled run', 'scheduled runs')} done
      </div>
    </div>
  );
};
