// The decision model reads the owner's quoted words as asking for what the call does; a test of any other
// answer installs its own. Import for the effect, or call again after installing another.
import { installJudgment } from '../../../../agent/decision-hooks.js';

export const ownerMeansIt = (): void => installJudgment(async (question) => {
  const [purpose, asked] = question.split('/');
  return purpose === 'owner_words' ? { [asked]: true } : null;
});
ownerMeansIt();
